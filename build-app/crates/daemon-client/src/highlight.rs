//! A small, fast, line-at-a-time highlighter for diff rows, giving the six syntax colours of design/tokens.json
//! (keyword, string, number, function, type, comment). A diff shows lines out of context, so each line is read on its
//! own: good enough to colour code without a grammar per language, and cheap enough for 120 fps scrolling.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tok {
    Plain,
    Keyword,
    String,
    Number,
    Function,
    Type,
    Comment,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Rust,
    Ts,
    Swift,
    Python,
    Go,
    Shell,
    Css,
    Json,
    Toml,
    Make,
    Plain,
}

impl Lang {
    pub fn of(path: &str) -> Lang {
        let name = path.rsplit('/').next().unwrap_or(path);
        if name == "Makefile" || name.ends_with(".mk") {
            return Lang::Make;
        }
        match name.rsplit_once('.').map(|(_, e)| e).unwrap_or("") {
            "rs" => Lang::Rust,
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" => Lang::Ts,
            "swift" => Lang::Swift,
            "py" => Lang::Python,
            "go" => Lang::Go,
            "sh" | "bash" | "zsh" => Lang::Shell,
            "css" | "scss" => Lang::Css,
            "json" | "jsonc" => Lang::Json,
            "toml" | "yaml" | "yml" => Lang::Toml,
            _ => Lang::Plain,
        }
    }

    fn keywords(self) -> &'static [&'static str] {
        match self {
            Lang::Rust => &[
                "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut",
                "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe", "use", "where", "while",
            ],
            Lang::Ts => &[
                "as",
                "async",
                "await",
                "break",
                "case",
                "catch",
                "class",
                "const",
                "continue",
                "default",
                "delete",
                "do",
                "else",
                "export",
                "extends",
                "false",
                "finally",
                "for",
                "from",
                "function",
                "if",
                "import",
                "in",
                "instanceof",
                "interface",
                "let",
                "new",
                "null",
                "of",
                "return",
                "satisfies",
                "static",
                "switch",
                "this",
                "throw",
                "true",
                "try",
                "type",
                "typeof",
                "undefined",
                "var",
                "void",
                "while",
                "yield",
            ],
            Lang::Swift => &[
                "as",
                "async",
                "await",
                "break",
                "case",
                "catch",
                "class",
                "continue",
                "default",
                "defer",
                "do",
                "else",
                "enum",
                "extension",
                "false",
                "for",
                "func",
                "guard",
                "if",
                "import",
                "in",
                "init",
                "let",
                "nil",
                "private",
                "protocol",
                "public",
                "return",
                "self",
                "static",
                "struct",
                "switch",
                "throw",
                "throws",
                "true",
                "try",
                "var",
                "while",
            ],
            Lang::Python => &[
                "and", "as", "async", "await", "break", "class", "continue", "def", "elif", "else", "except", "False", "finally", "for", "from", "if", "import", "in", "is", "lambda", "None", "not",
                "or", "pass", "raise", "return", "self", "True", "try", "while", "with", "yield",
            ],
            Lang::Go => &[
                "break",
                "case",
                "chan",
                "const",
                "continue",
                "default",
                "defer",
                "else",
                "false",
                "for",
                "func",
                "go",
                "if",
                "import",
                "interface",
                "map",
                "nil",
                "package",
                "range",
                "return",
                "select",
                "struct",
                "switch",
                "true",
                "type",
                "var",
            ],
            Lang::Shell => &["case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "function", "if", "in", "local", "return", "set", "then", "while"],
            Lang::Json | Lang::Toml => &["true", "false", "null"],
            Lang::Make => &["ifeq", "ifneq", "ifdef", "ifndef", "else", "endif", "include", "export"],
            Lang::Css | Lang::Plain => &[],
        }
    }

    fn line_comment(self) -> &'static [&'static str] {
        match self {
            Lang::Rust | Lang::Ts | Lang::Swift | Lang::Go => &["//"],
            Lang::Python | Lang::Shell | Lang::Toml | Lang::Make => &["#"],
            Lang::Css => &[],
            Lang::Json | Lang::Plain => &["//"],
        }
    }
}

/// Spans of a line as (byte range end, token): each span runs from the previous end.
pub fn line(text: &str, lang: Lang) -> Vec<(usize, Tok)> {
    let mut out: Vec<(usize, Tok)> = Vec::new();
    let push = |out: &mut Vec<(usize, Tok)>, end: usize, t: Tok| {
        if let Some(last) = out.last_mut() {
            if last.1 == t {
                last.0 = end;
                return;
            }
        }
        out.push((end, t));
    };
    if lang == Lang::Plain {
        return vec![(text.len(), Tok::Plain)];
    }
    let b = text.as_bytes();
    let trimmed = text.trim_start();
    // Lines inside a block comment, as diffs show them.
    if (trimmed.starts_with("/*") || trimmed.starts_with("* ") || trimmed == "*" || trimmed.starts_with("*/")) && lang != Lang::Python {
        return vec![(text.len(), Tok::Comment)];
    }
    let keywords = lang.keywords();
    let comments = lang.line_comment();
    let mut i = 0;
    while i < b.len() {
        let rest = &text[i..];
        if comments.iter().any(|c| rest.starts_with(c)) && !(lang == Lang::Shell && i > 0 && b[i - 1] == b'$') {
            push(&mut out, b.len(), Tok::Comment);
            break;
        }
        if rest.starts_with("/*") {
            let end = rest.find("*/").map_or(b.len(), |e| i + e + 2);
            push(&mut out, end, Tok::Comment);
            i = end;
            continue;
        }
        let c = b[i];
        if c == b'"' || c == b'\'' || c == b'`' {
            // A Rust lifetime ('a) is not a string.
            if c == b'\'' && lang == Lang::Rust && b.get(i + 2).is_some_and(|&n| n != b'\'') && b.get(i + 1).is_some_and(|n| n.is_ascii_alphabetic()) {
                let mut j = i + 1;
                while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_') {
                    j += 1;
                }
                push(&mut out, j, Tok::Keyword);
                i = j;
                continue;
            }
            let mut j = i + 1;
            while j < b.len() && b[j] != c {
                if b[j] == b'\\' {
                    j += 1;
                }
                j += 1;
            }
            let end = (j + 1).min(b.len());
            push(&mut out, end, Tok::String);
            i = end;
            continue;
        }
        if c.is_ascii_digit() && (i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_')) {
            let mut j = i + 1;
            while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_' || b[j] == b'.') {
                j += 1;
            }
            push(&mut out, j, Tok::Number);
            i = j;
            continue;
        }
        if c.is_ascii_alphabetic() || c == b'_' || c == b'$' || c == b'@' {
            let mut j = i + 1;
            while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_' || b[j] == b'$' || (lang == Lang::Css && b[j] == b'-')) {
                j += 1;
            }
            let word = &text[i..j];
            let next = text[j..].trim_start();
            let tok = if keywords.contains(&word) {
                Tok::Keyword
            } else if lang == Lang::Json && next.starts_with(':') {
                Tok::Type
            } else if next.starts_with('(') || (lang == Lang::Rust && next.starts_with('!')) {
                Tok::Function
            } else if word.as_bytes()[0].is_ascii_uppercase() && word.len() > 1 {
                Tok::Type
            } else {
                Tok::Plain
            };
            push(&mut out, j, tok);
            i = j;
            continue;
        }
        // One whole UTF-8 character of punctuation or space.
        let w = text[i..].chars().next().map_or(1, char::len_utf8);
        push(&mut out, i + w, Tok::Plain);
        i += w;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(text: &str, lang: Lang) -> Vec<(&str, Tok)> {
        let mut start = 0;
        line(text, lang)
            .into_iter()
            .map(|(end, t)| {
                let s = &text[start..end];
                start = end;
                (s, t)
            })
            .filter(|(s, _)| !s.trim().is_empty())
            .collect()
    }

    #[test]
    fn colours_rust() {
        let s = spans("pub fn parse(diff: &str) -> Vec<Row> { // rows", Lang::Rust);
        assert!(s.contains(&("pub fn ", Tok::Keyword)) || s.contains(&("pub", Tok::Keyword)));
        assert!(s.contains(&("parse", Tok::Function)));
        assert!(s.contains(&("Vec", Tok::Type)));
        assert_eq!(s.last().unwrap(), &("// rows", Tok::Comment));
    }

    #[test]
    fn colours_strings_numbers_and_ts() {
        let s = spans("const x = fetch('/api', 42);", Lang::Ts);
        assert!(s.contains(&("const", Tok::Keyword)));
        assert!(s.contains(&("fetch", Tok::Function)));
        assert!(s.contains(&("'/api'", Tok::String)));
        assert!(s.contains(&("42", Tok::Number)));
    }

    #[test]
    fn spans_cover_the_whole_line_even_with_wide_characters() {
        let text = "let s = \"漢字\"; // 🙂 done";
        let sp = line(text, Lang::Rust);
        assert_eq!(sp.last().unwrap().0, text.len());
        for (end, _) in &sp {
            assert!(text.is_char_boundary(*end));
        }
    }

    #[test]
    fn picks_a_language_by_file_name() {
        assert_eq!(Lang::of("build-app/src/main.rs"), Lang::Rust);
        assert_eq!(Lang::of("Makefile"), Lang::Make);
        assert_eq!(Lang::of("README"), Lang::Plain);
    }
}
