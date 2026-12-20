//! Notes you leave before sending them as one message: on lines of a job's changes (app/src/ui/job-state.ts
//! notesMessage) and pins on an HTML artifact (app/src/shared/artifact-notes.ts artifactMessage). Same words as the
//! Mac and iPhone, so the crew reads them the same way whichever app you used.

#[derive(Debug, Clone, PartialEq)]
pub struct LineNote {
    pub path: String,
    pub line: u32,
    pub code: String,
    pub body: String,
}

pub fn notes_message(list: &[LineNote], extra: &str) -> String {
    let parts = list.iter().enumerate().map(|(i, n)| {
        let code = n.code.trim();
        let code = if code.is_empty() { String::new() } else { format!(" (`{}`)", code.chars().take(120).collect::<String>().replace('`', "'")) };
        format!("{}. {}, line {}{}: {}", i + 1, n.path, n.line, code, n.body.trim())
    });
    let head = if list.len() == 1 { "A note on your changes:".to_string() } else { format!("{} notes on your changes:", list.len()) };
    let mut out: Vec<String> = Vec::new();
    if !extra.trim().is_empty() {
        out.push(extra.trim().to_string());
    }
    out.push(head);
    out.extend(parts);
    out.push("Please make these changes and update the pull request.".into());
    out.join("\n")
}

#[derive(Debug, Clone, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct ArtifactPin {
    /// 0..1 across the page's width.
    pub x: f64,
    /// CSS pixels from the top of the page.
    pub y: f64,
    /// What the page says is there, like 'the "Continue" button'.
    #[serde(default)]
    pub what: String,
    pub note: String,
}

pub fn pin_place(x: f64, y: f64) -> String {
    format!("At {}% across, {}px down", (x.clamp(0., 1.) * 100.).round() as i64, y.max(0.).round() as i64)
}

pub fn artifact_message(title: &str, version: u32, pins: &[ArtifactPin], text: &str) -> String {
    let said = text.trim();
    let v = if version > 1 { format!(" (v{version})") } else { String::new() };
    let notes: Vec<&ArtifactPin> = pins.iter().filter(|p| !p.note.trim().is_empty()).collect();
    if notes.is_empty() {
        return if said.is_empty() { String::new() } else { format!("About \"{title}\"{v}: {said}") };
    }
    let mut block = vec![format!("Notes on \"{title}\"{v}:")];
    for (i, p) in notes.iter().enumerate() {
        let place = if p.what.is_empty() { pin_place(p.x, p.y) } else { format!("On {}", p.what) };
        let note = p.note.trim().split_whitespace().collect::<Vec<_>>().join(" ");
        block.push(format!("{}. {place}: {note}", i + 1));
    }
    [said.to_string(), block.join("\n")].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_notes_read_like_the_mac() {
        let one = vec![LineNote { path: "Makefile".into(), line: 154, code: "check: a `b`".into(), body: " Add build-check ".into() }];
        assert_eq!(notes_message(&one, ""), "A note on your changes:\n1. Makefile, line 154 (`check: a 'b'`): Add build-check\nPlease make these changes and update the pull request.");
        let two = vec![one[0].clone(), LineNote { path: "a.rs".into(), line: 1, code: "  ".into(), body: "why?".into() }];
        let m = notes_message(&two, "Also rename it");
        assert!(m.starts_with("Also rename it\n2 notes on your changes:\n"));
        assert!(m.contains("2. a.rs, line 1: why?"));
    }

    #[test]
    fn artifact_pins_read_like_the_mac() {
        let pins = vec![
            ArtifactPin { x: 0.5, y: 10., what: "the \"Continue\" button".into(), note: "say\n Get started".into() },
            ArtifactPin { x: 0.42, y: 380.2, what: String::new(), note: "too grey".into() },
            ArtifactPin { x: 0.1, y: 1., what: String::new(), note: "  ".into() },
        ];
        assert_eq!(
            artifact_message("Onboarding mock", 2, &pins, "Make it warmer overall"),
            "Make it warmer overall\n\nNotes on \"Onboarding mock\" (v2):\n1. On the \"Continue\" button: say Get started\n2. At 42% across, 380px down: too grey"
        );
        assert_eq!(artifact_message("Mock", 1, &[], "hi"), "About \"Mock\": hi");
        assert_eq!(artifact_message("Mock", 1, &[], " "), "");
    }
}
