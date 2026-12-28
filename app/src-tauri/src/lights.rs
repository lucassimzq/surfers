//! Where the traffic lights go: on one line with everything in the page's top row (--top-h in styles.css).
//!
//! macOS draws them in two styles, by its own version and by the SDK the app was built with: 14pt lights in a 32pt bar
//! (macOS 26 and later, built with its SDK or a newer one), or the older 12pt lights in a 28pt bar. The download is
//! built on GitHub with an older SDK than a Mac at home, so the same code gets the one there and the other here. The
//! window library only moves the bar and leaves a light where macOS put it inside, so a fixed number suits one style
//! and leaves the other 4pt too low. So this asks macOS where it puts a light, and works the number out.
use objc2::msg_send;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use tauri::LogicalPosition;

/// The red light's left edge.
const LEFT: f64 = 20.0;
/// The middle of the page's 52px top row, from the window's top.
const LINE: f64 = 26.0;
/// How high the red light sits in its bar and how tall it is, in the newer style: what we go by if macOS won't say.
const NEWER: (f64, f64) = (9.0, 14.0);

/// The y that puts a light's middle on LINE. tao makes the bar `height + y` tall, down from the window's top, and the
/// light stays `up` from the bar's bottom, so its middle lands `height + y - up - height / 2` down.
fn y_for((up, height): (f64, f64)) -> f64 {
    LINE + up - height / 2.0
}

/// Asks macOS, by a window like ours that is never shown.
fn asked() -> Option<(f64, f64)> {
    // Titled, closable, miniaturizable, resizable, and the page under the title bar: what TitleBarStyle::Overlay makes.
    const LIKE_OURS: usize = 1 | 2 | 4 | 8 | 1 << 15;
    const BUFFERED: usize = 2;
    const CLOSE_BUTTON: usize = 0;
    let class = AnyClass::get(c"NSWindow")?;
    // SAFETY: plain AppKit calls with the types they are declared with. Called on the main thread (Tauri's setup), as
    // AppKit asks. The window is ours alone, and is let go when this returns without ever being closed.
    unsafe {
        let alloc: Allocated<AnyObject> = msg_send![class, alloc];
        let size = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(960.0, 640.0));
        let window: Option<Retained<AnyObject>> = msg_send![alloc, initWithContentRect: size, styleMask: LIKE_OURS, backing: BUFFERED, defer: true];
        let window = window?;
        let light: Option<Retained<AnyObject>> = msg_send![&*window, standardWindowButton: CLOSE_BUTTON];
        let frame: NSRect = msg_send![&*light?, frame];
        (frame.size.height > 0.0).then_some((frame.origin.y, frame.size.height))
    }
}

/// What to give the window builder.
pub fn position() -> LogicalPosition<f64> {
    LogicalPosition::new(LEFT, y_for(asked().unwrap_or(NEWER)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Measured on macOS 27.3 with the same window built both ways (2026-12-28).
    #[test]
    fn both_styles_land_on_the_line() {
        assert_eq!(y_for(NEWER), 28.0);
        assert_eq!(y_for((6.0, 16.0)), 24.0);
        for (up, height) in [NEWER, (6.0, 16.0), (7.0, 13.0)] {
            let bar = height + y_for((up, height));
            assert_eq!(bar - up - height / 2.0, LINE);
        }
    }
}
