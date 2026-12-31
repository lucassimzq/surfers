import Foundation

/*
 * Picking a bot's model for a group message, by words or by tap. "@Dev on Opus, @Social on Sonnet" gives each bot
 * its own; "both / all / everyone on Sonnet" gives every bot one; a tap on the model by a bot's name is used only
 * when the message names none for it. Order: words for that bot, words for everyone, the tap, the bot's default.
 * Mirrors the Mac's app/src/shared/model-words.ts. Keep the two in step. The Mac reads the words again itself, so
 * the phone reads them only to show the tags over the message box, and sends only its taps.
 */

/// A model a bot can run: one of a connected AI's models, or the AI's own default (model "").
struct ModelPick: Hashable, Codable {
    let agent: String
    let model: String
    var effort: String? = nil

    /// For a post's `models` body.
    var json: [String: Any] {
        var out: [String: Any] = ["agent": agent, "model": model]
        if let effort { out["effort"] = effort }
        return out
    }

    var stamp: ModelStamp { ModelStamp(agent: agent, model: model, effort: effort) }
}

/// A connected AI and the models it offers.
struct ModelSource: Hashable {
    let agent: String
    let models: [AgentModel]
}

struct ModelWordsResult: Hashable {
    /// Bots the words gave a model to, by id.
    var picks: [String: ModelPick] = [:]
    /// "everyone on Sonnet", or a model said before any @mention: every bot the message wakes.
    var all: ModelPick? = nil
    /// Where the model words are in the text (UTF-16 offsets), to highlight them.
    var spans: [NSRange] = []
}

enum ModelWords {
    /// Same as esc in model-words.ts: only these characters, so names keep their spaces and dashes for `loose`.
    private static func esc(_ s: String) -> String {
        var out = ""
        for c in s {
            if ".*+?^${}()|[]\\".contains(c) { out.append("\\") }
            out.append(c)
        }
        return out
    }

    /// "Opus 5.5" also matches "opus-5.5", "opus_5.5" and "opus5.5".
    private static func loose(_ s: String) -> String {
        esc(s.trimmingCharacters(in: .whitespacesAndNewlines))
            .replacingOccurrences(of: #"(?:\\ |\s|[-_])+"#, with: NSRegularExpression.escapedTemplate(for: #"[\s_-]*"#), options: .regularExpression)
    }

    private static let cue = #"(?:on|use|using|with|via|switch(?:ed)?\s+to|move\s+to|run\s+on)"#
    private static let effortWords: [String: String] = ["low": "low", "med": "medium", "medium": "medium", "high": "high", "extra high": "xhigh", "xhigh": "xhigh", "x-high": "xhigh", "max": "max", "ultra": "ultra"]
    private static let effort = #"(?:\s*(?:·|,|-|at)?\s*(extra\s+high|x-?high|medium|med|high|low|max|ultra)(?:\s+effort)?)?"#
    private static let everyone = #"(?:both(?:\s+of\s+you)?|all(?:\s+of\s+you)?|everyone|everybody|each(?:\s+of\s+you)?|you\s+all|y'?all)"#
    private static let notWord = #"[\p{L}\p{N}_]"#
    /// Matches nothing: "(?!)" in model-words.ts, for a group with no bots.
    private static let never = "(?!x)x"

    private struct Alias {
        let re: String
        let agent: String
        let model: AgentModel?
    }

    private static func regex(_ pattern: String) -> NSRegularExpression? {
        try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }

    private static func whole(_ pattern: String, _ s: String) -> Bool {
        guard let re = regex("^(?:\(pattern))$") else { return false }
        return re.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }

    /// A stable sort, as JavaScript's.
    private static func stable<T>(_ list: [T], by less: (T, T) -> Bool) -> [T] {
        list.enumerated().sorted { a, b in
            if less(a.element, b.element) { return true }
            if less(b.element, a.element) { return false }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// Every name a connected model goes by: its label, id and short name, and its family ("opus" for "Opus 5.5").
    private static func aliases(_ sources: [ModelSource]) -> [Alias] {
        var out: [(alias: Alias, len: Int)] = []
        var seen = Set<String>()
        func add(_ name: String, _ agent: String, _ model: AgentModel? = nil) {
            let key = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().replacingOccurrences(of: #"[\s_-]+"#, with: "", options: .regularExpression)
            if key.utf16.count < 3 || seen.contains(key) { return }
            seen.insert(key)
            out.append((Alias(re: loose(name), agent: agent, model: model), name.utf16.count))
        }
        // Exact names first, so "opus 5.5" wins over the family word "opus" from another AI.
        for s in sources { for m in Words.menuModels(s.models) { add(m.label, s.agent, m); add(m.id, s.agent, m) } }
        for s in sources { for m in s.models where m.older == true { add(m.label, s.agent, m); add(m.id, s.agent, m) } }
        for s in sources { for m in Words.menuModels(s.models) { if let a = m.alias, !a.isEmpty { add(a, s.agent, m) } } }
        // An AI's name picks its default, ahead of family words ("Claude Opus 5.5" on Antigravity mustn't take "claude").
        for s in sources {
            add(Words.agent(s.agent), s.agent)
            if s.agent == "codex" { add("codex", s.agent); add("openai", s.agent); add("gpt", s.agent) }
        }
        for s in sources {
            let menu = Words.menuModels(s.models)
            // A family word picks the AI's default when it belongs to that family, else its first model of it.
            var families: [(word: String, model: AgentModel)] = []
            func has(_ w: String) -> Bool { families.contains { $0.word == w } }
            for m in stable(menu, by: { ($0.isDefault == true ? 1 : 0) > ($1.isDefault == true ? 1 : 0) }) {
                let label = m.label.trimmingCharacters(in: .whitespacesAndNewlines)
                let word = label.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
                if label.contains(" ") && !has(word.lowercased()) { families.append((word.lowercased(), m)) }
                let bare = word.replacingOccurrences(of: #"[-_]?\d[\d.]*$"#, with: "", options: .regularExpression)
                if bare != word && !has(bare.lowercased()) { families.append((bare.lowercased(), m)) }
            }
            for f in families { add(f.word, s.agent, f.model) }
        }
        return stable(out, by: { $0.len > $1.len }).map(\.alias)
    }

    /// The bot names a message can use: "@Name" anywhere, or a name (or a word only it has) right before "on <model>".
    private static func namePattern(_ names: [String]) -> String {
        stable(names.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }, by: { $0.utf16.count > $1.utf16.count })
            .map(loose).joined(separator: "|")
    }

    /// The model words in a message, for the bots it can wake. Only connected AIs' models count, and only after a word
    /// like "on", "use" or "with", so "compare Sonnet and Opus" picks nothing.
    static func read(_ text: String, bots: [(id: String, name: String)], sources: [ModelSource]) -> ModelWordsResult {
        let empty = ModelWordsResult()
        if text.isEmpty || sources.isEmpty { return empty }
        let list = aliases(sources)
        if list.isEmpty { return empty }
        let ns = text as NSString
        let model = "(" + list.map(\.re).joined(separator: "|") + ")"
        guard let phrase = regex("(?<!\(notWord))\(cue)\\s+(?:the\\s+)?\(model)(?!\(notWord))\(effort)(?!\(notWord))") else { return empty }
        func resolve(_ said: String, _ effortWord: String?) -> ModelPick? {
            guard let a = list.first(where: { whole($0.re, said) }) else { return nil }
            let e = effortWord.flatMap { effortWords[$0.lowercased().replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)] }
            let effort = e.map { e in a.model.map { !$0.efforts.isEmpty } == true ? Words.pickEffort(a.model, e) : e }
            return ModelPick(agent: a.agent, model: a.model?.id ?? "", effort: effort)
        }
        func group(_ m: NSTextCheckingResult, _ i: Int) -> String? {
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }

        // Where each bot is named: "@Name" anywhere, and a plain name or a word only it has right before the phrase.
        let ordered = stable(bots, by: { $0.name.utf16.count > $1.name.utf16.count })
        let names = namePattern(ordered.map(\.name))
        func byName(_ said: String) -> (id: String, name: String)? {
            ordered.first { whole(loose($0.name), said) }
        }
        var mentions: [(at: Int, id: String)] = []
        if let at = regex("(^|[^\\p{L}\\p{N}_])@(\(names.isEmpty ? never : names))(?!\(notWord))") {
            for m in at.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                if let said = group(m, 2), let b = byName(said) {
                    mentions.append((m.range.location + m.range(at: 1).length, b.id))
                }
            }
        }
        var words: [String: String] = [:]
        var count: [String: Int] = [:]
        func split(_ name: String) -> Set<String> {
            Set(name.lowercased().components(separatedBy: CharacterSet(charactersIn: " \t\n\r_-")).flatMap { $0.split(whereSeparator: \.isWhitespace).map(String.init) })
        }
        for b in bots { for w in split(b.name) where w.utf16.count >= 3 { count[w, default: 0] += 1 } }
        for b in bots { for w in split(b.name) where count[w] == 1 { words[w] = b.id } }

        var out = ModelWordsResult()
        var own = Set<String>()
        let everyoneRe = regex("(?<!\(notWord))\(everyone)[\\s,]*$")
        let namedRe = regex("(?:^|[^\\p{L}\\p{N}_])@?(\(names.isEmpty ? never : names)|\(notWord)+)[\\s,]*$")
        for m in phrase.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            guard let said = group(m, 1), let pick = resolve(said, group(m, 2)) else { continue }
            out.spans.append(m.range)
            let before = ns.substring(to: m.range.location)
            let beforeRange = NSRange(location: 0, length: (before as NSString).length)
            // "both on Sonnet": everyone the message wakes.
            if everyoneRe?.firstMatch(in: before, range: beforeRange) != nil {
                out.all = pick
                continue
            }
            // "Dev on Fable" or "@Surfers Dev on Fable": that bot, even when another bot was @mentioned before it.
            if let named = namedRe?.firstMatch(in: before, range: beforeRange) {
                let word = (before as NSString).substring(with: named.range(at: 1))
                if let id = byName(word)?.id ?? words[word.lowercased()] {
                    out.picks[id] = pick
                    own.insert(id)
                    continue
                }
            }
            // Otherwise the closest @mention before the words; before any @mention, everyone.
            if let last = mentions.last(where: { $0.at < m.range.location }) {
                if !own.contains(last.id) { out.picks[last.id] = pick }
            } else {
                out.all = pick
            }
        }
        return out
    }

    static func read(_ text: String, bots: [Project], sources: [ModelSource]) -> ModelWordsResult {
        read(text, bots: bots.map { (id: $0.id, name: $0.name) }, sources: sources)
    }

    /// The connected AIs and their models, from GET /api/agents: what words and the tag's sheet can pick from.
    static func sources(_ agents: AgentsView?) -> [ModelSource] {
        (agents?.agents ?? []).filter(\.ready).map { ModelSource(agent: $0.id, models: $0.models) }
    }

    /// The model a bot starts on for this message: its own words, the words for everyone, your tap, else none (its default).
    static func pickFor(_ botId: String, words: ModelWordsResult?, taps: [String: ModelPick]? = nil) -> ModelPick? {
        words?.picks[botId] ?? words?.all ?? taps?[botId].flatMap { cleanPick($0.json) }
    }

    /// A pick from the outside (an API body), checked: a known AI, a string model, a known effort.
    static func cleanPick(_ p: Any?) -> ModelPick? {
        guard let o = p as? [String: Any], let agent = o["agent"] as? String, Words.agents.contains(where: { $0.id == agent }) else { return nil }
        let effort = Words.efforts.first { $0.id == (o["effort"] as? String) }?.id
        return ModelPick(agent: agent, model: o["model"] as? String ?? "", effort: effort)
    }

    /// Picks from an API body, by bot id.
    static func cleanPicks(_ p: Any?) -> [String: ModelPick] {
        guard let o = p as? [String: Any] else { return [:] }
        var out: [String: ModelPick] = [:]
        for (id, v) in o { if let c = cleanPick(v) { out[id] = c } }
        return out
    }
}
