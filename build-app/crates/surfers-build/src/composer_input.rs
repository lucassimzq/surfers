//! The composer's text field: grows with what you type (wrapped lines), takes CJK and other IME input through gpui's
//! platform input handler (marked text underlined), and moves by grapheme, word line and visual row. The text itself
//! is a TextBuffer (text_buffer.rs), tested on its own.

use crate::text_buffer::TextBuffer;
use crate::theme::Theme;
use gpui::{
    App, Bounds, ClipboardItem, Context, CursorStyle, ElementId, ElementInputHandler, Entity, EntityInputHandler, EventEmitter, FocusHandle, Focusable, GlobalElementId, Hsla, LayoutId, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, PaintQuad, Pixels, Point, SharedString, Style, TextRun, UTF16Selection, UnderlineStyle, Window, WrappedLine, actions, div, fill, point, prelude::*,
    px, relative, size,
};
use std::ops::Range;
use std::rc::Rc;

actions!(
    composer,
    [Backspace, Delete, Left, Right, Up, Down, SelectLeft, SelectRight, SelectUp, SelectDown, SelectAll, Home, End, Newline, Submit, Interject, Paste, Cut, Copy, ShowCharacterPalette, Escape]
);

pub fn key_bindings() -> Vec<gpui::KeyBinding> {
    use gpui::KeyBinding as K;
    let c = Some("Composer");
    vec![
        K::new("backspace", Backspace, c),
        K::new("delete", Delete, c),
        K::new("left", Left, c),
        K::new("right", Right, c),
        K::new("up", Up, c),
        K::new("down", Down, c),
        K::new("shift-left", SelectLeft, c),
        K::new("shift-right", SelectRight, c),
        K::new("shift-up", SelectUp, c),
        K::new("shift-down", SelectDown, c),
        K::new("cmd-a", SelectAll, c),
        K::new("cmd-left", Home, c),
        K::new("cmd-right", End, c),
        K::new("home", Home, c),
        K::new("end", End, c),
        K::new("shift-enter", Newline, c),
        K::new("alt-enter", Newline, c),
        K::new("enter", Submit, c),
        K::new("cmd-enter", Interject, c),
        K::new("cmd-v", Paste, c),
        K::new("cmd-x", Cut, c),
        K::new("cmd-c", Copy, c),
        K::new("ctrl-cmd-space", ShowCharacterPalette, c),
        K::new("escape", Escape, c),
        K::new("ctrl-v", Paste, Some("Composer && !mac")),
    ]
}

#[derive(Debug, Clone, PartialEq)]
pub enum ComposerEvent {
    /// Enter: send (queued behind a running turn). `interject` is ⌘Enter: cut into the running turn.
    Submit { interject: bool },
    /// The text changed (completions follow it).
    Edited,
    /// Up/Down/Enter/Escape while a completion menu is open go to the menu instead.
    MenuKey(MenuKey),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MenuKey {
    Up,
    Down,
    Accept,
    Close,
}

pub struct ComposerInput {
    pub focus: FocusHandle,
    pub buf: TextBuffer,
    pub placeholder: SharedString,
    /// A completion menu is open: arrows, Enter and Escape go to it.
    pub menu_open: bool,
    selecting: bool,
    layout: Option<Layout>,
    theme: Theme,
}

/// Wrapped lines as last painted: each logical line's start byte, top, and its shaped layout.
struct Layout {
    lines: Rc<Vec<(usize, Pixels, WrappedLine)>>,
    bounds: Bounds<Pixels>,
    line_height: Pixels,
    text: String,
}

impl Layout {
    fn line_of(&self, at: usize) -> usize {
        self.lines.iter().rposition(|(start, _, _)| *start <= at).unwrap_or(0)
    }

    /// Where byte `at` is drawn, relative to the element's top left.
    fn point_for(&self, at: usize) -> Point<Pixels> {
        let i = self.line_of(at);
        let (start, top, line) = &self.lines[i];
        let p = line.position_for_index(at - start, self.line_height).unwrap_or_else(|| point(line.width(), px(0.)));
        point(p.x, *top + p.y)
    }

    fn index_for(&self, p: Point<Pixels>) -> usize {
        for (i, (start, top, line)) in self.lines.iter().enumerate() {
            let h = line.size(self.line_height).height.max(self.line_height);
            if p.y < *top + h || i + 1 == self.lines.len() {
                let local = point(p.x.max(px(0.)), (p.y - *top).max(px(0.)).min(h - px(1.)));
                let i = match line.closest_index_for_position(local, self.line_height) {
                    Ok(i) | Err(i) => i,
                };
                return start + i.min(line.len());
            }
        }
        0
    }
}

impl EventEmitter<ComposerEvent> for ComposerInput {}

impl ComposerInput {
    pub fn new(placeholder: &str, theme: Theme, cx: &mut Context<Self>) -> Self {
        ComposerInput { focus: cx.focus_handle(), buf: TextBuffer::default(), placeholder: placeholder.to_string().into(), menu_open: false, selecting: false, layout: None, theme }
    }

    pub fn set_theme(&mut self, t: Theme) {
        self.theme = t;
    }

    pub fn text(&self) -> &str {
        &self.buf.text
    }

    pub fn take(&mut self, window: &mut Window, cx: &mut Context<Self>) -> String {
        let t = self.buf.take();
        self.changed(window, cx);
        t
    }

    /// Swap `range` (a completion's word) for `with`.
    pub fn replace_range(&mut self, range: Range<usize>, with: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.buf.replace(Some(range), with);
        self.changed(window, cx);
    }

    fn changed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        window.notify_text_input_changed(&self.focus);
        cx.emit(ComposerEvent::Edited);
        cx.notify();
    }

    fn moved(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        window.notify_text_selection_changed(&self.focus);
        cx.emit(ComposerEvent::Edited);
        cx.notify();
    }

    fn vertical(&self, down: bool) -> Option<usize> {
        let l = self.layout.as_ref()?;
        if l.text != self.buf.text {
            return None;
        }
        let p = l.point_for(self.buf.cursor());
        let y = if down { p.y + l.line_height * 1.5 } else { p.y - l.line_height * 0.5 };
        if y < px(0.) {
            return Some(0);
        }
        let last = l.lines.last().map(|(_, top, line)| *top + line.size(l.line_height).height.max(l.line_height)).unwrap_or(px(0.));
        if y >= last {
            return Some(self.buf.text.len());
        }
        Some(l.index_for(point(p.x, y)))
    }

    fn backspace(&mut self, _: &Backspace, window: &mut Window, cx: &mut Context<Self>) {
        if self.buf.backspace() { self.changed(window, cx) } else { window.play_system_bell() }
    }
    fn delete(&mut self, _: &Delete, window: &mut Window, cx: &mut Context<Self>) {
        if self.buf.delete() { self.changed(window, cx) } else { window.play_system_bell() }
    }
    fn left(&mut self, _: &Left, window: &mut Window, cx: &mut Context<Self>) {
        self.buf.left();
        self.moved(window, cx);
    }
    fn right(&mut self, _: &Right, window: &mut Window, cx: &mut Context<Self>) {
        self.buf.right();
        self.moved(window, cx);
    }
    fn up(&mut self, _: &Up, window: &mut Window, cx: &mut Context<Self>) {
        if self.menu_open {
            return cx.emit(ComposerEvent::MenuKey(MenuKey::Up));
        }
        if let Some(at) = self.vertical(false) {
            self.buf.move_to(at);
            self.moved(window, cx);
        }
    }
    fn down(&mut self, _: &Down, window: &mut Window, cx: &mut Context<Self>) {
        if self.menu_open {
            return cx.emit(ComposerEvent::MenuKey(MenuKey::Down));
        }
        if let Some(at) = self.vertical(true) {
            self.buf.move_to(at);
            self.moved(window, cx);
        }
    }
    fn select_left(&mut self, _: &SelectLeft, window: &mut Window, cx: &mut Context<Self>) {
        let to = self.buf.prev_boundary(self.buf.cursor());
        self.buf.select_to(to);
        self.moved(window, cx);
    }
    fn select_right(&mut self, _: &SelectRight, window: &mut Window, cx: &mut Context<Self>) {
        let to = self.buf.next_boundary(self.buf.cursor());
        self.buf.select_to(to);
        self.moved(window, cx);
    }
    fn select_up(&mut self, _: &SelectUp, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(at) = self.vertical(false) {
            self.buf.select_to(at);
            self.moved(window, cx);
        }
    }
    fn select_down(&mut self, _: &SelectDown, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(at) = self.vertical(true) {
            self.buf.select_to(at);
            self.moved(window, cx);
        }
    }
    fn select_all(&mut self, _: &SelectAll, window: &mut Window, cx: &mut Context<Self>) {
        self.buf.select_all();
        self.moved(window, cx);
    }
    fn home(&mut self, _: &Home, window: &mut Window, cx: &mut Context<Self>) {
        let at = self.buf.line_start(self.buf.cursor());
        self.buf.move_to(at);
        self.moved(window, cx);
    }
    fn end(&mut self, _: &End, window: &mut Window, cx: &mut Context<Self>) {
        let at = self.buf.line_end(self.buf.cursor());
        self.buf.move_to(at);
        self.moved(window, cx);
    }
    fn newline(&mut self, _: &Newline, window: &mut Window, cx: &mut Context<Self>) {
        self.buf.replace(None, "\n");
        self.changed(window, cx);
    }
    fn submit(&mut self, _: &Submit, _: &mut Window, cx: &mut Context<Self>) {
        // While the input method composes (CJK), Enter commits the composition: the platform handles that.
        if self.buf.marked.is_some() {
            return;
        }
        if self.menu_open {
            return cx.emit(ComposerEvent::MenuKey(MenuKey::Accept));
        }
        cx.emit(ComposerEvent::Submit { interject: false });
    }
    fn interject(&mut self, _: &Interject, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(ComposerEvent::Submit { interject: true });
    }
    fn escape(&mut self, _: &Escape, _: &mut Window, cx: &mut Context<Self>) {
        if self.menu_open {
            cx.emit(ComposerEvent::MenuKey(MenuKey::Close));
        } else {
            cx.propagate();
        }
    }
    fn paste(&mut self, _: &Paste, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(text) = cx.read_from_clipboard().and_then(|i| i.text()) {
            self.buf.replace(None, &text.replace("\r\n", "\n"));
            self.changed(window, cx);
        }
    }
    fn copy(&mut self, _: &Copy, _: &mut Window, cx: &mut Context<Self>) {
        if !self.buf.selected.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(self.buf.selected_text().to_string()));
        }
    }
    fn cut(&mut self, _: &Cut, window: &mut Window, cx: &mut Context<Self>) {
        if !self.buf.selected.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(self.buf.selected_text().to_string()));
            self.buf.replace(None, "");
            self.changed(window, cx);
        }
    }
    fn show_character_palette(&mut self, _: &ShowCharacterPalette, window: &mut Window, _: &mut Context<Self>) {
        window.show_character_palette();
    }

    fn on_mouse_down(&mut self, ev: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        self.selecting = true;
        let at = self.index_at(ev.position);
        if ev.modifiers.shift {
            self.buf.select_to(at)
        } else {
            self.buf.move_to(at)
        }
        window.focus(&self.focus, cx);
        self.moved(window, cx);
    }
    fn on_mouse_up(&mut self, _: &MouseUpEvent, _: &mut Window, _: &mut Context<Self>) {
        self.selecting = false;
    }
    fn on_mouse_move(&mut self, ev: &MouseMoveEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.selecting {
            let at = self.index_at(ev.position);
            self.buf.select_to(at);
            self.moved(window, cx);
        }
    }

    fn index_at(&self, p: Point<Pixels>) -> usize {
        match &self.layout {
            Some(l) if !self.buf.text.is_empty() => l.index_for(p - l.bounds.origin),
            _ => 0,
        }
    }
}

impl EntityInputHandler for ComposerInput {
    fn text_for_range(&mut self, r16: Range<usize>, actual: &mut Option<Range<usize>>, _: &mut Window, _: &mut Context<Self>) -> Option<String> {
        let r = self.buf.range_from_utf16(&r16);
        actual.replace(self.buf.range_to_utf16(&r));
        Some(self.buf.text[r].to_string())
    }
    fn selected_text_range(&mut self, _: bool, _: &mut Window, _: &mut Context<Self>) -> Option<UTF16Selection> {
        Some(UTF16Selection { range: self.buf.range_to_utf16(&self.buf.selected), reversed: self.buf.reversed })
    }
    fn set_selected_text_range(&mut self, r16: Range<usize>, window: &mut Window, cx: &mut Context<Self>) {
        self.buf.selected = self.buf.range_from_utf16(&r16);
        self.buf.reversed = false;
        self.moved(window, cx);
    }
    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.buf.text.encode_utf16().count())
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.buf.marked.as_ref().map(|r| self.buf.range_to_utf16(r))
    }
    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.buf.marked = None;
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }
    fn replace_text_in_range(&mut self, r16: Option<Range<usize>>, new: &str, window: &mut Window, cx: &mut Context<Self>) {
        let r = r16.map(|r| self.buf.range_from_utf16(&r));
        self.buf.replace(r, new);
        self.changed(window, cx);
    }
    fn replace_and_mark_text_in_range(&mut self, r16: Option<Range<usize>>, new: &str, sel16: Option<Range<usize>>, window: &mut Window, cx: &mut Context<Self>) {
        let r = r16.map(|r| self.buf.range_from_utf16(&r));
        self.buf.replace_and_mark(r, new, sel16);
        self.changed(window, cx);
    }
    fn bounds_for_range(&mut self, r16: Range<usize>, bounds: Bounds<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let l = self.layout.as_ref()?;
        if l.text != self.buf.text {
            return None;
        }
        let r = self.buf.range_from_utf16(&r16);
        let a = l.point_for(r.start);
        let b = l.point_for(r.end);
        let bottom = if b.y > a.y { b.y } else { a.y } + l.line_height;
        Some(Bounds::from_corners(bounds.origin + a, bounds.origin + point(if b.y > a.y { bounds.size.width } else { b.x }, bottom)))
    }
    fn character_index_for_point(&mut self, p: Point<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        let l = self.layout.as_ref()?;
        if l.text != self.buf.text {
            return None;
        }
        Some(self.buf.to_utf16(l.index_for(p - l.bounds.origin)))
    }
}

impl Focusable for ComposerInput {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for ComposerInput {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .id("composer-input")
            .key_context("Composer")
            .track_focus(&self.focus)
            .cursor(CursorStyle::IBeam)
            .w_full()
            .on_action(cx.listener(Self::backspace))
            .on_action(cx.listener(Self::delete))
            .on_action(cx.listener(Self::left))
            .on_action(cx.listener(Self::right))
            .on_action(cx.listener(Self::up))
            .on_action(cx.listener(Self::down))
            .on_action(cx.listener(Self::select_left))
            .on_action(cx.listener(Self::select_right))
            .on_action(cx.listener(Self::select_up))
            .on_action(cx.listener(Self::select_down))
            .on_action(cx.listener(Self::select_all))
            .on_action(cx.listener(Self::home))
            .on_action(cx.listener(Self::end))
            .on_action(cx.listener(Self::newline))
            .on_action(cx.listener(Self::submit))
            .on_action(cx.listener(Self::interject))
            .on_action(cx.listener(Self::escape))
            .on_action(cx.listener(Self::paste))
            .on_action(cx.listener(Self::cut))
            .on_action(cx.listener(Self::copy))
            .on_action(cx.listener(Self::show_character_palette))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_move(cx.listener(Self::on_mouse_move))
            .child(ComposerText { input: cx.entity() })
    }
}

/// Draws the wrapped text, the selection and the caret, and hands the platform its input handler.
struct ComposerText {
    input: Entity<ComposerInput>,
}

struct Prepaint {
    lines: Rc<Vec<(usize, Pixels, WrappedLine)>>,
    quads: Vec<PaintQuad>,
    caret: Option<PaintQuad>,
    line_height: Pixels,
}

fn runs_for(text: &str, marked: Option<&Range<usize>>, color: Hsla, font: gpui::Font, offset: usize) -> Vec<TextRun> {
    let run = TextRun { len: text.len(), font, color, background_color: None, underline: None, strikethrough: None };
    match marked {
        Some(m) if m.end > offset && m.start < offset + text.len() => {
            let s = m.start.saturating_sub(offset).min(text.len());
            let e = (m.end - offset).min(text.len());
            [
                TextRun { len: s, ..run.clone() },
                TextRun { len: e - s, underline: Some(UnderlineStyle { color: Some(color), thickness: px(1.), wavy: false }), ..run.clone() },
                TextRun { len: text.len() - e, ..run },
            ]
            .into_iter()
            .filter(|r| r.len > 0)
            .collect()
        }
        _ => vec![run],
    }
}

/// Shapes every logical line at `width`: (start byte, top, layout).
fn shape(text: &str, placeholder: Option<(&str, Hsla)>, marked: Option<&Range<usize>>, color: Hsla, width: Option<Pixels>, window: &mut Window) -> Vec<(usize, Pixels, WrappedLine)> {
    let style = window.text_style();
    let font_size = style.font_size.to_pixels(window.rem_size());
    let line_height = window.line_height();
    let mut out = Vec::new();
    let mut top = px(0.);
    let mut start = 0;
    let (source, color) = match placeholder {
        Some((p, c)) => (p, c),
        None => (text, color),
    };
    for line in source.split('\n') {
        let runs = runs_for(line, if placeholder.is_some() { None } else { marked }, color, style.font(), start);
        let shaped =
            window.text_system().shape_text(SharedString::from(line.to_string()), font_size, &runs, width, None).ok().and_then(|mut v| (!v.is_empty()).then(|| v.remove(0))).unwrap_or_default();
        let h = shaped.size(line_height).height.max(line_height);
        out.push((start, top, shaped));
        top += h;
        start += line.len() + 1;
    }
    out
}

impl Element for ComposerText {
    type RequestLayoutState = ();
    type PrepaintState = Prepaint;

    fn id(&self) -> Option<ElementId> {
        None
    }
    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&gpui::InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        let input = self.input.read(cx);
        let text = input.buf.text.clone();
        let placeholder = input.placeholder.to_string();
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        let id = window.request_measured_layout(style, move |known, available, window, _| {
            let width = known.width.or(match available.width {
                gpui::AvailableSpace::Definite(w) => Some(w),
                _ => None,
            });
            let src = if text.is_empty() { placeholder.as_str() } else { text.as_str() };
            let lines = shape(src, None, None, gpui::black(), width, window);
            let h: Pixels = lines.iter().map(|(_, _, l)| l.size(window.line_height()).height.max(window.line_height())).fold(px(0.), |a, b| a + b);
            size(width.unwrap_or(px(200.)), h.max(window.line_height()))
        });
        (id, ())
    }

    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&gpui::InspectorElementId>, bounds: Bounds<Pixels>, _: &mut (), window: &mut Window, cx: &mut App) -> Prepaint {
        let input = self.input.read(cx);
        let t = input.theme;
        let buf = input.buf.clone();
        let placeholder = input.placeholder.to_string();
        let line_height = window.line_height();
        let lines = if buf.text.is_empty() {
            shape("", Some((&placeholder, t.ink4)), None, t.ink, Some(bounds.size.width), window)
        } else {
            shape(&buf.text, None, buf.marked.as_ref(), t.ink, Some(bounds.size.width), window)
        };
        let lines = Rc::new(lines);
        let layout = Layout { lines: lines.clone(), bounds, line_height, text: buf.text.clone() };
        let mut quads = Vec::new();
        let mut caret = None;
        if buf.text.is_empty() {
            caret = Some(fill(Bounds::new(bounds.origin, size(px(2.), line_height)), t.accent));
        } else if buf.selected.is_empty() {
            let p = layout.point_for(buf.cursor());
            caret = Some(fill(Bounds::new(bounds.origin + p, size(px(2.), line_height)), t.accent));
        } else {
            let a = layout.point_for(buf.selected.start);
            let b = layout.point_for(buf.selected.end);
            let sel = Hsla { a: 0.32, ..t.accent };
            if a.y == b.y {
                quads.push(fill(Bounds::from_corners(bounds.origin + a, bounds.origin + point(b.x, b.y + line_height)), sel));
            } else {
                quads.push(fill(Bounds::from_corners(bounds.origin + a, bounds.origin + point(bounds.size.width, a.y + line_height)), sel));
                if b.y > a.y + line_height {
                    quads.push(fill(Bounds::from_corners(bounds.origin + point(px(0.), a.y + line_height), bounds.origin + point(bounds.size.width, b.y)), sel));
                }
                quads.push(fill(Bounds::from_corners(bounds.origin + point(px(0.), b.y), bounds.origin + point(b.x, b.y + line_height)), sel));
            }
        }
        self.input.update(cx, |i, _| i.layout = Some(layout));
        Prepaint { lines, quads, caret, line_height }
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&gpui::InspectorElementId>, bounds: Bounds<Pixels>, _: &mut (), p: &mut Prepaint, window: &mut Window, cx: &mut App) {
        let focus = self.input.read(cx).focus.clone();
        window.handle_input(&focus, ElementInputHandler::new(bounds, self.input.clone()), cx);
        for q in p.quads.drain(..) {
            window.paint_quad(q);
        }
        for (_, top, line) in p.lines.iter() {
            let _ = line.paint(bounds.origin + point(px(0.), *top), p.line_height, gpui::TextAlign::Left, None, window, cx);
        }
        if focus.is_focused(window) {
            if let Some(c) = p.caret.take() {
                window.paint_quad(c);
            }
        }
    }
}
