import Foundation

/// Words you said, on their way into the message box. The same rules as app/src/shared/said.ts; SaidTests runs the cases
/// both share (app/test/fixtures/said.json). The second look at names is the Mac's only.
enum Said {
    /// Names from everyday programming that speech engines split or mishear, written the way people write them.
    static let known: [String] = [
        "worktree", "TypeScript", "JavaScript", "tsconfig", "useEffect", "useState", "WKWebView", "SwiftUI", "Xcode", "Tauri", "Vite", "Vitest", "Playwright", "Tailwind", "Next.js", "Node.js",
        "GitHub", "npm", "pnpm", "Docker", "Kubernetes", "Postgres", "Redis", "SQLite", "GraphQL", "webhook", "OAuth", "localhost", "Codex", "Claude", "Gemini", "Grok", "Stripe", "Supabase", "Vercel", "Cloudflare",
    ]

    private static func squash(_ s: String) -> String {
        String(s.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) })
    }

    private static let opens = CharacterSet(charactersIn: "([\"'“‘")
    private static let closes = CharacterSet(charactersIn: ".,!?;:)\"'”’")

    /// "work tree" is worktree, "wk web view" WKWebView. Only when the letters are the same. A crew member can be called
    /// Movie, so theirs change only where you talk to someone ("ask movie").
    static func spell(_ text: String, crew: [String] = [], also: [String] = []) -> String {
        var names: [String: (name: String, crew: Bool)] = [:]
        for n in known + also { names[squash(n)] = (n, false) }
        for n in crew where names[squash(n)] == nil { names[squash(n)] = (n, true) }
        // Word, space, word…
        var parts: [String] = [""]
        var spaces = false
        for c in text {
            if c.isWhitespace != spaces { parts.append(""); spaces.toggle() }
            parts[parts.count - 1].append(c)
        }
        var out = ""
        var i = 0
        while i < parts.count {
            var took = 0
            if i % 2 == 0 {
                for n in stride(from: min(4, (parts.count - i + 1) / 2), through: 1, by: -1) where took == 0 {
                    let said = parts[i...(i + n * 2 - 2)].joined()
                    let open = String(said.unicodeScalars.prefix { opens.contains($0) })
                    let rest = said.dropFirst(open.count)
                    let close = String(String(rest).unicodeScalars.reversed().prefix { closes.contains($0) }.reversed().map(Character.init))
                    let core = String(rest.dropLast(close.count))
                    // A full stop or comma inside is between two things.
                    if core.isEmpty || core.range(of: "[.,!?;:]\\s", options: .regularExpression) != nil { continue }
                    guard let hit = names[squash(core)], !hit.crew || toSomeone(out + open) else { continue }
                    out += open + hit.name + close
                    took = n * 2 - 1
                }
            }
            if took == 0 { out += parts[i]; took = 1 }
            i += took
        }
        return out
    }

    private static func toSomeone(_ before: String) -> Bool {
        before.isEmpty || before.range(of: "(\\b(ask|tell|message|tag|ping|let|have|get)\\s+|@)$", options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The said words as they go in at the caret: a space where one is missing, no capital in the middle of a sentence.
    static func fit(before: String, said: String, after: String, names: [String] = []) -> String {
        var s = said.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        let inside = !before.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && before.range(of: "[.!?:…\\n][\"'”’)]?\\s*$", options: .regularExpression) == nil
        let first = String(s.prefix { !$0.isWhitespace })
        let bare = first.trimmingCharacters(in: CharacterSet(charactersIn: ",;:"))
        if inside, first.range(of: "^[A-Z][a-z]*([’'][a-z]+)?[,;:]?$", options: .regularExpression) != nil,
           first.range(of: "^I\\b", options: .regularExpression) == nil, !names.contains(where: { $0.hasPrefix(bare) }) {
            s = s.prefix(1).lowercased() + s.dropFirst()
        }
        if after.range(of: "^\\s*[\\p{Ll},.;:!?]", options: .regularExpression) != nil, s.hasSuffix(".") { s.removeLast() }
        let lead = !before.isEmpty && before.range(of: "[\\s(\"'“‘\\[{/@]$", options: .regularExpression) == nil ? " " : ""
        let tail = !after.isEmpty && after.range(of: "^[\\s.,;:!?)\\]}\"'”’]", options: .regularExpression) == nil ? " " : ""
        return lead + s + tail
    }

    /// The settled words and the ones that can still change. No space between Chinese or Japanese ones.
    static func join(_ done: String, _ live: String) -> String {
        let tight = live.unicodeScalars.first.map { (0x2E80...0x9FFF).contains($0.value) } ?? false
        return done + (done.isEmpty || live.isEmpty || tight ? "" : " ") + live
    }
}
