//! The Mac's menu bar. Everything in it is something the page already does, under the shortcut it already has: an item
//! asks the page (src/ui/menu-bar.ts), which acts as if you had pressed the keys. Names are in Title Case, as the menu
//! bar of every Mac app is; the app itself stays in sentence case.
//!
//! The page hears a shortcut first and marks it used, so an item only gets one the page had no use for: nothing is done
//! twice, and a key like ⌘[ with nothing to go back to no longer beeps.
use crate::feel;
use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Manager, Wry};

type Row = Option<(&'static str, &'static str, &'static str)>;

/// Id, name, keys. None is a line. The ids are the ones menu-bar.ts knows (checked by test/menu-bar.test.ts).
const FILE: &[Row] = &[
    Some(("new", "New Crew Member…", "Cmd+N")),
    Some(("new-group", "New Group…", "Shift+Cmd+N")),
    Some(("new-project", "New Project…", "")),
    None,
    Some(("attach", "Attach Files…", "Cmd+U")),
    None,
    Some(("close", "Close", "Cmd+W")),
];
const EDIT: &[Row] = &[None, Some(("talk", "Talk", "Cmd+D")), Some(("find", "Find in This Chat…", "Cmd+F")), Some(("search", "Search…", "Cmd+K"))];
const VIEW: &[Row] = &[
    Some(("side", "Show or Hide Sidebar", "Cmd+Backslash")),
    Some(("work", "Show or Hide Work", "Alt+Cmd+1")),
    Some(("details", "Show or Hide Details", "Cmd+I")),
    None,
];
const WINDOW: &[Row] = &[
    None,
    Some(("back", "Back to the Chat", "Cmd+BracketLeft")),
    Some(("previous", "Previous Chat", "Alt+Cmd+ArrowUp")),
    Some(("next", "Next Chat", "Alt+Cmd+ArrowDown")),
    Some(("needs", "Next That Needs You", "Alt+Cmd+N")),
    None,
];

fn add(app: &AppHandle, menu: &Submenu<Wry>, rows: &[Row]) -> tauri::Result<()> {
    for row in rows {
        match row {
            Some((id, name, keys)) => menu.append(&MenuItem::with_id(app, *id, *name, true, (!keys.is_empty()).then_some(*keys))?)?,
            None => menu.append(&PredefinedMenuItem::separator(app)?)?,
        }
    }
    Ok(())
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let info = app.package_info();
    let name = info.name.clone();
    let about = AboutMetadata {
        name: Some(name.clone()),
        version: Some(info.version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        ..Default::default()
    };
    let line = || PredefinedMenuItem::separator(app);
    let surfers = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about))?,
            &line()?,
            &MenuItem::with_id(app, "settings", "Settings…", true, Some("Cmd+Comma"))?,
            &line()?,
            &PredefinedMenuItem::services(app, None)?,
            &line()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &line()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file = Submenu::new(app, "File", true)?;
    add(app, &file, FILE)?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &line()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    add(app, &edit, EDIT)?;
    let view = Submenu::new(app, "View", true)?;
    add(app, &view, VIEW)?;
    view.append(&PredefinedMenuItem::fullscreen(app, None)?)?;
    // macOS adds its own tiling items to the menu with this id, and a search field to Help.
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, Some("Zoom"))?],
    )?;
    add(app, &window, WINDOW)?;
    window.append(&PredefinedMenuItem::bring_all_to_front(app, None)?)?;
    let help = Submenu::with_id(app, HELP_SUBMENU_ID, "Help", true)?;
    Menu::with_items(app, &[&surfers, &file, &edit, &view, &window, &help])
}

/// The page answers true when it had something to do: for Close, a dialog that was open.
fn ask(id: &str) -> String {
    format!("!!(window.surfersMenu && window.surfersMenu({}))", serde_json::json!(id))
}

pub fn chosen(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    let Some(window) = app.get_webview_window("main") else { return };
    if id == "close" {
        // ⌘W closes what is on top: Settings or a dialog first, and the window when there is none.
        if !window.is_visible().unwrap_or(true) {
            return;
        }
        let to_close = window.clone();
        let _ = window.eval_with_callback(ask(id), move |took| {
            if took != "true" {
                let w = to_close.clone();
                let _ = to_close.run_on_main_thread(move || feel::close(&w));
            }
        });
        return;
    }
    // The menu bar stays when the window is closed or in the Dock. Anything you pick there happens in the window.
    if !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false) {
        feel::show(app);
    }
    let _ = window.eval(ask(id));
}
