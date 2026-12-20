//! HTML artifacts open in their own window (the surfers-build-preview helper, a wry webview in its own process), so
//! a web view never sits inside the GPUI window where it would clip menus and popovers. The page is fetched here and
//! written to a private temporary file; the helper posts your pinned notes back to the job itself.

use crate::cockpit::Cockpit;
use daemon_client::Message;
use gpui::{AppContext, Context};
use std::path::PathBuf;
use std::process::Command;

pub fn helper_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let name = if cfg!(windows) { "surfers-build-preview.exe" } else { "surfers-build-preview" };
    let p = exe.parent()?.join(name);
    p.exists().then_some(p)
}

fn preview_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("surfers-build-preview-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    dir
}

/// File names from the daemon are only used after cleaning: letters, digits, dash, dot and underscore.
pub fn safe_name(id: &str) -> String {
    id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect()
}

impl Cockpit {
    pub fn open_preview(&mut self, m: &Message, cx: &mut Context<Self>) {
        let (Some(d), Some(file)) = (self.daemon.clone(), m.attachments.first().cloned()) else { return };
        let Some(helper) = helper_path() else {
            return self.say("The preview window isn't in this build. Run make build-app-dev.", true, cx);
        };
        let title = m.text.clone();
        let project = m.project_id.clone();
        let task = m.task_id.clone().unwrap_or_default();
        let id = safe_name(&m.id);
        let (port, token) = (d.http.port, d.http.token.clone());
        cx.spawn(async move |this, cx| {
            let r = cx
                .background_spawn(async move {
                    let bytes = d.file_bytes(&project, &file)?;
                    let path = preview_dir().join(format!("{id}.html"));
                    std::fs::write(&path, bytes)?;
                    Command::new(helper)
                        .arg("--file")
                        .arg(&path)
                        .arg("--title")
                        .arg(&title)
                        .arg("--task")
                        .arg(&task)
                        .arg("--port")
                        .arg(port.to_string())
                        // The token goes by environment, never on the command line where other programs can read it.
                        .env("SURFERS_TOKEN", token)
                        .spawn()?;
                    anyhow::Ok(())
                })
                .await;
            let _ = this.update(cx, |this, cx| match r {
                Ok(()) => this.say("Opened the preview.", false, cx),
                Err(e) => this.say(&format!("Couldn't open the preview: {e}"), true, cx),
            });
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn cleans_file_names() {
        assert_eq!(super::safe_name("m_abc-1"), "m_abc-1");
        assert_eq!(super::safe_name("../../x"), "______x");
    }
}
