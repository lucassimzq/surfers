//! What a window on a Mac does that a web page in one doesn't by itself (DESIGN.md, "Native feel").
//!
//! The page can't settle these: they are about how macOS hands presses and keys to the web view, and about the window
//! itself. The rest of the same rules (which press acts, where the keyboard goes) lives in the page (src/ui/hands.ts).
use objc2::ffi::class_replaceMethod;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{class, msg_send, sel};
use objc2_foundation::{NSPoint, NSRect, NSString};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use tauri::{AppHandle, Manager, WebviewWindow};

/// The page's top row (--top-h in styles.css): what a title bar would be, and what moves the window.
const TOP: f64 = 52.0;
const FULL_SCREEN: usize = 1 << 14;
const LEFT_MOUSE_DOWN: usize = 1;

/// Sets up the window's web view. Call it once, when the window is built.
pub fn setup(window: &WebviewWindow) {
    let _ = window.with_webview(|view| {
        // SAFETY: Tauri runs this on the main thread with its own live WKWebView.
        unsafe {
            let view = &*(view.inner() as *const AnyObject);
            let class: &AnyClass = msg_send![view, class];
            own_presses(class);
            let config: *mut AnyObject = msg_send![view, configuration];
            let prefs: *mut AnyObject = msg_send![config, preferences];
            // Tab goes from field to field, like in every Mac app, and to every button too when "Keyboard navigation" is on
            // in System Settings. ⌥Tab reaches everything either way. The window library had it stop at every button.
            let _: () = msg_send![prefs, setTabFocusesLinks: false];
        }
    });
    hide_after_full_screen(window.app_handle().clone());
}

/// Takes over two things the web view does with a press. `class` is the window library's own subclass, used only here.
unsafe fn own_presses(class: &AnyClass) {
    let class = class as *const AnyClass as *mut AnyClass;
    // SAFETY: both functions have the arguments and the return type their type strings say.
    let ignore: Imp = std::mem::transmute(ignore_pressure as extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject));
    class_replaceMethod(class, sel!(pressureChangeWithEvent:), ignore, c"v@:@".as_ptr());
    let first: Imp = std::mem::transmute(first_press as extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> Bool);
    class_replaceMethod(class, sel!(acceptsFirstMouse:), first, c"B@:@".as_ptr());
}

/// A trackpad reports how hard you press, many times during a drag. WebKit looks up what is under the pointer for each
/// report and marks it as pointed at, without ever unmarking the last one: dragging across the sidebar lit up every row
/// it crossed (with its pin and date) and left them lit. Nothing here asks how hard you press.
extern "C-unwind" fn ignore_pressure(_: &AnyObject, _: Sel, _: *mut AnyObject) {}

/// macOS asks this about a press on a window that is behind: does it also count for what it lands on? Never, so nothing
/// is pressed by accident. In the top row the same press moves the window, as with any title bar.
extern "C-unwind" fn first_press(view: &AnyObject, _: Sel, event: *mut AnyObject) -> Bool {
    static LAST: AtomicIsize = AtomicIsize::new(-1);
    // SAFETY: plain AppKit calls with the types they are declared with, on the main thread, where macOS asks.
    unsafe {
        let window: *mut AnyObject = msg_send![view, window];
        if event.is_null() || window.is_null() {
            return Bool::NO;
        }
        let kind: usize = msg_send![event, type];
        if kind != LEFT_MOUSE_DOWN {
            return Bool::NO;
        }
        let key: bool = msg_send![window, isKeyWindow];
        let style: usize = msg_send![window, styleMask];
        let at: NSPoint = msg_send![event, locationInWindow];
        let frame: NSRect = msg_send![window, frame];
        // One press can be asked about more than once.
        let number: isize = msg_send![event, eventNumber];
        if !key && style & FULL_SCREEN == 0 && in_top_row(frame.size.height, at.y) && LAST.swap(number, Ordering::Relaxed) != number {
            let _: () = msg_send![window, performWindowDragWithEvent: event];
        }
    }
    Bool::NO
}

/// AppKit counts from the bottom of the window.
fn in_top_row(height: f64, y: f64) -> bool {
    let down = height - y;
    (0.0..TOP).contains(&down)
}

/// Set while a full-screen window is on its way back to a normal one, to be hidden when it gets there.
static HIDE_NEXT: AtomicBool = AtomicBool::new(false);

/// Closing the window hides it: Surfers keeps running, and its Dock icon brings the window back. ⌘Q quits.
/// Hidden straight from full screen, the window would leave its empty black space behind, so it leaves that first.
pub fn close(window: &WebviewWindow) {
    if window.is_fullscreen().unwrap_or(false) {
        HIDE_NEXT.store(true, Ordering::Relaxed);
        let _ = window.set_fullscreen(false);
    } else {
        let _ = window.hide();
    }
}

pub fn show(app: &AppHandle) {
    HIDE_NEXT.store(false, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn hide_after_full_screen(app: AppHandle) {
    let left = block2::RcBlock::new(move |_: *mut AnyObject| {
        if HIDE_NEXT.swap(false, Ordering::Relaxed) {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.hide();
            }
        }
    });
    // SAFETY: AppKit's own notification, posted on the main thread. The observer stays for as long as the app runs.
    unsafe {
        let centre: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
        let name = NSString::from_str("NSWindowDidExitFullScreenNotification");
        let none: *mut AnyObject = std::ptr::null_mut();
        let _: *mut AnyObject = msg_send![centre, addObserverForName: &*name, object: none, queue: none, usingBlock: &*left];
    }
}

/// Tells the page what you chose in System Settings that a web page can't see (src/ui/mac.ts).
/// Sent when the page has loaded and when you come back to the window, which is when it may have changed.
pub fn tell_settings(window: &WebviewWindow) {
    let _ = window.eval(settings_js(&read_settings()));
}

struct Settings {
    /// You picked an accent colour yourself. Left on Multicolour, each app uses its own.
    accent: bool,
    /// "Show scroll bars: Always" (or a mouse without a scroll surface).
    bars: bool,
    /// What a double-click on a title bar does: "Maximize", "Fill", "Minimize" or "None".
    double_click: String,
    /// "Keyboard navigation" is on.
    all_keys: bool,
}

fn settings_js(s: &Settings) -> String {
    let json = serde_json::json!({ "accent": s.accent, "bars": s.bars, "doubleClick": s.double_click, "allKeys": s.all_keys });
    format!("window.surfersMac && window.surfersMac({json})")
}

fn read_settings() -> Settings {
    const LEGACY: isize = 0;
    // SAFETY: plain AppKit and Foundation reads with the types they are declared with.
    unsafe {
        let defaults: *mut AnyObject = msg_send![class!(NSUserDefaults), standardUserDefaults];
        let accent: *mut AnyObject = msg_send![defaults, objectForKey: &*NSString::from_str("AppleAccentColor")];
        let double: *mut NSString = msg_send![defaults, stringForKey: &*NSString::from_str("AppleActionOnDoubleClick")];
        let bars: isize = msg_send![class!(NSScroller), preferredScrollerStyle];
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let all_keys: bool = msg_send![app, isFullKeyboardAccessEnabled];
        Settings {
            accent: !accent.is_null(),
            bars: bars == LEGACY,
            double_click: double.as_ref().map(|s| s.to_string()).unwrap_or_else(|| "Maximize".into()),
            all_keys,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_top_row_is_counted_from_the_top() {
        assert!(in_top_row(820.0, 819.0));
        assert!(in_top_row(820.0, 769.0));
        assert!(!in_top_row(820.0, 768.0));
        assert!(!in_top_row(820.0, 10.0));
        // A press on the frame above the page is not ours.
        assert!(!in_top_row(820.0, 821.0));
    }

    /// The fix for the rows that stayed lit is one method on the web view's class: gone, and dragging marks every row again.
    #[test]
    fn the_web_view_class_takes_our_answers() {
        // Its own class each time, like the window library's, so WebKit's stays as it is.
        let _ = objc2_web_kit_loaded();
        let Some(wk) = AnyClass::get(c"WKWebView") else { panic!("WebKit isn't loaded") };
        let ours = objc2::runtime::ClassBuilder::new(c"SurfersFeelTest", wk).unwrap().register();
        let of = |c: &AnyClass, s: Sel| c.instance_method(s).map(|m| m.implementation() as usize);
        let before = of(wk, sel!(pressureChangeWithEvent:));
        assert!(before.is_some(), "WebKit no longer has pressureChangeWithEvent:");
        unsafe { own_presses(ours) };
        assert_eq!(of(ours, sel!(pressureChangeWithEvent:)), Some(ignore_pressure as *const () as usize));
        assert_eq!(of(ours, sel!(acceptsFirstMouse:)), Some(first_press as *const () as usize));
        assert_eq!(of(wk, sel!(pressureChangeWithEvent:)), before);
        assert!(AnyClass::get(c"WKPreferences").unwrap().instance_method(sel!(setTabFocusesLinks:)).is_some());
    }

    /// Tauri links WebKit, but a test that never opens a window may not have loaded it.
    fn objc2_web_kit_loaded() -> bool {
        unsafe {
            let path = NSString::from_str("/System/Library/Frameworks/WebKit.framework");
            let bundle: *mut AnyObject = msg_send![class!(NSBundle), bundleWithPath: &*path];
            !bundle.is_null() && msg_send![bundle, load]
        }
    }

    #[test]
    fn settings_reach_the_page_as_one_call() {
        let js = settings_js(&Settings { accent: true, bars: false, double_click: "Mini\"mize".into(), all_keys: false });
        assert!(js.starts_with("window.surfersMac && window.surfersMac({"));
        assert!(js.contains(r#""doubleClick":"Mini\"mize""#));
        assert!(js.contains(r#""accent":true"#) && js.contains(r#""bars":false"#));
    }
}
