// Mac notifications through UNUserNotificationCenter, so they can carry buttons: Allow, Deny and Open on a
// permission prompt, Open on other questions, Review and Merge when a task is Ready. Tauri's notification plugin
// has no buttons or clicks on desktop, so this small bridge does it.
//
// The sidecar decides what to show (app/src/server/notify.ts) and prints "Notify: {json}" or "Unnotify: [ids]".
// A button or click comes back as "Action: {json}" on the sidecar's stdin: the note's own fields plus "action".
// The categories match the iPhone's (NEEDS_PERMISSION, NEEDS, READY, DONE).
//
// UNUserNotificationCenter only works inside an app bundle, so `make app-debug` (a bare binary) shows none.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSSet, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction, UNNotificationActionOptions,
    UNNotificationCategory, UNNotificationCategoryOptions, UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions,
    UNAuthorizationStatus, UNNotificationRequest, UNNotificationResponse, UNNotificationSettings, UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde_json::Value;
use std::ptr::NonNull;

/// Where a pressed button goes: the "Action: …" line for the sidecar, and whether the window should come forward.
type OnAction = Box<dyn Fn(String, bool) + Send + Sync>;
static ON_ACTION: OnceLock<OnAction> = OnceLock::new();
static READY: AtomicBool = AtomicBool::new(false);
static ASKED: AtomicBool = AtomicBool::new(false);
static ALLOWED: AtomicBool = AtomicBool::new(false);

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AONotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        // Shown even while the app is in front: the sidecar already left out the chat you're looking at.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(&self, _center: &UNUserNotificationCenter, _n: &UNNotification, done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
            done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &block2::DynBlock<dyn Fn()>) {
            respond(response);
            done.call(());
        }
    }
);

impl Delegate {
    fn new() -> Retained<Self> {
        let this = Self::alloc().set_ivars(());
        unsafe { msg_send![super(this), init] }
    }
}

fn ns(s: &str) -> Retained<NSString> {
    NSString::from_str(s)
}

/// Sets up the buttons and the delegate. Call once at start, on the main thread. Asking for permission waits
/// until the first notification.
pub fn setup(on_action: OnAction) {
    let in_bundle = std::env::current_exe().map(|p| p.to_string_lossy().contains(".app/Contents/MacOS/")).unwrap_or(false);
    if !in_bundle {
        return;
    }
    let _ = ON_ACTION.set(on_action);
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let action = |id: &str, title: &str, options: UNNotificationActionOptions| UNNotificationAction::actionWithIdentifier_title_options(&ns(id), &ns(title), options);
    let none = UNNotificationActionOptions::empty();
    let front = UNNotificationActionOptions::Foreground;
    let category = |id: &str, actions: Vec<Retained<UNNotificationAction>>| {
        UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(&ns(id), &NSArray::from_retained_slice(&actions), &NSArray::new(), UNNotificationCategoryOptions::empty())
    };
    let categories = [
        category("NEEDS_PERMISSION", vec![action("allow", "Allow", none), action("deny", "Deny", UNNotificationActionOptions::Destructive), action("open", "Open", front)]),
        category("NEEDS", vec![action("open", "Open", front)]),
        category("READY", vec![action("review", "Review", front), action("merge", "Merge", none)]),
        category("DONE", vec![]),
    ];
    center.setNotificationCategories(&NSSet::from_retained_slice(&categories));
    let delegate = Delegate::new();
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center only keeps a weak reference; the delegate lives as long as the app.
    std::mem::forget(delegate);
    READY.store(true, Ordering::SeqCst);
    report_status();
}

/// Tells the sidecar whether macOS lets Surfers notify, as "Notifications: {"status":"granted|denied|unset"}",
/// so Settings can say when its switches are on but nothing can arrive. Asked at start, after the permission
/// question is answered, and whenever the window comes forward (you may have just changed it in System Settings).
pub fn report_status() {
    if !READY.load(Ordering::SeqCst) {
        return;
    }
    let done = RcBlock::new(|settings: NonNull<UNNotificationSettings>| {
        let status = unsafe { settings.as_ref() }.authorizationStatus();
        let word = if status == UNAuthorizationStatus::Denied {
            "denied"
        } else if status == UNAuthorizationStatus::NotDetermined {
            "unset"
        } else {
            "granted"
        };
        if let Some(f) = ON_ACTION.get() {
            f(format!("Notifications: {{\"status\":\"{word}\"}}\n"), false);
        }
    });
    UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&done);
}

/// "Notify: {json}" from the sidecar. The first one asks macOS for permission, then shows.
pub fn show(json: &str) {
    if !READY.load(Ordering::SeqCst) {
        return;
    }
    let Ok(note) = serde_json::from_str::<Value>(json) else { return };
    if ALLOWED.load(Ordering::SeqCst) {
        return add(&note, json);
    }
    if ASKED.swap(true, Ordering::SeqCst) {
        // Still waiting for an answer, or you said no: macOS drops it either way.
        return add(&note, json);
    }
    let first = json.to_string();
    let answered = RcBlock::new(move |granted: Bool, _err: *mut NSError| {
        if granted.as_bool() {
            ALLOWED.store(true, Ordering::SeqCst);
            if let Ok(note) = serde_json::from_str::<Value>(&first) {
                add(&note, &first);
            }
        }
        report_status();
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &answered);
}

fn add(note: &Value, json: &str) {
    let text = |k: &str| note.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let content = UNMutableNotificationContent::new();
    content.setTitle(&ns(&text("title")));
    content.setBody(&ns(&text("body")));
    content.setCategoryIdentifier(&ns(&text("category")));
    // One thread per project, like the iPhone's thread-id.
    content.setThreadIdentifier(&ns(&text("projectId")));
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    // The whole note rides along, so a button still knows its task and question after the app restarted.
    let info = NSDictionary::<NSString, NSString>::from_slices(&[&*ns("surfers")], &[&*ns(json)]);
    unsafe { content.setUserInfo(&Retained::cast_unchecked::<NSDictionary>(info)) };
    // Plan limit notices come with only a title and body: give them an id of their own.
    let id = match text("id") {
        id if id.is_empty() => format!("surfers-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)),
        id => id,
    };
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&ns(&id), &content, None);
    UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, None);
}

/// "Unnotify: [ids]": answered somewhere else, or seen. Takes them out of Notification Center.
pub fn hide(json: &str) {
    if !READY.load(Ordering::SeqCst) {
        return;
    }
    let Ok(ids) = serde_json::from_str::<Vec<String>>(json) else { return };
    let ids: Vec<Retained<NSString>> = ids.iter().map(|s| ns(s)).collect();
    let list = NSArray::from_retained_slice(&ids);
    let center = UNUserNotificationCenter::currentNotificationCenter();
    center.removeDeliveredNotificationsWithIdentifiers(&list);
    center.removePendingNotificationRequestsWithIdentifiers(&list);
}

fn respond(response: &UNNotificationResponse) {
    let pressed = response.actionIdentifier();
    let action = if &*pressed == unsafe { UNNotificationDefaultActionIdentifier } {
        "open".to_string()
    } else {
        pressed.to_string()
    };
    if !matches!(action.as_str(), "open" | "allow" | "deny" | "review" | "merge") {
        return; // dismissed
    }
    let request = response.notification().request();
    let info = request.content().userInfo();
    // Under "surfers"; notifications shown by a build from before the rename keep theirs under "ao".
    let read = |k: &str| {
        let key: &AnyObject = &ns(k);
        info.objectForKey(key).and_then(|o| o.downcast::<NSString>().ok()).map(|s| s.to_string())
    };
    let saved = read("surfers").or_else(|| read("ao"));
    let mut v = saved.and_then(|s| serde_json::from_str::<Value>(&s).ok()).unwrap_or_else(|| serde_json::json!({}));
    if !v.is_object() {
        v = serde_json::json!({});
    }
    v["id"] = Value::String(request.identifier().to_string());
    v["action"] = Value::String(action.clone());
    if let Some(f) = ON_ACTION.get() {
        f(format!("Action: {v}\n"), matches!(action.as_str(), "open" | "review"));
    }
}
