//! Surfers Build (com.heysurfers.build): the coding cockpit. A native GPUI client of the shared Surfers daemon; see
//! docs/surfers-build-gpui.md. Opens surfers-build://task/<id> links from Surfers, notifications and the web.

mod assets;
mod cockpit;
mod composer_input;
mod inspector;
mod preview;
mod rail;
mod session;
#[cfg(feature = "shots")]
mod shots;
mod text_buffer;
mod theme;
mod topbar;
mod ui;
mod view;

use cockpit::{Cockpit, Quit};
use gpui::{App, Bounds, Focusable, Menu, MenuItem, TitlebarOptions, WindowBounds, WindowOptions, point, prelude::*, px, size};
use gpui_platform::application;

fn main() {
    let (url_tx, url_rx) = futures::channel::mpsc::unbounded::<String>();
    // A link passed on the command line (surfers-build surfers-build://task/t_1) opens like one from the system.
    for arg in std::env::args().skip(1).filter(|a| a.starts_with("surfers-build://")) {
        let _ = url_tx.unbounded_send(arg);
    }
    let app = application().with_assets(assets::Assets);
    {
        let tx = url_tx.clone();
        app.on_open_urls(move |urls| {
            for u in urls {
                let _ = tx.unbounded_send(u);
            }
        });
    }
    app.run(move |cx: &mut App| {
        cx.set_app_identity("com.heysurfers.build", "Surfers Build");
        cx.bind_keys(composer_input::key_bindings());
        cx.bind_keys(cockpit::key_bindings());
        cx.on_action(|_: &Quit, cx| cx.quit());
        cx.set_menus([Menu::new("Surfers Build").items([MenuItem::action("Quit Surfers Build", Quit)])]);
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();

        let bounds = Bounds::centered(None, size(px(1440.), px(900.)), cx);
        let urls = url_rx;
        let opening = cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions { title: Some("Surfers Build".into()), appears_transparent: true, traffic_light_position: Some(point(px(16.), px(18.))) }),
                window_min_size: Some(size(px(860.), px(560.))),
                app_id: Some("com.heysurfers.build".into()),
                ..Default::default()
            },
            move |window, cx| {
                let view = cx.new(|cx| Cockpit::new(window, cx, urls));
                let focus = view.read(cx).composer.focus_handle(cx);
                window.focus(&focus, cx);
                view
            },
        );
        cx.spawn(async move |cx| {
            let Ok(window) = opening.await else { return };
            let _ = &window;
            #[cfg(feature = "shots")]
            shots::run(window, cx).await;
            let _ = cx;
        })
        .detach();
        cx.activate(true);
    });
}
