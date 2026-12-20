//! surfers-build-preview: one HTML artifact in its own native window (wry), started by Surfers Build so no web view
//! ever sits inside the GPUI window. Pins you drop on the page go back to the job as one message, in the words
//! Surfers uses (daemon_client::notes::artifact_message).
//!
//!   surfers-build-preview --file page.html --title "Cockpit mock" --task t_1 --port 4317   (SURFERS_TOKEN in env)

use anyhow::{Context, Result, anyhow};
use daemon_client::http::Http;
use daemon_client::notes::{ArtifactPin, artifact_message};
use serde::Deserialize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use wry::WebViewBuilder;

const PINS_JS: &str = include_str!("pins.js");

#[derive(Debug, Default, PartialEq)]
struct Args {
    file: String,
    title: String,
    task: String,
    port: u16,
}

fn parse_args(args: impl Iterator<Item = String>) -> Result<Args> {
    let mut a = Args::default();
    let mut it = args;
    while let Some(k) = it.next() {
        let mut v = || it.next().ok_or_else(|| anyhow!("{k} needs a value"));
        match k.as_str() {
            "--file" => a.file = v()?,
            "--title" => a.title = v()?,
            "--task" => a.task = v()?,
            "--port" => a.port = v()?.parse().context("--port is a number")?,
            other => return Err(anyhow!("unknown argument {other}")),
        }
    }
    if a.file.is_empty() {
        return Err(anyhow!("--file is required"));
    }
    Ok(a)
}

#[derive(Deserialize)]
struct Ipc {
    kind: String,
    #[serde(default)]
    pins: Vec<ArtifactPin>,
    #[serde(default)]
    text: String,
}

enum UserEvent {
    Sent(bool, String),
}

fn main() -> Result<()> {
    let args = parse_args(std::env::args().skip(1))?;
    let html = std::fs::read_to_string(&args.file).with_context(|| format!("Can't read {}", args.file))?;
    let token = std::env::var("SURFERS_TOKEN").unwrap_or_default();
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let window = WindowBuilder::new()
        .with_title(format!("Preview · {}", if args.title.is_empty() { "Artifact" } else { &args.title }))
        .with_inner_size(tao::dpi::LogicalSize::new(1180.0, 820.0))
        .build(&event_loop)?;

    let (title, task, port) = (args.title.clone(), args.task.clone(), args.port);
    let webview = WebViewBuilder::new()
        .with_html(html)
        .with_initialization_script(PINS_JS)
        .with_ipc_handler(move |req| {
            let Ok(msg) = serde_json::from_str::<Ipc>(req.body()) else { return };
            if msg.kind != "send" {
                return;
            }
            let text = artifact_message(&title, 1, &msg.pins, &msg.text);
            let (task, token, proxy) = (task.clone(), token.clone(), proxy.clone());
            std::thread::spawn(move || {
                let r = if text.is_empty() {
                    Err(anyhow!("Write a note first."))
                } else if task.is_empty() || port == 0 {
                    Err(anyhow!("This preview isn't linked to a job."))
                } else {
                    Http::new(port, &token).post_json::<serde_json::Value>(&format!("/api/tasks/{task}/messages"), &serde_json::json!({ "text": text, "mode": "queue" }))
                };
                let _ = proxy.send_event(match r {
                    Ok(_) => UserEvent::Sent(true, "Sent to the crew.".into()),
                    Err(e) => UserEvent::Sent(false, e.to_string()),
                });
            });
        })
        .build(&window)?;

    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UserEvent::Sent(ok, msg)) => {
                let _ = webview.evaluate_script(&format!("window.__surfersSent && window.__surfersSent({ok}, {})", serde_json::to_string(&msg).unwrap_or_default()));
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_its_arguments() {
        let a = parse_args(["--file", "/tmp/a.html", "--title", "Mock", "--task", "t_1", "--port", "4317"].map(String::from).into_iter()).unwrap();
        assert_eq!(a, Args { file: "/tmp/a.html".into(), title: "Mock".into(), task: "t_1".into(), port: 4317 });
        assert!(parse_args(["--title", "x"].map(String::from).into_iter()).is_err());
        assert!(parse_args(["--port", "nope", "--file", "a"].map(String::from).into_iter()).is_err());
    }

    #[test]
    fn the_pin_script_posts_what_the_app_reads() {
        assert!(PINS_JS.contains("kind: 'send'"));
        let m: Ipc = serde_json::from_str(r#"{"kind":"send","pins":[{"x":0.5,"y":10,"what":"","note":"hi"}],"text":""}"#).unwrap();
        assert_eq!(artifact_message("Mock", 1, &m.pins, &m.text), "Notes on \"Mock\":\n1. At 50% across, 10px down: hi");
    }
}
