//! The composer's text and selection, without any drawing: grapheme-safe moves and deletes, UTF-16 offsets for the
//! platform's input method (macOS and Windows IMEs speak UTF-16), and the marked range an IME composes CJK text in.

use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TextBuffer {
    pub text: String,
    pub selected: Range<usize>,
    pub reversed: bool,
    /// The text an input method is still composing (underlined), in UTF-8 bytes.
    pub marked: Option<Range<usize>>,
}

/// What the composer is completing right before the cursor: `/skill` at the start of a line, or `@file` anywhere.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Completing {
    pub sigil: char,
    pub query: String,
    /// The bytes to replace, sigil included.
    pub range: Range<usize>,
}

impl TextBuffer {
    pub fn cursor(&self) -> usize {
        if self.reversed { self.selected.start } else { self.selected.end }
    }

    pub fn prev_boundary(&self, at: usize) -> usize {
        self.text.grapheme_indices(true).rev().find_map(|(i, _)| (i < at).then_some(i)).unwrap_or(0)
    }

    pub fn next_boundary(&self, at: usize) -> usize {
        self.text.grapheme_indices(true).find_map(|(i, _)| (i > at).then_some(i)).unwrap_or(self.text.len())
    }

    pub fn move_to(&mut self, at: usize) {
        let at = at.min(self.text.len());
        self.selected = at..at;
        self.reversed = false;
    }

    pub fn select_to(&mut self, at: usize) {
        let at = at.min(self.text.len());
        if self.reversed {
            self.selected.start = at
        } else {
            self.selected.end = at
        }
        if self.selected.end < self.selected.start {
            self.reversed = !self.reversed;
            self.selected = self.selected.end..self.selected.start;
        }
    }

    pub fn select_all(&mut self) {
        self.selected = 0..self.text.len();
        self.reversed = false;
    }

    pub fn left(&mut self) {
        if self.selected.is_empty() { self.move_to(self.prev_boundary(self.cursor())) } else { self.move_to(self.selected.start) }
    }

    pub fn right(&mut self) {
        if self.selected.is_empty() { self.move_to(self.next_boundary(self.cursor())) } else { self.move_to(self.selected.end) }
    }

    pub fn line_start(&self, at: usize) -> usize {
        self.text[..at].rfind('\n').map_or(0, |i| i + 1)
    }

    pub fn line_end(&self, at: usize) -> usize {
        self.text[at..].find('\n').map_or(self.text.len(), |i| at + i)
    }

    /// Replaces the selection (or `range`, or the marked text) with `new`, leaving the cursor after it.
    pub fn replace(&mut self, range: Option<Range<usize>>, new: &str) {
        let r = range.or(self.marked.clone()).unwrap_or(self.selected.clone());
        let r = r.start.min(self.text.len())..r.end.min(self.text.len());
        self.text.replace_range(r.clone(), new);
        let at = r.start + new.len();
        self.selected = at..at;
        self.reversed = false;
        self.marked = None;
    }

    /// The input method's composing text: replaces like `replace`, marks it, and puts the selection inside it.
    pub fn replace_and_mark(&mut self, range: Option<Range<usize>>, new: &str, selected_utf16: Option<Range<usize>>) {
        let r = range.or(self.marked.clone()).unwrap_or(self.selected.clone());
        let r = r.start.min(self.text.len())..r.end.min(self.text.len());
        self.text.replace_range(r.clone(), new);
        self.marked = (!new.is_empty()).then(|| r.start..r.start + new.len());
        let start16 = self.to_utf16(r.start);
        let len16 = new.encode_utf16().count();
        self.selected = match selected_utf16 {
            Some(s) => self.from_utf16(start16 + s.start.min(len16))..self.from_utf16(start16 + s.end.min(len16)),
            None => r.start + new.len()..r.start + new.len(),
        };
        self.reversed = false;
    }

    pub fn backspace(&mut self) -> bool {
        if self.selected.is_empty() {
            let prev = self.prev_boundary(self.cursor());
            if prev == self.cursor() {
                return false;
            }
            self.select_to(prev);
        }
        self.replace(None, "");
        true
    }

    pub fn delete(&mut self) -> bool {
        if self.selected.is_empty() {
            let next = self.next_boundary(self.cursor());
            if next == self.cursor() {
                return false;
            }
            self.select_to(next);
        }
        self.replace(None, "");
        true
    }

    pub fn selected_text(&self) -> &str {
        &self.text[self.selected.clone()]
    }

    /// Everything typed, cleared for the next message.
    pub fn take(&mut self) -> String {
        let t = std::mem::take(&mut self.text);
        *self = TextBuffer::default();
        t
    }

    #[cfg(test)]
    pub fn set(&mut self, text: &str) {
        self.text = text.to_string();
        self.move_to(text.len());
        self.marked = None;
    }

    pub fn to_utf16(&self, at: usize) -> usize {
        self.text[..at.min(self.text.len())].encode_utf16().count()
    }

    pub fn from_utf16(&self, at16: usize) -> usize {
        let mut n16 = 0;
        for (i, ch) in self.text.char_indices() {
            if n16 >= at16 {
                return i;
            }
            n16 += ch.len_utf16();
        }
        self.text.len()
    }

    pub fn range_to_utf16(&self, r: &Range<usize>) -> Range<usize> {
        self.to_utf16(r.start)..self.to_utf16(r.end)
    }

    pub fn range_from_utf16(&self, r: &Range<usize>) -> Range<usize> {
        self.from_utf16(r.start)..self.from_utf16(r.end)
    }

    /// `/skill` (first word of a line) or `@path` right before the cursor, while nothing is selected or composed.
    pub fn completing(&self) -> Option<Completing> {
        if !self.selected.is_empty() || self.marked.is_some() {
            return None;
        }
        let at = self.cursor();
        let before = &self.text[..at];
        let word_start = before.rfind(|c: char| c.is_whitespace()).map_or(0, |i| i + before[i..].chars().next().unwrap().len_utf8());
        let word = &before[word_start..];
        let sigil = word.chars().next()?;
        match sigil {
            '/' if word_start == self.line_start(at) => {}
            '@' => {}
            _ => return None,
        }
        let query = &word[1..];
        if query.contains(['/', '@']) && sigil == '/' {
            return None;
        }
        Some(Completing { sigil, query: query.to_string(), range: word_start..at })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn buf(t: &str) -> TextBuffer {
        let mut b = TextBuffer::default();
        b.set(t);
        b
    }

    #[test]
    fn deletes_whole_graphemes() {
        let mut b = buf("e🙂👩‍💻");
        assert!(b.backspace());
        assert_eq!(b.text, "e🙂");
        assert!(b.backspace());
        assert_eq!(b.text, "e");
        b.move_to(0);
        assert!(!b.backspace());
        assert!(b.delete());
        assert_eq!(b.text, "");
    }

    #[test]
    fn utf16_offsets_for_the_input_method() {
        let b = buf("e🙂漢");
        assert_eq!(b.to_utf16(b.text.len()), 4);
        assert_eq!(b.range_from_utf16(&(1..3)), 1..5);
        assert_eq!(b.from_utf16(99), b.text.len());
    }

    #[test]
    fn composes_cjk_with_a_marked_range() {
        let mut b = buf("A🙂Z");
        b.replace_and_mark(Some(1..5), "é🙂", Some(1..3));
        assert_eq!(b.text, "Aé🙂Z");
        assert_eq!(b.marked, Some(1..7));
        assert_eq!(b.selected, 3..7);
        // The IME commits: the marked text is replaced and unmarked.
        b.replace(None, "漢");
        assert_eq!(b.text, "A漢Z");
        assert_eq!(b.marked, None);
        assert_eq!(b.cursor(), 4);
    }

    #[test]
    fn selects_backwards_and_forwards() {
        let mut b = buf("hello");
        b.move_to(3);
        b.select_to(1);
        assert_eq!((b.selected.clone(), b.reversed), (1..3, true));
        b.select_to(5);
        assert_eq!((b.selected.clone(), b.reversed), (3..5, false));
        assert_eq!(b.selected_text(), "lo");
        b.left();
        assert_eq!(b.cursor(), 3);
    }

    #[test]
    fn finds_lines() {
        let b = buf("one\ntwo\nthree");
        assert_eq!(b.line_start(5), 4);
        assert_eq!(b.line_end(5), 7);
        assert_eq!(b.line_start(2), 0);
        assert_eq!(b.line_end(9), 13);
    }

    #[test]
    fn completes_skills_at_line_start_and_files_anywhere() {
        let c = buf("/rev").completing().unwrap();
        assert_eq!((c.sigil, c.query.as_str(), c.range.clone()), ('/', "rev", 0..4));
        assert!(buf("see /rev").completing().is_none());
        assert_eq!(buf("line\n/sk").completing().unwrap().range, 5..8);
        let f = buf("look at @src/ma").completing().unwrap();
        assert_eq!((f.sigil, f.query.as_str()), ('@', "src/ma"));
        assert!(buf("plain words").completing().is_none());
        let mut b = buf("@x");
        b.select_all();
        assert!(b.completing().is_none());
    }

    #[test]
    fn take_clears_everything() {
        let mut b = buf("send me");
        b.marked = Some(0..1);
        assert_eq!(b.take(), "send me");
        assert_eq!(b, TextBuffer::default());
    }
}
