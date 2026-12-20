//! The centre pane: a compact turn log (no bubbles) with streaming Markdown and code blocks with Copy, folded tool
//! traces, the Fixed and left checklist, [!CHOOSE] and permission cards, Next steps, and the composer with its
//! completions, queued messages, model chip and Stop.

use crate::cockpit::{Cockpit, short};
use crate::theme::{MONO, Theme, size};
use crate::ui::{self, Tone, icon};
use daemon_client::reply::{self, Block, Inline};
use daemon_client::{Message, Task, TaskStatus};
use gpui::{AnyElement, Context, Div, FontWeight, HighlightStyle, IntoElement, ParentElement, SharedString, Styled, StyledText, Window, div, img, prelude::*, px};

/// Paragraph text with `code` and **bold** marked.
fn rich(text: &str, t: &Theme) -> StyledText {
    let mut s = String::new();
    let mut hl = Vec::new();
    for span in reply::inline(text) {
        let start = s.len();
        match span {
            Inline::Text(x) => s.push_str(&x),
            Inline::Bold(x) => {
                s.push_str(&x);
                hl.push((start..s.len(), HighlightStyle { font_weight: Some(FontWeight::SEMIBOLD), ..Default::default() }));
            }
            Inline::Code(x) => {
                s.push_str(&x);
                hl.push((start..s.len(), HighlightStyle { color: Some(t.syntax.function), background_color: Some(t.raised), ..Default::default() }));
            }
        }
    }
    StyledText::new(s).with_highlights(hl)
}

impl Cockpit {
    /// A reply's blocks. `live` marks the last open [!CHOOSE] card as answerable.
    fn blocks(&mut self, id: &str, text: &str, answerable: bool, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let mut out = div().flex().flex_col().gap(px(8.)).text_size(px(size::BODY)).text_color(t.ink).line_height(px(22.));
        for (bi, b) in reply::blocks(text).into_iter().enumerate() {
            let key = format!("{id}-{bi}");
            let el: AnyElement = match b {
                Block::Heading(level, h) => div().pt(px(4.)).text_size(px(if level <= 2 { size::LEAD } else { size::BODY })).font_weight(FontWeight::SEMIBOLD).child(rich(&h, &t)).into_any_element(),
                Block::Paragraph(p) => div().child(rich(&p, &t)).into_any_element(),
                Block::List(items) => div()
                    .flex()
                    .flex_col()
                    .gap(px(4.))
                    .children(items.into_iter().map(|i| div().flex().gap(px(8.)).child(div().text_color(t.ink3).child("•")).child(div().flex_1().child(rich(&i, &t)))))
                    .into_any_element(),
                Block::Quote(q) => div().pl(px(12.)).border_l(px(2.)).border_color(t.edge).text_color(t.ink2).child(rich(&q, &t)).into_any_element(),
                Block::Rule => div().h(px(1.)).bg(t.edge).into_any_element(),
                Block::Code { lang, text: code } => {
                    let copy = code.clone();
                    div()
                        .rounded(px(12.))
                        .bg(t.raised)
                        .overflow_hidden()
                        .child(
                            div()
                                .h(px(28.))
                                .px(px(12.))
                                .flex()
                                .items_center()
                                .text_size(px(size::TIME))
                                .text_color(t.ink3)
                                .child(if lang.is_empty() { "code".to_string() } else { lang })
                                .child(ui::spacer())
                                .child(
                                    div()
                                        .id(SharedString::from(format!("copy-{key}")))
                                        .flex()
                                        .items_center()
                                        .gap(px(4.))
                                        .px(px(8.))
                                        .h(px(22.))
                                        .rounded_full()
                                        .cursor_pointer()
                                        .hover(move |s| s.bg(t.hover))
                                        .on_click(cx.listener(move |this, _, _, cx| this.copy(&copy, "the code", cx)))
                                        .child(icon("copy", 12., t.ink3))
                                        .child("Copy"),
                                ),
                        )
                        .child(div().px(px(12.)).pb(px(10.)).font_family(MONO).text_size(px(size::PILL)).line_height(px(19.)).text_color(t.ink).child(code))
                        .into_any_element()
                }
                Block::Choose { question, options } => {
                    let mut card = div().rounded(px(16.)).bg(t.raised).p(px(12.)).flex().flex_col().gap(px(8.)).child(div().font_weight(FontWeight::SEMIBOLD).child(question));
                    for (oi, o) in options.into_iter().enumerate() {
                        let label = o.label.clone();
                        let hover = t.hover;
                        card = card.child(
                            div()
                                .id(SharedString::from(format!("choose-{key}-{oi}")))
                                .px(px(12.))
                                .py(px(8.))
                                .rounded(px(12.))
                                .bg(t.sheet)
                                .when(answerable, move |d| d.cursor_pointer().hover(move |s| s.bg(hover)))
                                .when(answerable, |d| d.on_click(cx.listener(move |this, _, _, cx| this.say_to_job(&label, cx))))
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(
                                    div()
                                        .flex()
                                        .gap(px(6.))
                                        .items_center()
                                        .child(div().font_weight(FontWeight::MEDIUM).child(o.label.clone()))
                                        .when(o.recommended, |d| d.child(ui::pill("Recommended", t.accent, t.tint(t.accent, 0.14)))),
                                )
                                .when(!o.line.is_empty(), |d| d.child(div().text_size(px(size::SMALL)).text_color(t.ink2).child(o.line.clone()))),
                        );
                    }
                    card.into_any_element()
                }
                Block::Next(steps) => div()
                    .flex()
                    .flex_wrap()
                    .gap(px(6.))
                    .children(steps.into_iter().enumerate().map(|(si, s)| {
                        let words = s.clone();
                        ui::button(SharedString::from(format!("next-{key}-{si}")), s, if si == 0 { Tone::Primary } else { Tone::Plain }, &t)
                            .on_click(cx.listener(move |this, _, _, cx| this.say_to_job(&words, cx)))
                    }))
                    .into_any_element(),
                Block::Callout { kind, title, text } => {
                    let warn = kind == "WARNING" || kind == "CAUTION";
                    div()
                        .rounded(px(12.))
                        .p(px(10.))
                        .bg(if warn { t.tint(t.wait, 0.12) } else { t.raised })
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .when(!title.is_empty(), |d| d.child(div().font_weight(FontWeight::SEMIBOLD).text_color(if warn { t.waitink } else { t.ink }).child(title)))
                        .when(!text.is_empty(), |d| d.child(div().text_color(t.ink2).child(rich(&text, &t))))
                        .into_any_element()
                }
            };
            out = out.child(el);
        }
        out
    }

    fn turn(&mut self, m: &Message, last_reply: bool, cx: &mut Context<Self>) -> Option<AnyElement> {
        let t = self.theme;
        if m.quiet == Some(true) {
            return None;
        }
        let row = div().w_full().flex().gap(px(12.));
        let gutter = |label: &str, color| div().w(px(44.)).flex_none().pt(px(2.)).text_size(px(size::TIME)).text_color(color).child(label.to_string());
        Some(match m.role.as_str() {
            "user" => row
                .child(gutter("You", t.ink3))
                .child(div().flex_1().min_w_0().px(px(12.)).py(px(8.)).rounded(px(12.)).bg(t.raised).text_size(px(size::BODY)).text_color(t.ink).child(m.text.clone()))
                .into_any_element(),
            "assistant" if m.progress == Some(true) => row.child(gutter("", t.ink3)).child(div().flex_1().text_size(px(size::SMALL)).text_color(t.ink2).child(rich(&m.text, &t))).into_any_element(),
            "assistant" => {
                let by = m.by.as_ref().map(|b| b.label.clone().unwrap_or_else(|| b.model.clone())).filter(|s| !s.is_empty());
                let body = self.blocks(&m.id, &m.text, last_reply, cx);
                row.child(gutter("Crew", t.accent))
                    .child(div().flex_1().min_w_0().flex().flex_col().gap(px(4.)).child(body).children(by.map(|b| div().text_size(px(size::TIME)).text_color(t.ink4).child(b))))
                    .into_any_element()
            }
            "run" => {
                let run = m.run.as_ref()?;
                let steps: usize = run.phases.iter().map(|p| p.step_count.map(|n| n as usize).unwrap_or(p.steps.len())).sum();
                let secs = ((run.ended_at.unwrap_or_else(crate::rail::now_ms) - run.started_at) / 1000.).max(0.);
                let took = if secs >= 90. { format!("{}m", (secs / 60.).round()) } else { format!("{}s", secs.round()) };
                let live = run.live;
                let head = match (live, run.cut.as_deref()) {
                    (true, _) => run.phases.iter().find(|p| p.state == "live").map(|p| p.title.clone()).unwrap_or_else(|| "Working".into()),
                    (false, Some("stopped")) => format!("Stopped after {took}"),
                    (false, Some(_)) => format!("Cut off after {took}"),
                    _ => format!("Worked for {took}"),
                };
                let open = self.open_runs.contains(&m.id);
                let id = m.id.clone();
                let mut trace = div().flex_1().min_w_0().flex().flex_col().gap(px(4.)).child(
                    div()
                        .id(SharedString::from(format!("run-{}", m.id)))
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .cursor_pointer()
                        .text_size(px(size::SMALL))
                        .text_color(if live { t.accent } else { t.ink3 })
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.open_runs.remove(&id) {
                                this.open_runs.insert(id.clone());
                            }
                            this.set_stick_bottom(false);
                            cx.notify();
                        }))
                        .child(icon(if open { "chevron-down" } else { "chevron-right" }, 12., t.ink3))
                        .child(head)
                        .child(div().text_color(t.ink4).child(format!("{steps} step{}", if steps == 1 { "" } else { "s" }))),
                );
                if open {
                    for p in &run.phases {
                        trace = trace.child(
                            div()
                                .pl(px(18.))
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(div().text_size(px(size::SMALL)).text_color(if p.state == "live" { t.accent } else { t.ink2 }).child(p.title.clone()))
                                .children(p.steps.iter().map(|s| div().pl(px(10.)).font_family(MONO).text_size(px(size::TIME)).text_color(t.ink3).truncate().child(s.clone()))),
                        );
                    }
                }
                row.child(gutter("", t.ink3)).child(trace).into_any_element()
            }
            "artifact" => {
                let file = m.attachments.first().cloned();
                let mime = file.as_ref().map(|f| f.mime.clone()).unwrap_or_default();
                let name = file.as_ref().map(|f| f.name.clone()).unwrap_or_default();
                let kind = if mime.starts_with("image/") {
                    "Image"
                } else if mime.contains("html") || name.ends_with(".html") {
                    "Page"
                } else {
                    "Document"
                };
                let mut card = div().flex_1().min_w_0().rounded(px(16.)).bg(t.raised).p(px(12.)).flex().flex_col().gap(px(8.)).child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(icon(if kind == "Image" { "image" } else { "file" }, 14., t.ink2))
                        .child(div().flex_1().min_w_0().font_weight(FontWeight::MEDIUM).text_color(t.ink).truncate().child(m.text.clone()))
                        .child(div().text_size(px(size::TIME)).text_color(t.ink3).child(kind)),
                );
                match kind {
                    "Image" => {
                        self.load_artifact(m, cx);
                        match self.images.get(&m.id).and_then(|l| l.ok().cloned()) {
                            Some(image) => card = card.child(img(image).max_h(px(320.)).w_full().object_fit(gpui::ObjectFit::Contain).rounded(px(10.))),
                            None => card = card.child(div().text_size(px(size::SMALL)).text_color(t.ink3).child("Loading the picture…")),
                        }
                    }
                    "Document" => {
                        self.load_artifact(m, cx);
                        if let Some(doc) = self.docs.get(&m.id).and_then(|l| l.ok().cloned()) {
                            let body = self.blocks(&format!("doc-{}", m.id), &doc, false, cx);
                            card = card.child(div().max_h(px(420.)).overflow_hidden().child(body));
                        }
                    }
                    _ => {
                        let msg = m.clone();
                        card = card.child(
                            div()
                                .flex()
                                .gap(px(6.))
                                .child(
                                    ui::button(SharedString::from(format!("preview-{}", m.id)), "Open preview", Tone::Primary, &t)
                                        .on_click(cx.listener(move |this, _, _, cx| this.open_preview(&msg, cx))),
                                )
                                .child(div().text_size(px(size::TIME)).text_color(t.ink3).pt(px(6.)).child("Opens in its own window, where you can pin notes.")),
                        );
                    }
                }
                row.child(gutter("", t.ink3)).child(card).into_any_element()
            }
            "card" | "form" | "image" | "memory" | "data" | "access" | "talk" | "routine" => {
                let text = reply::plain_line(&m.text);
                if text.is_empty() {
                    return None;
                }
                row.child(gutter("", t.ink3)).child(div().flex_1().text_size(px(size::SMALL)).text_color(t.ink3).truncate().child(text)).into_any_element()
            }
            _ => {
                let text = reply::plain_line(&m.text);
                if text.is_empty() {
                    return None;
                }
                row.child(gutter("", t.ink3)).child(div().flex_1().text_size(px(size::SMALL)).text_color(t.ink3).child(text)).into_any_element()
            }
        })
    }

    fn checklist(&self, task: &Task) -> Option<Div> {
        let t = self.theme;
        if task.checklist.is_empty() {
            return None;
        }
        let done = task.checklist.iter().filter(|c| c.done).count();
        Some(
            div()
                .rounded(px(16.))
                .bg(t.raised)
                .p(px(12.))
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .child(ui::label("Fixed and left", &t))
                        .child(ui::spacer())
                        .child(div().text_size(px(size::TIME)).text_color(t.ink3).child(format!("{done}/{}", task.checklist.len()))),
                )
                .children(task.checklist.iter().map(|c| {
                    div()
                        .flex()
                        .gap(px(8.))
                        .items_center()
                        .text_size(px(size::SMALL))
                        .child(if c.done { icon("check", 13., t.add) } else { icon("ring", 13., t.ink4) })
                        .child(div().text_color(if c.done { t.ink2 } else { t.ink }).child(c.text.clone()))
                })),
        )
    }

    pub fn render_session(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let task = if self.new_job { None } else { self.task().cloned() };
        let mut log = div().flex().flex_col().gap(px(14.)).px(px(20.)).py(px(16.)).max_w(px(860.)).w_full().mx_auto();

        match &task {
            None => {
                let crew = self.crew.as_ref().and_then(|c| self.snap.project(c)).map(|p| p.name.clone());
                log = log.child(
                    div()
                        .pt(px(80.))
                        .flex()
                        .flex_col()
                        .items_center()
                        .gap(px(12.))
                        .child(ui::cat(56., t.accent))
                        .child(div().text_size(px(size::TITLE)).font_weight(FontWeight::SEMIBOLD).text_color(t.ink).child(match &crew {
                            Some(c) => format!("What should {c} build?"),
                            None => "Connect a crew to a repo to start".to_string(),
                        }))
                        .child(div().text_size(px(size::SMALL)).text_color(t.ink3).child("Describe the change. The crew starts a job on its own branch and worktree.")),
                );
            }
            Some(task) => {
                if let Some(c) = self.checklist(task) {
                    log = log.child(c);
                }
                let msgs: Vec<Message> = self.snap.task_messages(&task.id).cloned().collect();
                let last_reply = msgs.iter().rposition(|m| m.role == "assistant" && m.progress != Some(true));
                let last_user = msgs.iter().rposition(|m| m.role == "user");
                for (i, m) in msgs.iter().enumerate() {
                    // A pick card stays open until you answer (a message after it) or the crew writes again.
                    let answerable = Some(i) == last_reply && last_user.is_none_or(|u| u < i);
                    if let Some(el) = self.turn(m, answerable, cx) {
                        log = log.child(el);
                    }
                }
                let have: std::collections::HashSet<&str> = msgs.iter().map(|m| m.id.as_str()).collect();
                if let Some(live) = self.live.for_key(&format!("task:{}", task.id), |id| have.contains(id)).cloned() {
                    let body = self.blocks("live", &live.text, false, cx);
                    log = log.child(
                        div()
                            .w_full()
                            .flex()
                            .gap(px(12.))
                            .child(div().w(px(44.)).flex_none().pt(px(2.)).text_size(px(size::TIME)).text_color(t.accent).child("Crew"))
                            .child(div().flex_1().min_w_0().child(body)),
                    );
                } else if task.status == TaskStatus::Working {
                    let line = task.app_step.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| reply::plain_line(&task.line));
                    log = log.child(div().pl(px(56.)).text_size(px(size::SMALL)).text_color(t.accent).child(if line.is_empty() { "Working…".to_string() } else { format!("{line}…") }));
                }
            }
        }

        let scroller = div()
            .id("session-log")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .track_scroll(&self.log_scroll)
            .on_scroll(cx.listener(|this, ev: &gpui::ScrollEvent, _, _| {
                // Scrolling up lets you read; reaching the end follows new turns again.
                let up = ev.delta.pixel_delta(px(20.)).y > px(0.);
                let max = this.log_scroll.max_offset().y;
                let at = -this.log_scroll.offset().y;
                this.set_stick_bottom(!up && at >= max - px(40.));
            }))
            .child(log);

        div().flex_1().min_w_0().h_full().flex().flex_col().bg(t.sheet).child(scroller).child(self.render_dock(task.as_ref(), window, cx))
    }

    /// Everything under the log: a question card, Next steps, queued messages, completions and the composer.
    fn render_dock(&mut self, task: Option<&Task>, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let mut dock = div().flex_none().px(px(20.)).pb(px(14.)).pt(px(6.)).max_w(px(860.)).w_full().mx_auto().flex().flex_col().gap(px(8.));

        if let Some(task) = task {
            if let Some(q) = task.question.clone().filter(|_| task.status == TaskStatus::Needs) {
                let mut card = div().rounded(px(16.)).bg(t.sigsoft).p(px(12.)).flex().flex_col().gap(px(8.)).child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(icon("dot", 12., t.signal))
                        .child(div().text_size(px(size::SMALL)).font_weight(FontWeight::SEMIBOLD).text_color(t.sigink).child("Needs you")),
                );
                card = card.child(div().text_size(px(size::BODY)).text_color(t.ink).child(q.text.clone()));
                if let Some(d) = q.detail.clone() {
                    card = card.child(div().rounded(px(10.)).bg(t.sheet).px(px(10.)).py(px(6.)).font_family(MONO).text_size(px(size::PILL)).text_color(t.ink).child(d));
                }
                let mut opts = div().flex().flex_wrap().gap(px(6.));
                for (i, o) in q.options.iter().enumerate() {
                    let (qq, oo) = (q.clone(), o.clone());
                    opts = opts.child(
                        ui::button(SharedString::from(format!("answer-{i}")), o.clone(), if i == 0 { Tone::Primary } else { Tone::Plain }, &t)
                            .on_click(cx.listener(move |this, _, _, cx| this.answer(&qq, &oo, cx))),
                    );
                }
                dock = dock.child(card.child(opts));
            }
            if task.status == TaskStatus::Ready && !task.next_steps.is_empty() {
                let mut steps = div().flex().flex_wrap().gap(px(6.)).child(div().pt(px(6.)).pr(px(4.)).text_size(px(size::TIME)).text_color(t.ink3).child("Next"));
                for (i, s) in task.next_steps.iter().enumerate() {
                    let words = s.label.clone();
                    steps = steps.child(
                        ui::button(SharedString::from(format!("step-{i}")), s.label.clone(), if i == 0 { Tone::Primary } else { Tone::Plain }, &t)
                            .on_click(cx.listener(move |this, _, _, cx| this.say_to_job(&words, cx))),
                    );
                }
                dock = dock.child(steps);
            }
            let queued: Vec<String> = self.snap.task_queue(&task.id).map(|q| q.text.clone()).collect();
            if !queued.is_empty() {
                dock = dock.child(
                    div()
                        .rounded(px(12.))
                        .bg(t.raised)
                        .px(px(12.))
                        .py(px(8.))
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .child(ui::label(format!("Queued · {}", queued.len()), &t))
                        .children(queued.into_iter().map(|q| div().text_size(px(size::SMALL)).text_color(t.ink2).truncate().child(short(&q, 140)))),
                );
            }
        }

        let notes = self.job_notes().len();
        if notes > 0 {
            dock = dock.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(ui::pill(format!("{notes} note{} on the changes", if notes == 1 { "" } else { "s" }), t.accent, t.tint(t.accent, 0.14)))
                    .child(div().text_size(px(size::TIME)).text_color(t.ink3).child("They go with your next message.")),
            );
        }

        if let Some(c) = self.completion.clone() {
            let mut menu = div().rounded(px(14.)).bg(t.raised).p(px(4.)).flex().flex_col();
            for (i, (insert, detail)) in c.items.iter().enumerate() {
                let on = i == c.sel;
                menu = menu.child(
                    div()
                        .id(SharedString::from(format!("complete-{i}")))
                        .px(px(10.))
                        .py(px(6.))
                        .rounded(px(10.))
                        .when(on, |d| d.bg(t.hover))
                        .cursor_pointer()
                        .flex()
                        .gap(px(10.))
                        .on_click(cx.listener(move |this, _, window, cx| this.accept_completion(i, window, cx)))
                        .child(div().font_family(MONO).text_size(px(size::PILL)).text_color(t.ink).child(insert.trim().to_string()))
                        .child(div().flex_1().min_w_0().text_size(px(size::TIME)).text_color(t.ink3).truncate().child(detail.clone())),
                );
            }
            dock = dock.child(menu);
        }
        if self.model_menu {
            dock = dock.child(self.render_model_menu(cx));
        }

        // The composer: model chip, the growing text, Stop while a turn runs, Send.
        let busy = task.is_some_and(|t| t.busy || t.status == TaskStatus::Working);
        let model = task.map(|t| (t.agent.clone().unwrap_or_else(|| "claude".into()), t.model.clone()));
        let usage = self.snap.usage();
        let pct = model.as_ref().and_then(|(a, _)| usage.get(a)).map(|u| u.fullest(crate::rail::now_ms())).unwrap_or(0.);
        let model_label = model.as_ref().map(|(a, m)| self.model_label(a, m)).unwrap_or_else(|| "Crew's model".into());
        let has_text = !self.composer.read(cx).text().trim().is_empty() || notes > 0;
        let target = if self.new_job || task.is_none() { self.crew.as_ref().and_then(|c| self.snap.project(c)).map(|p| format!("New job · {}", p.name)) } else { None };

        let mut bar = div().flex().items_end().gap(px(8.));
        if task.is_some() {
            bar = bar.child(
                div()
                    .id("model-chip")
                    .h(px(30.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(t.sheet)
                    .hover(move |s| s.bg(t.hover))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .on_click(cx.listener(|this, _, _, cx| this.toggle_model_menu(cx)))
                    .child(div().text_size(px(size::TIME)).text_color(t.ink2).child(model_label))
                    .child(ui::usage_ring(pct, &t))
                    .child(icon("chevron-down", 11., t.ink3)),
            );
        }
        bar = bar.child(div().id("composer-scroll").flex_1().min_w_0().max_h(px(220.)).overflow_y_scroll().py(px(4.)).text_size(px(size::BODY)).line_height(px(22.)).child(self.composer.clone()));
        if busy {
            bar = bar.child(
                div()
                    .id("stop")
                    .size(px(30.))
                    .flex_none()
                    .rounded_full()
                    .bg(t.hover)
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_center()
                    .on_click(cx.listener(|this, _, _, cx| this.stop(cx)))
                    .child(icon("stop", 14., t.ink)),
            );
        }
        let send_bg = if has_text { t.accent } else { t.hover };
        bar = bar.child(
            div()
                .id("send")
                .size(px(30.))
                .flex_none()
                .rounded_full()
                .bg(send_bg)
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_center()
                .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, window, cx| {
                    let interject = ev.modifiers().platform;
                    if this.job_notes().is_empty() {
                        let typed = this.composer.update(cx, |i, cx| i.take(window, cx));
                        this.send_words(typed, interject, cx);
                    } else {
                        this.send_notes(window, cx);
                    }
                }))
                .child(icon("send", 14., if has_text { t.on_accent } else { t.ink3 })),
        );

        let hint = if busy { "Enter queues behind the running turn · ⌘Enter interjects · ⌘. stops" } else { "Enter sends · Shift-Enter for a new line · / for skills · @ for files" };
        dock.child(
            div()
                .rounded(px(20.))
                .bg(t.raised)
                .p(px(6.))
                .pl(px(8.))
                .flex()
                .flex_col()
                .gap(px(2.))
                .children(target.map(|tgt| div().px(px(6.)).pt(px(2.)).text_size(px(size::TIME)).text_color(t.accent).child(tgt)))
                .child(bar),
        )
        .child(div().px(px(10.)).text_size(px(size::TIME)).text_color(t.ink4).child(hint))
    }

    fn model_label(&self, agent: &str, model: &str) -> String {
        if let Some(a) = self.agents.as_ref().and_then(|v| v.agents.iter().find(|x| x.id == agent)) {
            if let Some(m) = a.models.iter().find(|m| m.id == model) {
                return m.label.clone();
            }
        }
        if model.is_empty() { format!("{} default", crate::rail::ai_name(agent)) } else { pretty_model(model) }
    }

    fn render_model_menu(&mut self, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let mut menu = div().id("model-menu").rounded(px(14.)).bg(t.raised).p(px(6.)).max_h(px(320.)).overflow_y_scroll().flex().flex_col().gap(px(2.));
        let Some(view) = self.agents.clone() else {
            return menu.child(div().p(px(8.)).text_size(px(size::SMALL)).text_color(t.ink3).child("Asking your AIs for their models…"));
        };
        let usage = self.snap.usage();
        for a in view.agents.iter().filter(|a| a.ready) {
            let pct = usage.get(&a.id).map(|u| u.fullest(crate::rail::now_ms()));
            menu = menu.child(
                div()
                    .px(px(8.))
                    .pt(px(6.))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .child(ui::label(crate::rail::ai_name(&a.id).to_string(), &t))
                    .children(pct.map(|p| div().text_size(px(size::TIME)).text_color(t.ink4).child(format!("{}% used", p.round() as i64)))),
            );
            for m in a.models.iter().filter(|m| m.older != Some(true)) {
                let (agent, model) = (a.id.clone(), m.id.clone());
                menu = menu.child(
                    div()
                        .id(SharedString::from(format!("model-{}-{}", a.id, m.id)))
                        .px(px(10.))
                        .py(px(6.))
                        .rounded(px(10.))
                        .cursor_pointer()
                        .hover(move |s| s.bg(t.hover))
                        .text_size(px(size::SMALL))
                        .text_color(t.ink)
                        .on_click(cx.listener(move |this, _, _, cx| this.pick_model(agent.clone(), model.clone(), cx)))
                        .child(m.label.clone()),
                );
            }
        }
        menu
    }
}

/// "claude-opus-5-5" → "Opus 5.5", "gpt-5.2-codex" → "Gpt 5.2 codex": a readable name until the AI's own list arrives.
pub fn pretty_model(id: &str) -> String {
    let parts: Vec<&str> = id.trim_start_matches("claude-").split('-').filter(|p| !p.is_empty()).collect();
    let mut words: Vec<String> = Vec::new();
    for p in parts {
        let numeric = p.chars().all(|c| c.is_ascii_digit());
        match words.last_mut() {
            Some(last) if numeric && last.chars().next().is_some_and(|c| c.is_ascii_digit()) && !last.contains('.') => {
                last.push('.');
                last.push_str(p);
            }
            _ => words.push(p.to_string()),
        }
    }
    let mut out = words.join(" ");
    if let Some(f) = out.get(0..1) {
        out = f.to_uppercase() + &out[1..];
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn model_ids_read_as_names() {
        assert_eq!(super::pretty_model("claude-opus-5-5"), "Opus 5.5");
        assert_eq!(super::pretty_model("claude-haiku-5-5"), "Haiku 5.5");
        assert_eq!(super::pretty_model("gpt-5.2"), "Gpt 5.2");
    }
}
