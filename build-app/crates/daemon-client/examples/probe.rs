//! cargo run -p daemon-client --example probe: attach to the daemon in SURFERS_DATA_DIR and print what it has.
use daemon_client::*;
fn main() -> anyhow::Result<()> {
    let data = runtime::data_dir();
    let a = runtime::attach_or_spawn(&data, None, &std::env::temp_dir().join("probe.log"))?;
    println!("attached: port {} build {:?} version {:?}", a.runtime.port, a.status.build_id, a.status.version);
    let d = Daemon::new(a.runtime.port, &a.runtime.token);
    let s = Snapshot::apply(None, d.state_window(None)?).map_err(|e| anyhow::anyhow!(e.to_string()))?;
    println!("{} projects, {} tasks, {} messages", s.projects.len(), s.tasks.len(), s.messages.len());
    for g in meta::rail(&s) {
        println!("{} [{}]: {:?}", g.name, g.repos.join(", "), g.jobs);
    }
    Ok(())
}
