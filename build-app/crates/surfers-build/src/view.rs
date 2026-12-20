//! The window: rail | top bar over the session | inspector, with the ⌘K palette and toasts floating above. Only one
//! floating thing is open at a time.

use crate::cockpit::*;
use crate::theme::size;
use crate::ui::{self, icon};
use gpui::{Context, FontWeight, IntoElement, ParentElement, SharedString, Styled, Window, div, prelude::*, px};

impl gpui::Render for Cockpit {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let rail = self.render_rail(window, cx).into_any_element();
        let top = self.render_topbar(window, cx).into_any_element();
        let session = self.render_session(window, cx).into_any_element();
        let wide = window.viewport_size().width > px(1080.);
        let inspector = (self.inspector_open && wide && !self.new_job && self.task().is_some()).then(|| self.render_inspector(window, cx).into_any_element());

        let mut root = div()
            .id("cockpit")
            .key_context("Cockpit")
            .track_focus(&self.focus)
            .size_full()
            .relative()
            .flex()
            .bg(t.sheet)
            .text_color(t.ink)
            .font_family(".SystemUIFont")
            .text_size(px(size::BODY))
            .on_action(cx.listener(Self::on_new_job))
            .on_action(cx.listener(Self::on_palette))
            .on_action(cx.listener(Self::on_stop))
            .on_action(cx.listener(Self::on_changes))
            .on_action(cx.listener(Self::on_checks))
            .on_action(cx.listener(Self::on_wrap))
            .on_action(cx.listener(Self::on_inspector))
            .on_action(cx.listener(Self::on_next))
            .on_action(cx.listener(Self::on_prev))
            .on_action(cx.listener(Self::on_close))
            .child(rail)
            .child(div().flex_1().min_w_0().h_full().flex().flex_col().child(top).child(session))
            .children(inspector);

        if let Some(p) = &self.palette {
            let items = self.palette_items(cx);
            let sel = p.sel.min(items.len().saturating_sub(1));
            let mut list = div().flex().flex_col().p(px(6.)).gap(px(2.));
            if items.is_empty() {
                list = list.child(div().p(px(10.)).text_size(px(size::SMALL)).text_color(t.ink3).child("Nothing matches."));
            }
            for (i, (_, title, hint)) in items.into_iter().enumerate() {
                let on = i == sel;
                list = list.child(
                    div()
                        .id(SharedString::from(format!("palette-{i}")))
                        .px(px(12.))
                        .py(px(8.))
                        .rounded(px(12.))
                        .when(on, |d| d.bg(t.hover))
                        .cursor_pointer()
                        .flex()
                        .gap(px(10.))
                        .on_click(cx.listener(move |this, _, window, cx| this.pick_palette(i, window, cx)))
                        .child(div().flex_1().min_w_0().text_size(px(size::SMALL)).text_color(t.ink).truncate().child(title))
                        .child(div().text_size(px(size::TIME)).text_color(t.ink3).child(hint)),
                );
            }
            root = root.child(
                div()
                    .id("palette-scrim")
                    .absolute()
                    .inset_0()
                    .bg(gpui::Hsla { a: 0.35, ..gpui::black() })
                    .flex()
                    .justify_center()
                    .items_start()
                    .pt(px(96.))
                    .on_click(cx.listener(|this, _, window, cx| this.on_close(&Close, window, cx)))
                    .child(
                        div()
                            .id("palette")
                            .w(px(560.))
                            .max_h(px(460.))
                            .rounded(px(20.))
                            .bg(t.raised)
                            .shadow_lg()
                            .overflow_hidden()
                            .flex()
                            .flex_col()
                            .on_click(|_, _, cx| cx.stop_propagation())
                            .child(
                                div()
                                    .px(px(14.))
                                    .py(px(12.))
                                    .flex()
                                    .items_center()
                                    .gap(px(8.))
                                    .bg(t.sheet)
                                    .child(icon("search", 14., t.ink3))
                                    .child(div().flex_1().text_size(px(size::LEAD)).child(p.input.clone())),
                            )
                            .child(list),
                    ),
            );
        }

        if let Some(toast) = &self.toast {
            let error = toast.error;
            root = root.child(
                div().absolute().bottom(px(96.)).left_0().right_0().flex().justify_center().child(
                    div()
                        .id("toast")
                        .max_w(px(560.))
                        .px(px(14.))
                        .py(px(8.))
                        .rounded_full()
                        .bg(if error { t.del } else { t.ink })
                        .text_color(if error { gpui::white() } else { t.sheet })
                        .text_size(px(size::SMALL))
                        .shadow_lg()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .child(div().font_weight(FontWeight::MEDIUM).child(toast.text.clone()))
                        .when(error, |d| {
                            d.child(div().id("toast-close").cursor_pointer().child(icon("x", 12., gpui::white())).on_click(cx.listener(|this, _, _, cx| {
                                this.toast = None;
                                cx.notify();
                            })))
                        }),
                ),
            );
        }
        let _ = ui::spacer;
        root
    }
}
