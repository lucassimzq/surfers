//! Pictures of the window, for design checks (built only with the `shots` feature: make build-shots). With
//! SURFERS_BUILD_SHOTS=<folder> the app waits for the daemon, then for each step in SURFERS_BUILD_SHOT_STEPS
//! (default "main,palette,checks,newjob") sets the window up and saves <folder>/<n>-<step>.png. The window renders
//! its own frame, so no screen-recording permission is needed.

use crate::cockpit::{Cockpit, Tab};
use gpui::{AppContext, AsyncApp, WindowHandle};
use std::time::Duration;

pub async fn run(window: WindowHandle<Cockpit>, cx: &mut AsyncApp) {
    let Ok(dir) = std::env::var("SURFERS_BUILD_SHOTS") else { return };
    let _ = std::fs::create_dir_all(&dir);
    let steps = std::env::var("SURFERS_BUILD_SHOT_STEPS").unwrap_or_else(|_| "main,palette,checks,newjob".into());
    // Up to 20 s for the first copy of the state.
    for _ in 0..100 {
        cx.background_executor().timer(Duration::from_millis(200)).await;
        let ready = window.update(cx, |v, _, _| !v.snap.projects.is_empty()).unwrap_or(false);
        if ready {
            break;
        }
    }
    cx.background_executor().timer(Duration::from_millis(1500)).await;
    for (i, step) in steps.split(',').map(str::trim).filter(|s| !s.is_empty()).enumerate() {
        let _ = window.update(cx, |v, window, cx| {
            v.palette = None;
            v.new_job = false;
            v.tab = Tab::Changes;
            match step {
                "palette" => v.open_palette(window, cx),
                "checks" => v.tab = Tab::Checks,
                "newjob" => v.on_new_job(&crate::cockpit::NewJob, window, cx),
                "nowrap" => v.wrap = false,
                "run" => {
                    let ids: Vec<String> = v.task().map(|t| v.snap.task_messages(&t.id).filter(|m| m.role == "run").map(|m| m.id.clone()).collect()).unwrap_or_default();
                    v.open_runs.extend(ids);
                }
                _ => {}
            }
            cx.notify();
        });
        cx.background_executor().timer(Duration::from_millis(900)).await;
        let path = format!("{dir}/{}-{step}.png", i + 1);
        // Draw a fresh frame first: macOS sends no frames to a window it can't see, and the picture is of the last one.
        let saved = cx.update_window(window.into(), |_, window, cx| {
            window.draw(cx).clear(cx);
            window.render_to_image().map(|img| img.save(&path))
        });
        match saved {
            Ok(Ok(Ok(()))) => eprintln!("shot: {path}"),
            other => eprintln!("shot failed for {step}: {other:?}"),
        }
    }
    if std::env::var("SURFERS_BUILD_SHOTS_QUIT").as_deref() == Ok("1") {
        let _ = cx.update(|cx| cx.quit());
    }
}
