import Foundation

/// One block of a Markdown document (an artifact or a .md file), read as a document rather than a chat reply: headings
/// keep their level, lists nest, code keeps its language. The Mac draws the same with react-markdown (`.md-doc`).
indirect enum DocBlock: Equatable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case list([DocItem])
    case quote([DocBlock])
    case code(lang: String, text: String)
    case table(rows: [[String]], aligns: [DocAlign])
    case image(alt: String, url: String)
    case rule
}

/// One line of a list. Depth 0 is the outer list; `number` is set for numbered items, `checked` for task items.
struct DocItem: Equatable {
    var depth: Int
    var number: Int? = nil
    var checked: Bool? = nil
    var text: String
}

enum DocAlign: Equatable { case leading, center, trailing }

enum DocFormat {
    static func blocks(_ text: String) -> [DocBlock] {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        return parse(lines[...])
    }

    private static func parse(_ lines: ArraySlice<String>) -> [DocBlock] {
        let lines = Array(lines)
        var out: [DocBlock] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.isEmpty { i += 1; continue }

            if let fence = fenceOpen(t) {
                let lang = String(t.dropFirst(fence.count)).trimmingCharacters(in: .whitespaces).split(separator: " ").first.map(String.init) ?? ""
                var code: [String] = []
                let indent = line.prefix { $0 == " " }.count
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    code.append(String(lines[i].dropFirst(min(indent, lines[i].prefix { $0 == " " }.count))))
                    i += 1
                }
                i += 1
                out.append(.code(lang: lang.lowercased(), text: code.joined(separator: "\n")))
                continue
            }
            if isRule(t) { out.append(.rule); i += 1; continue }
            if let h = heading(t) { out.append(.heading(level: h.level, text: h.text)); i += 1; continue }
            if t.hasPrefix(">") {
                var inner: [String] = []
                while i < lines.count {
                    let q = lines[i].trimmingCharacters(in: .whitespaces)
                    guard q.hasPrefix(">") else { break }
                    var rest = String(q.dropFirst())
                    if rest.hasPrefix(" ") { rest.removeFirst() }
                    inner.append(rest); i += 1
                }
                out.append(.quote(quoteBlocks(inner)))
                continue
            }
            if i + 1 < lines.count, t.contains("|"), let aligns = separator(lines[i + 1]) {
                var rows = [cells(t)]
                i += 2
                while i < lines.count {
                    let r = lines[i].trimmingCharacters(in: .whitespaces)
                    guard !r.isEmpty, r.contains("|") else { break }
                    rows.append(cells(r)); i += 1
                }
                let width = max(aligns.count, rows.map(\.count).max() ?? 0)
                rows = rows.map { $0.count < width ? $0 + Array(repeating: "", count: width - $0.count) : Array($0.prefix(width)) }
                out.append(.table(rows: rows, aligns: aligns + Array(repeating: .leading, count: max(0, width - aligns.count))))
                continue
            }
            if let img = image(t) { out.append(.image(alt: img.alt, url: img.url)); i += 1; continue }
            if item(line) != nil {
                var items: [DocItem] = []
                var indents: [Int] = []
                var counts: [Int: Int] = [:]
                while i < lines.count {
                    let l = lines[i]
                    let lt = l.trimmingCharacters(in: .whitespaces)
                    if let it = item(l) {
                        // A numbered list and a bulleted one side by side are two lists.
                        if let root = indents.first, it.indent <= root, let first = items.first, (first.number != nil) != (it.number != nil) { break }
                        while let top = indents.last, top > it.indent { indents.removeLast() }
                        if indents.last.map({ $0 < it.indent }) ?? true { indents.append(it.indent) }
                        let depth = indents.count - 1
                        for d in counts.keys where d > depth { counts[d] = nil }
                        var number: Int?
                        if let n = it.number {
                            number = counts[depth].map { $0 + 1 } ?? n
                            counts[depth] = number
                        } else {
                            counts[depth] = nil
                        }
                        items.append(DocItem(depth: depth, number: number, checked: it.checked, text: inlineImages(it.text)))
                        i += 1
                    } else if lt.isEmpty {
                        // A blank line inside a list: it goes on if the next line is another item or indented text.
                        guard i + 1 < lines.count else { break }
                        let next = lines[i + 1]
                        if item(next) != nil || (next.hasPrefix("  ") && !next.trimmingCharacters(in: .whitespaces).isEmpty) { i += 1 } else { break }
                    } else if !items.isEmpty, l.hasPrefix("  ") || l.hasPrefix("\t"), fenceOpen(lt) == nil, !lt.hasPrefix(">") {
                        items[items.count - 1].text += " " + inlineImages(lt)
                        i += 1
                    } else if !items.isEmpty, !startsBlock(lt), !l.hasPrefix(" ") {
                        // A lazy line carries on the item above.
                        items[items.count - 1].text += " " + inlineImages(lt)
                        i += 1
                    } else {
                        break
                    }
                }
                out.append(.list(items))
                continue
            }
            // A paragraph runs until a blank line or the start of another block. One break reads as a space; two
            // spaces or a backslash at the end of a line keep the break.
            var para = ""
            while i < lines.count {
                let raw = lines[i]
                let p = raw.trimmingCharacters(in: .whitespaces)
                if p.isEmpty || (!para.isEmpty && startsBlock(p)) || (!para.isEmpty && item(raw) != nil) { break }
                if !para.isEmpty { para += para.hasSuffix("\n") ? "" : " " }
                let hard = raw.hasSuffix("  ") || p.hasSuffix("\\")
                para += (p.hasSuffix("\\") ? String(p.dropLast()) : p) + (hard ? "\n" : "")
                i += 1
            }
            out.append(.paragraph(inlineImages(para.trimmingCharacters(in: .newlines))))
        }
        return out
    }

    /// A quote's lines as blocks. A GitHub mark on its first line ("[!NOTE]", "[!WARNING] Title") becomes a bold first line.
    private static func quoteBlocks(_ lines: [String]) -> [DocBlock] {
        guard let first = lines.first?.trimmingCharacters(in: .whitespaces),
              let r = first.range(of: "^\\[!([A-Za-z]+)\\]\\s*", options: .regularExpression) else { return parse(lines[...]) }
        let kind = first[r].trimmingCharacters(in: CharacterSet(charactersIn: "[]! \t")).capitalized
        let title = String(first[r.upperBound...])
        return [.paragraph("**\(title.isEmpty ? kind : title)**")] + parse(lines.dropFirst())
    }

    /// Whether a line starts a block of its own, so it ends a paragraph above it.
    private static func startsBlock(_ t: String) -> Bool {
        fenceOpen(t) != nil || isRule(t) || heading(t) != nil || t.hasPrefix(">") || image(t) != nil || (t.hasPrefix("|") && t.dropFirst().contains("|"))
    }

    private static func fenceOpen(_ t: String) -> String? {
        if t.hasPrefix("```") { return "```" }
        if t.hasPrefix("~~~") { return "~~~" }
        return nil
    }

    static func isRule(_ t: String) -> Bool {
        t.range(of: "^([-*_])([ \\t]*\\1){2,}[ \\t]*$", options: .regularExpression) != nil
    }

    static func heading(_ t: String) -> (level: Int, text: String)? {
        guard let r = t.range(of: "^#{1,6}([ \\t]+|$)", options: .regularExpression) else { return nil }
        let level = t[r].filter { $0 == "#" }.count
        var text = String(t[r.upperBound...]).trimmingCharacters(in: .whitespaces)
        if let tail = text.range(of: "[ \\t]+#+$", options: .regularExpression) { text.removeSubrange(tail) }
        return (level, text)
    }

    /// "|---|:--:|--:|" into each column's alignment; nil when the line isn't a table's separator.
    static func separator(_ line: String) -> [DocAlign]? {
        let parts = cells(line.trimmingCharacters(in: .whitespaces))
        guard !parts.isEmpty, line.contains("-") else { return nil }
        var out: [DocAlign] = []
        for p in parts {
            guard p.range(of: "^:?-+:?$", options: .regularExpression) != nil else { return nil }
            out.append(p.hasPrefix(":") && p.hasSuffix(":") ? .center : p.hasSuffix(":") ? .trailing : .leading)
        }
        return out
    }

    /// "| a | b |" into its cells. A "\|" stays in its cell.
    static func cells(_ row: String) -> [String] {
        var t = row
        if t.hasPrefix("|") { t.removeFirst() }
        if t.hasSuffix("|"), !t.hasSuffix("\\|") { t.removeLast() }
        var out: [String] = []
        var cur = ""
        var prev: Character = " "
        for ch in t {
            if ch == "|", prev != "\\" { out.append(cur); cur = "" } else if ch == "|" { cur.removeLast(); cur.append(ch) } else { cur.append(ch) }
            prev = ch
        }
        out.append(cur)
        return out.map { $0.trimmingCharacters(in: .whitespaces) }
    }

    /// A line that is only a picture: ![alt](url "title"). One on another site isn't: it reads as a link to it
    /// (inlineImages), so nothing is fetched from there before you ask. The same as on the Mac (MdImg in ui.tsx).
    static func image(_ t: String) -> (alt: String, url: String)? {
        guard let m = t.firstMatch(of: /^!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)$/), !m.2.hasPrefix("http") else { return nil }
        return (String(m.1), String(m.2))
    }

    /// Pictures in running text read as a link to them (or just their words), since a line of text can't hold one.
    static func inlineImages(_ s: String) -> String {
        guard s.contains("![") else { return s }
        return s.replacing(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/) { m in
            let alt = m.1.isEmpty ? "picture" : String(m.1)
            return m.2.hasPrefix("http") ? "[\(alt)](\(m.2))" : alt
        }
    }

    /// A list line: its indent, number (for "3."), task box ("[ ]", "[x]") and text.
    static func item(_ line: String) -> (indent: Int, number: Int?, checked: Bool?, text: String)? {
        guard let m = line.firstMatch(of: /^([ \t]*)([-*+]|[0-9]{1,9}[.)])[ \t]+(.*)$/) else { return nil }
        let indent = m.1.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        let marker = String(m.2)
        var text = String(m.3)
        if isRule(line.trimmingCharacters(in: .whitespaces)) { return nil }
        var checked: Bool?
        if text.hasPrefix("[ ] ") || text == "[ ]" { checked = false; text = String(text.dropFirst(3)).trimmingCharacters(in: .whitespaces) }
        else if text.lowercased().hasPrefix("[x] ") || text.lowercased() == "[x]" { checked = true; text = String(text.dropFirst(3)).trimmingCharacters(in: .whitespaces) }
        let number = marker.first?.isNumber == true ? Int(marker.dropLast()) : nil
        return (indent, number, checked, text)
    }
}
