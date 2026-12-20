//! The right inspector. Changes: the job's file tree and a syntax-coloured diff, virtualized (one fixed-height row per
//! line, so any size scrolls at frame rate) or wrapped; a press on a line leaves a note, and the notes go to the crew
//! as one message (the NotesTray). Checks & Terminal: the PR's CI checks with their logs, and the job's
//! run_background jobs with their live output and Stop.

use crate::cockpit::{Cockpit, OpenFile, Tab};
use crate::theme::{MONO, Theme, size};
use crate::ui::{self, Tone, icon};
use daemon_client::diff::{self, Row, RowKind};
use daemon_client::highlight::{self, Lang};
use daemon_client::meta;
use gpui::{AnyElement, Context, FontWeight, HighlightStyle, IntoElement, ParentElement, SharedString, Styled, StyledText, Window, div, prelude::*, px, uniform_list};

pub const INSPECTOR_W: f32 = 520.;
const ROW_H: f32 = 20.;

fn code_line(text: &str, lang: Lang, t: &Theme) -> StyledText {
    let mut start = 0;
    let mut hl = Vec::new();
    for (end, tok) in highlight::line(text, lang) {
        if tok != highlight::Tok::Plain {
            hl.push((start..end, HighlightStyle { color: Some(t.tok(tok)), ..Default::default() }));
        }
        start = end;
    }
    // Tabs show as four spaces.
    let shown = text.replace('\t', "    ");
    if shown.len() != text.len() {
        return StyledText::new(shown);
    }
    StyledText::new(text.to_string()).with_highlights(hl)
}

impl Cockpit {
    fn diff_row(&mut self, i: usize, row: &Row, lang: Lang, noted: bool, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let (bg, sign, sign_c) = match row.kind {
            RowKind::Added => (Some(t.tint(t.add, 0.12)), "+", t.add),
            RowKind::Removed => (Some(t.tint(t.del, 0.12)), "−", t.del),
            _ => (None, " ", t.ink4),
        };
        let num = |n: Option<u32>| div().w(px(38.)).flex_none().text_right().pr(px(6.)).text_color(t.ink4).child(n.map(|n| n.to_string()).unwrap_or_default());
        if row.kind == RowKind::Hunk {
            return div()
                .id(SharedString::from(format!("row-{i}")))
                .h(px(ROW_H + 6.))
                .px(px(10.))
                .flex()
                .items_center()
                .bg(t.raised)
                .text_color(t.ink3)
                .font_family(MONO)
                .text_size(px(size::TIME))
                .truncate()
                .child(row.text.clone())
                .into_any_element();
        }
        let r = row.clone();
        let hover = t.hover;
        div()
            .id(SharedString::from(format!("row-{i}")))
            .when(!self.wrap, |d| d.h(px(ROW_H)))
            .when(self.wrap, |d| d.min_h(px(ROW_H)))
            .w_full()
            .flex()
            .font_family(MONO)
            .text_size(px(size::TIME))
            .line_height(px(ROW_H))
            .when_some(bg, |d, bg| d.bg(bg))
            .hover(move |s| s.bg(hover))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, window, cx| this.start_note(&r, window, cx)))
            .child(div().w(px(3.)).flex_none().when(noted, |d| d.bg(t.accent)))
            .child(num(row.old))
            .child(num(row.new))
            .child(div().w(px(14.)).flex_none().text_color(sign_c).child(sign))
            .child(div().flex_1().min_w_0().text_color(t.ink).when(!self.wrap, |d| d.whitespace_nowrap().overflow_hidden()).child(code_line(&row.text, lang, &t)))
            .into_any_element()
    }

    fn render_changes(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let Some(task) = self.task().cloned() else {
            return div().p(px(16.)).text_size(px(size::SMALL)).text_color(t.ink3).child("Open a job to see its changes.").into_any_element();
        };
        if let Some(e) = self.changes.err() {
            return div().p(px(16.)).text_size(px(size::SMALL)).text_color(t.del).child(e.to_string()).into_any_element();
        }
        let Some(changes) = self.changes.ok().cloned() else {
            return div().p(px(16.)).text_size(px(size::SMALL)).text_color(t.ink3).child("Reading the changes…").into_any_element();
        };
        let files: usize = changes.repos.iter().map(|r| r.files.len()).sum();
        if files == 0 {
            return div()
                .p(px(16.))
                .text_size(px(size::SMALL))
                .text_color(t.ink3)
                .child(if task.has_changes == Some(false) { "Nothing to review: this job changed no files." } else { "No changes yet." })
                .into_any_element();
        }

        // The file tree, per repo.
        let mut tree = div().id("file-tree").flex_none().max_h(px(220.)).overflow_y_scroll().py(px(6.)).flex().flex_col();
        for r in &changes.repos {
            if changes.repos.len() > 1 {
                tree = tree.child(div().px(px(12.)).pt(px(6.)).child(ui::label(r.folder_name.clone(), &t)));
            }
            let paths: Vec<&str> = r.files.iter().map(|f| f.path.as_str()).collect();
            for row in diff::tree(&paths) {
                let pad = px(12. + row.depth as f32 * 14.);
                match row.file {
                    None => {
                        tree = tree.child(div().pl(pad).h(px(24.)).flex().items_center().gap(px(6.)).text_size(px(size::PILL)).text_color(t.ink3).child(icon("folder", 12., t.ink4)).child(row.name))
                    }
                    Some(fi) => {
                        let f = &r.files[fi];
                        let open = OpenFile { folder: r.folder_name.clone(), path: f.path.clone() };
                        let on = self.file.as_ref() == Some(&open);
                        let hover = t.hover;
                        let status_c = match f.status.as_deref() {
                            Some("A") => t.add,
                            Some("D") => t.del,
                            _ => t.ink3,
                        };
                        tree = tree.child(
                            div()
                                .id(SharedString::from(format!("file-{}-{}", r.folder_name, f.path)))
                                .mx(px(6.))
                                .pl(pad - px(6.))
                                .pr(px(10.))
                                .h(px(26.))
                                .rounded_full()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .cursor_pointer()
                                .when(on, |d| d.bg(t.hover))
                                .when(!on, move |d| d.hover(move |s| s.bg(hover)))
                                .on_click(cx.listener(move |this, _, _, cx| this.open_file(open.clone(), cx)))
                                .child(icon("file", 12., status_c))
                                .child(div().flex_1().min_w_0().text_size(px(size::PILL)).text_color(t.ink).truncate().child(row.name))
                                .child(div().text_size(px(size::TIME)).text_color(t.add).child(format!("+{}", f.added)))
                                .child(div().text_size(px(size::TIME)).text_color(t.del).child(format!("−{}", f.removed))),
                        );
                    }
                }
            }
        }

        // The open file's diff.
        let path = self.file.as_ref().map(|f| f.path.clone()).unwrap_or_default();
        let lang = Lang::of(&path);
        let head = div()
            .h(px(36.))
            .flex_none()
            .px(px(12.))
            .flex()
            .items_center()
            .gap(px(8.))
            .bg(t.rail)
            .child(div().flex_1().min_w_0().font_family(MONO).text_size(px(size::TIME)).text_color(t.ink2).truncate().child(path.clone()))
            .child(
                div()
                    .id("wrap-toggle")
                    .h(px(24.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(t.raised)
                    .hover(move |s| s.bg(t.hover))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(px(size::TIME))
                    .text_color(t.ink2)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.wrap = !this.wrap;
                        cx.notify();
                    }))
                    .child(icon("wrap", 12., t.ink3))
                    .child(if self.wrap { "Wrap" } else { "Scroll" }),
            );

        let body: AnyElement = match (&self.diff.value, self.diff.loading()) {
            (Some(Err(e)), _) => div().p(px(12.)).text_size(px(size::SMALL)).text_color(t.del).child(e.clone()).into_any_element(),
            (Some(Ok(rows)), _) if rows.is_empty() => div().p(px(12.)).text_size(px(size::SMALL)).text_color(t.ink3).child("A binary file, or nothing to show.").into_any_element(),
            (Some(Ok(rows)), _) => {
                let rows = rows.clone();
                let noted: Vec<u32> = self.job_notes().iter().filter(|n| n.path == path).map(|n| n.line).collect();
                if self.wrap {
                    // Wrapped rows differ in height: drawn in full (diffs are cut to a readable size by the daemon).
                    let mut list = div().id("diff-wrapped").flex_1().min_h_0().overflow_y_scroll().flex().flex_col();
                    for (i, r) in rows.iter().enumerate() {
                        let n = r.anchor().is_some_and(|(_, l)| noted.contains(&l));
                        list = list.child(self.diff_row(i, r, lang, n, cx));
                    }
                    list.into_any_element()
                } else {
                    let count = rows.len();
                    uniform_list(
                        "diff-rows",
                        count,
                        cx.processor(move |this, range: std::ops::Range<usize>, _window, cx| {
                            range
                                .map(|i| {
                                    let r = &rows[i];
                                    let n = r.anchor().is_some_and(|(_, l)| noted.contains(&l));
                                    this.diff_row(i, r, lang, n, cx)
                                })
                                .collect::<Vec<_>>()
                        }),
                    )
                    .track_scroll(&self.diff_scroll)
                    .flex_1()
                    .min_h_0()
                    .into_any_element()
                }
            }
            _ => div().p(px(12.)).text_size(px(size::SMALL)).text_color(t.ink3).child("Loading the diff…").into_any_element(),
        };

        div().flex_1().min_h_0().flex().flex_col().child(tree).child(head).child(body).child(self.render_notes_tray(window, cx)).into_any_element()
    }

    /// The notes waiting to go, the one being written, and Send.
    fn render_notes_tray(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let notes = self.job_notes().to_vec();
        let mut tray = div().flex_none().flex().flex_col().gap(px(6.)).p(px(10.)).bg(t.rail);
        if notes.is_empty() && self.noting.is_none() {
            return tray.child(div().text_size(px(size::TIME)).text_color(t.ink4).child("Press a line to leave a note. Notes go to the crew together."));
        }
        for (i, n) in notes.iter().enumerate() {
            tray = tray.child(
                div()
                    .flex()
                    .items_start()
                    .gap(px(8.))
                    .text_size(px(size::TIME))
                    .child(div().text_color(t.accent).child(format!("{}.", i + 1)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(div().text_color(t.ink3).truncate().child(format!("{}, line {}", n.path, n.line)))
                            .child(div().text_color(t.ink).child(n.body.clone())),
                    )
                    .child(ui::icon_button(SharedString::from(format!("drop-note-{i}")), "x", "Remove", &t).size(px(22.)).on_click(cx.listener(move |this, _, _, cx| this.drop_note(i, cx)))),
            );
        }
        if let Some((n, input)) = &self.noting {
            tray = tray.child(
                div()
                    .rounded(px(14.))
                    .bg(t.raised)
                    .p(px(8.))
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(div().text_size(px(size::TIME)).text_color(t.ink3).truncate().child(format!("{}, line {} · Enter adds it, Esc cancels", n.path, n.line)))
                    .child(div().text_size(px(size::SMALL)).line_height(px(20.)).child(input.clone())),
            );
        }
        if !notes.is_empty() {
            tray = tray.child(
                div().flex().gap(px(6.)).child(ui::spacer()).child(
                    ui::button("send-notes", format!("Send {} note{}", notes.len(), if notes.len() == 1 { "" } else { "s" }), Tone::Primary, &t)
                        .on_click(cx.listener(|this, _, window, cx| this.send_notes(window, cx))),
                ),
            );
        }
        tray
    }

    fn render_checks(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let Some(task) = self.task().cloned() else {
            return div().p(px(16.)).text_size(px(size::SMALL)).text_color(t.ink3).child("Open a job to see its checks and terminal.").into_any_element();
        };
        let mut col = div().id("checks").flex_1().min_h_0().overflow_y_scroll().p(px(12.)).flex().flex_col().gap(px(10.));

        // CI checks on the PR.
        col = col.child(ui::label("Checks", &t));
        match meta::main_pr(&self.snap, &task.id).cloned() {
            None => col = col.child(div().text_size(px(size::SMALL)).text_color(t.ink3).child("No pull request yet.")),
            Some(pr) => {
                if let Some(e) = self.checks.err() {
                    col = col.child(div().text_size(px(size::SMALL)).text_color(t.del).child(e.to_string()));
                } else if let Some(c) = self.checks.ok().cloned() {
                    if c.checks.is_empty() {
                        col = col.child(div().text_size(px(size::SMALL)).text_color(t.ink3).child("No checks on the latest commit."));
                    }
                    for (i, ch) in c.checks.iter().enumerate() {
                        let (mark, color) = match ch.state.as_str() {
                            "pass" => ("check", t.add),
                            "fail" => ("x", t.del),
                            "running" | "queued" => ("half", t.wait),
                            _ => ("ring", t.ink3),
                        };
                        let job = ch.job;
                        let pr_id = pr.id.clone();
                        let open = job.is_some_and(|j| self.check_log.key == format!("{pr_id}:{j}"));
                        let hover = t.hover;
                        col = col.child(
                            div()
                                .id(SharedString::from(format!("check-{i}")))
                                .px(px(10.))
                                .py(px(7.))
                                .rounded(px(12.))
                                .bg(t.raised)
                                .when(job.is_some(), move |d| d.cursor_pointer().hover(move |s| s.bg(hover)))
                                .when_some(job, |d, j| d.on_click(cx.listener(move |this, _, _, cx| this.open_check_log(pr_id.clone(), j, cx))))
                                .flex()
                                .items_center()
                                .gap(px(8.))
                                .child(icon(mark, 13., color))
                                .child(div().flex_1().min_w_0().text_size(px(size::SMALL)).text_color(t.ink).truncate().child(ch.name.clone()))
                                .children(ch.app.clone().map(|a| div().text_size(px(size::TIME)).text_color(t.ink3).child(a)))
                                .when(job.is_some(), |d| d.child(icon(if open { "chevron-down" } else { "chevron-right" }, 12., t.ink3))),
                        );
                        if open {
                            let body = match (&self.check_log.value, self.check_log.loading()) {
                                (Some(Ok(text)), _) => text.lines().rev().take(400).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n"),
                                (Some(Err(e)), _) => e.clone(),
                                _ => "Loading the log…".into(),
                            };
                            col = col.child(div().rounded(px(12.)).bg(t.rail).p(px(10.)).font_family(MONO).text_size(px(size::TIME)).line_height(px(17.)).text_color(t.ink2).child(body));
                        }
                    }
                } else {
                    col = col.child(div().text_size(px(size::SMALL)).text_color(t.ink3).child("Asking the host…"));
                }
            }
        }

        // The job's background jobs (run_background): live output and Stop.
        col = col.child(div().pt(px(6.)).child(ui::label("Terminal", &t)));
        let jobs: Vec<_> = self.snap.task_jobs(&task.id).cloned().collect();
        if jobs.is_empty() {
            col = col.child(div().text_size(px(size::SMALL)).text_color(t.ink3).child("No background jobs. Long builds and test runs the crew starts show here as they run."));
        }
        for j in jobs.iter().rev() {
            let running = j.status == "running";
            let (word, color) = match j.status.as_str() {
                "running" => ("Running".to_string(), t.wait),
                "done" => ("Done".to_string(), t.add),
                "failed" => (format!("Failed{}", j.exit_code.map(|c| format!(" ({c})")).unwrap_or_default()), t.del),
                other => (other.to_string(), t.ink3),
            };
            let jid = j.id.clone();
            col = col.child(
                div()
                    .rounded(px(14.))
                    .bg(t.raised)
                    .overflow_hidden()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .px(px(10.))
                            .py(px(8.))
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(icon("terminal", 13., t.ink3))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .child(div().text_size(px(size::SMALL)).font_weight(FontWeight::MEDIUM).text_color(t.ink).truncate().child(j.label.clone()))
                                    .child(div().font_family(MONO).text_size(px(size::TIME)).text_color(t.ink3).truncate().child(j.command.clone())),
                            )
                            .child(ui::pill(word, color, t.sheet))
                            .when(running, |d| {
                                d.child(
                                    ui::button(SharedString::from(format!("stop-job-{}", j.id)), "Stop job", Tone::Plain, &t)
                                        .on_click(cx.listener(move |this, _, _, cx| this.stop_job(jid.clone(), cx))),
                                )
                            }),
                    )
                    .children(
                        j.tail
                            .clone()
                            .filter(|s| !s.trim().is_empty())
                            .map(|tail| div().bg(t.rail).px(px(10.)).py(px(8.)).font_family(MONO).text_size(px(size::TIME)).line_height(px(17.)).text_color(t.ink2).child(tail)),
                    ),
            );
        }
        col.into_any_element()
    }

    pub fn render_inspector(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let files = self.changes.ok().map(|c| c.repos.iter().map(|r| r.files.len()).sum::<usize>()).unwrap_or(0);
        let jobs = self.task().map(|task| self.snap.task_jobs(&task.id).filter(|j| j.status == "running").count()).unwrap_or(0);
        let tab = |id: &'static str, label: String, on: bool| {
            let hover = t.hover;
            div()
                .id(id)
                .h(px(28.))
                .px(px(12.))
                .rounded_full()
                .flex()
                .items_center()
                .text_size(px(size::PILL))
                .cursor_pointer()
                .when(on, |d| d.bg(t.hover).text_color(t.ink))
                .when(!on, move |d| d.text_color(t.ink3).hover(move |s| s.bg(hover)))
                .child(label)
        };
        let body = match self.tab {
            Tab::Changes => self.render_changes(window, cx),
            Tab::Checks => self.render_checks(cx),
        };
        div()
            .w(px(INSPECTOR_W))
            .flex_none()
            .h_full()
            .bg(t.sheet)
            .border_l(px(1.))
            .border_color(t.rail)
            .flex()
            .flex_col()
            .child(
                div()
                    .h(px(52.))
                    .flex_none()
                    .px(px(10.))
                    .bg(t.rail)
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .child(tab("tab-changes", if files > 0 { format!("Changes {files}") } else { "Changes".into() }, self.tab == Tab::Changes).on_click(cx.listener(|this, _, _, cx| {
                        this.tab = Tab::Changes;
                        cx.notify();
                    })))
                    .child(tab("tab-checks", if jobs > 0 { format!("Checks & Terminal · {jobs} running") } else { "Checks & Terminal".into() }, self.tab == Tab::Checks).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.tab = Tab::Checks;
                            cx.notify();
                        },
                    ))),
            )
            .child(body)
    }
}
