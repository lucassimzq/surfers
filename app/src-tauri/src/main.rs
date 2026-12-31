// The app's window, on a Mac and on Windows. It starts the Node sidecar (the same server `make start` runs),
// waits until the sidecar prints its link, and loads that link in the app's web view.
// The UI then talks to the sidecar over HTTP on 127.0.0.1, exactly as in the browser.
// Agents browse in sandbox computers (Docker), not in this window, so a plain Tauri web view is enough.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_window_state::{StateFlags, WindowExt};

/// What the window remembers between launches: its size and place, and whether it was zoomed or full screen.
/// Not its visibility or decorations: the window has its own title bar style (below).
fn kept() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN
}

mod update;

#[cfg(target_os = "macos")]
mod daemon;
#[cfg(target_os = "macos")]
mod drag_out;
#[cfg(target_os = "macos")]
mod feel;
#[cfg(target_os = "macos")]
mod lights;
#[cfg(target_os = "macos")]
mod menu_bar;
#[cfg(target_os = "macos")]
mod notify;
#[cfg(target_os = "macos")]
mod talk;
/// Windows-only pieces: the sidecar's job (everything it starts ends with the app) and no console windows.
#[cfg(windows)]
mod win;
#[cfg(windows)]
#[path = "notify_win.rs"]
mod notify;
/// Elsewhere (Linux, where the shell only runs for tests) there are no notifications.
#[cfg(not(any(target_os = "macos", windows)))]
mod notify {
    pub fn setup(_: Box<dyn Fn(String, bool) + Send + Sync>) {}
    pub fn show(_: &str) {}
    pub fn hide(_: &str) {}
    pub fn report_status() {}
}

/// Surfers Dev (`make app-dev`), which runs beside the Surfers you use with a name, id, data folder and port of its own
/// (app/src/server/channel.ts). Set while building (scripts/build.sh), so nothing at run time can turn one into the other.
pub const DEV: bool = option_env!("SURFERS_BUILD_CHANNEL").is_some();

/// The running sidecar, so it can be stopped when the app quits.
struct Sidecar(Mutex<Option<Child>>);

type Log = Arc<Mutex<Option<File>>>;

fn main() {
    let builder = tauri::Builder::default();
    // Windows starts a second copy when you open the app again (a Mac brings the running one forward). The second
    // copy's server would find the port taken and show an error, so it hands over to the first one's window instead.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));
    let builder = builder
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(kept()).build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Sidecar(Mutex::new(None)))
        .manage(update::Updates::default());
    #[cfg(target_os = "macos")]
    let builder = builder.manage(daemon::DaemonState(Mutex::new(None))).menu(menu_bar::build).on_menu_event(menu_bar::chosen);
    #[cfg(target_os = "macos")]
    let builder = builder.manage(talk::Talk::default()).invoke_handler(tauri::generate_handler![talk::talk]);
    let app = builder
        .setup(|app| {
            update::clean_old(app.handle());
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(if DEV { "Surfers Dev" } else { "Surfers" })
                .inner_size(1280.0, 820.0)
                .min_inner_size(960.0, 640.0);
            // No title bar: the page fills the whole window, and the traffic lights sit over the top of the sidebar,
            // level with the chat's header. The page marks where the window can be dragged (data-tauri-drag-region),
            // which capabilities/window-drag.json allows.
            // The lights share one line with the button beside them and every header (owner's pick, 2026-12-22): 20pt from
            // the left and centred 26pt down, whichever style macOS draws them in (lights.rs).
            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(lights::position());
            // Windows, for the start-up check (scripts/windows-smoke.mjs): extra switches for the web view, like a
            // DevTools port, on top of the ones Tauri sets itself. Nothing sets this in normal use.
            #[cfg(windows)]
            let builder = match std::env::var("SURFERS_WEBVIEW_ARGS") {
                Ok(extra) if !extra.trim().is_empty() => {
                    builder.additional_browser_args(&format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection {extra}"))
                }
                _ => builder,
            };
            // What you chose in System Settings and a page can't see for itself, for each page the window loads.
            #[cfg(target_os = "macos")]
            let builder = builder.on_page_load(|window, page| {
                if page.event() == tauri::webview::PageLoadEvent::Started {
                    talk::leave(window.app_handle());
                }
                if page.event() == tauri::webview::PageLoadEvent::Finished {
                    feel::tell_settings(&window);
                }
            });
            let sidecar_port = Arc::new(AtomicU16::new(0));
            let win_port = sidecar_port.clone();
            let window = builder
                // Let the page get dropped files (attach to chat) instead of Tauri's own drop events.
                .disable_drag_drop_handler()
                // Links the UI opens in a new window go to your default browser, except Surfers' own
                // local server origin without a token (e.g. a stray relative/file link), which would
                // only land on the "Open the link from the app" error page.
                .on_new_window(move |url, _| {
                    if !is_own_server_url(&url, win_port.load(Ordering::Relaxed)) {
                        open_in_default_browser(&url);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            #[cfg(target_os = "macos")]
            feel::setup(&window);
            // Where you left it last time (the first launch keeps the size above). Off screen now (a display gone)
            // is put back on screen by the plugin.
            let _ = window.restore_state(kept());
            // A button on one of our notifications goes to the sidecar as an "Action: …" line on its stdin.
            // Open and Review bring the window forward first.
            let on_action = app.handle().clone();
            notify::setup(Box::new(move |line, front| {
                if front {
                    let h = on_action.clone();
                    let _ = on_action.run_on_main_thread(move || {
                        #[cfg(target_os = "macos")]
                        feel::show(&h);
                        #[cfg(not(target_os = "macos"))]
                        if let Some(w) = h.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    });
                }
                to_sidecar(&on_action, &line);
            }));
            let handle = app.handle().clone();
            // The loading page's own address, to come back to with an error. Windows is asked by name: its web view
            // still says about:blank this early, and an error sent there showed as an empty white window.
            let loading_url = if cfg!(windows) { Url::parse("http://tauri.localhost/index.html").ok() } else { window.url().ok() };
            std::thread::spawn(move || {
                #[cfg(target_os = "macos")]
                if !cfg!(debug_assertions) && std::env::var("SURFERS_DAEMON").as_deref() != Ok("0") {
                    match sidecar_paths(&handle).and_then(|(node, dir)| {
                        let log_path = daemon::log_file_path(&handle);
                        daemon::attach_or_start(&handle, &node, &dir, &path_env(&node), &log_path)
                    }) {
                        Ok((conn, url, launch)) => {
                            if let Some(port) = url.port_or_known_default() {
                                sidecar_port.store(port, Ordering::Relaxed);
                            }
                            *handle.state::<daemon::DaemonState>().0.lock().unwrap() = Some(conn.clone());
                            daemon::start_shell_bridge(handle.clone(), window.clone(), conn, launch);
                            update::opened(&handle, true);
                            let _ = window.navigate(url);
                        }
                        Err(message) => show_error(&window, loading_url.as_ref(), None, &message),
                    }
                    return;
                }
                match start_sidecar(&handle, loading_url.clone()) {
                    Ok((child, url)) => {
                        if let Some(port) = url.port_or_known_default() {
                            sidecar_port.store(port, Ordering::Relaxed);
                        }
                        *handle.state::<Sidecar>().0.lock().unwrap() = Some(child);
                        update::opened(&handle, false);
                        let _ = window.navigate(url);
                    }
                    Err(message) => show_error(&window, loading_url.as_ref(), None, &message),
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not build the app");

    app.run(|handle, event| {
        // Coming back to the window: macOS's notification permission may have changed in System Settings, and so may the
        // few settings the page follows.
        if let RunEvent::WindowEvent { event: tauri::WindowEvent::Focused(true), .. } = event {
            notify::report_status();
            #[cfg(target_os = "macos")]
            if let Some(w) = handle.get_webview_window("main") {
                feel::tell_settings(&w);
            }
        }
        // Closing the window doesn't quit on a Mac: it hides, and the Dock icon brings it back.
        #[cfg(target_os = "macos")]
        if let RunEvent::WindowEvent { event: tauri::WindowEvent::CloseRequested { ref api, .. }, .. } = event {
            api.prevent_close();
            if let Some(w) = handle.get_webview_window("main") {
                feel::close(&w);
            }
        }
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { has_visible_windows: false, .. } = event {
            feel::show(handle);
        }
        if let RunEvent::Exit = event {
            stop_sidecar(handle);
            // A downloaded update goes in now, with the server stopped, so the next launch is the new version.
            update::on_exit(handle);
        }
    });
}

/// Sends a shell command line to the sidecar (over HTTP in persistent daemon mode, or stdin in child mode).
pub fn to_sidecar(app: &AppHandle, line: &str) {
    #[cfg(target_os = "macos")]
    if let Some(conn) = app.state::<daemon::DaemonState>().0.lock().unwrap().clone() {
        let msg = line.to_string();
        std::thread::spawn(move || daemon::send_command(&conn, &msg));
        return;
    }
    if let Some(child) = app.state::<Sidecar>().0.lock().unwrap().as_mut() {
        if let Some(stdin) = child.stdin.as_mut() {
            let _ = stdin.write_all(line.as_bytes());
            let _ = stdin.flush();
        }
    }
}

/// Stops the sidecar, if it runs.
pub fn stop_sidecar(handle: &AppHandle) {
    if let Some(mut child) = handle.state::<Sidecar>().0.lock().unwrap().take() {
        // Closing its stdin asks the sidecar to quit cleanly, which stops the agents' Claude Code
        // processes first. Killing it outright would leave them running on their own.
        drop(child.stdin.take());
        let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while std::time::Instant::now() < until {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// True when `url` points at Surfers' own local server without an auth token (`?t=`),
/// which would open the "Open the link from the app" error page in an external browser.
fn is_own_server_url(url: &Url, port: u16) -> bool {
    if port == 0 || (url.scheme() != "http" && url.scheme() != "https") {
        return false;
    }
    if url.port_or_known_default() != Some(port) {
        return false;
    }
    let host = url.host_str().unwrap_or("");
    let is_loopback = matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]");
    is_loopback && !url.query_pairs().any(|(k, _)| k == "t")
}

pub fn open_in_default_browser(url: &Url) {
    if url.scheme() != "http" && url.scheme() != "https" {
        return;
    }
    // Windows: the same thing Explorer does for a link, without a console window flashing up.
    #[cfg(windows)]
    let _ = win::quiet(Command::new("rundll32").args(["url.dll,FileProtocolHandler", url.as_str()])).spawn();
    #[cfg(not(windows))]
    {
        let cmd = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        let _ = Command::new(cmd).arg(url.as_str()).spawn();
    }
}

/// Where the Node binary and the built server live.
/// Release: Node sits in the hidden helper app (Contents/Frameworks/Surfers Helper.app, see
/// scripts/node-helper.sh) so the dev servers agents run on it never show in the Dock, and the
/// server in Resources/sidecar.
/// Windows release: both are plain resources next to Surfers.exe (node\node.exe and sidecar\); Windows has no Dock
/// to keep Node out of.
/// Debug (`make app-debug`): Node from PATH and the server straight from app/dist.
fn sidecar_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    if cfg!(debug_assertions) {
        let dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("dist");
        return Ok((PathBuf::from("node"), dist));
    }
    let resources = plain_path(app.path().resource_dir().map_err(|e| e.to_string())?);
    let dir = resources.join("sidecar");
    if cfg!(windows) {
        return Ok((resources.join("node").join("node.exe"), dir));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let contents = exe.parent().and_then(|d| d.parent()).ok_or("app binary has no folder")?;
    let node = contents.join("Frameworks").join("Surfers Helper.app").join("Contents").join("MacOS").join("node");
    Ok((node, dir))
}

/// Windows hands out the app's folder in its long form (\\?\C:\Users\…), which Node cannot start a script from
/// ("EISDIR: lstat 'C:'"). This is the same folder written the everyday way. Other paths come back as they are.
fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy().into_owned();
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{share}"));
    }
    match text.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => path,
    }
}

/// Apps opened from Finder get a bare PATH. Put our Node first (the Agent SDK and git are
/// found through PATH too), then the usual places Homebrew and Xcode tools live.
/// Windows apps get the full PATH, so there only our Node is added (the server knows the usual install folders).
fn path_env(node: &PathBuf) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(dir) = node.parent().filter(|d| !d.as_os_str().is_empty()) {
        parts.push(dir.display().to_string());
    }
    if let Ok(existing) = std::env::var("PATH") {
        parts.push(existing);
    }
    if cfg!(windows) {
        return parts.join(";");
    }
    parts.push("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin".into());
    parts.join(":")
}

fn open_log(app: &AppHandle) -> (Log, String) {
    let Ok(dir) = app.path().app_log_dir() else { return (Arc::new(Mutex::new(None)), String::new()) };
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("sidecar.log");
    if path.exists() {
        let _ = std::fs::rename(&path, dir.join("sidecar.prev.log"));
    }
    (Arc::new(Mutex::new(File::create(&path).ok())), path.display().to_string())
}

fn log_line(log: &Log, line: &str) {
    if let Some(f) = log.lock().unwrap().as_mut() {
        let _ = writeln!(f, "{line}");
    }
    if cfg!(debug_assertions) {
        eprintln!("[sidecar] {line}");
    }
}

fn start_sidecar(app: &AppHandle, loading_url: Option<Url>) -> Result<(Child, Url), String> {
    let (node, dir) = sidecar_paths(app)?;
    let (log, log_path) = open_log(app);
    let server = dir.join("server").join("main.js");
    if !server.exists() {
        let how = if cfg!(windows) { "node app/src-tauri/scripts/build-windows.mjs" } else { "make app" };
        return Err(format!("The server is missing at {}. Rebuild the app (`{how}`).", server.display()));
    }

    let mut command = Command::new(&node);
    // Windows: Node is a console program; without this a black window opens next to the app.
    #[cfg(windows)]
    win::quiet(&mut command);
    // Windows: a word only the server knows, which its "Launch:" lines must carry (see below).
    #[cfg(windows)]
    let launch_key = win::new_key();
    #[cfg(windows)]
    command.env("SURFERS_SHELL_KEY", &launch_key);
    command.env_remove("SURFERS_CHANNEL");
    if DEV {
        command.env("SURFERS_CHANNEL", "dev");
    }
    let mut child = command
        .arg(&server)
        .current_dir(&dir)
        .env("PATH", path_env(&node))
        // The sidecar quits when this pipe closes, so it never outlives the window, even after a crash.
        .env("SURFERS_PARENT_PIPE", "1")
        // What Surfers counts about this Mac includes the app version.
        .env("SURFERS_APP_VERSION", app.package_info().version.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start Node ({}): {e}", node.display()))?;
    // Windows: whatever the server starts (agents, their dev servers) ends when the app does, even after a crash.
    // A Mac does this through the parent pipe and the leftovers check at the next start.
    #[cfg(windows)]
    win::end_with_app(&child);

    // Keep the last lines of stderr for the error screen; everything goes to the log file.
    let tail = Arc::new(Mutex::new(Vec::<String>::new()));
    {
        let (stderr, log, tail) = (child.stderr.take().unwrap(), log.clone(), tail.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                log_line(&log, &line);
                let mut t = tail.lock().unwrap();
                t.push(line);
                if t.len() > 12 {
                    t.remove(0);
                }
            }
        });
    }

    // The sidecar prints "Open: http://127.0.0.1:<port>/?t=<token>" once it is listening.
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let link = loop {
        match lines.next() {
            Some(Ok(line)) => {
                if let Some(link) = line.strip_prefix("Open: ") {
                    // The link carries this launch's token: the log gets it with the token left out.
                    log_line(&log, &format!("Open: {}", link.split("?t=").next().unwrap_or("").trim()));
                    break link.trim().to_string();
                }
                log_line(&log, &line);
            }
            _ => {
                let _ = child.wait();
                std::thread::sleep(std::time::Duration::from_millis(100));
                let details = tail.lock().unwrap().join("\n");
                return Err(format!("The local server stopped while starting.\n\n{details}\n\nFull log: {log_path}"));
            }
        }
    };
    // Keep reading, so a full pipe never blocks the sidecar.
    // "Badge: <n>" is the number of things that need you; it goes on the Dock icon.
    // "Notify: {json}" and "Unnotify: [ids]" show and take back notifications (notify.rs): what needs you, and
    // plan limits reached or reset (those carry only a title and body, so they get no buttons).
    let window = app.get_webview_window("main");
    let monitor_handle = app.clone();
    std::thread::spawn(move || {
        for line in lines.map_while(Result::ok) {
            if let (Some(n), Some(w)) = (line.strip_prefix("Badge: ").and_then(|n| n.trim().parse::<i64>().ok()), window.as_ref()) {
                // A Mac shows the number on the Dock icon; Windows gets a red dot on the taskbar button.
                #[cfg(not(windows))]
                let _ = w.set_badge_count(if n > 0 { Some(n) } else { None });
                #[cfg(windows)]
                let _ = w.set_overlay_icon(if n > 0 { Some(win::needs_you_dot()) } else { None });
                continue;
            }
            if let Some(json) = line.strip_prefix("Notify: ") {
                notify::show(json);
                continue;
            }
            if let Some(json) = line.strip_prefix("Unnotify: ") {
                notify::hide(json);
                continue;
            }
            // "Pick: {json}" asks for Windows' folder picker; the answer goes back as "Picked: {json}" on stdin.
            // (A Mac's picker is opened by the server itself, with AppleScript.)
            #[cfg(windows)]
            if let Some(json) = line.strip_prefix("Pick: ") {
                let ask: serde_json::Value = serde_json::from_str(json).unwrap_or_default();
                let (app, window) = (monitor_handle.clone(), window.clone());
                std::thread::spawn(move || {
                    let title = ask["title"].as_str().unwrap_or("Choose a folder");
                    let path = win::pick_folder(window.as_ref(), title).map(|p| p.display().to_string());
                    to_sidecar(&app, &format!("Picked: {}\n", serde_json::json!({ "id": ask["id"], "path": path })));
                });
                continue;
            }
            // "Launch: {json}" asks the shell to start something you keep using after the app quits: a console
            // window, Docker Desktop, your editor. Started by the server they would sit in its job (win.rs) and close
            // with the app. The line must carry the key given to the server, so text that merely got logged can't ask.
            #[cfg(windows)]
            if let Some(json) = line.strip_prefix("Launch: ") {
                let ask: serde_json::Value = serde_json::from_str(json).unwrap_or_default();
                if ask["key"].as_str() == Some(launch_key.as_str()) {
                    if let Err(e) = win::launch(&ask) {
                        log_line(&log, &format!("could not launch: {e}"));
                    }
                }
                continue;
            }
            // "Drag: {json}": you are dragging a file out of a chat (drag_out.rs).
            #[cfg(target_os = "macos")]
            if let Some(json) = line.strip_prefix("Drag: ") {
                drag_out::start(&monitor_handle, json);
                continue;
            }
            // "Update: {json}" asks the shell to check for, download or install a newer Surfers (update.rs).
            if let Some(json) = line.strip_prefix("Update: ") {
                update::command(&monitor_handle, json);
                continue;
            }
            log_line(&log, &line);
        }
        // Stdout closed: if the app didn't stop the sidecar itself on Exit, it crashed.
        if let Some(mut child) = monitor_handle.state::<Sidecar>().0.lock().unwrap().take() {
            let status = child.wait().ok();
            log_line(&log, &format!("sidecar exited unexpectedly: {status:?}"));
            std::thread::sleep(std::time::Duration::from_millis(100));
            let details = tail.lock().unwrap().join("\n");
            let mut msg = String::from("The local server stopped unexpectedly.");
            if !details.is_empty() {
                msg.push_str("\n\n");
                msg.push_str(&details);
            }
            if !log_path.is_empty() {
                msg.push_str("\n\nFull log: ");
                msg.push_str(&log_path);
            }
            if let Some(w) = window.as_ref() {
                show_error(w, loading_url.as_ref(), Some("The local server stopped"), &msg);
            }
        }
    });

    let url = Url::parse(&link).map_err(|e| format!("The server printed a link the app could not read ({link}): {e}"))?;
    Ok((child, url))
}

fn show_error(view: &WebviewWindow, base: Option<&Url>, title: Option<&str>, message: &str) {
    let target = base.cloned().or_else(|| view.url().ok());
    if let Some(mut url) = target {
        {
            let mut pairs = url.query_pairs_mut();
            pairs.clear();
            if let Some(t) = title {
                pairs.append_pair("title", t);
            }
            pairs.append_pair("error", message);
        }
        let _ = view.navigate(url);
    }
}
