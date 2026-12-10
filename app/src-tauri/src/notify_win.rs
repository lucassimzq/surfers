// Windows notifications (toasts), with the same buttons as on a Mac: Allow, Deny and Open on a permission prompt,
// Open on other questions, Review and Merge when a task is Ready.
//
// The sidecar decides what to show (app/src/server/notify.ts) and prints "Notify: {json}". A button or a click
// comes back as "Action: {json}" on the sidecar's stdin: the note's own fields plus "action".
//
// Windows files a toast under an app by its id, which the installer puts on the Start menu shortcut. A debug build
// has no shortcut, so it borrows PowerShell's id (the toast then says "Windows PowerShell").
use std::sync::OnceLock;

use serde_json::Value;
use tauri_winrt_notification::Toast;

/// The same as "identifier" in tauri.windows.conf.json.
const APP_ID: &str = "com.heysurfers.windows";

type OnAction = Box<dyn Fn(String, bool) + Send + Sync>;
static ON_ACTION: OnceLock<OnAction> = OnceLock::new();

pub fn setup(on_action: OnAction) {
    let _ = ON_ACTION.set(on_action);
}

/// The buttons of each kind of notification: (action, label).
fn buttons(category: &str) -> &'static [(&'static str, &'static str)] {
    match category {
        "NEEDS_PERMISSION" => &[("allow", "Allow"), ("deny", "Deny"), ("open", "Open")],
        "NEEDS" => &[("open", "Open")],
        "READY" => &[("review", "Review"), ("merge", "Merge")],
        _ => &[],
    }
}

/// "Notify: {json}" from the sidecar.
pub fn show(json: &str) {
    let Ok(note) = serde_json::from_str::<Value>(json) else { return };
    let text = |k: &str| note.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let id = if cfg!(debug_assertions) { Toast::POWERSHELL_APP_ID } else { APP_ID };
    let mut toast = Toast::new(id).title(&text("title")).text1(&text("body"));
    for (action, label) in buttons(&text("category")) {
        toast = toast.add_button(label, action);
    }
    let saved = note.clone();
    let toast = toast.on_activated(move |pressed| {
        // A click on the notification itself opens it, like on a Mac.
        let action = pressed.filter(|a| !a.is_empty()).unwrap_or_else(|| "open".to_string());
        if matches!(action.as_str(), "open" | "allow" | "deny" | "review" | "merge") {
            let mut v = if saved.is_object() { saved.clone() } else { serde_json::json!({}) };
            v["action"] = Value::String(action.clone());
            if let Some(f) = ON_ACTION.get() {
                f(format!("Action: {v}\n"), matches!(action.as_str(), "open" | "review"));
            }
        }
        Ok(())
    });
    let _ = toast.show();
}

/// "Unnotify: [ids]". Windows toasts leave the screen by themselves after a few seconds; the ones kept in the
/// notification centre stay until you clear them. Taking them back is not done yet.
pub fn hide(_json: &str) {}

/// Windows has no per-app permission to report.
pub fn report_status() {}
