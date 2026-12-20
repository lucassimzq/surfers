//! The daemon as Surfers Build uses it: typed calls, and `follow`, which keeps a state copy current off the UI thread.
//! Three threads: /api/events (pokes and live words, reconnecting), the state fetcher (one request at a time, pokes
//! that arrive meanwhile fold into one more), and /api/shell/events?app=build (badge and routed notifications).

use crate::delta::Snapshot;
use crate::http::Http;
use crate::sse::{Event, ShellEvent, SseParser};
use crate::types::*;
use anyhow::Result;
use serde::Deserialize;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

/// How many of each chat's newest messages the first, small copy has (as the Mac window asks).
const FIRST_RECENT: u32 = 200;

#[derive(Clone)]
pub struct Daemon {
    pub http: Http,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentModel {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub efforts: Vec<String>,
    #[serde(default)]
    pub is_default: Option<bool>,
    #[serde(default)]
    pub older: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct AgentView {
    pub id: String,
    #[serde(default)]
    pub ready: bool,
    #[serde(default)]
    pub line: String,
    #[serde(default)]
    pub models: Vec<AgentModel>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct AgentsView {
    pub default: String,
    pub agents: Vec<AgentView>,
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

impl Daemon {
    pub fn new(port: u16, token: &str) -> Self {
        Daemon { http: Http::new(port, token) }
    }

    pub fn state_window(&self, since: Option<&str>) -> Result<StateDelta> {
        let q = match since {
            Some(c) => format!("?since={}", enc(c)),
            None => format!("?recent={FIRST_RECENT}"),
        };
        self.http.get_json(&format!("/api/state/window{q}"))
    }

    /// Your message to a job. `interject` cuts into the running turn instead of queueing behind it.
    pub fn send_task(&self, task_id: &str, text: &str, interject: bool) -> Result<serde_json::Value> {
        self.http.post_json(&format!("/api/tasks/{task_id}/messages"), &json!({ "text": text, "mode": if interject { "interrupt" } else { "queue" } }))
    }
    /// A message to a crew's own chat: the lead starts jobs from it.
    pub fn send_lead(&self, project_id: &str, text: &str) -> Result<serde_json::Value> {
        self.http.post_json(&format!("/api/projects/{project_id}/messages"), &json!({ "text": text, "mode": "queue" }))
    }
    pub fn answer(&self, task_id: &str, question_id: &str, answer: &str) -> Result<serde_json::Value> {
        self.http.post_json(&format!("/api/tasks/{task_id}/answer"), &json!({ "questionId": question_id, "answer": answer }))
    }
    pub fn stop_task(&self, task_id: &str) -> Result<serde_json::Value> {
        self.http.post_json(&format!("/api/tasks/{task_id}/stop"), &json!({}))
    }
    pub fn stop_job(&self, job_id: &str) -> Result<serde_json::Value> {
        self.http.post_json(&format!("/api/jobs/{job_id}/stop"), &json!({}))
    }
    pub fn seen_task(&self, task_id: &str) -> Result<serde_json::Value> {
        self.http.post_json(&format!("/api/tasks/{task_id}/seen"), &json!({}))
    }
    pub fn set_task_model(&self, task_id: &str, agent: &str, model: &str) -> Result<serde_json::Value> {
        self.http.patch_json(&format!("/api/tasks/{task_id}"), &json!({ "agent": agent, "model": model }))
    }
    pub fn set_space(&self, project_id: &str, space: Option<Space>) -> Result<Project> {
        self.http.patch_json(&format!("/api/projects/{project_id}"), &json!({ "space": space }))
    }
    pub fn agents(&self) -> Result<AgentsView> {
        self.http.get_json("/api/agents")
    }
    pub fn task_changes(&self, task_id: &str) -> Result<TaskChanges> {
        self.http.get_json(&format!("/api/tasks/{task_id}/changes"))
    }
    pub fn file_diff(&self, task_id: &str, folder: &str, path: &str) -> Result<DiffText> {
        self.http.get_json(&format!("/api/tasks/{task_id}/changes/file?folder={}&path={}", enc(folder), enc(path)))
    }
    pub fn pr_checks(&self, pr_id: &str) -> Result<PrChecks> {
        self.http.get_json(&format!("/api/prs/{pr_id}/checks"))
    }
    pub fn check_log(&self, pr_id: &str, job: u64) -> Result<String> {
        #[derive(Deserialize)]
        struct Log {
            text: String,
        }
        Ok(self.http.get_json::<Log>(&format!("/api/prs/{pr_id}/checks/{job}/log"))?.text)
    }
    /// A file a message carries (an artifact's page, an image).
    pub fn file_bytes(&self, project_id: &str, file: &Attachment) -> Result<Vec<u8>> {
        self.http.get_bytes(&format!("/api/projects/{project_id}/files/{}/{}", file.id, enc(&file.name)))
    }
}

/// What the follower tells the window.
#[derive(Debug, Clone)]
pub enum Update {
    /// A new copy of the state (shared, so the UI clones only a pointer).
    Snapshot(Arc<Snapshot>),
    Live(LiveText),
    /// The event stream is up (true) or down and retrying (false).
    Connected(bool),
    Shell(ShellEvent),
    /// Something other than state changed (agents, accounts, a bot's data).
    Poke(Event),
    Error(String),
}

/// Stops the follower's threads when dropped.
pub struct Follow {
    stop: Arc<AtomicBool>,
    poke: mpsc::Sender<()>,
}

impl Follow {
    /// Ask for the state again now (after you sent something and want to see it).
    pub fn refresh(&self) {
        let _ = self.poke.send(());
    }
}

impl Drop for Follow {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.poke.send(());
    }
}

/// Follows the daemon, calling `send` from background threads. `send` returns false once the window is gone.
pub fn follow(d: Daemon, send: impl Fn(Update) -> bool + Send + Sync + 'static) -> Follow {
    let stop = Arc::new(AtomicBool::new(false));
    let send = Arc::new(send);
    let (poke_tx, poke_rx) = mpsc::channel::<()>();

    // State: one request at a time; every poke that came in meanwhile is folded into the next one.
    {
        let (d, stop, send) = (d.clone(), stop.clone(), send.clone());
        thread::Builder::new()
            .name("surfers-state".into())
            .spawn(move || {
                let mut snap: Option<Snapshot> = None;
                let mut cursor: Option<String> = None;
                let mut again = true;
                loop {
                    if stop.load(Ordering::SeqCst) {
                        return;
                    }
                    if !again {
                        match poke_rx.recv_timeout(Duration::from_secs(30)) {
                            Ok(()) | Err(RecvTimeoutError::Timeout) => {}
                            Err(RecvTimeoutError::Disconnected) => return,
                        }
                        while poke_rx.try_recv().is_ok() {}
                    }
                    again = false;
                    if stop.load(Ordering::SeqCst) {
                        return;
                    }
                    let since = if snap.is_some() { cursor.clone() } else { None };
                    match d.state_window(since.as_deref()) {
                        Ok(delta) => {
                            let partial = delta.partial == Some(true);
                            let next_cursor = delta.cursor.clone();
                            match Snapshot::apply(snap.take(), delta) {
                                Ok(s) => {
                                    if !send(Update::Snapshot(Arc::new(s.clone()))) {
                                        return;
                                    }
                                    snap = Some(s);
                                    if partial {
                                        // A small first copy: keep it, but ask for everything at once.
                                        cursor = None;
                                        again = true;
                                    } else {
                                        cursor = Some(next_cursor);
                                    }
                                }
                                Err(_) => {
                                    snap = None;
                                    cursor = None;
                                    again = true;
                                }
                            }
                        }
                        Err(e) => {
                            if !send(Update::Error(e.to_string())) {
                                return;
                            }
                            thread::sleep(Duration::from_millis(1500));
                            again = true;
                        }
                    }
                    if snap.is_none() && cursor.is_none() && !again {
                        again = true;
                    }
                }
            })
            .expect("state thread");
    }

    // Events: pokes the state thread on "changed", passes live words straight on.
    {
        let (d, stop, send, poke) = (d.clone(), stop.clone(), send.clone(), poke_tx.clone());
        thread::Builder::new()
            .name("surfers-events".into())
            .spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let mut parser = SseParser::default();
                    let mut up = false;
                    let res = d.http.stream("/api/events", |chunk| {
                        if !up {
                            up = true;
                            if !send(Update::Connected(true)) {
                                return false;
                            }
                        }
                        for data in parser.feed(chunk) {
                            let ok = match Event::parse(&data) {
                                Event::Changed => poke.send(()).is_ok(),
                                Event::Live(ev) => send(Update::Live(ev)),
                                other => send(Update::Poke(other)),
                            };
                            if !ok {
                                return false;
                            }
                        }
                        !stop.load(Ordering::SeqCst)
                    });
                    if stop.load(Ordering::SeqCst) || !send(Update::Connected(false)) {
                        return;
                    }
                    let _ = res;
                    // Back again, the state may have moved on while the stream was down.
                    let _ = poke.send(());
                    thread::sleep(Duration::from_millis(1500));
                }
            })
            .expect("events thread");
    }

    // Shell: badge and the notifications the daemon routed to Surfers Build.
    {
        let (d, stop, send) = (d, stop.clone(), send);
        thread::Builder::new()
            .name("surfers-shell".into())
            .spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let mut parser = SseParser::default();
                    let _ = d.http.stream("/api/shell/events?app=build", |chunk| {
                        for data in parser.feed(chunk) {
                            if !send(Update::Shell(ShellEvent::parse(&data))) {
                                return false;
                            }
                        }
                        !stop.load(Ordering::SeqCst)
                    });
                    thread::sleep(Duration::from_secs(2));
                }
            })
            .expect("shell thread");
    }

    Follow { stop, poke: poke_tx }
}

/// Live words per chat key ("task:<id>", "lead:<id>"), as app/src/ui/api.ts takeLive keeps them.
#[derive(Default, Debug, Clone)]
pub struct LiveTexts {
    open: Vec<LiveText>,
}

impl LiveTexts {
    pub fn take(&mut self, ev: LiveText) {
        self.open.retain(|o| o.key != ev.key);
        let gone = ev.clear == Some(true) || ev.end == Some(true) && ev.replaced_by.is_none();
        if !gone {
            self.open.push(ev);
        }
    }
    /// What is still being written in a chat; None once its message is saved and shown (replacedBy is in `have`).
    pub fn for_key(&self, key: &str, have: impl Fn(&str) -> bool) -> Option<&LiveText> {
        self.open.iter().find(|o| o.key == key && !o.text.is_empty() && !o.replaced_by.as_deref().is_some_and(&have))
    }
    pub fn clear(&mut self) {
        self.open.clear();
    }
}

/// Keeps a small shared value the UI can read without waiting for the follower.
pub type Shared<T> = Arc<Mutex<T>>;

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(key: &str, text: &str) -> LiveText {
        LiveText { key: key.into(), turn: "lt1".into(), text: text.into(), replaced_by: None, clear: None, end: None }
    }

    #[test]
    fn live_text_follows_the_newest_words_and_goes_once_saved() {
        let mut l = LiveTexts::default();
        l.take(ev("task:t", "Wri"));
        l.take(ev("task:t", "Writing"));
        assert_eq!(l.for_key("task:t", |_| false).unwrap().text, "Writing");
        let mut saved = ev("task:t", "Writing it.");
        saved.replaced_by = Some("m_1".into());
        l.take(saved);
        assert!(l.for_key("task:t", |_| false).is_some());
        assert!(l.for_key("task:t", |id| id == "m_1").is_none());
        let mut clear = ev("task:t", "");
        clear.clear = Some(true);
        l.take(clear);
        assert!(l.for_key("task:t", |_| false).is_none());
    }

    #[test]
    fn encodes_query_values() {
        assert_eq!(enc("a b/c"), "a%20b%2Fc");
        assert_eq!(enc("e1:7"), "e1%3A7");
    }
}
