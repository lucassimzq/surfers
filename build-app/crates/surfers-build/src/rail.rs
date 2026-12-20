//! The left rail: Build crews with their repos and open worktree jobs (status mark, title, branch, PR and checklist
//! meta), New job and the palette up top, plan usage and Settings at the bottom.

use crate::cockpit::{Cockpit, Conn};
use crate::theme::size;
use crate::ui::{self, icon, status_mark};
use daemon_client::meta;
use gpui::{Context, FontWeight, IntoElement, ParentElement, Styled, Window, div, prelude::*, px};

pub const RAIL_W: f32 = 272.;

impl Cockpit {
    pub fn render_rail(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let rail = meta::rail(&self.snap);
        let selected = self.selected.clone();
        let now = now_ms();

        let mut list = div().id("rail-list").flex_1().overflow_y_scroll().px(px(8.)).pb(px(12.)).flex().flex_col().gap(px(14.));
        if rail.is_empty() {
            let msg = match &self.conn {
                Conn::Connecting => "Connecting to Surfers…".to_string(),
                Conn::Failed(e) => e.clone(),
                _ => "No coding crews yet. Give a crew a git repo in Surfers, or set its space to Build.".into(),
            };
            list = list.child(div().px(px(8.)).pt(px(8.)).text_size(px(size::SMALL)).text_color(t.ink3).child(msg));
        }
        for g in rail {
            let crew_id = g.project_id.clone();
            let is_crew = self.crew.as_deref() == Some(crew_id.as_str());
            let mut group = div().flex().flex_col().gap(px(2.));
            group = group.child(
                div()
                    .id(gpui::SharedString::from(format!("crew-{crew_id}")))
                    .px(px(8.))
                    .h(px(28.))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .rounded_full()
                    .cursor_pointer()
                    .hover(move |s| s.bg(t.hover))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.crew = Some(crew_id.clone());
                        this.new_job = true;
                        window.focus(&this.composer.read(cx).focus.clone(), cx);
                        cx.notify();
                    }))
                    .child(div().text_size(px(size::PILL)).font_weight(FontWeight::SEMIBOLD).text_color(if is_crew { t.ink } else { t.ink2 }).truncate().child(g.name.clone()))
                    .child(div().text_size(px(size::TIME)).text_color(t.ink4).truncate().child(g.repos.join(", ")))
                    .child(ui::spacer())
                    .child(icon("plus", 12., t.ink4)),
            );
            for id in &g.jobs {
                let Some(task) = self.snap.task(id) else { continue };
                let on = selected.as_deref() == Some(id.as_str());
                let meta_line = meta::job_meta(&self.snap, task);
                let branch = task.branch_name().to_string();
                let id2 = id.clone();
                let hover = t.hover;
                let mut second = div().flex().items_center().gap(px(6.)).text_size(px(size::TIME)).text_color(t.ink3);
                if !branch.is_empty() {
                    second = second.child(div().flex_shrink(1.).min_w_0().truncate().child(branch));
                }
                if !meta_line.is_empty() {
                    second = second.child(div().flex_none().text_color(t.ink3).child(meta_line));
                }
                group = group.child(
                    div()
                        .id(gpui::SharedString::from(format!("job-{id}")))
                        .px(px(8.))
                        .py(px(6.))
                        .rounded(px(12.))
                        .flex()
                        .gap(px(8.))
                        .cursor_pointer()
                        .when(on, |d| d.bg(t.hover))
                        .when(!on, move |d| d.hover(move |s| s.bg(hover)))
                        .on_click(cx.listener(move |this, _, window, cx| this.select(Some(id2.clone()), window, cx)))
                        .child(div().pt(px(2.)).child(status_mark(task.status, &t)))
                        .child(div().flex_1().min_w_0().flex().flex_col().gap(px(2.)).child(div().text_size(px(size::SMALL)).text_color(t.ink).truncate().child(task.title.clone())).child(second)),
                );
            }
            if g.resolved > 0 {
                group = group.child(div().px(px(8.)).pt(px(2.)).text_size(px(size::TIME)).text_color(t.ink4).child(format!("{} resolved", g.resolved)));
            }
            list = list.child(group);
        }

        // Plan usage: the fullest AI's ring and number (the shared pool, the same as Surfers').
        let usage = self.snap.usage();
        let mut best: Option<(String, f64)> = None;
        for (ai, u) in &usage {
            let p = u.fullest(now);
            if best.as_ref().is_none_or(|(_, b)| p > *b) {
                best = Some((ai.clone(), p));
            }
        }
        let usage_pill = match best {
            Some((ai, p)) => div()
                .id("plan-usage")
                .h(px(28.))
                .px(px(10.))
                .rounded_full()
                .bg(t.raised)
                .flex()
                .items_center()
                .gap(px(6.))
                .child(ui::usage_ring(p, &t))
                .child(div().text_size(px(size::TIME)).text_color(t.ink2).child(format!("{} {}%", ai_name(&ai), p.round() as i64))),
            None => div().id("plan-usage").h(px(28.)).px(px(10.)).rounded_full().bg(t.raised).flex().items_center().text_size(px(size::TIME)).text_color(t.ink3).child("Plan usage"),
        };
        let conn_dot = match self.conn {
            Conn::Up => None,
            Conn::Connecting => Some(("Connecting", t.ink3)),
            Conn::Down => Some(("Reconnecting", t.wait)),
            Conn::Failed(_) => Some(("Not connected", t.del)),
        };

        div()
            .w(px(RAIL_W))
            .flex_none()
            .h_full()
            .bg(t.rail)
            .flex()
            .flex_col()
            // Room for the traffic lights, and a drag area across the top.
            .child(
                div()
                    .h(px(52.))
                    .flex_none()
                    .pl(px(84.))
                    .pr(px(10.))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(ui::cat(18., t.accent))
                    .child(div().text_size(px(size::PILL)).font_weight(FontWeight::SEMIBOLD).text_color(t.ink).child("Surfers Build")),
            )
            .child(
                div()
                    .px(px(10.))
                    .pb(px(10.))
                    .flex()
                    .gap(px(6.))
                    .child(
                        div()
                            .id("open-palette")
                            .flex_1()
                            .h(px(30.))
                            .px(px(10.))
                            .rounded_full()
                            .bg(t.raised)
                            .hover(move |s| s.bg(t.hover))
                            .cursor_pointer()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .on_click(cx.listener(|this, _, window, cx| this.open_palette(window, cx)))
                            .child(icon("search", 13., t.ink3))
                            .child(div().text_size(px(size::PILL)).text_color(t.ink3).child("Search"))
                            .child(ui::spacer())
                            .child(div().text_size(px(size::TIME)).text_color(t.ink4).child("⌘K")),
                    )
                    .child(ui::icon_button("new-job", "plus", "New job ⌘N", &t).size(px(30.)).on_click(cx.listener(|this, _, window, cx| this.on_new_job(&crate::cockpit::NewJob, window, cx)))),
            )
            .child(list)
            .child(div().flex_none().h(px(48.)).px(px(10.)).flex().items_center().gap(px(6.)).child(usage_pill).children(conn_dot.map(|(w, c)| ui::pill(w, c, t.raised))).child(ui::spacer()).child(
                ui::icon_button("settings", "gear", "Settings", &t).on_click(cx.listener(|this, _, _, cx| {
                    this.say("Settings live in Surfers for now: AIs, plan usage and accounts are shared by both apps.", false, cx);
                })),
            ))
    }
}

pub fn ai_name(id: &str) -> &str {
    match id {
        "claude" => "Claude",
        "codex" => "ChatGPT",
        "grok" => "Grok",
        "gemini" => "Gemini",
        "antigravity" => "Antigravity",
        other => other,
    }
}

pub fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.)
}
