import Foundation

/// A reply as plain words, for places that can't draw it: the home list, task cards, review lines. The same rules as
/// the Mac app (app/src/shared/reply-text.ts there), which also words the notifications and pushes before they get here.
///
///     > [!CHOOSE] Which way?   -> "Which way?" (the options go)
///     > [!NEXT] ...            -> dropped
///     > [!WARNING] Title       -> "Title"
///     :unchecked[x]            -> "x"
///     **bold**, # headings, `code`, [text](url), quote and list marks -> just the words
enum ReplyWords {
    static let defaultQuestion = "Which one?"

    /// The reply's lines as words, blank ones left out.
    static func lines(_ text: String) -> [String] {
        var out: [String] = []
        var skipping = false
        for raw in text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n") {
            let quoted = raw.range(of: quotePrefix, options: .regularExpression) != nil
            let body = raw.replacingOccurrences(of: quotePrefix, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            if skipping {
                // The body of a dropped block: more quoted lines, or the list right under an unquoted mark.
                if quoted || raw.range(of: item, options: .regularExpression) != nil { continue }
                skipping = false
            }
            if let m = mark(body) {
                switch m.kind {
                case "NEXT": skipping = true
                case "CHOOSE", "CHOICE":
                    let q = words(m.rest)
                    out.append(q.isEmpty ? defaultQuestion : q)
                    skipping = true
                default: out.append(words(m.rest))
                }
                continue
            }
            var s = body.replacingOccurrences(of: "^#{1,6}\\s+", with: "", options: .regularExpression)
            s = s.replacingOccurrences(of: item, with: "", options: .regularExpression)
            s = s.replacingOccurrences(of: "^[-*_]{3,}$", with: "", options: .regularExpression)
            out.append(words(s))
        }
        return out.filter { !$0.isEmpty }
    }

    /// The whole reply on one line.
    static func line(_ text: String) -> String { lines(text).joined(separator: " ") }

    /// The question of a `> [!CHOOSE]` card in a reply, or nil when it has none.
    static func chooseQuestion(_ text: String) -> String? {
        for raw in text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
            let body = raw.replacingOccurrences(of: quotePrefix, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            if let m = mark(body), m.kind == "CHOOSE" || m.kind == "CHOICE" {
                let q = words(m.rest)
                return q.isEmpty ? defaultQuestion : q
            }
        }
        return nil
    }

    /// "[!KIND] rest" -> (KIND, rest).
    static func mark(_ s: String) -> (kind: String, rest: String)? {
        guard let r = s.range(of: "^\\[!(\\w+)\\][ \\t]*", options: .regularExpression) else { return nil }
        let head = s[r]
        let kind = head.dropFirst(2).prefix { $0 != "]" }
        return (kind.uppercased(), String(s[r.upperBound...]))
    }

    private static let quotePrefix = "^[ \\t]*(?:>[ \\t]?)+"
    private static let item = "^\\s*(?:[-*+•]|\\d+[.)])\\s"

    /// Inline marks out: bold, code, links, :unchecked[x].
    static func words(_ s: String) -> String {
        var t = s
        for (pattern, with) in [
            (":unchecked\\[([^\\]\\n]+)\\]", "$1"),
            ("!?\\[([^\\]\\n]*)\\]\\([^)\\n]*\\)", "$1"),
            ("(\\*\\*|__)(.+?)\\1", "$2"),
            ("(^|[\\s(])\\*([^*\\n]+)\\*(?=[\\s).,;:!?]|$)", "$1$2"),
            ("`+([^`\\n]*)`+", "$1"),
        ] {
            t = t.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
        }
        return t.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    }
}

/// Where a reply's choice card stands, from the chat's messages, as on the Mac (choiceState in ui/reply-format.ts).
enum ChoiceCards {
    /// The card takes taps: nothing from you after it, and no newer card from the same speaker. What the agent says
    /// after it ("Pick one above", a job's result) doesn't lock it: an unanswered card must always take a tap.
    static func isOpen(_ m: Message, in msgs: [Message], same: (Message) -> Bool = { _ in true }) -> Bool {
        // "[!" first: a thread asks this of every reply on every update, and reading a long reply for a card it
        // doesn't have took most of that time.
        guard m.role == "assistant", m.progress != true, asks(m.text), let at = msgs.firstIndex(where: { $0.id == m.id }) else { return false }
        return !msgs[(at + 1)...].contains { x in
            x.role == "user" || (x.role == "assistant" && x.progress != true && same(x) && asks(x.text))
        }
    }

    /// Whether a reply holds a choice card. Remembered per text: a thread asks this of every reply on every update.
    static func asks(_ text: String) -> Bool {
        guard text.contains("[!") else { return false }
        let key = text as NSString
        if let hit = asked.object(forKey: key) { return hit.boolValue }
        let yes = ReplyWords.chooseQuestion(text) != nil
        asked.setObject(NSNumber(value: yes), forKey: key)
        return yes
    }

    private static let asked: NSCache<NSString, NSNumber> = {
        let c = NSCache<NSString, NSNumber>()
        c.countLimit = 2000
        return c
    }()

    /// The one reply in a chat whose card takes taps, if any: the newest card, when you haven't written since.
    static func open(in msgs: [Message]) -> String? {
        // The newest card, unless you wrote after it. Read from the end up to your last message: in a chat with no
        // card at all this used to look through the text of every reply, on every update.
        for m in msgs.reversed() {
            if m.role == "user" { return nil }
            if m.role == "assistant", m.progress != true, asks(m.text) { return m.id }
        }
        return nil
    }
}
