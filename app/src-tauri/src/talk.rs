//! Talk instead of type: the part of the app that listens is a small program of its own (talk/main.swift, in
//! Contents/Helpers), and this passes lines between it and the page (src/ui/talk.ts). Nothing goes through the server:
//! what you say stays between this window and that program.
//!
//! It runs as a child of the app, so macOS asks once, for Surfers, and the switch in System Settings says Surfers. It ends
//! by itself when the app does, or a minute after there is nothing to do. Only the window's own page can ask: a page an
//! agent made sits in a frame, which the shell's bridge doesn't reach, and capabilities/talk.json lets in nothing else.
use objc2_foundation::{NSOperatingSystemVersion, NSProcessInfo};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct Talk(Mutex<Option<(Child, ChildStdin)>>);

/// Apple's speech engine came with macOS 26. Before that there is nothing to start, and the page shows no microphone.
fn program() -> Option<PathBuf> {
    let new = NSOperatingSystemVersion { majorVersion: 26, minorVersion: 0, patchVersion: 0 };
    if !NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(new) {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    Some(exe.parent()?.parent()?.join("Helpers").join("surfers-talk")).filter(|p| p.exists())
}

fn start(app: &AppHandle) -> Result<(Child, ChildStdin), String> {
    let program = program().ok_or("none")?;
    // What it may download goes with this app's own files, so Surfers Dev and Surfers never share or delete each other's.
    let folder = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("speech");
    let mut child = Command::new(program)
        .arg(folder)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else { return Err("no pipes".into()) };
    let handle = app.clone();
    let id = child.id();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            // Read and written again, so only JSON ever reaches the page.
            if let Ok(m) = serde_json::from_str::<serde_json::Value>(&line) {
                tell(&handle, &m);
            }
        }
        // Gone: after a minute of nothing, or because it failed. The page puts its buttons back either way.
        if let Some(talk) = handle.try_state::<Talk>() {
            let mut now = talk.0.lock().unwrap();
            if now.as_ref().is_some_and(|(c, _)| c.id() == id) {
                if let Some((mut c, _)) = now.take() {
                    let _ = c.wait();
                }
            }
        }
        tell(&handle, &serde_json::json!({ "is": "gone" }));
    });
    Ok((child, stdin))
}

fn tell(app: &AppHandle, m: &serde_json::Value) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(format!("window.surfersTalk&&window.surfersTalk({m})"));
    }
}

/// One line from the page. Starts the program when it isn't running. "none": this Mac can't.
#[tauri::command]
pub fn talk(app: AppHandle, m: serde_json::Map<String, serde_json::Value>) -> Result<(), String> {
    let line = format!("{}\n", serde_json::Value::Object(m));
    let state = app.state::<Talk>();
    let mut now = state.0.lock().unwrap();
    // It may have ended a moment ago: then a new one gets the line.
    for _ in 0..2 {
        if now.is_none() {
            *now = Some(start(&app)?);
        }
        if let Some((_, stdin)) = now.as_mut() {
            if stdin.write_all(line.as_bytes()).and_then(|()| stdin.flush()).is_ok() {
                return Ok(());
            }
        }
        if let Some((mut child, _)) = now.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    Err("failed".into())
}

/// The page is being loaded again, so nothing shows that it listens: it stops.
pub fn leave(app: &AppHandle) {
    if let Some((_, stdin)) = app.state::<Talk>().0.lock().unwrap().as_mut() {
        let _ = stdin.write_all(b"{\"do\":\"leave\"}\n").and_then(|()| stdin.flush());
    }
}
