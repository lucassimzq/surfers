//! A unified diff (what /api/tasks/:id/changes/file sends) as rows the diff view draws one per line, so it can
//! virtualize any size: hunk headers, context, added and removed lines with their old and new line numbers.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RowKind {
    Hunk,
    Context,
    Added,
    Removed,
    /// "\ No newline at end of file" and the like.
    Note,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub kind: RowKind,
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: String,
}

impl Row {
    /// The line a note on this row is about: its new number, else its old one.
    pub fn anchor(&self) -> Option<(bool, u32)> {
        self.new.map(|n| (true, n)).or(self.old.map(|o| (false, o)))
    }
}

fn hunk_starts(h: &str) -> Option<(u32, u32)> {
    // @@ -153,3 +153,4 @@ title
    let inner = h.strip_prefix("@@ ")?;
    let mut parts = inner.split_whitespace();
    let old = parts.next()?.strip_prefix('-')?;
    let new = parts.next()?.strip_prefix('+')?;
    let start = |s: &str| s.split(',').next().and_then(|n| n.parse().ok());
    Some((start(old)?, start(new)?))
}

pub fn parse(diff: &str) -> Vec<Row> {
    let mut rows = Vec::new();
    let (mut old, mut new) = (0u32, 0u32);
    let mut in_hunk = false;
    for line in diff.lines() {
        if line.starts_with("@@") {
            if let Some((o, n)) = hunk_starts(line) {
                old = o;
                new = n;
                in_hunk = true;
                rows.push(Row { kind: RowKind::Hunk, old: None, new: None, text: line.to_string() });
                continue;
            }
        }
        if !in_hunk {
            // diff --git, index, --- and +++ headers: the file tree already says which file this is.
            continue;
        }
        let (kind, text) = match line.as_bytes().first() {
            Some(b'+') => (RowKind::Added, &line[1..]),
            Some(b'-') => (RowKind::Removed, &line[1..]),
            Some(b' ') => (RowKind::Context, &line[1..]),
            Some(b'\\') => (RowKind::Note, line),
            None => (RowKind::Context, ""),
            _ => {
                // A new file's header in a multi-file diff.
                in_hunk = false;
                continue;
            }
        };
        let row = match kind {
            RowKind::Added => {
                new += 1;
                Row { kind, old: None, new: Some(new - 1), text: text.into() }
            }
            RowKind::Removed => {
                old += 1;
                Row { kind, old: Some(old - 1), new: None, text: text.into() }
            }
            RowKind::Context => {
                old += 1;
                new += 1;
                Row { kind, old: Some(old - 1), new: Some(new - 1), text: text.into() }
            }
            _ => Row { kind, old: None, new: None, text: text.into() },
        };
        rows.push(row);
    }
    rows
}

/// A tree of changed paths, folders first, for the inspector's file list.
#[derive(Debug, Clone, PartialEq)]
pub struct TreeRow {
    pub depth: usize,
    pub name: String,
    /// Some(index into the files) for a file, None for a folder.
    pub file: Option<usize>,
}

pub fn tree(paths: &[&str]) -> Vec<TreeRow> {
    let mut sorted: Vec<(usize, Vec<&str>)> = paths.iter().enumerate().map(|(i, p)| (i, p.split('/').collect())).collect();
    sorted.sort_by(|a, b| {
        // Folders before files at each level, then by name.
        let (pa, pb) = (&a.1, &b.1);
        for i in 0..pa.len().min(pb.len()) {
            let (a_dir, b_dir) = (i + 1 < pa.len(), i + 1 < pb.len());
            if pa[i] != pb[i] || a_dir != b_dir {
                return b_dir.cmp(&a_dir).then(pa[i].cmp(pb[i]));
            }
        }
        pa.len().cmp(&pb.len())
    });
    let mut out = Vec::new();
    let mut open: Vec<&str> = Vec::new();
    for (i, parts) in &sorted {
        let dirs = &parts[..parts.len() - 1];
        let same = open.iter().zip(dirs.iter()).take_while(|(a, b)| a == b).count();
        open.truncate(same);
        for d in &dirs[same..] {
            out.push(TreeRow { depth: open.len(), name: d.to_string(), file: None });
            open.push(d);
        }
        out.push(TreeRow { depth: open.len(), name: parts[parts.len() - 1].to_string(), file: Some(*i) });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = "diff --git a/Makefile b/Makefile\nindex 1..2 100644\n--- a/Makefile\n+++ b/Makefile\n@@ -153,3 +153,4 @@ check\n ##@ Checks\n-check: a\n+check: a b\n+build-check: x\n style-check:\n\\ No newline at end of file\n";

    #[test]
    fn numbers_lines_on_both_sides() {
        let rows = parse(DIFF);
        let kinds: Vec<RowKind> = rows.iter().map(|r| r.kind).collect();
        use RowKind::*;
        assert_eq!(kinds, vec![Hunk, Context, Removed, Added, Added, Context, Note]);
        assert_eq!((rows[1].old, rows[1].new), (Some(153), Some(153)));
        assert_eq!((rows[2].old, rows[2].new), (Some(154), None));
        assert_eq!((rows[3].old, rows[3].new), (None, Some(154)));
        assert_eq!((rows[4].old, rows[4].new), (None, Some(155)));
        assert_eq!((rows[5].old, rows[5].new), (Some(155), Some(156)));
        assert_eq!(rows[3].text, "check: a b");
        assert_eq!(rows[2].anchor(), Some((false, 154)));
    }

    #[test]
    fn builds_a_folder_tree() {
        let t = tree(&["Makefile", "build-app/src/main.rs", "build-app/Cargo.toml", "app/x.ts"]);
        let lines: Vec<String> = t.iter().map(|r| format!("{}{}", "  ".repeat(r.depth), r.name)).collect();
        assert_eq!(lines, vec!["app", "  x.ts", "build-app", "  src", "    main.rs", "  Cargo.toml", "Makefile"]);
        assert_eq!(t.iter().filter(|r| r.file.is_some()).count(), 4);
    }
}
