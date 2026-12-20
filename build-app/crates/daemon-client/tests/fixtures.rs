//! The daemon's frozen wire contract (app/test/fixtures/daemon/, written from typed TypeScript by
//! app/test/daemon-contract.test.ts) read with this crate's serde types. Two checks per object: the full example
//! reads, and the same object cut down to only contract.json's required keys still reads, so Rust never needs a key
//! the daemon may leave out.

use daemon_client::sse::{Event, ShellEvent, SseParser};
use daemon_client::*;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use std::fs;
use std::path::PathBuf;

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../app/test/fixtures/daemon")
}
fn read(name: &str) -> String {
    fs::read_to_string(dir().join(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}
fn json(name: &str) -> Value {
    serde_json::from_str(&read(name)).unwrap()
}
fn contract(kind: &str) -> Vec<String> {
    let c = json("contract.json");
    c[kind].as_array().unwrap_or_else(|| panic!("contract.json has no {kind}")).iter().map(|v| v.as_str().unwrap().to_string()).collect()
}
/// The object with only the keys contract.json says are always sent.
fn required_only(v: &Value, kind: &str) -> Value {
    let keep = contract(kind);
    let m: Map<String, Value> = v.as_object().unwrap().iter().filter(|(k, _)| keep.contains(k)).map(|(k, v)| (k.clone(), v.clone())).collect();
    Value::Object(m)
}
fn both<T: DeserializeOwned>(v: &Value, kind: &str) -> T {
    let full: T = serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{kind} (full): {e}"));
    let _: T = serde_json::from_value(required_only(v, kind)).unwrap_or_else(|e| panic!("{kind} (required keys only): {e}"));
    full
}

#[test]
fn runtime_json() {
    let rt: Runtime = both(&json("runtime.json"), "runtime");
    assert_eq!(rt.port, 4317);
    assert_eq!(rt.build_id.as_deref(), Some("b_fixture"));
}

#[test]
fn every_object_in_the_state_reads_with_only_its_required_keys() {
    let full = json("state-window-full.json");
    let state = &full["state"];
    for p in state["projects"].as_array().unwrap() {
        let _: Project = both(p, "project");
        for f in p["folders"].as_array().unwrap() {
            let _: Folder = both(f, "folder");
        }
    }
    for (key, kind) in [("tasks", "task"), ("messages", "message"), ("prs", "pr"), ("jobs", "job"), ("groups", "group")] {
        for item in state[key].as_array().unwrap() {
            match kind {
                "task" => drop(both::<Task>(item, kind)),
                "message" => drop(both::<Message>(item, kind)),
                "pr" => drop(both::<PullRequest>(item, kind)),
                "job" => drop(both::<BackgroundJob>(item, kind)),
                _ => drop(both::<Group>(item, kind)),
            }
        }
    }
}

#[test]
fn applies_full_then_delta_then_unchanged() {
    let full: StateDelta = both(&json("state-window-full.json"), "stateDelta");
    let s = Snapshot::apply(None, full).unwrap();
    assert_eq!(s.projects.len(), 2);
    assert_eq!(s.projects[0].space, Some(Space::Build));
    let t = s.task("t_gpui").unwrap();
    assert_eq!(t.status, TaskStatus::Working);
    assert_eq!(t.checklist.len(), 2);
    assert_eq!(t.question.as_ref().unwrap().kind, "permission");
    assert_eq!(s.task_messages("t_gpui").count(), 4);
    assert_eq!(s.usage()["claude"].fullest(0.0), 42.0);
    assert_eq!(s.daemon_build_id(), Some("b_fixture"));

    let delta: StateDelta = both(&json("state-window-delta.json"), "stateDelta");
    let s = Snapshot::apply(Some(s), delta).unwrap();
    assert_eq!(s.task("t_gpui").unwrap().status, TaskStatus::Needs);
    let ids: Vec<&str> = s.messages.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, vec!["m_user", "m_reply", "m_art", "m_done", "m_run"], "the live run moves to the end");
    assert!(s.jobs.is_empty());

    let same: StateDelta = serde_json::from_value(json("state-window-unchanged.json")).unwrap();
    let s2 = Snapshot::apply(Some(s.clone()), same).unwrap();
    assert_eq!(s2.messages.len(), s.messages.len());
}

#[test]
fn a_delta_that_does_not_fit_asks_for_a_full_copy() {
    let full: StateDelta = serde_json::from_value(json("state-window-full.json")).unwrap();
    let s = Snapshot::apply(None, full).unwrap();
    let mut bad = json("state-window-delta.json");
    bad["sizes"]["messages"] = Value::from(99);
    let d: StateDelta = serde_json::from_value(bad).unwrap();
    assert!(Snapshot::apply(Some(s.clone()), d).is_err());
    let mut bad = json("state-window-delta.json");
    bad["collections"]["messages"]["moveToEnd"] = serde_json::json!(["m_nope"]);
    let d: StateDelta = serde_json::from_value(bad).unwrap();
    assert!(Snapshot::apply(Some(s), d).is_err());
    let d: StateDelta = serde_json::from_value(json("state-window-delta.json")).unwrap();
    assert!(Snapshot::apply(None, d).is_err());
}

#[test]
fn events_stream() {
    let mut p = SseParser::default();
    let raw = read("events.sse");
    // Fed in awkward pieces, as a socket would.
    let mut events = Vec::new();
    for chunk in raw.as_bytes().chunks(7) {
        events.extend(p.feed(std::str::from_utf8(chunk).unwrap()));
    }
    let parsed: Vec<Event> = events.iter().map(|e| Event::parse(e)).collect();
    assert_eq!(parsed[0], Event::Changed);
    let lives: Vec<&LiveText> = parsed.iter().filter_map(|e| if let Event::Live(l) = e { Some(l) } else { None }).collect();
    assert_eq!(lives.len(), 3);
    for l in &lives {
        let v = serde_json::to_value(l).unwrap();
        let _: LiveText = both(&v, "live");
    }
    assert_eq!(lives[1].replaced_by.as_deref(), Some("m_done"));
    assert!(parsed.contains(&Event::Data("p_build".into())));
    assert!(parsed.contains(&Event::Agents));
}

#[test]
fn shell_stream_routes_notes_with_space_and_link() {
    let mut p = SseParser::default();
    let parsed: Vec<ShellEvent> = p.feed(&read("shell-events.sse")).iter().map(|e| ShellEvent::parse(e)).collect();
    assert_eq!(parsed[0], ShellEvent::Badge(1));
    match &parsed[1] {
        ShellEvent::Notify(n) => {
            assert_eq!(n.space, Some(Space::Build));
            assert_eq!(daemon_client::space::parse_link(n.open.as_deref().unwrap()), Some(daemon_client::space::BuildLink::Task("t_gpui".into())));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(parsed[2], ShellEvent::Unnotify(vec!["needs:t_gpui:q_1".into()]));
}

#[test]
fn changes_diff_and_checks() {
    let v = json("task-changes.json");
    let c: TaskChanges = both(&v, "taskChanges");
    for r in v["repos"].as_array().unwrap() {
        let _: RepoChanges = both(r, "repoChanges");
        for f in r["files"].as_array().unwrap() {
            let _: ChangeFile = both(f, "changeFile");
        }
    }
    assert_eq!(c.repos[0].files.len(), 3);
    let d: DiffText = both(&json("diff-text.json"), "diffText");
    let rows = daemon_client::diff::parse(&d.diff);
    assert_eq!(rows.iter().filter(|r| r.kind == daemon_client::diff::RowKind::Added).count(), 2);
    let v = json("pr-checks.json");
    let checks: PrChecks = serde_json::from_value(v.clone()).unwrap();
    for c in v["checks"].as_array().unwrap() {
        let _: PrCheck = both(c, "prCheck");
    }
    assert_eq!(checks.checks[1].state, "running");
}
