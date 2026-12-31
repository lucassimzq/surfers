// Updates of the app itself, with Tauri's updater: it reads latest.json from the GitHub release, downloads the
// signed update, checks it against the public key in tauri.conf.json and puts it in. On a Mac the update is
// Surfers.app.tar.gz and the bundle is swapped in place. On Windows it is the installer itself, which Tauri runs
// with a small progress window; the installer then opens the new version.
//
// The sidecar decides when (its update setting: Auto, Ask, Download first) and the shell does the work. They talk in
// lines, like notifications do:
//   sidecar stdout -> shell:  Update: {"op":"check"} | {"op":"download"} | {"op":"install"}
//   shell -> sidecar stdin:   Update: {"state":"none"|"available"|"downloading"|"ready"|"installing"|"error", ...}
// "install" restarts the app into the new version now (downloading first if needed). On a Mac the new version goes in
// while the app still runs, so one that can't go in never closes anything. A download that's ready is also installed
// when the app quits, so Later and Auto both end up on the new version next launch.
// Windows only installs on "install": its installer opens the app again when it's done, which would bring back
// an app you had just quit.
//
// Every try is noted in a small file first (TRY). An app that opens and finds itself still on the old version says so
// ("opened"), whether the installer refused, was cancelled, or the computer went off halfway.
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// How a saved download's file name ends.
const ENDING: &str = if cfg!(windows) { "-setup.exe" } else { ".app.tar.gz" };

#[derive(Default)]
pub struct Updates(Mutex<Inner>);

#[derive(Default)]
struct Inner {
    /// The newer version the last check found.
    update: Option<Update>,
    /// Its download, checked and saved, waiting to be installed.
    file: Option<PathBuf>,
    /// A check or download is running.
    busy: bool,
    /// Install and restart as soon as the download is done (Update pressed before it was ready).
    install_after: bool,
    /// Installed already: don't do it again on quit.
    installed: bool,
    /// Restart now is on its way: a second press does nothing.
    installing: bool,
}

/// The version being put in, in the cache folder until the app opens again: {"version", "error"?}.
const TRY: &str = "update-try.json";

fn try_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_cache_dir().ok().map(|d| d.join(TRY))
}

fn note_try(app: &AppHandle, version: &str, error: Option<&str>) {
    if let Some(f) = try_file(app) {
        let _ = std::fs::write(f, serde_json::json!({ "version": version, "error": error }).to_string());
    }
}

/// What the last try came to, now that `current` runs: None when it went in (or nothing was tried).
fn failed_try(note: &str, current: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(note).ok()?;
    let version = v["version"].as_str()?;
    if version == current {
        return None;
    }
    let error = v["error"].as_str().unwrap_or("The installer didn’t finish.");
    Some((version.to_string(), error.to_string()))
}

/// The window is open and the server answers. Says so when the last update didn't go in. attached: the server was
/// already running (macOS), so it may still think a restart is going on, or offer a version this app already is.
pub fn opened(app: &AppHandle, attached: bool) {
    let current = app.package_info().version.to_string();
    let note = try_file(app).and_then(|f| {
        let text = std::fs::read_to_string(&f).ok();
        let _ = std::fs::remove_file(&f);
        text
    });
    if let Some((version, error)) = note.and_then(|n| failed_try(&n, &current)) {
        tell(app, serde_json::json!({ "state": "error", "opened": true, "version": version, "current": current, "error": error }));
    } else if attached {
        tell(app, serde_json::json!({ "state": "none", "opened": true, "current": current }));
    }
}

fn st(app: &AppHandle) -> std::sync::MutexGuard<'_, Inner> {
    app.state::<Updates>().inner().0.lock().unwrap()
}

/// Sends one "Update: {json}" line to the sidecar.
fn tell(app: &AppHandle, json: serde_json::Value) {
    crate::to_sidecar(app, &format!("Update: {json}\n"));
}

fn fail(app: &AppHandle, message: String) {
    st(app).busy = false;
    tell(app, serde_json::json!({ "state": "error", "error": message }));
}

/// A line from the sidecar's stdout, after "Update: ".
pub fn command(app: &AppHandle, json: &str) {
    let op = serde_json::from_str::<serde_json::Value>(json).ok().and_then(|v| v["op"].as_str().map(String::from)).unwrap_or_default();
    let app = app.clone();
    match op.as_str() {
        "check" => {
            tauri::async_runtime::spawn(async move { check(&app).await });
        }
        "download" => {
            tauri::async_runtime::spawn(async move { download(&app).await });
        }
        "install" => {
            let (ready, going) = {
                let s = st(&app);
                (s.file.is_some(), s.installing)
            };
            if going {
                return;
            }
            if ready {
                std::thread::spawn(move || install_now(&app));
            } else {
                st(&app).install_after = true;
                tauri::async_runtime::spawn(async move { download(&app).await });
            }
        }
        _ => {}
    }
}

async fn check(app: &AppHandle) -> bool {
    {
        let mut s = st(app);
        if s.busy {
            return false;
        }
        s.busy = true;
    }
    let found = match app.updater() {
        Ok(u) => u.check().await,
        Err(e) => return (fail(app, e.to_string()), false).1,
    };
    let current = app.package_info().version.to_string();
    match found {
        Ok(Some(update)) => {
            let msg = serde_json::json!({ "state": "available", "version": update.version, "current": current, "notes": update.body });
            let mut s = st(app);
            // A newer release than the one downloaded: that download is no use any more.
            if s.update.as_ref().is_some_and(|u| u.version != update.version) {
                s.file = None;
            }
            let ready = s.file.is_some();
            s.update = Some(update);
            s.busy = false;
            drop(s);
            if ready {
                // Already downloaded: say so again, so a sidecar that started since still knows.
                let v = st(app).update.as_ref().map(|u| u.version.clone());
                tell(app, serde_json::json!({ "state": "ready", "version": v, "current": current }));
            } else {
                tell(app, msg);
            }
            true
        }
        Ok(None) => {
            st(app).busy = false;
            tell(app, serde_json::json!({ "state": "none", "current": current }));
            false
        }
        Err(e) => (fail(app, format!("Couldn't check for updates: {e}")), false).1,
    }
}

async fn download(app: &AppHandle) {
    let has = st(app).update.is_some();
    if !has && !check(app).await {
        return;
    }
    let update = {
        let mut s = st(app);
        if s.file.is_some() {
            drop(s);
            return after_download(app);
        }
        if s.busy {
            return;
        }
        s.busy = true;
        match s.update.clone() {
            Some(u) => u,
            None => return,
        }
    };
    let version = update.version.clone();
    tell(app, serde_json::json!({ "state": "downloading", "version": version, "progress": 0 }));
    let (mut got, mut last) = (0usize, 0u64);
    let progress_app = app.clone();
    let v = version.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                got += chunk;
                if let Some(total) = total.filter(|t| *t > 0) {
                    let pct = (got as u64 * 100 / total).min(100);
                    if pct >= last + 2 {
                        last = pct;
                        tell(&progress_app, serde_json::json!({ "state": "downloading", "version": v, "progress": pct as f64 / 100.0 }));
                    }
                }
            },
            || {},
        )
        .await;
    let bytes = match bytes {
        Ok(b) => b,
        Err(e) => return fail(app, format!("Couldn't download Surfers {version}: {e}")),
    };
    let Ok(dir) = app.path().app_cache_dir() else { return fail(app, "No cache folder for the download".into()) };
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join(format!("Surfers-{version}{ENDING}"));
    if let Err(e) = std::fs::write(&file, &bytes) {
        return fail(app, format!("Couldn't save the download: {e}"));
    }
    {
        let mut s = st(app);
        s.file = Some(file);
        s.busy = false;
    }
    after_download(app);
}

fn after_download(app: &AppHandle) {
    let (version, now) = {
        let s = st(app);
        (s.update.as_ref().map(|u| u.version.clone()), s.install_after)
    };
    tell(app, serde_json::json!({ "state": "ready", "version": version, "current": app.package_info().version.to_string() }));
    if now {
        let app = app.clone();
        std::thread::spawn(move || install_now(&app));
    }
}

/// Swaps in the downloaded version. Returns an error message when it couldn't (the old app stays).
fn install(app: &AppHandle) -> Result<bool, String> {
    let (update, file) = {
        let s = st(app);
        if s.installed {
            return Ok(false);
        }
        match (s.update.clone(), s.file.clone()) {
            (Some(u), Some(f)) => (u, f),
            _ => return Ok(false),
        }
    };
    note_try(app, &update.version, None);
    let done = std::fs::read(&file)
        .map_err(|e| format!("The download is gone: {e}."))
        // install() checks the signature again before touching the app.
        .and_then(|bytes| update.install(&bytes).map_err(|e| format!("It couldn’t be put in: {e}.")));
    // A download that didn't go in isn't tried twice: Try again fetches it afresh.
    let _ = std::fs::remove_file(&file);
    let mut s = st(app);
    match done {
        Ok(()) => {
            s.installed = true;
            Ok(true)
        }
        Err(e) => {
            s.file = None;
            drop(s);
            note_try(app, &update.version, Some(&e));
            Err(e)
        }
    }
}

/// Restart now: puts the download in and opens the new version. On a Mac the background server and its agents keep
/// running through it (daemon.rs), and when the install fails the app simply stays open and says why.
fn install_now(app: &AppHandle) {
    let version = {
        let mut s = st(app);
        if std::mem::replace(&mut s.installing, true) {
            return;
        }
        s.install_after = false;
        s.update.as_ref().map(|u| u.version.clone())
    };
    // Windows' installer ends this app without its normal goodbye, so the window's place is kept here.
    let _ = tauri_plugin_window_state::AppHandleExt::save_window_state(app, crate::kept());
    tell(app, serde_json::json!({ "state": "installing", "version": version }));
    // Give the window a moment to show "Restarting…" before the server goes.
    std::thread::sleep(std::time::Duration::from_millis(600));
    // Windows: the installer replaces Node and the server's files, so the server (and its agents) stop first.
    // Running the installer ends this app; the installer opens the new one. If it can't start, this version opens again
    // and says so (opened).
    #[cfg(windows)]
    {
        crate::stop_sidecar(app);
        if let Err(e) = install(app) {
            eprintln!("{e}");
        }
        app.restart();
    }
    #[cfg(not(windows))]
    match install(app) {
        // From this thread Tauri restarts through the app's normal exit, which keeps the window's place.
        Ok(_) => app.restart(),
        Err(e) => {
            if let Some(f) = try_file(app) {
                let _ = std::fs::remove_file(f);
            }
            st(app).installing = false;
            fail(app, e);
        }
    }
}

/// When the app quits: a download that's ready is installed now, so the next launch is the new version.
pub fn on_exit(app: &AppHandle) {
    // Windows installs only when asked (see the top of this file).
    if cfg!(windows) {
        return;
    }
    if let Err(e) = install(app) {
        eprintln!("{e}");
    }
}

/// Downloads from earlier runs that were never installed (the app crashed, or a newer one came out).
pub fn clean_old(app: &AppHandle) {
    let Ok(dir) = app.path().app_cache_dir() else { return };
    let Ok(entries) = std::fs::read_dir(&dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with("Surfers-") && name.ends_with(ENDING) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::failed_try;

    #[test]
    fn an_app_still_on_the_old_version_knows_its_update_did_not_go_in() {
        // It went in, or nothing was tried.
        assert_eq!(failed_try(r#"{"version":"0.8.0","error":null}"#, "0.8.0"), None);
        assert_eq!(failed_try("", "0.7.0"), None);
        // It didn't, with and without a reason.
        assert_eq!(failed_try(r#"{"version":"0.8.0","error":"No room."}"#, "0.7.0"), Some(("0.8.0".into(), "No room.".into())));
        assert_eq!(failed_try(r#"{"version":"0.8.0","error":null}"#, "0.7.0").unwrap().1, "The installer didn’t finish.");
    }
}
