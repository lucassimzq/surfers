//! Server-sent events as the daemon writes them: `data: <line>` then a blank line; `: ping` comments keep the
//! connection open. Only single-line `data:` fields are used by the daemon, but multi-line data is joined with \n.

use crate::types::{LiveText, Note};

/// Splits a byte stream into events. Feed it chunks as they arrive; it keeps a partial line between calls.
#[derive(Default)]
pub struct SseParser {
    buf: String,
    data: Vec<String>,
}

impl SseParser {
    pub fn feed(&mut self, chunk: &str) -> Vec<String> {
        self.buf.push_str(chunk);
        let mut out = Vec::new();
        while let Some(nl) = self.buf.find('\n') {
            let mut line: String = self.buf.drain(..=nl).collect();
            line.pop();
            if line.ends_with('\r') {
                line.pop();
            }
            if line.is_empty() {
                if !self.data.is_empty() {
                    out.push(self.data.join("\n"));
                    self.data.clear();
                }
            } else if let Some(rest) = line.strip_prefix("data:") {
                self.data.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
            }
            // ": ping" comments and other fields (event:, id:, retry:) are not used by the daemon.
        }
        out
    }
}

/// One event on /api/events.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// The state changed: ask /api/state/window?since= again.
    Changed,
    /// Words of a reply still being written.
    Live(LiveText),
    /// A bot's live data store changed.
    Data(String),
    Agents,
    Computers,
    Accounts,
    Relay,
    Other(String),
}

impl Event {
    pub fn parse(data: &str) -> Event {
        match data {
            "changed" => Event::Changed,
            "agents" => Event::Agents,
            "computers" => Event::Computers,
            "accounts" | "remote-accounts" => Event::Accounts,
            "relay" => Event::Relay,
            _ => {
                if let Some(json) = data.strip_prefix("live ") {
                    if let Ok(ev) = serde_json::from_str(json) {
                        return Event::Live(ev);
                    }
                }
                if let Some(id) = data.strip_prefix("data:") {
                    return Event::Data(id.to_string());
                }
                Event::Other(data.to_string())
            }
        }
    }
}

/// One line on /api/shell/events (the same lines the Tauri shell reads from the sidecar's stdout).
#[derive(Debug, Clone, PartialEq)]
pub enum ShellEvent {
    Badge(u32),
    Notify(Note),
    Unnotify(Vec<String>),
    Shutdown,
    Other(String),
}

impl ShellEvent {
    pub fn parse(data: &str) -> ShellEvent {
        if let Some(n) = data.strip_prefix("Badge: ") {
            if let Ok(n) = n.trim().parse() {
                return ShellEvent::Badge(n);
            }
        }
        if let Some(json) = data.strip_prefix("Notify: ") {
            if let Ok(n) = serde_json::from_str(json) {
                return ShellEvent::Notify(n);
            }
        }
        if let Some(json) = data.strip_prefix("Unnotify: ") {
            if let Ok(ids) = serde_json::from_str(json) {
                return ShellEvent::Unnotify(ids);
            }
        }
        if data.starts_with("Shutdown:") {
            return ShellEvent::Shutdown;
        }
        ShellEvent::Other(data.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_events_across_chunks() {
        let mut p = SseParser::default();
        assert!(p.feed("data: chan").is_empty());
        assert_eq!(p.feed("ged\n\n: ping\n\ndata: agents\r\n\r\n"), vec!["changed", "agents"]);
    }

    #[test]
    fn joins_multi_line_data() {
        let mut p = SseParser::default();
        assert_eq!(p.feed("data: a\ndata: b\n\n"), vec!["a\nb"]);
    }

    #[test]
    fn reads_live_and_data_events() {
        assert_eq!(Event::parse("changed"), Event::Changed);
        assert_eq!(Event::parse("data:p_1"), Event::Data("p_1".into()));
        match Event::parse(r#"live {"key":"task:t","turn":"lt1","text":"Hi"}"#) {
            Event::Live(ev) => assert_eq!(ev.text, "Hi"),
            other => panic!("{other:?}"),
        }
        assert_eq!(Event::parse("live not-json"), Event::Other("live not-json".into()));
    }

    #[test]
    fn reads_shell_lines() {
        assert_eq!(ShellEvent::parse("Badge: 3"), ShellEvent::Badge(3));
        assert_eq!(ShellEvent::parse(r#"Unnotify: ["a"]"#), ShellEvent::Unnotify(vec!["a".into()]));
        assert_eq!(ShellEvent::parse("Shutdown: bye"), ShellEvent::Shutdown);
    }
}
