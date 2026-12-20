//! Small shared pieces: icons, status marks, round buttons and pills. The owner's rules (design/rules.md): every
//! clickable thing is round (circle icon buttons, capsule text buttons), depth comes from tone steps rather than
//! lines, selected things use the hover tone, Needs you is the only yellow, Ready is a hollow ring and Resolved the
//! green check.

use crate::theme::{Theme, size};
use daemon_client::TaskStatus;
use gpui::{Div, ElementId, Hsla, IntoElement, ParentElement, SharedString, Stateful, Styled, div, prelude::*, px, svg};

pub fn icon(name: &str, s: f32, color: Hsla) -> gpui::Svg {
    svg().path(SharedString::from(format!("icons/{name}.svg"))).size(px(s)).flex_none().text_color(color)
}

pub fn cat(s: f32, color: Hsla) -> gpui::Svg {
    svg().path(if s < 32. { "cat-small.svg" } else { "cat.svg" }).size(px(s)).flex_none().text_color(color)
}

/// The status mark in front of a job: Working (accent half), Needs you (signal dot), Ready (hollow ring), Resolved (check).
pub fn status_mark(status: TaskStatus, t: &Theme) -> gpui::Svg {
    match status {
        TaskStatus::Working => icon("half", 14., t.accent),
        TaskStatus::Needs => icon("dot", 14., t.signal),
        TaskStatus::Ready => icon("ring", 14., t.ink),
        TaskStatus::Done => icon("check", 14., t.add),
    }
}

/// A circle icon button: a round fill one tone above its ground at rest, the hover tone under the pointer.
pub fn icon_button(id: impl Into<ElementId>, name: &str, tip: &str, t: &Theme) -> Stateful<Div> {
    let _ = tip;
    let hover = t.hover;
    div().id(id.into()).size(px(28.)).flex_none().rounded_full().flex().items_center().justify_center().bg(t.raised).hover(move |s| s.bg(hover)).cursor_pointer().child(icon(name, 14., t.ink2))
}

#[derive(Clone, Copy, PartialEq)]
pub enum Tone {
    /// The main action: accent fill.
    Primary,
    /// Raised fill.
    Plain,
    /// Merge: GitHub purple.
    Merge,
}

/// A capsule text button with a plain verb.
pub fn button(id: impl Into<ElementId>, label: impl Into<SharedString>, tone: Tone, t: &Theme) -> Stateful<Div> {
    let (bg, fg, hover) = match tone {
        Tone::Primary => (t.accent, t.on_accent, Hsla { l: (t.accent.l + if t.dark { 0.06 } else { -0.06 }).clamp(0., 1.), ..t.accent }),
        Tone::Plain => (t.raised, t.ink, t.hover),
        Tone::Merge => (t.merge, gpui::white(), Hsla { l: (t.merge.l + 0.06).min(1.), ..t.merge }),
    };
    div()
        .id(id.into())
        .h(px(28.))
        .px(px(12.))
        .flex_none()
        .rounded_full()
        .flex()
        .items_center()
        .justify_center()
        .gap(px(6.))
        .bg(bg)
        .text_color(fg)
        .text_size(px(size::PILL))
        .font_weight(gpui::FontWeight::MEDIUM)
        .hover(move |s| s.bg(hover))
        .cursor_pointer()
        .child(label.into())
}

/// A quiet capsule label (not clickable by itself).
pub fn pill(label: impl Into<SharedString>, fg: Hsla, bg: Hsla) -> Div {
    div().h(px(22.)).px(px(9.)).flex_none().rounded_full().flex().items_center().gap(px(5.)).bg(bg).text_color(fg).text_size(px(size::TIME)).child(label.into())
}

/// A section label in the rail and inspector.
pub fn label(text: impl Into<SharedString>, t: &Theme) -> Div {
    div().text_size(px(size::TIME)).text_color(t.ink3).font_weight(gpui::FontWeight::MEDIUM).child(text.into())
}

pub fn spacer() -> Div {
    div().flex_1()
}

/// A 14px usage ring: neutral while fine, amber when close (≥ 80%), red at the limit, as the Mac model chip.
pub fn usage_ring(pct: f64, t: &Theme) -> impl IntoElement {
    let color = if pct >= 100. {
        t.del
    } else if pct >= 80. {
        t.wait
    } else {
        t.ink2
    };
    let pct = pct.clamp(0., 100.) as f32;
    let track = t.edge;
    gpui::canvas(
        |_, _, _| (),
        move |bounds, _, window, _| {
            let c = bounds.center();
            let r = bounds.size.width.min(bounds.size.height) / 2. - px(1.5);
            let ring = |from: f32, to: f32| {
                let mut b = gpui::PathBuilder::stroke(px(2.));
                let steps = ((to - from) / 4.).ceil().max(1.) as usize;
                for i in 0..=steps {
                    let a = (from + (to - from) * i as f32 / steps as f32 - 90.).to_radians();
                    let p = gpui::point(c.x + r * a.cos(), c.y + r * a.sin());
                    if i == 0 { b.move_to(p) } else { b.line_to(p) }
                }
                b.build().ok()
            };
            if let Some(p) = ring(0., 360.) {
                window.paint_path(p, track);
            }
            if pct > 0. {
                if let Some(p) = ring(0., 360. * pct / 100.) {
                    window.paint_path(p, color);
                }
            }
        },
    )
    .size(px(14.))
    .flex_none()
}
