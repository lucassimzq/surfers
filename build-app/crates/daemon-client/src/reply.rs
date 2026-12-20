//! Reading a reply the way the cockpit draws it: Markdown-ish blocks, plus the reply marks the Mac and iPhone parse
//! (app/src/ui/reply-format.ts): [!CHOOSE] pick cards, [!NEXT] steps, [!WARNING] notes. Kept small on purpose: the
//! turn log is compact text, not a document renderer.

#[derive(Debug, Clone, PartialEq)]
pub enum Block {
    Heading(u8, String),
    Paragraph(String),
    /// Bullet or numbered items.
    List(Vec<String>),
    Quote(String),
    Code {
        lang: String,
        text: String,
    },
    /// A pick: the question and its options; the recommended one first.
    Choose {
        question: String,
        options: Vec<ChooseOption>,
    },
    Next(Vec<String>),
    Callout {
        kind: String,
        title: String,
        text: String,
    },
    Rule,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChooseOption {
    /// What is sent when you pick it ("A · Three panes").
    pub label: String,
    pub line: String,
    pub recommended: bool,
}

fn parse_option(item: &str) -> ChooseOption {
    let recommended = item.contains("(recommended)");
    let clean = item.replace("(recommended)", "").trim().trim_end_matches('.').to_string();
    let (label, line) = match clean.split_once(':') {
        Some((l, r)) => (l.trim().to_string(), r.trim().to_string()),
        None => (clean.clone(), String::new()),
    };
    ChooseOption { label, line, recommended }
}

fn item_of(line: &str) -> Option<&str> {
    let t = line.trim_start();
    if let Some(r) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")) {
        return Some(r);
    }
    let digits = t.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 {
        if let Some(r) = t[digits..].strip_prefix(". ") {
            return Some(r);
        }
    }
    None
}

pub fn blocks(text: &str) -> Vec<Block> {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    let mut i = 0;
    let mut para: Vec<&str> = Vec::new();
    let flush = |para: &mut Vec<&str>, out: &mut Vec<Block>| {
        if !para.is_empty() {
            out.push(Block::Paragraph(para.join(" ")));
            para.clear();
        }
    };
    while i < lines.len() {
        let line = lines[i];
        let t = line.trim();
        if let Some(lang) = t.strip_prefix("```") {
            flush(&mut para, &mut out);
            let mut code = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].trim_start().starts_with("```") {
                code.push(lines[i]);
                i += 1;
            }
            out.push(Block::Code { lang: lang.trim().to_string(), text: code.join("\n") });
            i += 1;
            continue;
        }
        if t.is_empty() {
            flush(&mut para, &mut out);
            i += 1;
            continue;
        }
        if t.starts_with('>') {
            flush(&mut para, &mut out);
            let mut quote = Vec::new();
            while i < lines.len() && lines[i].trim_start().starts_with('>') {
                let q = lines[i].trim_start()[1..].trim_start();
                quote.push(q);
                i += 1;
            }
            out.push(quote_block(&quote));
            continue;
        }
        if let Some(h) = t.strip_prefix('#') {
            let level = 1 + h.chars().take_while(|&c| c == '#').count();
            let title = h.trim_start_matches('#').trim();
            if level <= 6 && h.starts_with([' ', '#']) {
                flush(&mut para, &mut out);
                out.push(Block::Heading(level as u8, title.to_string()));
                i += 1;
                continue;
            }
        }
        if t == "---" || t == "***" {
            flush(&mut para, &mut out);
            out.push(Block::Rule);
            i += 1;
            continue;
        }
        if item_of(line).is_some() {
            flush(&mut para, &mut out);
            let mut items = Vec::new();
            while i < lines.len() {
                match item_of(lines[i]) {
                    Some(it) => items.push(it.to_string()),
                    None if !lines[i].trim().is_empty() && lines[i].starts_with("  ") => {
                        if let Some(last) = items.last_mut() {
                            last.push(' ');
                            last.push_str(lines[i].trim());
                        }
                    }
                    None => break,
                }
                i += 1;
            }
            out.push(Block::List(items));
            continue;
        }
        para.push(t);
        i += 1;
    }
    flush(&mut para, &mut out);
    out
}

fn quote_block(lines: &[&str]) -> Block {
    let first = lines.first().copied().unwrap_or("");
    if let Some(rest) = first.strip_prefix("[!") {
        if let Some((kind, title)) = rest.split_once(']') {
            let kind = kind.to_ascii_uppercase();
            let title = title.trim().to_string();
            let body: Vec<&str> = lines[1..].to_vec();
            let items: Vec<&str> = body.iter().filter_map(|l| item_of(l)).collect();
            match kind.as_str() {
                "CHOOSE" => return Block::Choose { question: title, options: items.iter().map(|s| parse_option(s)).collect() },
                "NEXT" => return Block::Next(items.iter().map(|s| s.trim().to_string()).collect()),
                _ => return Block::Callout { kind, title, text: body.join(" ").trim().to_string() },
            }
        }
    }
    Block::Quote(lines.join(" "))
}

/// Inline spans of a paragraph: `code`, **bold**, and plain text. Links stay as their words.
#[derive(Debug, Clone, PartialEq)]
pub enum Inline {
    Text(String),
    Code(String),
    Bold(String),
}

pub fn inline(text: &str) -> Vec<Inline> {
    let mut out = Vec::new();
    let mut rest = text;
    let mut plain = String::new();
    while !rest.is_empty() {
        if let Some(r) = rest.strip_prefix('`') {
            if let Some(end) = r.find('`') {
                if !plain.is_empty() {
                    out.push(Inline::Text(std::mem::take(&mut plain)));
                }
                out.push(Inline::Code(r[..end].to_string()));
                rest = &r[end + 1..];
                continue;
            }
        }
        if let Some(r) = rest.strip_prefix("**") {
            if let Some(end) = r.find("**") {
                if !plain.is_empty() {
                    out.push(Inline::Text(std::mem::take(&mut plain)));
                }
                out.push(Inline::Bold(r[..end].to_string()));
                rest = &r[end + 2..];
                continue;
            }
        }
        // [words](link) reads as its words.
        if let Some(r) = rest.strip_prefix('[') {
            if let Some(close) = r.find("](") {
                if let Some(end) = r[close + 2..].find(')') {
                    plain.push_str(&r[..close]);
                    rest = &r[close + 2 + end + 1..];
                    continue;
                }
            }
        }
        let ch = rest.chars().next().unwrap();
        plain.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    if !plain.is_empty() {
        out.push(Inline::Text(plain));
    }
    out
}

/// Plain one-line text for rails and titles: marks dropped.
pub fn plain_line(text: &str) -> String {
    let first = text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("```")).unwrap_or("");
    let mut t = first.trim_start_matches(['#', '>', ' ']);
    if let Some(item) = item_of(t) {
        t = item;
    }
    inline(t)
        .into_iter()
        .map(|s| match s {
            Inline::Text(t) | Inline::Code(t) | Inline::Bold(t) => t,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_choose_card() {
        let b = blocks("Pick one:\n\n> [!CHOOSE] Which layout?\n> - A · Three panes: rail, log, inspector. (recommended)\n> - B · Two panes");
        assert_eq!(b[0], Block::Paragraph("Pick one:".into()));
        match &b[1] {
            Block::Choose { question, options } => {
                assert_eq!(question, "Which layout?");
                assert_eq!(options.len(), 2);
                assert_eq!(options[0].label, "A · Three panes");
                assert_eq!(options[0].line, "rail, log, inspector");
                assert!(options[0].recommended);
                assert!(!options[1].recommended);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn reads_code_lists_headings_and_callouts() {
        let b = blocks("## Done\n- one\n- two\n\n```rust\nfn main() {}\n```\n> [!WARNING] Careful\n> It breaks.\n> [!NEXT]\n");
        assert_eq!(b[0], Block::Heading(2, "Done".into()));
        assert_eq!(b[1], Block::List(vec!["one".into(), "two".into()]));
        assert_eq!(b[2], Block::Code { lang: "rust".into(), text: "fn main() {}".into() });
        assert!(matches!(&b[3], Block::Callout { kind, title, .. } if kind == "WARNING" && title == "Careful"));
    }

    #[test]
    fn splits_inline_marks() {
        assert_eq!(
            inline("Run `make check` **now** at [the docs](https://x)"),
            vec![Inline::Text("Run ".into()), Inline::Code("make check".into()), Inline::Text(" ".into()), Inline::Bold("now".into()), Inline::Text(" at the docs".into())]
        );
        assert_eq!(plain_line("## **Built** it\nmore"), "Built it");
    }
}
