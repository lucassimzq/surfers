//! Built-in vector assets for gpui's svg() element, which draws an SVG as a mask in the element's text colour. The
//! cat is the Surfers logo (app/src/shared/logo.ts: the head in one shape with the eyes cut out, tilted -3.2°), so
//! the window, the icon and the rail all share one geometry. Icons are 16-unit line drawings.

use anyhow::Result;
use gpui::{AssetSource, SharedString};
use std::borrow::Cow;

/// app/src/shared/logo.ts LOGO_HEAD, in the cats' 120-unit space.
pub const LOGO_HEAD: &str = "M 59.0 39.5 C 64.8 39.5, 69.2 40.2, 72.6 41.3 C 76.6 34.8, 81.2 31.8, 84.8 32.8 C 88.2 33.8, 89.8 37.5, 90.0 42.6 \
C 90.2 46.0, 90.1 48.8, 89.8 51.0 C 94.6 57.8, 96.6 66.2, 95.3 75.2 C 93.2 87.6, 80.2 96.0, 60.0 96.0 \
C 39.0 96.0, 25.4 87.6, 23.6 74.6 C 22.3 65.2, 24.6 56.8, 29.2 50.2 C 28.4 44.6, 28.8 37.2, 32.0 32.8 \
C 35.2 28.8, 40.4 31.2, 46.2 40.5 C 49.8 39.8, 54.2 39.5, 59.0 39.5 Z";

/// logoEyes(): [x, y, w, h]; small adds weight so they still read at 16-32 px.
pub fn logo_eyes(small: bool) -> [[f32; 4]; 2] {
    let eyes = [[54.2, 63.0, 7.2, 13.8], [76.0, 63.0, 6.6, 13.6]];
    if !small {
        return eyes;
    }
    eyes.map(|[x, y, w, h]| {
        let (ww, hh) = (w * 1.35, h * 1.18);
        [x + w / 2. - ww / 2., y + h / 2. - hh / 2., ww, hh]
    })
}

fn pill([x, y, w, h]: [f32; 4]) -> String {
    let r = w / 2.;
    format!("M {x} {} A {r} {r} 0 0 1 {} {} V {} A {r} {r} 0 0 1 {x} {} Z", y + r, x + w, y + r, y + h - r, y + h - r)
}

/// The logo as one SVG: head plus eyes as holes (evenodd), in the logo's own viewBox.
pub fn cat_svg(small: bool) -> String {
    let eyes = logo_eyes(small).map(pill).join(" ");
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="17.5 22 84 84"><path transform="rotate(-3.2 60 66)" fill="black" fill-rule="evenodd" d="{LOGO_HEAD} {eyes}"/></svg>"#)
}

/// The app icon: the cat on its slate-cobalt tile (#161E31 / #8FA8FF), as macOS draws icons (824 of 1024, r 185).
#[allow(dead_code)] // Used by examples/make-icon.rs.
pub fn icon_svg(tile: &str, cat: &str) -> String {
    let eyes = logo_eyes(false).map(pill).join(" ");
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect x="100" y="100" width="824" height="824" rx="185" fill="{tile}"/><svg x="225" y="245" width="574" height="574" viewBox="17.5 22 84 84"><path transform="rotate(-3.2 60 66)" fill="{cat}" fill-rule="evenodd" d="{LOGO_HEAD} {eyes}"/></svg></svg>"#
    )
}

fn stroke(d: &str) -> String {
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="black" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">{d}</svg>"#)
}

pub fn icon(name: &str) -> Option<String> {
    let d = match name {
        "check" => r#"<path d="M3.5 8.5l3 3 6-7"/>"#,
        "x" => r#"<path d="M4 4l8 8M12 4l-8 8"/>"#,
        "plus" => r#"<path d="M8 3v10M3 8h10"/>"#,
        "send" => r#"<path d="M8 13V3M4 7l4-4 4 4"/>"#,
        "stop" => r#"<rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="black"/>"#,
        "copy" => r#"<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5"/><path d="M10.5 3H4.5A1.5 1.5 0 0 0 3 4.5v6"/>"#,
        "chevron-down" => r#"<path d="M4.5 6.5L8 10l3.5-3.5"/>"#,
        "chevron-right" => r#"<path d="M6.5 4.5L10 8l-3.5 3.5"/>"#,
        "branch" => r#"<circle cx="5" cy="4" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="11" cy="6" r="1.5"/><path d="M5 5.5v5M11 7.5c0 2-2 2.5-6 3"/>"#,
        "arrow-right" => r#"<path d="M3 8h10M9 4l4 4-4 4"/>"#,
        "gear" => r#"<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2"/>"#,
        "search" => r#"<circle cx="7" cy="7" r="4"/><path d="M10 10l3 3"/>"#,
        "monitor" => r#"<rect x="2" y="3" width="12" height="8" rx="1.5"/><path d="M6 14h4M8 11v3"/>"#,
        "terminal" => r#"<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M5 7l2 1.5L5 10M8.5 10.5H11"/>"#,
        "file" => r#"<path d="M9 2.5H5A1.5 1.5 0 0 0 3.5 4v8A1.5 1.5 0 0 0 5 13.5h6a1.5 1.5 0 0 0 1.5-1.5V6z"/><path d="M9 2.5V6h3.5"/>"#,
        "folder" => r#"<path d="M2.5 5A1.5 1.5 0 0 1 4 3.5h2.5l1.5 1.5h4A1.5 1.5 0 0 1 13.5 6.5V11a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 11z"/>"#,
        "external" => r#"<path d="M9 3h4v4M13 3L7.5 8.5M11.5 9.5V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1h2.5"/>"#,
        "wrap" => r#"<path d="M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8M9.5 10.5L8 12l1.5 1.5M2.5 12h3"/>"#,
        "note" => r#"<path d="M3 3.5h10v7H8l-3 2.5v-2.5H3z"/>"#,
        "dot" => r#"<circle cx="8" cy="8" r="3" fill="black" stroke="none"/>"#,
        "ring" => r#"<circle cx="8" cy="8" r="5"/>"#,
        "half" => r#"<circle cx="8" cy="8" r="5"/><path d="M8 3a5 5 0 0 1 0 10z" fill="black"/>"#,
        "merge" => r#"<circle cx="5" cy="4" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="11" cy="12" r="1.5"/><path d="M5 5.5v5M5 5.5c0 3 6 3 6 5"/>"#,
        "image" => r#"<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1"/><path d="M3 12l3.5-3.5 2.5 2.5 1.5-1.5L13 12"/>"#,
        _ => return None,
    };
    Some(stroke(d))
}

pub struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        let svg = match path {
            "cat.svg" => Some(cat_svg(false)),
            "cat-small.svg" => Some(cat_svg(true)),
            p => p.strip_prefix("icons/").and_then(|n| n.strip_suffix(".svg")).and_then(icon),
        };
        Ok(svg.map(|s| Cow::Owned(s.into_bytes())))
    }

    fn list(&self, _path: &str) -> Result<Vec<SharedString>> {
        Ok(vec![])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cat_matches_logo_ts() {
        let svg = cat_svg(false);
        assert!(svg.contains(r#"viewBox="17.5 22 84 84""#));
        assert!(svg.contains("rotate(-3.2 60 66)"));
        assert!(svg.contains("fill-rule=\"evenodd\""));
        // Two eye pills after the head.
        assert_eq!(svg.matches(" A ").count(), 4);
        let small = logo_eyes(true);
        assert!((small[0][2] - 7.2 * 1.35).abs() < 1e-4);
    }

    #[test]
    fn every_icon_the_ui_names_exists() {
        for name in [
            "check",
            "x",
            "plus",
            "send",
            "stop",
            "copy",
            "chevron-down",
            "chevron-right",
            "branch",
            "gear",
            "search",
            "monitor",
            "terminal",
            "file",
            "folder",
            "external",
            "wrap",
            "note",
            "dot",
            "ring",
            "half",
            "merge",
            "image",
            "arrow-right",
        ] {
            assert!(Assets.load(&format!("icons/{name}.svg")).unwrap().is_some(), "{name}");
        }
        assert!(Assets.load("icons/nope.svg").unwrap().is_none());
    }
}
