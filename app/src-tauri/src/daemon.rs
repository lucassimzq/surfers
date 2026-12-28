// Persistent background daemon support for macOS.
//
// In release builds on macOS, the Node sidecar runs detached from Surfers.app out of an immutable staged copy
// under `<dataDir>/daemon/builds/<buildId>/`. Closing or restarting Surfers.app (including `make app-dev` and
// in-app updates) leaves running agents untouched: the newly opened window attaches to the running daemon,
// stages its newer build, and lets active turns drain before the daemon swaps itself onto the new build.
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url, WebviewWindow};

/// Connection details of the persistent daemon this window is attached to.
#[derive(Clone, Debug)]
pub struct DaemonConn {
    pub port: u16,
    pub token: String,
    pub build_id: Option<String>,
}

/// Shared state holding the active daemon connection (None when running in legacy child-process mode).
pub struct DaemonState(pub Mutex<Option<DaemonConn>>);

/// What this window needs to start the daemon again on its own when it dies (force quit, crash, a swap whose new
/// daemon never came up). Without it the window stayed on a dead server and every request said "Load failed".
#[derive(Clone, Debug)]
pub struct Launch {
    pub node: PathBuf,
    pub server: PathBuf,
    pub build_id: String,
    pub version: String,
    pub path_env: String,
    pub log_path: String,
}

/// How long the window waits for the daemon to come back by itself before starting a new one: a swap brings the
/// new daemon up within a second or two, so it gets longer than a daemon that just vanished.
pub fn respawn_after(saw_swap: bool) -> Duration {
    if saw_swap {
        Duration::from_secs(20)
    } else {
        Duration::from_secs(3)
    }
}

/// Why the event stream ended, as far as the daemon said before it closed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StreamEnd {
    /// The daemon announced a swap to a newer build.
    pub swap: bool,
    /// The daemon was asked to shut down on purpose (`make app-stop`): don't start it again.
    pub shutdown: bool,
}

/// Data folder matching `app/src/server/data-move.ts` (`pickDataDir`), or Surfers Dev's own (`channel.ts`).
pub fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("SURFERS_DATA_DIR") {
        if !d.trim().is_empty() {
            return PathBuf::from(d);
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let base = PathBuf::from(home).join("Library").join("Application Support");
    if crate::DEV {
        return base.join("Surfers Dev");
    }
    let old = base.join("Agent Orchestrator");
    if let Ok(meta) = fs::symlink_metadata(&old) {
        if meta.is_dir() && !meta.file_type().is_symlink() {
            return old;
        }
    }
    base.join("Surfers")
}

/// Reads `buildId` from `<sidecar_dir>/build.json`.
pub fn read_build_id(sidecar_dir: &Path) -> String {
    if let Ok(raw) = fs::read_to_string(sidecar_dir.join("build.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(id) = v["buildId"].as_str().filter(|s| !s.trim().is_empty()) {
                return id.trim().to_string();
            }
        }
    }
    // Fallback when build.json has no buildId (e.g. ad-hoc build): use main.js mtime.
    let mtime = fs::metadata(sidecar_dir.join("server").join("main.js"))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("mtime-{mtime}")
}

/// Copies the app bundle's sidecar and Node helper into `<dataDir>/daemon/builds/<buildId>/` so rebuilding or
/// updating `Surfers.app` in place never touches files a running daemon is executing.
pub fn stage_build(data: &Path, node_path: &Path, sidecar_dir: &Path, build_id: &str) -> Result<(PathBuf, PathBuf), String> {
    let builds_root = data.join("daemon").join("builds");
    fs::create_dir_all(&builds_root).map_err(|e| format!("Could not create daemon builds folder: {e}"))?;
    let target = builds_root.join(build_id);
    let helper_src = node_path
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("app"));

    let staged_server = target.join("sidecar").join("server").join("main.js");
    let staged_node = if helper_src.is_some() {
        target.join("Surfers Helper.app").join("Contents").join("MacOS").join("node")
    } else {
        target.join("node")
    };

    if staged_server.exists() && staged_node.exists() {
        return Ok((staged_node, staged_server));
    }

    let tmp = builds_root.join(format!("{build_id}.tmp.{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| format!("Could not create staging folder: {e}"))?;

    copy_tree(sidecar_dir, &tmp.join("sidecar"))?;
    if let Some(helper) = helper_src {
        copy_tree(helper, &tmp.join("Surfers Helper.app"))?;
    } else {
        fs::copy(node_path, tmp.join("node")).map_err(|e| format!("Could not stage node binary: {e}"))?;
    }

    if fs::rename(&tmp, &target).is_err() {
        // Another launch may have finished staging the exact same buildId concurrently.
        let _ = fs::remove_dir_all(&tmp);
        if !(staged_server.exists() && staged_node.exists()) {
            return Err("Could not finalize staged daemon build".into());
        }
    }
    Ok((staged_node, staged_server))
}

/// Copies a folder. On one disk it is cloned whole in a single step (APFS): 0.2 s for the app's 10,000 files, which
/// `ditto` copies one by one for almost 3 s while the window waits. Where that can't be done, `ditto` it is.
fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    if clone_tree(src, dst) {
        return Ok(());
    }
    let _ = fs::remove_dir_all(dst);
    ditto(src, dst)
}

/// False when the two are on different disks, the disk can't clone, or `dst` is there already.
fn clone_tree(src: &Path, dst: &Path) -> bool {
    use std::ffi::{c_char, c_int, CString};
    use std::os::unix::ffi::OsStrExt;
    extern "C" {
        /// clonefile(2). A folder's copy shares the original's blocks until either side changes.
        fn clonefile(src: *const c_char, dst: *const c_char, flags: u32) -> c_int;
    }
    let (Ok(from), Ok(to)) = (CString::new(src.as_os_str().as_bytes()), CString::new(dst.as_os_str().as_bytes())) else {
        return false;
    };
    // SAFETY: both strings end in a NUL and outlive the call, which keeps neither.
    unsafe { clonefile(from.as_ptr(), to.as_ptr(), 0) == 0 }
}

fn ditto(src: &Path, dst: &Path) -> Result<(), String> {
    let status = Command::new("/usr/bin/ditto")
        .arg(src)
        .arg(dst)
        .status()
        .map_err(|e| format!("Could not run ditto: {e}"))?;
    if !status.success() {
        return Err(format!("ditto failed copying {}", src.display()));
    }
    Ok(())
}

/// The Surfers.app this runs from. The server is told with every request that could move it to another build, and
/// when the window attaches: once an app in /Applications has it, a copy built in some checkout can't take it over.
fn this_app() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let bundle = exe.parent()?.parent()?.parent()?;
    (bundle.extension()? == "app").then(|| bundle.display().to_string())
}

/// Consumes a one-shot `force-restart.flag` written by `make app-dev FORCE=1`.
fn consume_force_flag(data: &Path) -> bool {
    if std::env::var("SURFERS_FORCE_RESTART").as_deref() == Ok("1") {
        return true;
    }
    let flag = data.join("force-restart.flag");
    if flag.exists() {
        let _ = fs::remove_file(&flag);
        return true;
    }
    false
}

extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

/// Whether the daemon that wrote `runtime.json` is still running, as this user (signal 0 only asks). One that was
/// killed leaves the file behind, and by now something else may listen on its port: that one is never asked anything.
fn still_running(rt: &serde_json::Value) -> bool {
    match rt["pid"].as_i64().map(i32::try_from) {
        // Written by a version from before `pid`.
        None => true,
        Some(Ok(pid)) => pid > 1 && unsafe { kill(pid, 0) } == 0,
        Some(Err(_)) => false,
    }
}

/// Checks `<dataDir>/runtime.json` and verifies the daemon responds on `GET /api/daemon/status`.
pub fn probe_running(data: &Path) -> Option<DaemonConn> {
    let raw = fs::read_to_string(data.join("runtime.json")).ok()?;
    let rt: serde_json::Value = serde_json::from_str(&raw).ok()?;
    if !still_running(&rt) {
        return None;
    }
    let port = rt["port"].as_u64()? as u16;
    let token = rt["token"].as_str()?.to_string();
    let (status, body) = http_request(port, "GET", "/api/daemon/status", &token, None).ok()?;
    if status != 200 {
        return None;
    }
    let parsed: serde_json::Value = serde_json::from_str(&body).ok()?;
    let build_id = parsed["buildId"].as_str().map(String::from);
    Some(DaemonConn { port, token, build_id })
}

/// Attaches to an already-running persistent daemon (staging an update if `buildId` differs), or spawns a new
/// detached daemon from the staged build and waits for it to listen.
pub fn attach_or_start(
    app: &AppHandle,
    node_path: &Path,
    sidecar_dir: &Path,
    path_env: &str,
    log_path: &str,
) -> Result<(DaemonConn, Url, Launch), String> {
    let data = data_dir();
    let _ = fs::create_dir_all(&data);
    let my_build_id = read_build_id(sidecar_dir);
    let version = app.package_info().version.to_string();
    let force = consume_force_flag(&data);
    let (staged_node, staged_server) = stage_build(&data, node_path, sidecar_dir, &my_build_id)?;
    let launch = Launch {
        node: staged_node.clone(),
        server: staged_server.clone(),
        build_id: my_build_id.clone(),
        version: version.clone(),
        path_env: path_env.to_string(),
        log_path: log_path.to_string(),
    };
    let (conn, url) = attach_or_spawn(&data, &launch, force)?;
    Ok((conn, url, launch))
}

fn attach_or_spawn(data: &Path, launch: &Launch, force: bool) -> Result<(DaemonConn, Url), String> {
    let (staged_node, staged_server, my_build_id, version) = (&launch.node, &launch.server, &launch.build_id, &launch.version);
    let (path_env, log_path) = (launch.path_env.as_str(), launch.log_path.as_str());

    if let Some(conn) = probe_running(data) {
        let needs_update = force || conn.build_id.as_deref() != Some(my_build_id.as_str());
        if needs_update {
            let payload = serde_json::json!({
                "buildId": my_build_id,
                "nodePath": staged_node.display().to_string(),
                "serverPath": staged_server.display().to_string(),
                "version": version,
                "force": force,
                "from": this_app(),
            });
            let staged = http_request(conn.port, "POST", "/api/daemon/stage", &conn.token, Some(&payload.to_string()));
            if matches!(staged, Ok((409, _))) {
                // It belongs to the installed app, and this is some other copy: show the server as it is.
                eprintln!("The running server belongs to the installed Surfers, so it stays on its build.");
            } else if let Some(swapped) = wait_for_build(data, my_build_id, Duration::from_secs(4)) {
                // If idle or forced, the daemon swaps right away; that waited briefly for the new one so the window loads it directly.
                let url = daemon_url(&swapped)?;
                return Ok((swapped, url));
            }
        }
        // Either already current or draining active work — attach immediately to the live daemon.
        let latest = probe_running(data).unwrap_or(conn);
        let url = daemon_url(&latest)?;
        return Ok((latest, url));
    }

    // No daemon running: spawn a new detached daemon and wait until it answers.
    spawn_detached(data, staged_node, staged_server, my_build_id, version, path_env, log_path)?;
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if let Some(conn) = probe_running(data) {
            let url = daemon_url(&conn)?;
            return Ok((conn, url));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err(format!(
        "The local server did not start in time.\n\nFull log: {log_path}"
    ))
}

fn wait_for_build(data: &Path, wanted_build_id: &str, timeout: Duration) -> Option<DaemonConn> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Some(conn) = probe_running(data) {
            if conn.build_id.as_deref() == Some(wanted_build_id) {
                return Some(conn);
            }
            // If it's draining active work, don't block window startup waiting on long turns.
            if let Ok((200, body)) = http_request(conn.port, "GET", "/api/daemon/status", &conn.token, None) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
                    if v["pendingUpdate"].is_object() && v["swapping"].as_bool() != Some(true) {
                        return None;
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    None
}

fn spawn_detached(
    data: &Path,
    node_path: &Path,
    server_path: &Path,
    build_id: &str,
    version: &str,
    path_env: &str,
    log_path: &str,
) -> Result<(), String> {
    let (stdout_cfg, stderr_cfg) = if !log_path.is_empty() {
        if let Some(parent) = Path::new(log_path).parent() {
            let _ = fs::create_dir_all(parent);
        }
        match OpenOptions::new().create(true).append(true).open(log_path) {
            Ok(f) => match f.try_clone() {
                Ok(f2) => (Stdio::from(f), Stdio::from(f2)),
                Err(_) => (Stdio::from(f), Stdio::null()),
            },
            Err(_) => (Stdio::null(), Stdio::null()),
        }
    } else {
        (Stdio::null(), Stdio::null())
    };

    let mut cmd = Command::new(node_path);
    cmd.arg(server_path)
        .current_dir(data)
        .env("PATH", path_env)
        .env_remove("SURFERS_PARENT_PIPE")
        .env_remove("AO_PARENT_PIPE")
        .env("SURFERS_DAEMON", "1")
        .env("SURFERS_BUILD_ID", build_id)
        .env("SURFERS_APP_VERSION", version)
        .env_remove("SURFERS_CHANNEL")
        .stdin(Stdio::null())
        .stdout(stdout_cfg)
        .stderr(stderr_cfg)
        .process_group(0);

    if crate::DEV {
        cmd.env("SURFERS_CHANNEL", "dev");
    }
    if let Some(dir) = Path::new(log_path).parent().filter(|d| !d.as_os_str().is_empty()) {
        cmd.env("SURFERS_LOG_DIR", dir);
    }

    cmd.spawn()
        .map_err(|e| format!("Could not start Surfers daemon ({}): {e}", node_path.display()))?;
    Ok(())
}

fn daemon_url(conn: &DaemonConn) -> Result<Url, String> {
    let link = format!("http://127.0.0.1:{}/?t={}", conn.port, conn.token);
    Url::parse(&link).map_err(|e| format!("Invalid daemon URL ({link}): {e}"))
}

/// Sends a shell command (`Action:`, `Update:`, `Picked:`) to the persistent daemon over HTTP.
pub fn send_command(conn: &DaemonConn, line: &str) {
    let trimmed = line.trim();
    let (kind, rest) = if let Some(r) = trimmed.strip_prefix("Action: ") {
        ("action", r)
    } else if let Some(r) = trimmed.strip_prefix("Update: ") {
        ("update", r)
    } else if let Some(r) = trimmed.strip_prefix("Picked: ") {
        ("picked", r)
    } else if let Some(r) = trimmed.strip_prefix("Notifications: ") {
        ("notifications", r)
    } else {
        return;
    };
    let data: serde_json::Value = serde_json::from_str(rest).unwrap_or_else(|_| serde_json::Value::String(rest.to_string()));
    let body = serde_json::json!({ "kind": kind, "data": data }).to_string();
    let _ = http_request(conn.port, "POST", "/api/shell/command", &conn.token, Some(&body));
}

/// Keeps a background SSE connection to `/api/shell/events` for Dock badges, native notifications, and updates.
/// Automatically reconnects across daemon swaps and reloads the webview when a new build takes over. When the
/// daemon dies without a planned shutdown (force quit from macOS's Force Quit window, a crash, a swap whose new
/// daemon never answered), it starts a new one from `launch` and reloads the window onto it.
pub fn start_shell_bridge(app: AppHandle, window: WebviewWindow, initial: DaemonConn, launch: Launch) {
    let data = data_dir();
    std::thread::spawn(move || {
        let mut conn = initial;
        let mut stopped_on_purpose = false;
        loop {
            let end = read_sse_loop(&app, &window, &conn);
            if end.shutdown {
                stopped_on_purpose = true;
            }
            let saw_swap = end.swap;
            // Daemon closed the stream (swap in progress, or manual restart): wait for it to come back.
            let deadline = Instant::now() + respawn_after(saw_swap);
            let mut next: Option<DaemonConn> = None;
            while Instant::now() < deadline {
                if let Some(c) = probe_running(&data) {
                    if !saw_swap || c.build_id != conn.build_id {
                        next = Some(c);
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            if next.is_none() {
                next = probe_running(&data);
            }
            if next.is_none() && !stopped_on_purpose {
                // Still nothing: it isn't coming back by itself. Start it again, as opening the app would.
                eprintln!("The background server stopped unexpectedly; starting it again.");
                match attach_or_spawn(&data, &launch, false) {
                    Ok((c, _)) => next = Some(c),
                    Err(e) => eprintln!("Could not start the background server again: {e}"),
                }
            }
            if next.is_some() {
                stopped_on_purpose = false;
            }
            match next {
                Some(c) => {
                    let changed = saw_swap || c.build_id != conn.build_id || c.port != conn.port || c.token != conn.token;
                    conn = c;
                    *app.state::<DaemonState>().0.lock().unwrap() = Some(conn.clone());
                    if changed {
                        if let Ok(url) = daemon_url(&conn) {
                            let _ = window.navigate(url);
                        }
                    } else {
                        // Same daemon, stream refused or cut: don't spin on it.
                        std::thread::sleep(Duration::from_millis(500));
                    }
                }
                None => {
                    // Daemon stayed down (stopped on purpose by `make app-stop`, or it would not start): retry gently.
                    std::thread::sleep(Duration::from_secs(2));
                }
            }
        }
    });
}

fn read_sse_loop(app: &AppHandle, window: &WebviewWindow, conn: &DaemonConn) -> StreamEnd {
    let mut end = StreamEnd::default();
    let addr: SocketAddr = ([127, 0, 0, 1], conn.port).into();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_secs(3)) else {
        return end;
    };
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let Ok(mut url) = Url::parse(&format!("http://127.0.0.1:{}/api/shell/events", conn.port)) else {
        return end;
    };
    url.query_pairs_mut().append_pair("t", &conn.token);
    if let Some(bundle) = this_app() {
        url.query_pairs_mut().append_pair("from", &bundle);
    }
    let req = format!(
        "GET {}?{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAccept: text/event-stream\r\nConnection: keep-alive\r\n\r\n",
        url.path(),
        url.query().unwrap_or_default(),
        conn.port
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return end;
    }
    let mut reader = BufReader::new(stream);
    // Skip HTTP response headers.
    let mut header_line = String::new();
    let mut ok = false;
    loop {
        header_line.clear();
        match reader.read_line(&mut header_line) {
            Ok(0) | Err(_) => return end,
            Ok(_) => {
                if !ok && header_line.starts_with("HTTP/1.") {
                    ok = header_line.contains(" 200 ");
                    if !ok {
                        return end;
                    }
                }
                if header_line == "\r\n" || header_line == "\n" {
                    break;
                }
            }
        }
    }
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
                let Some(payload) = trimmed.strip_prefix("data: ") else {
                    continue;
                };
                if let Some(n) = payload.strip_prefix("Badge: ").and_then(|s| s.trim().parse::<i64>().ok()) {
                    let _ = window.set_badge_count(if n > 0 { Some(n) } else { None });
                } else if let Some(json) = payload.strip_prefix("Notify: ") {
                    crate::notify::show(json);
                } else if let Some(json) = payload.strip_prefix("Unnotify: ") {
                    crate::notify::hide(json);
                } else if let Some(json) = payload.strip_prefix("Update: ") {
                    crate::update::command(app, json);
                } else if let Some(json) = payload.strip_prefix("Drag: ") {
                    crate::drag_out::start(app, json);
                } else if payload.starts_with("Swap: ") {
                    end.swap = true;
                } else if payload.starts_with("Shutdown: ") {
                    end.shutdown = true;
                }
            }
        }
    }
    end
}

fn http_request(port: u16, method: &str, path: &str, token: &str, body: Option<&str>) -> Result<(u16, String), String> {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let payload = body.unwrap_or("");
    let req = if body.is_some() {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-surfers-token: {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        )
    } else {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-surfers-token: {token}\r\nConnection: close\r\n\r\n"
        )
    };
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut raw = String::new();
    stream.read_to_string(&mut raw).map_err(|e| e.to_string())?;
    let (head, rest) = raw.split_once("\r\n\r\n").ok_or("Malformed HTTP response")?;
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or("Missing HTTP status")?;
    let is_chunked = head.to_ascii_lowercase().contains("transfer-encoding: chunked");
    let decoded = if is_chunked { decode_chunked(rest) } else { rest.to_string() };
    Ok((status, decoded))
}

fn decode_chunked(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;
    while let Some((size_line, after)) = rest.split_once("\r\n") {
        let Ok(len) = usize::from_str_radix(size_line.trim(), 16) else { break };
        if len == 0 || after.len() < len {
            break;
        }
        out.push_str(&after[..len]);
        rest = after[len..].strip_prefix("\r\n").unwrap_or("");
    }
    out
}

/// Helper to create the log file path for daemon stdout/stderr.
pub fn log_file_path(app: &AppHandle) -> String {
    let Ok(dir) = app.path().app_log_dir() else { return String::new() };
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("sidecar.log");
    let _ = File::options().create(true).append(true).open(&path);
    path.display().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_vanished_daemon_is_started_again_within_seconds() {
        // Force quit or crash: no swap was announced, so the window must not sit on a dead server for long.
        assert!(respawn_after(false) <= Duration::from_secs(5));
        // A swap gets time for the new build to come up first.
        assert!(respawn_after(true) > respawn_after(false));
    }

    #[test]
    fn a_leftover_runtime_file_is_not_a_running_daemon() {
        let mine = std::process::id();
        assert!(still_running(&serde_json::json!({ "pid": mine })));
        assert!(still_running(&serde_json::json!({ "port": 4317 })));
        // launchd runs as root, and a finished process is nobody's.
        assert!(!still_running(&serde_json::json!({ "pid": 1 })));
        assert!(!still_running(&serde_json::json!({ "pid": 9_999_999_999_i64 })));
        let mut child = Command::new("/usr/bin/true").spawn().unwrap();
        let gone = child.id();
        child.wait().unwrap();
        assert!(!still_running(&serde_json::json!({ "pid": gone })));

        // Something else answers on the old port: it isn't asked.
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        taken.set_nonblocking(true).unwrap();
        let dir = std::env::temp_dir().join(format!("surfers-runtime-{mine}"));
        fs::create_dir_all(&dir).unwrap();
        let rt = serde_json::json!({ "port": taken.local_addr().unwrap().port(), "token": "t", "pid": gone });
        fs::write(dir.join("runtime.json"), rt.to_string()).unwrap();
        assert!(probe_running(&dir).is_none());
        assert!(taken.accept().is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_new_build_is_staged_whole_and_apart_from_the_app_it_came_from() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = std::env::temp_dir().join(format!("surfers-stage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let app = root.join("Surfers.app").join("Contents");
        let sidecar = app.join("Resources").join("sidecar");
        let macos = app.join("Frameworks").join("Surfers Helper.app").join("Contents").join("MacOS");
        fs::create_dir_all(sidecar.join("server")).unwrap();
        fs::create_dir_all(&macos).unwrap();
        let main = sidecar.join("server").join("main.js");
        fs::write(&main, "one").unwrap();
        symlink("server", sidecar.join("latest")).unwrap();
        let node = macos.join("node");
        fs::write(&node, "node").unwrap();
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();

        let data = root.join("data");
        let (staged_node, staged_main) = stage_build(&data, &node, &sidecar, "b1").unwrap();
        assert_eq!(staged_node, data.join("daemon/builds/b1/Surfers Helper.app/Contents/MacOS/node"));
        assert_eq!(fs::read_to_string(&staged_main).unwrap(), "one");
        assert_eq!(fs::metadata(&staged_node).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(fs::read_link(data.join("daemon/builds/b1/sidecar/latest")).unwrap(), PathBuf::from("server"));
        // An update of the app in place doesn't reach the build a daemon runs from, and the next one is staged beside it.
        fs::write(&main, "two").unwrap();
        assert_eq!(fs::read_to_string(&staged_main).unwrap(), "one");
        let (_, next) = stage_build(&data, &node, &sidecar, "b2").unwrap();
        assert_eq!(fs::read_to_string(&next).unwrap(), "two");
        assert_eq!(fs::read_dir(data.join("daemon/builds")).unwrap().count(), 2);

        // Where a clone can't be made (here: something is in the way), the files are copied, with nothing left over.
        let there = root.join("there");
        fs::create_dir_all(&there).unwrap();
        fs::write(there.join("old.js"), "old").unwrap();
        assert!(!clone_tree(&sidecar, &there));
        copy_tree(&sidecar, &there).unwrap();
        assert!(!there.join("old.js").exists());
        assert_eq!(fs::read_to_string(there.join("server/main.js")).unwrap(), "two");
        fs::remove_dir_all(&root).unwrap();
    }
}
