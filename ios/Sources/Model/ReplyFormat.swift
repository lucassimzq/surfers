import Foundation

/// One block of an agent reply. The same layout marks as the Mac app (app/src/ui/reply-format.ts there):
///
///     **One-line answer.**        first paragraph, all bold   -> larger answer line
///     ## Short heading            a quiet section label
///     Short line ending in ":"    right before a list         -> small label over the list
///     > [!WARNING] Title          a tinted warning box
///     :unchecked[a claim]         dotted underline + "Not checked" (inline, see ReplyView)
///     > [!NEXT]                   up to three follow-ups      -> buttons on the latest reply
///     > - Add a level column
enum ReplyBlock: Equatable {
    case answer(String)
    case heading(String)
    case label(String)
    case paragraph(String)
    case bullets([String])
    case numbered(start: Int, items: [String])
    case warning(title: String, body: String)
    case quote(String)
    case code(String)
    case table(String)
    case next([String])
    case choose(question: String, choices: [ReplyChoice])
}

/// One `> [!CHOOSE]` card of a reply: its question and options.
struct ReplyCard: Equatable {
    var question: String
    var choices: [ReplyChoice]
}

/// One option in a `> [!CHOOSE]` block: "key · name: one line (recommended)". Key and line are optional.
struct ReplyChoice: Equatable {
    var key: String?
    var name: String
    var line: String?
    var recommended = false

    /// What tapping it sends, as if typed: "B · Close at the top", or just the name.
    var text: String { key.map { "\($0) · \(name)" } ?? name }
}

enum ReplyFormat {
    /// Between a card's question and its pick, in the one message a reply with several cards sends (as on the Mac).
    static let pickSeparator = " → "

    /// A tap on an option of one of several cards: holds it as that card's pick, or clears it when it was already held.
    static func pick(_ picks: [Int: String], card: Int, _ text: String) -> [Int: String] {
        var next = picks
        next[card] = picks[card] == text ? nil : text
        return next
    }

    /// The one message for a reply with several cards: a line per card you picked, "Open task? → C1 · Sidebar rail",
    /// in card order; cards with no pick are skipped. Matches picksText in app/src/ui/reply-format.ts.
    static func picksText(_ questions: [String], _ picks: [Int: String]) -> String {
        questions.enumerated().compactMap { i, q in picks[i].map { q + pickSeparator + $0 } }.joined(separator: "\n")
    }

    /// Splits a reply into blocks. Inline marks (bold, code, links, :unchecked[...]) stay in the text.
    static func blocks(_ text: String) -> [ReplyBlock] {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var out: [ReplyBlock] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty { i += 1; continue }

            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                let fence = String(trimmed.prefix(3))
                var code: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    code.append(lines[i]); i += 1
                }
                i += 1
                out.append(.code(code.joined(separator: "\n")))
                continue
            }
            if trimmed.hasPrefix(">") {
                var quoted: [String] = []
                while i < lines.count {
                    let t = lines[i].trimmingCharacters(in: .whitespaces)
                    guard t.hasPrefix(">") else { break }
                    var rest = String(t.dropFirst())
                    if rest.hasPrefix(" ") { rest.removeFirst() }
                    quoted.append(rest); i += 1
                }
                if let block = quoteBlock(quoted) { out.append(block) }
                continue
            }
            // A mark with no ">" in front: it and the list under it read the same as a quote.
            if ReplyWords.mark(trimmed) != nil {
                var quoted = [trimmed]
                i += 1
                while i < lines.count, bullet(lines[i]) != nil || numbered(lines[i]) != nil {
                    quoted.append(lines[i].trimmingCharacters(in: .whitespaces)); i += 1
                }
                if let block = quoteBlock(quoted) { out.append(block) }
                continue
            }
            if let h = heading(trimmed) { out.append(.heading(h)); i += 1; continue }
            if trimmed.hasPrefix("|") {
                var rows: [String] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("|") {
                    rows.append(lines[i].trimmingCharacters(in: .whitespaces)); i += 1
                }
                out.append(.table(rows.joined(separator: "\n")))
                continue
            }
            if bullet(line) != nil {
                var items: [String] = []
                while i < lines.count {
                    if let item = bullet(lines[i]) { items.append(item) }
                    else if let last = items.last, isContinuation(lines[i]) { items[items.count - 1] = last + " " + lines[i].trimmingCharacters(in: .whitespaces) }
                    else { break }
                    i += 1
                }
                out.append(.bullets(items))
                continue
            }
            if let first = numbered(line) {
                var items: [String] = []
                while i < lines.count {
                    if let item = numbered(lines[i]) { items.append(item.text) }
                    else if let last = items.last, isContinuation(lines[i]) { items[items.count - 1] = last + " " + lines[i].trimmingCharacters(in: .whitespaces) }
                    else { break }
                    i += 1
                }
                out.append(.numbered(start: first.number, items: items))
                continue
            }
            // A paragraph runs until a blank line or the start of another block. Single line breaks read as spaces, as on the Mac.
            var para: [String] = []
            while i < lines.count {
                let t = lines[i].trimmingCharacters(in: .whitespaces)
                if t.isEmpty || t.hasPrefix(">") || (!para.isEmpty && ReplyWords.mark(t) != nil) || t.hasPrefix("```") || t.hasPrefix("~~~") || t.hasPrefix("|") || heading(t) != nil
                    || (!para.isEmpty && (bullet(lines[i]) != nil || numbered(lines[i]) != nil)) { break }
                para.append(t); i += 1
            }
            out.append(.paragraph(para.joined(separator: " ")))
        }
        return marked(out)
    }

    /// The answer line and the list labels, which depend on the blocks around them.
    private static func marked(_ blocks: [ReplyBlock]) -> [ReplyBlock] {
        var out = blocks
        if out.count > 1, case let .paragraph(p) = out[0], let inner = allBold(p) { out[0] = .answer(inner) }
        for k in out.indices.dropFirst() where k + 1 < out.count {
            guard case let .paragraph(p) = out[k] else { continue }
            switch out[k + 1] {
            case .bullets, .numbered:
                if p.hasSuffix(":") && p.count <= 120 { out[k] = .label(p) }
            default: break
            }
        }
        return out
    }

    private static func quoteBlock(_ lines: [String]) -> ReplyBlock? {
        guard let first = lines.first else { return nil }
        guard let m = ReplyWords.mark(first.trimmingCharacters(in: .whitespaces)) else {
            return .quote(paragraphs(lines))
        }
        let kind = m.kind == "CHOICE" ? "CHOOSE" : m.kind
        let beside = ReplyWords.words(m.rest)
        let rest = Array(lines.dropFirst())
        let hasMore = kind == "CHOOSE" || rest.contains { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        // With more lines after the marker, words beside it are a title.
        let title = hasMore ? beside : ""
        let bodyLines = hasMore ? rest : (beside.isEmpty ? [] : [beside])

        if kind == "NEXT" {
            let steps = bodyLines
                .map { (bullet($0) ?? numbered($0)?.text ?? $0).trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            return .next(Array(steps.prefix(3)))
        }
        if kind == "CHOOSE" {
            var choices = bodyLines.compactMap { parseChoice($0) }
            choices = Array(choices.prefix(5))
            // At most one pick: the first one marked.
            if let pick = choices.firstIndex(where: { $0.recommended }) {
                for k in choices.indices where k != pick { choices[k].recommended = false }
            }
            // Nothing to pick from: a plain quote with the question, never the raw mark.
            if choices.isEmpty { return title.isEmpty ? nil : .quote(title) }
            return .choose(question: title.isEmpty ? ReplyWords.defaultQuestion : title, choices: choices)
        }
        if kind == "WARNING" || kind == "CAUTION" || kind == "IMPORTANT" {
            return .warning(title: title.isEmpty ? "Watch out" : title, body: paragraphs(bodyLines))
        }
        // NOTE, TIP and marks we don't know stay a plain quote without the marker. A title becomes a bold first line.
        let body = paragraphs(bodyLines)
        if title.isEmpty { return body.isEmpty ? nil : .quote(body) }
        return .quote(body.isEmpty ? "**\(title)**" : "**\(title)**\n\(body)")
    }

    /// Reads one option line. Empty lines give nil.
    static func parseChoice(_ raw: String) -> ReplyChoice? {
        var s = raw.trimmingCharacters(in: .whitespaces)
        s = bullet(s) ?? numbered(s)?.text ?? s
        s = ReplyWords.words(s)
        var recommended = false
        if let r = s.range(of: "\\s*[(\\[]\\s*recommended\\s*[)\\]][.!]?\\s*", options: [.regularExpression, .caseInsensitive]) {
            recommended = true
            s.replaceSubrange(r, with: " ")
            s = s.replacingOccurrences(of: "\\s+([:.,])", with: "$1", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        }
        if s.isEmpty { return nil }
        var c = ReplyChoice(name: s, recommended: recommended)
        if let dot = s.range(of: " · "), dot.lowerBound > s.startIndex {
            c.key = String(s[..<dot.lowerBound]).trimmingCharacters(in: .whitespaces)
            s = String(s[dot.upperBound...]).trimmingCharacters(in: .whitespaces)
        } else if let k = s.range(of: "^[A-Za-z0-9][.)]\\s+(?=\\S)", options: .regularExpression) {
            c.key = String(s[k].prefix(1))
            s = String(s[k.upperBound...]).trimmingCharacters(in: .whitespaces)
        }
        if s.isEmpty { return nil }
        if let colon = s.range(of: ": "), colon.lowerBound > s.startIndex {
            c.name = String(s[..<colon.lowerBound]).trimmingCharacters(in: .whitespaces)
            let line = String(s[colon.upperBound...]).trimmingCharacters(in: .whitespaces)
            c.line = line.isEmpty ? nil : line
        } else {
            c.name = s.hasSuffix(":") ? String(s.dropLast()) : s
        }
        return c
    }

    /// Lines joined as on the Mac: one break is a space, a blank line starts a new paragraph.
    private static func paragraphs(_ lines: [String]) -> String {
        var paras: [String] = []
        var cur: [String] = []
        for l in lines {
            let t = l.trimmingCharacters(in: .whitespaces)
            if t.isEmpty {
                if !cur.isEmpty { paras.append(cur.joined(separator: " ")); cur = [] }
            } else {
                cur.append(t)
            }
        }
        if !cur.isEmpty { paras.append(cur.joined(separator: " ")) }
        return paras.joined(separator: "\n")
    }

    private static func heading(_ t: String) -> String? {
        guard let r = t.range(of: "^#{1,6}[ \\t]+", options: .regularExpression) else { return nil }
        return String(t[r.upperBound...]).trimmingCharacters(in: CharacterSet(charactersIn: "# \t"))
    }

    private static func bullet(_ line: String) -> String? {
        guard let r = line.range(of: "^[ \\t]{0,6}[-*+][ \\t]+", options: .regularExpression) else { return nil }
        return String(line[r.upperBound...])
    }

    private static func numbered(_ line: String) -> (number: Int, text: String)? {
        guard let r = line.range(of: "^[ \\t]{0,6}[0-9]{1,4}[.)][ \\t]+", options: .regularExpression) else { return nil }
        let digits = line[r].filter(\.isNumber)
        return (Int(digits) ?? 1, String(line[r.upperBound...]))
    }

    /// An indented line under a list item belongs to that item.
    private static func isContinuation(_ line: String) -> Bool {
        line.hasPrefix("  ") && !line.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// "**text**" with no other bold inside, without the stars.
    private static func allBold(_ p: String) -> String? {
        guard p.count > 4, p.hasPrefix("**"), p.hasSuffix("**") else { return nil }
        let inner = String(p.dropFirst(2).dropLast(2))
        return inner.contains("**") ? nil : inner
    }

    /// Splits text around :unchecked[...] marks. Each part is (text, unchecked).
    static func uncheckedParts(_ s: String) -> [(text: String, unchecked: Bool)] {
        guard let re = try? NSRegularExpression(pattern: ":unchecked\\[([^\\]\\n]+)\\]") else { return [(s, false)] }
        let ns = s as NSString
        var out: [(text: String, unchecked: Bool)] = []
        var at = 0
        for m in re.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            if m.range.location > at { out.append((ns.substring(with: NSRange(location: at, length: m.range.location - at)), false)) }
            out.append((ns.substring(with: m.range(at: 1)), true))
            at = m.range.location + m.range.length
        }
        if at < ns.length { out.append((ns.substring(from: at), false)) }
        return out.isEmpty ? [(s, false)] : out
    }
}

/// A reply's blocks grouped into bubbles, the same rules as the Mac app (replyBubbles in reply-format.ts there).
struct ReplyBubble: Equatable {
    enum Kind: Equatable { case plain, wide, warn }
    var kind: Kind
    var blocks: [ReplyBlock]
}

extension ReplyFormat {
    /// Groups blocks into bubbles. Never cuts inside a block:
    /// a heading starts a new bubble; a table, or code over 12 lines or 60 characters wide, gets its own wide bubble;
    /// a warning gets its own bubble; a horizontal rule ends a bubble; a bubble with 3+ blocks and about 700 characters
    /// ends before the next paragraph. Next steps and the choice cards (every one, in order) come back on their own, to
    /// sit under the last bubble.
    static func bubbles(_ blocks: [ReplyBlock]) -> (bubbles: [ReplyBubble], next: [String], cards: [ReplyCard]) {
        var out: [ReplyBubble] = []
        var next: [String] = []
        var cards: [ReplyCard] = []
        var cur: [ReplyBlock] = []
        var size = 0
        func close() {
            if !cur.isEmpty { out.append(ReplyBubble(kind: .plain, blocks: cur)) }
            cur = []
            size = 0
        }
        for block in blocks {
            switch block {
            case let .next(steps):
                next = steps
                continue
            case let .choose(question, choices):
                cards.append(ReplyCard(question: question, choices: choices))
                continue
            case .warning:
                close(); out.append(ReplyBubble(kind: .warn, blocks: [block])); continue
            case .table:
                close(); out.append(ReplyBubble(kind: .wide, blocks: [block])); continue
            case let .code(c) where wideCode(c):
                close(); out.append(ReplyBubble(kind: .wide, blocks: [block])); continue
            case let .paragraph(p) where p.range(of: "^(-{3,}|\\*{3,}|_{3,})$", options: .regularExpression) != nil:
                close(); continue
            case .heading:
                close()
            case .paragraph:
                if cur.count >= 3 && size >= 700 { close() }
            default:
                break
            }
            cur.append(block)
            size += length(block)
        }
        close()
        return (out, next, cards)
    }

    private static func wideCode(_ code: String) -> Bool {
        let lines = code.components(separatedBy: "\n")
        return lines.count > 12 || lines.contains { $0.count > 60 }
    }

    private static func length(_ block: ReplyBlock) -> Int {
        switch block {
        case let .answer(s), let .heading(s), let .label(s), let .paragraph(s), let .quote(s): return s.count
        case let .bullets(items), let .numbered(_, items): return items.reduce(0) { $0 + $1.count }
        default: return 0
        }
    }

    /// A reply as plain text for Copy and Quote, as on the Mac: marks become words, the follow-up buttons go.
    static func plain(_ text: String) -> String {
        var s = text.replacingOccurrences(of: "\r\n", with: "\n")
        s = unquoteChoices(s)
        s = s.replacingOccurrences(of: "(?im)^>[ \\t]*\\[!NEXT\\][^\\n]*(\\n>[^\\n]*)*", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?im)^(>[ \\t]*)\\[!(?:WARNING|CAUTION|IMPORTANT|NOTE|TIP)\\][ \\t]*(.*)$", with: "$1**$2**", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?m)^(>[ \\t]*)\\*\\*\\*\\*[ \\t]*$", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: ":unchecked\\[([^\\]\\n]+)\\]", with: "$1 (not checked)", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\n{3,}", with: "\n\n", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A choice block as its question, then its options without the quote marks.
    private static func unquoteChoices(_ text: String) -> String {
        var out: [String] = []
        var inChoice = false
        for line in text.components(separatedBy: "\n") {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix(">"), let m = ReplyWords.mark(String(t.dropFirst()).trimmingCharacters(in: .whitespaces)), m.kind == "CHOOSE" || m.kind == "CHOICE" {
                inChoice = true
                out.append(ReplyWords.words(m.rest).isEmpty ? ReplyWords.defaultQuestion : m.rest.trimmingCharacters(in: .whitespaces))
                out.append("")
            } else if inChoice, t.hasPrefix(">") {
                var rest = String(t.dropFirst())
                if rest.hasPrefix(" ") { rest.removeFirst() }
                if !rest.trimmingCharacters(in: .whitespaces).isEmpty { out.append(rest) }
            } else {
                inChoice = false
                out.append(line)
            }
        }
        return out.joined(separator: "\n")
    }

    /// One bubble as plain text, for Copy this part.
    static func plain(_ bubble: ReplyBubble) -> String {
        bubble.blocks.map { block -> String in
            switch block {
            case let .answer(s), let .heading(s), let .label(s), let .paragraph(s), let .quote(s), let .code(s), let .table(s): return s
            case let .bullets(items): return items.map { "- " + $0 }.joined(separator: "\n")
            case let .numbered(start, items): return items.enumerated().map { "\(start + $0.offset). " + $0.element }.joined(separator: "\n")
            case let .warning(title, body): return body.isEmpty ? title : title + "\n" + body
            case .next: return ""
            case let .choose(question, choices): return ([question] + choices.map { "- " + $0.text + ($0.line.map { ": " + $0 } ?? "") }).joined(separator: "\n")
            }
        }
        .filter { !$0.isEmpty }
        .joined(separator: "\n\n")
    }
}
