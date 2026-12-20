//! Surfers Build's colours, read from design/tokens.json at compile time: the slate surfaces under "build", and the
//! shared status, diff, PR and syntax colours under "color" and "syntax". --signal (#FFD60A) means Needs you only.

use gpui::{Hsla, Rgba, rgb};
use serde_json::Value;
use std::sync::OnceLock;

const TOKENS: &str = include_str!("../../../../design/tokens.json");

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Syntax {
    pub keyword: Hsla,
    pub string: Hsla,
    pub number: Hsla,
    pub function: Hsla,
    pub ty: Hsla,
    pub comment: Hsla,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Theme {
    pub dark: bool,
    /// The left rail and the top and bottom bars.
    pub rail: Hsla,
    /// The centre sheet and the inspector.
    pub sheet: Hsla,
    pub raised: Hsla,
    pub hover: Hsla,
    pub edge: Hsla,
    pub ink: Hsla,
    pub ink2: Hsla,
    pub ink3: Hsla,
    pub ink4: Hsla,
    pub accent: Hsla,
    pub on_accent: Hsla,
    /// Needs you, and nothing else.
    pub signal: Hsla,
    pub sigsoft: Hsla,
    pub sigink: Hsla,
    /// Added lines, Resolved, passing checks.
    pub add: Hsla,
    /// Removed lines, failed checks.
    pub del: Hsla,
    /// Checks running, waiting for review.
    pub wait: Hsla,
    pub waitink: Hsla,
    /// Merged.
    pub merge: Hsla,
    pub syntax: Syntax,
    pub icon_tile: Hsla,
    pub icon_cat: Hsla,
}

fn hex(v: &Value, path: &[&str]) -> Hsla {
    let mut cur = v;
    for p in path {
        cur = &cur[*p];
    }
    let s = cur.as_str().unwrap_or_else(|| panic!("design/tokens.json has no {}", path.join(".")));
    parse_hex(s).unwrap_or_else(|| panic!("{} is not #RRGGBB: {s}", path.join(".")))
}

pub fn parse_hex(s: &str) -> Option<Hsla> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 {
        return None;
    }
    let n = u32::from_str_radix(h, 16).ok()?;
    Some(Hsla::from(Rgba::from(rgb(n))))
}

fn build(dark: bool) -> Theme {
    let v: Value = serde_json::from_str(TOKENS).expect("design/tokens.json is JSON");
    let mode = if dark { "dark" } else { "light" };
    let b = |k: &str| hex(&v, &["build", mode, k]);
    let c = |k: &str| hex(&v, &["color", mode, k]);
    let s = |k: &str| hex(&v, &["syntax", mode, k]);
    Theme {
        dark,
        rail: b("rail"),
        sheet: b("sheet"),
        raised: b("raised"),
        hover: b("hover"),
        edge: b("edge"),
        ink: b("ink"),
        ink2: b("ink2"),
        ink3: b("ink3"),
        ink4: b("ink4"),
        accent: b("accent"),
        on_accent: b("onAccent"),
        signal: c("signal"),
        sigsoft: c("sigsoft"),
        sigink: c("sigink"),
        add: c("add"),
        del: c("del"),
        wait: c("wait"),
        waitink: c("waitink"),
        merge: c("merge"),
        syntax: Syntax { keyword: s("keyword"), string: s("string"), number: s("number"), function: s("function"), ty: s("type"), comment: s("comment") },
        icon_tile: hex(&v, &["build", "icon", "tile"]),
        icon_cat: hex(&v, &["build", "icon", "cat"]),
    }
}

pub fn dark() -> &'static Theme {
    static T: OnceLock<Theme> = OnceLock::new();
    T.get_or_init(|| build(true))
}

pub fn light() -> &'static Theme {
    static T: OnceLock<Theme> = OnceLock::new();
    T.get_or_init(|| build(false))
}

/// The system's light or dark, unless SURFERS_BUILD_THEME says light or dark.
pub fn for_appearance(a: gpui::WindowAppearance) -> &'static Theme {
    match std::env::var("SURFERS_BUILD_THEME").as_deref() {
        Ok("light") => return light(),
        Ok("dark") => return dark(),
        _ => {}
    }
    match a {
        gpui::WindowAppearance::Dark | gpui::WindowAppearance::VibrantDark => dark(),
        _ => light(),
    }
}

impl Theme {
    pub fn tok(&self, t: daemon_client::highlight::Tok) -> Hsla {
        use daemon_client::highlight::Tok;
        match t {
            Tok::Plain => self.ink,
            Tok::Keyword => self.syntax.keyword,
            Tok::String => self.syntax.string,
            Tok::Number => self.syntax.number,
            Tok::Function => self.syntax.function,
            Tok::Type => self.syntax.ty,
            Tok::Comment => self.syntax.comment,
        }
    }
    /// A row tint for added or removed lines: the colour at low alpha over the sheet.
    pub fn tint(&self, c: Hsla, alpha: f32) -> Hsla {
        Hsla { a: alpha, ..c }
    }
}

/// Type sizes from tokens.json fontSize, in px.
pub mod size {
    pub const TITLE: f32 = 18.;
    pub const LEAD: f32 = 16.;
    pub const BODY: f32 = 15.;
    pub const SMALL: f32 = 14.;
    pub const PILL: f32 = 13.;
    pub const TIME: f32 = 12.;
}

pub const MONO: &str = "Menlo";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_spec_palette_from_tokens_json() {
        let d = dark();
        assert_eq!(d.rail, parse_hex("#0A0C10").unwrap());
        assert_eq!(d.sheet, parse_hex("#101319").unwrap());
        assert_eq!(d.raised, parse_hex("#181C24").unwrap());
        assert_eq!(d.hover, parse_hex("#222834").unwrap());
        assert_eq!(d.edge, parse_hex("#283040").unwrap());
        assert_eq!(d.signal, parse_hex("#FFD60A").unwrap());
        let l = light();
        assert_eq!(l.rail, parse_hex("#EAECEF").unwrap());
        assert_eq!(l.sheet, parse_hex("#FAFBFC").unwrap());
        assert_eq!(l.raised, parse_hex("#F0F2F5").unwrap());
        assert_eq!(d.icon_tile, parse_hex("#161E31").unwrap());
        assert_eq!(d.icon_cat, parse_hex("#8FA8FF").unwrap());
        assert_eq!(d.syntax.keyword, parse_hex("#C4A2FF").unwrap());
    }

    #[test]
    fn signal_is_not_reused_for_anything_else() {
        for t in [dark(), light()] {
            for other in [t.accent, t.add, t.del, t.wait, t.merge, t.syntax.keyword, t.syntax.string, t.syntax.number, t.syntax.ty, t.syntax.comment] {
                assert_ne!(other, t.signal);
            }
        }
    }
}
