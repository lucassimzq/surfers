//! The top bar over the session: the job's title and status, its source → target branch (press to copy), the live
//! checks badge, the computer it uses, and Open PR / Auto-merge / Merge. Those three are said to the job in words,
//! so the crew does them (docs product principle: actions stay with the agent).

use crate::cockpit::Cockpit;
use crate::theme::size;
use crate::ui::{self, Tone, icon};
use daemon_client::{TaskStatus, meta};
use gpui::{Context, FontWeight, IntoElement, ParentElement, Styled, Window, div, prelude::*, px};

impl Cockpit {
    pub fn render_topbar(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let bar = div().h(px(52.)).flex_none().px(px(16.)).bg(t.rail).flex().items_center().gap(px(10.));
        if self.new_job || self.task().is_none() {
            let crew = self.crew.as_ref().and_then(|c| self.snap.project(c)).map(|p| p.name.clone());
            return bar.child(div().text_size(px(size::LEAD)).font_weight(FontWeight::SEMIBOLD).text_color(t.ink).child(match crew {
                Some(c) => format!("New job in {c}"),
                None => "Surfers Build".into(),
            }));
        }
        let task = self.task().unwrap().clone();
        let pr = meta::main_pr(&self.snap, &task.id).cloned();
        let source = pr.as_ref().and_then(|p| p.branch.clone()).unwrap_or_else(|| task.branch_name().to_string());
        let target = pr.as_ref().and_then(|p| p.base.clone()).unwrap_or_else(|| task.base_branch().to_string());
        let branch_text = format!("{source} → {target}");
        let copy_branch = source.clone();

        let mut bar = bar
            .child(ui::status_mark(task.status, &t))
            .child(div().flex_shrink(1.).min_w_0().text_size(px(size::LEAD)).font_weight(FontWeight::SEMIBOLD).text_color(t.ink).truncate().child(task.title.clone()))
            .child(ui::pill(task.status.label(), if task.status == TaskStatus::Needs { t.sigink } else { t.ink2 }, if task.status == TaskStatus::Needs { t.sigsoft } else { t.raised }));
        if !source.is_empty() {
            bar = bar.child(
                div()
                    .id("branch-pill")
                    .flex_shrink(4.)
                    .min_w(px(120.))
                    .max_w(px(320.))
                    .h(px(26.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(t.raised)
                    .hover(move |s| s.bg(t.hover))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .on_click(cx.listener(move |this, _, _, cx| this.copy(&copy_branch, "the branch name", cx)))
                    .child(icon("branch", 13., t.ink3))
                    .child(div().text_size(px(size::TIME)).font_family(crate::theme::MONO).text_color(t.ink2).truncate().child(branch_text))
                    .child(icon("copy", 12., t.ink4)),
            );
        }
        if let Some(pr) = &pr {
            let (label, fg, bg) = match (pr.state.as_str(), pr.checks.as_str()) {
                ("merged", _) => ("Merged".to_string(), gpui::white(), t.merge),
                ("closed", _) => ("Closed".to_string(), t.ink2, t.raised),
                (_, "pass") => (self.checks_count("✓"), t.add, t.tint(t.add, 0.14)),
                (_, "fail") => (self.checks_count("✗"), t.del, t.tint(t.del, 0.14)),
                (_, "pending") => (self.checks_count("…"), t.waitink, t.tint(t.wait, 0.16)),
                _ => ("No checks".to_string(), t.ink3, t.raised),
            };
            let num = pr.number.map(|n| format!("#{n}")).unwrap_or_else(|| "PR".into());
            let url = pr.url.clone();
            bar = bar.child(
                div()
                    .id("checks-badge")
                    .h(px(26.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(bg)
                    .text_color(fg)
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(size::TIME))
                    .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                        if ev.modifiers().platform {
                            cx.open_url(&url);
                        } else {
                            this.tab = crate::cockpit::Tab::Checks;
                            this.inspector_open = true;
                            cx.notify();
                        }
                    }))
                    .child(num)
                    .child(label),
            );
        }
        let project = self.snap.project(&task.project_id);
        if let Some(c) = project.and_then(|p| p.computer.clone()).filter(|c| !c.is_empty()) {
            let name = if c.starts_with("ego") {
                "Ego Lite"
            } else if c == "mac" {
                "My browser"
            } else {
                "Computer"
            };
            bar = bar.child(ui::pill(name, t.ink2, t.raised).child(icon("monitor", 12., t.ink3)));
        }
        bar = bar.child(ui::spacer());

        // The actions the job can take next, as plain verbs.
        let open = pr.as_ref().is_some_and(|p| p.state == "open");
        let ready = task.status == TaskStatus::Ready || task.status == TaskStatus::Needs;
        if pr.is_none() && task.has_changes != Some(false) && task.status != TaskStatus::Done {
            bar = bar.child(
                ui::button("open-pr", "Open PR", if ready { Tone::Primary } else { Tone::Plain }, &t).on_click(cx.listener(|this, _, _, cx| this.say_to_job("Open a pull request for this.", cx))),
            );
        }
        if open {
            let armed = pr.as_ref().is_some_and(|p| p.auto_merge.is_some());
            if !armed {
                bar = bar.child(ui::button("auto-merge", "Auto-merge", Tone::Plain, &t).on_click(cx.listener(|this, _, _, cx| this.say_to_job("Turn on auto-merge for the pull request.", cx))));
            }
            let clean = pr.as_ref().is_some_and(|p| p.checks != "fail" && p.mergeable.as_deref() != Some("conflicts"));
            bar = bar.child(ui::button("merge", "Merge", if clean { Tone::Merge } else { Tone::Plain }, &t).on_click(cx.listener(|this, _, _, cx| this.say_to_job("Merge it.", cx))));
        }
        bar
    }

    fn checks_count(&self, mark: &str) -> String {
        match self.checks.ok() {
            Some(c) if !c.checks.is_empty() => {
                let pass = c.checks.iter().filter(|x| x.state == "pass" || x.state == "skipped" || x.state == "neutral").count();
                format!("{pass}/{} checks {mark}", c.checks.len())
            }
            _ => format!("checks {mark}"),
        }
    }
}
