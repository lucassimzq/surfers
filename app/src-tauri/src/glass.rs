//! "Reduce transparency" (System Settings, Accessibility, Display) for the page. WebKit in an app answers
//! `prefers-reduced-motion` but not `prefers-reduced-transparency`, so the window tells the page itself: the class
//! `less-glass` on <html>, which styles.css uses to draw glass flat.
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use tauri::WebviewWindow;

fn reduced() -> bool {
    let Some(class) = AnyClass::get(c"NSWorkspace") else { return false };
    // SAFETY: a shared object every Mac app has, and a plain BOOL property on it (macOS 10.10 and later).
    unsafe {
        let workspace: Option<Retained<AnyObject>> = msg_send![class, sharedWorkspace];
        workspace.is_some_and(|w| msg_send![&*w, accessibilityDisplayShouldReduceTransparency])
    }
}

/// Called when a page has loaded and when you come back to the window (the setting may have changed meanwhile).
pub fn tell(window: &WebviewWindow) {
    let _ = window.eval(format!("document.documentElement.classList.toggle('less-glass', {})", reduced()));
}

#[cfg(test)]
mod tests {
    /// macOS keeps the setting where `defaults` can read it; both must say the same.
    #[test]
    fn reads_the_setting_macos_has() {
        let out = std::process::Command::new("defaults").args(["read", "com.apple.universalaccess", "reduceTransparency"]).output().unwrap();
        let on = String::from_utf8_lossy(&out.stdout).trim() == "1";
        assert_eq!(super::reduced(), on);
    }
}
