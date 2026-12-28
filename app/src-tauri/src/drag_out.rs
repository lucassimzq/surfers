//! Dragging a file out of a chat, to the Finder, a mail or another app. A web view can only hand over a link to it, so
//! the page asks the server, which knows the file ("Drag: {json}", see src/ui/drag-out.ts), and macOS carries the file
//! itself from here.
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyObject, NSObject};
use objc2::{class, define_class, msg_send, AllocAnyThread};
use objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString};
use std::cell::{Cell, RefCell};
use tauri::{AppHandle, Manager};

const LEFT_MOUSE_UP: usize = 2;
const LEFT_MOUSE_DRAGGED: usize = 6;
/// As big as a picture is shown under the pointer, and a file's icon.
const PICTURE: f64 = 160.0;
const ICON: f64 = 48.0;

thread_local! {
    /// macOS doesn't keep the drag's source, and the page has to hear that the button is up again.
    static SOURCE: RefCell<Option<Retained<Source>>> = const { RefCell::new(None) };
    static VIEW: Cell<*const AnyObject> = const { Cell::new(std::ptr::null()) };
}

define_class!(
    // SAFETY: NSObject has no rules for subclasses, and this one doesn't implement Drop.
    #[unsafe(super(NSObject))]
    #[name = "SurfersDragSource"]
    struct Source;

    impl Source {
        /// A copy, wherever it lands: the chat keeps its file.
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn allowed(&self, _session: &AnyObject, _where: isize) -> usize {
            const COPY: usize = 1;
            COPY
        }

        /// macOS took the end of the press for the drag. Without it the page would think the button is still down.
        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(&self, _session: &AnyObject, _at: NSPoint, _did: usize) {
            let view = VIEW.replace(std::ptr::null());
            if !view.is_null() {
                // SAFETY: the window's web view, which lives as long as the app.
                unsafe {
                    let up = mouse(LEFT_MOUSE_UP, view, NSPoint::new(-1.0, -1.0));
                    let _: () = msg_send![view, mouseUp: up];
                }
            }
        }
    }
);

/// "Drag: {json}": {"path"}. Every window of ours gets the line; only the one you are dragging in acts on it.
pub fn start(app: &AppHandle, json: &str) {
    let ask: serde_json::Value = serde_json::from_str(json).unwrap_or_default();
    let Some(path) = ask["path"].as_str().map(str::to_string) else { return };
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.with_webview(move |view| {
        // SAFETY: Tauri runs this on the main thread with its own live WKWebView.
        unsafe { drag(view.inner() as *const AnyObject, &path) }
    });
}

unsafe fn mouse(kind: usize, view: *const AnyObject, at: NSPoint) -> *mut AnyObject {
    let window: *mut AnyObject = msg_send![view, window];
    let number: isize = msg_send![window, windowNumber];
    let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
    let now: f64 = msg_send![info, systemUptime];
    let none: *mut AnyObject = std::ptr::null_mut();
    msg_send![
        class!(NSEvent),
        mouseEventWithType: kind,
        location: at,
        modifierFlags: 0usize,
        timestamp: now,
        windowNumber: number,
        context: none,
        eventNumber: 0isize,
        clickCount: 1isize,
        pressure: if kind == LEFT_MOUSE_UP { 0.0f32 } else { 1.0f32 },
    ]
}

unsafe fn drag(view: *const AnyObject, path: &str) {
    if view.is_null() || !std::path::Path::new(path).is_file() {
        return;
    }
    let window: *mut AnyObject = msg_send![view, window];
    let down: usize = msg_send![class!(NSEvent), pressedMouseButtons];
    // Let go before the answer came, or the drag is in another window of Surfers.
    if window.is_null() || down & 1 == 0 {
        return;
    }
    let key: bool = msg_send![window, isKeyWindow];
    if !key {
        return;
    }
    let at: NSPoint = msg_send![window, mouseLocationOutsideOfEventStream];
    let text = NSString::from_str(path);
    let url: *mut AnyObject = msg_send![class!(NSURL), fileURLWithPath: &*text];
    let item: Allocated<AnyObject> = msg_send![class!(NSDraggingItem), alloc];
    let item: Option<Retained<AnyObject>> = msg_send![item, initWithPasteboardWriter: url];
    let Some(item) = item else { return };
    let (picture, size) = looks(&text);
    let none: *mut AnyObject = std::ptr::null_mut();
    let place: NSPoint = msg_send![view, convertPoint: at, fromView: none];
    let frame = NSRect::new(NSPoint::new(place.x - size.width / 2.0, place.y - size.height / 2.0), size);
    let _: () = msg_send![&*item, setDraggingFrame: frame, contents: picture];
    let source = SOURCE.with_borrow_mut(|s| s.get_or_insert_with(|| msg_send![Source::alloc(), init]).clone());
    VIEW.set(view);
    let items = NSArray::from_retained_slice(&[item]);
    let event = mouse(LEFT_MOUSE_DRAGGED, view, at);
    let _: *mut AnyObject = msg_send![view, beginDraggingSessionWithItems: &*items, event: event, source: &*source];
}

/// What hangs under the pointer: the picture itself, or the file's icon.
unsafe fn looks(path: &NSString) -> (*mut AnyObject, NSSize) {
    let name = path.to_string().to_lowercase();
    if [".png", ".jpg", ".jpeg", ".gif", ".webp"].iter().any(|e| name.ends_with(e)) {
        let image: *mut AnyObject = msg_send![class!(NSImage), alloc];
        let image: *mut AnyObject = msg_send![image, initWithContentsOfFile: path];
        if !image.is_null() {
            let image: *mut AnyObject = msg_send![image, autorelease];
            let size: NSSize = msg_send![image, size];
            return (image, fit(size));
        }
    }
    let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
    let icon: *mut AnyObject = msg_send![workspace, iconForFile: path];
    (icon, NSSize::new(ICON, ICON))
}

/// The same shape, no side over PICTURE, and never drawn bigger than it is.
fn fit(size: NSSize) -> NSSize {
    let by = (PICTURE / size.width.max(size.height).max(1.0)).min(1.0);
    NSSize::new((size.width * by).max(1.0), (size.height * by).max(1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_keep_their_shape_under_the_pointer() {
        assert_eq!(fit(NSSize::new(1600.0, 800.0)), NSSize::new(160.0, 80.0));
        assert_eq!(fit(NSSize::new(40.0, 30.0)), NSSize::new(40.0, 30.0));
        assert_eq!(fit(NSSize::new(0.0, 0.0)), NSSize::new(1.0, 1.0));
    }
}
