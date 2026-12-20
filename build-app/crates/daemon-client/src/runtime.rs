//! Finding the shared daemon, or starting it. The same steps as Surfers' own shell (app/src-tauri/src/daemon.rs): read
//! `<dataDir>/runtime.json`, check `GET /api/daemon/status` answers, else stage this app's bundled sidecar under
//! `<dataDir>/daemon/builds/<buildId>/` and start it detached, so it outlives this window and Surfers can attach too.
//! Surfers Build only asks a running daemon to swap when its own build is a newer version, so the two apps never
//! trade the daemon back and forth.

use crate::http::Http;
use crate::types::{DaemonStatus, Runtime};
use anyhow::{Context, Result, anyhow, bail};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The data folder, as app/src/server/data-move.ts picks it (SURFERS_DATA_DIR wins).
pub fn data_dir() -> PathBuf {
    for var in ["SURFERS_DATA_DIR", "AO_DATA_DIR"] {
        if let Ok(d) = std::env::var(var) {
            if !d.trim().is_empty() {
                return PathBuf::from(d);
            }
        }
    }
    if cfg!(windows) {
        let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".into());
        return PathBuf::from(base).join("Surfers");
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let base = PathBuf::from(home).join("Library").join("Application Support");
    let old = base.join("Agent Orchestrator");
    if let Ok(meta) = fs::symlink_metadata(&old) {
        if meta.is_dir() && !meta.file_type().is_symlink() {
            return old;
        }
    }
    base.join("Surfers")
}

pub fn read_runtime(data: &Path) -> Option<Runtime> {
    let raw = fs::read_to_string(data.join("runtime.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

/// A daemon that answers, with what it says about itself.
#[derive(Debug, Clone)]
pub struct Attached {
    pub runtime: Runtime,
    pub status: DaemonStatus,
    /// True when this launch started it.
    pub started: bool,
}

pub fn probe(data: &Path) -> Option<(Runtime, DaemonStatus)> {
    let rt = read_runtime(data)?;
    let http = Http::new(rt.port, &rt.token);
    let status = http.get_json::<DaemonStatus>("/api/daemon/status").ok()?;
    Some((rt, status))
}

/// Where this app's own copy of the daemon is: Node and `sidecar/server/main.js`.
#[derive(Debug, Clone)]
pub struct Launch {
    pub node: PathBuf,
    pub sidecar: PathBuf,
    pub build_id: String,
    pub version: String,
    /// A bundled copy is staged under the data folder before it runs; a dev checkout runs in place.
    pub bundled: bool,
}

impl Launch {
    /// SURFERS_NODE + SURFERS_SIDECAR first, then the app bundle (Contents/Resources/sidecar and the Node helper),
    /// then a dev checkout (../app/dist next to build-app/, with node from PATH).
    pub fn find(version: &str) -> Option<Launch> {
        if let (Ok(node), Ok(sidecar)) = (std::env::var("SURFERS_NODE"), std::env::var("SURFERS_SIDECAR")) {
            let sidecar = PathBuf::from(sidecar);
            return Some(Launch { build_id: read_build_id(&sidecar), node: node.into(), sidecar, version: version.into(), bundled: false });
        }
        let exe = std::env::current_exe().ok()?;
        let contents = exe.parent()?.parent()?;
        let bundled = contents.join("Resources").join("sidecar");
        if bundled.join("server").join("main.js").exists() {
            let helper = contents.join("Frameworks").join("Surfers Helper.app").join("Contents").join("MacOS").join("node");
            let node = if helper.exists() { helper } else { contents.join("MacOS").join("node") };
            if node.exists() {
                return Some(Launch { build_id: read_build_id(&bundled), node, sidecar: bundled, version: version.into(), bundled: true });
            }
        }
        let dev = dev_sidecar()?;
        Some(Launch { build_id: read_build_id(&dev), node: "node".into(), sidecar: dev, version: version.into(), bundled: false })
    }
}

/// app/dist from a checkout: walks up from this binary (build-app/target/<profile>/) and from the current folder.
fn dev_sidecar() -> Option<PathBuf> {
    let mut starts = vec![];
    if let Ok(exe) = std::env::current_exe() {
        starts.push(exe);
    }
    if let Ok(cwd) = std::env::current_dir() {
        starts.push(cwd);
    }
    for start in starts {
        for dir in start.ancestors() {
            let dist = dir.join("app").join("dist");
            if dist.join("server").join("main.js").exists() {
                return Some(dist);
            }
        }
    }
    None
}

/// `buildId` from `<sidecar>/build.json`, else main.js's change time (as Surfers does).
pub fn read_build_id(sidecar: &Path) -> String {
    if let Ok(raw) = fs::read_to_string(sidecar.join("build.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(id) = v["buildId"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                return id.to_string();
            }
        }
    }
    let mtime = fs::metadata(sidecar.join("server").join("main.js")).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
    format!("mtime-{mtime}")
}

/// "0.2.10" > "0.2.9". Anything that isn't a version counts as older.
pub fn newer_version(mine: &str, theirs: Option<&str>) -> bool {
    let parse = |v: &str| -> Option<Vec<u64>> { v.trim().trim_start_matches('v').split(['.', '-', '+']).take(3).map(|p| p.parse().ok()).collect() };
    match (parse(mine), theirs.and_then(parse)) {
        (Some(a), Some(b)) => a > b,
        (Some(_), None) => theirs.is_none(),
        _ => false,
    }
}

/// Attach to the running daemon, or start this app's own copy and wait for it (15 s).
pub fn attach_or_spawn(data: &Path, launch: Option<&Launch>, log: &Path) -> Result<Attached> {
    let _ = fs::create_dir_all(data);
    if let Some((runtime, status)) = probe(data) {
        if let Some(l) = launch.filter(|l| l.bundled && newer_version(&l.version, status.version.as_deref())) {
            if status.build_id.as_deref() != Some(&l.build_id) {
                if let Ok((node, server)) = stage(data, l) {
                    let body = serde_json::json!({ "buildId": l.build_id, "nodePath": node, "serverPath": server, "version": l.version });
                    let _ = Http::new(runtime.port, &runtime.token).post_json::<serde_json::Value>("/api/daemon/stage", &body);
                }
            }
        }
        return Ok(Attached { runtime, status, started: false });
    }
    let l = launch.ok_or_else(|| anyhow!("No Surfers daemon is running, and this build has no copy of it to start. Open Surfers, or run make build-app-dev."))?;
    let (node, server) = if l.bundled { stage(data, l)? } else { (l.node.clone(), l.sidecar.join("server").join("main.js")) };
    spawn_detached(data, &node, &server, l, log)?;
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if let Some((runtime, status)) = probe(data) {
            return Ok(Attached { runtime, status, started: true });
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    bail!("The Surfers daemon did not start in time. Log: {}", log.display())
}

/// Copies the sidecar and Node into `<dataDir>/daemon/builds/<buildId>/`, the same layout Surfers stages, so either
/// app can be rebuilt or updated while the daemon keeps running.
pub fn stage(data: &Path, l: &Launch) -> Result<(PathBuf, PathBuf)> {
    let root = data.join("daemon").join("builds");
    fs::create_dir_all(&root).context("Could not create the daemon builds folder")?;
    let target = root.join(&l.build_id);
    let helper = l.node.parent().and_then(Path::parent).and_then(Path::parent).filter(|p| p.extension().is_some_and(|e| e == "app"));
    let server = target.join("sidecar").join("server").join("main.js");
    let node = match helper {
        // Staged under Surfers' helper name, so both apps find the same build.
        Some(_) => target.join("Surfers Helper.app").join("Contents").join("MacOS").join("node"),
        None => target.join(if cfg!(windows) { "node.exe" } else { "node" }),
    };
    if server.exists() && node.exists() {
        return Ok((node, server));
    }
    let tmp = root.join(format!("{}.tmp.{}", l.build_id, std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp)?;
    copy_dir(&l.sidecar, &tmp.join("sidecar"))?;
    match helper {
        Some(h) => copy_dir(h, &tmp.join("Surfers Helper.app"))?,
        None => {
            fs::copy(&l.node, tmp.join(node.file_name().unwrap())).context("Could not stage Node")?;
        }
    }
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::remove_dir_all(&tmp);
        if !(server.exists() && node.exists()) {
            bail!("Could not finish staging the daemon build");
        }
    }
    Ok((node, server))
}

fn copy_dir(src: &Path, dst: &Path) -> Result<()> {
    if cfg!(target_os = "macos") {
        let ok = Command::new("/usr/bin/ditto").arg(src).arg(dst).status().map(|s| s.success()).unwrap_or(false);
        if ok {
            return Ok(());
        }
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

fn spawn_detached(data: &Path, node: &Path, server: &Path, l: &Launch, log: &Path) -> Result<()> {
    if let Some(dir) = log.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let out = OpenOptions::new().create(true).append(true).open(log).ok();
    let err = out.as_ref().and_then(|f| f.try_clone().ok());
    let mut cmd = Command::new(node);
    cmd.arg(server)
        .current_dir(data)
        .env_remove("SURFERS_PARENT_PIPE")
        .env_remove("AO_PARENT_PIPE")
        .env("SURFERS_DAEMON", "1")
        .env("SURFERS_BUILD_ID", &l.build_id)
        .env("SURFERS_APP_VERSION", &l.version)
        .stdin(Stdio::null())
        .stdout(out.map_or_else(Stdio::null, Stdio::from))
        .stderr(err.map_or_else(Stdio::null, Stdio::from));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.spawn().with_context(|| format!("Could not start the Surfers daemon ({})", node.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions() {
        assert!(newer_version("0.3.0", Some("0.2.9")));
        assert!(newer_version("0.2.10", Some("0.2.9")));
        assert!(!newer_version("0.2.0", Some("0.2.0")));
        assert!(!newer_version("0.1.0", Some("0.2.0")));
        assert!(newer_version("0.1.0", None));
        assert!(!newer_version("dev", Some("0.1.0")));
    }

    #[test]
    fn reads_runtime_json() {
        let dir = std::env::temp_dir().join(format!("sb-rt-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("runtime.json"), r#"{"port":4317,"token":"t","pid":1,"persistent":true}"#).unwrap();
        let rt = read_runtime(&dir).unwrap();
        assert_eq!((rt.port, rt.token.as_str(), rt.persistent), (4317, "t", Some(true)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_id_falls_back_to_main_js_time() {
        let dir = std::env::temp_dir().join(format!("sb-bid-{}", std::process::id()));
        fs::create_dir_all(dir.join("server")).unwrap();
        fs::write(dir.join("server/main.js"), "").unwrap();
        assert!(read_build_id(&dir).starts_with("mtime-"));
        fs::write(dir.join("build.json"), r#"{"buildId":" abc "}"#).unwrap();
        assert_eq!(read_build_id(&dir), "abc");
        let _ = fs::remove_dir_all(&dir);
    }
}
