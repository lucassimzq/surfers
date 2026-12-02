import Foundation

/// Group chats, the same rules as the Mac (app/src/shared/groups.ts there). Keep the two in step.
enum Groups {
    /// How many bot-to-bot steps a thread takes before it asks you to keep going.
    static let stepLimit = 8
    static let moreSteps = "Keep going"
    static let stopSteps = "Stop here"

    /// The bots of a group that still exist, in the group's order.
    static func members(_ g: ChatGroup, _ projects: [Project]) -> [Project] {
        g.members.compactMap { id in projects.first { $0.id == id } }
    }

    /// How long after its last computer step a bot still counts as using the computer (COMPUTER_LIVE_MS on the Mac).
    static let computerLiveMs: Double = 90_000

    /// True while a task is really on its computer: it's working and used a computer tool in the last 90 seconds.
    /// A bot that only has a computer, or used it earlier in a long turn, doesn't count.
    static func usingComputer(_ t: AgentTask, now: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
        guard t.status == "working", let at = t.computerAt else { return false }
        return now - at < computerLiveMs
    }

    /// When the soonest "using the computer" among these tasks runs out, in ms. Nil when none is on one.
    static func computerExpiry(_ tasks: [AgentTask], now: Double = Date().timeIntervalSince1970 * 1000) -> Double? {
        tasks.filter { usingComputer($0, now: now) }.compactMap { $0.computerAt.map { $0 + computerLiveMs } }.min()
    }

    /// The tasks bots run for a thread, oldest first.
    static func tasks(_ th: GroupThread, _ tasks: [AgentTask]) -> [AgentTask] {
        tasks.filter { $0.threadId == th.id }.sorted { $0.createdAt < $1.createdAt }
    }

    /// A thread's one status, from its bots' tasks: needs when any asks (or the group asks to keep going), working
    /// while any works or the group is planning, ready when one has something for you, done when everything is.
    static func status(_ th: GroupThread, _ all: [AgentTask]) -> String {
        let mine = tasks(th, all)
        let plan = th.plan ?? []
        if th.question != nil || mine.contains(where: { $0.status == "needs" }) { return "needs" }
        if th.coordBusy == true || mine.contains(where: { $0.status == "working" || $0.busy || $0.appStep != nil }) { return "working" }
        if plan.contains(where: { $0.state != "done" }) && th.stopped != true { return "working" }
        if mine.contains(where: { $0.status == "ready" }) { return "ready" }
        if mine.isEmpty && plan.isEmpty && th.summarized != true { return th.coordSessionId != nil ? "done" : "working" }
        return "done"
    }

    /// Whether any thread of the group waits on you: the yellow dot on its row.
    static func needs(_ g: ChatGroup, threads: [GroupThread], tasks: [AgentTask]) -> Bool {
        threads.contains { $0.groupId == g.id && status($0, tasks) == "needs" }
    }

    /// The group's own messages and the bots' posts in one thread, oldest first.
    static func messages(_ th: GroupThread, _ messages: [Message]) -> [Message] {
        messages.filter { $0.threadId == th.id }
    }

    /// Thread replies after you last opened it, from the group or its bots.
    static func unread(_ th: GroupThread, _ messages: [Message]) -> Int {
        let seen = th.seenAt ?? 0
        return messages.filter { $0.threadId == th.id && $0.role != "user" && $0.role != "system" && $0.at > seen }.count
    }

    static func unread(_ g: ChatGroup, threads: [GroupThread], messages: [Message]) -> Int {
        threads.filter { $0.groupId == g.id }.reduce(0) { $0 + unread($1, messages) }
    }

    /// The bots that have spoken or worked in a thread, in order of first showing up.
    static func botsIn(_ th: GroupThread, messages all: [Message], tasks allTasks: [AgentTask], projects: [Project]) -> [Project] {
        var ids: [String] = []
        for m in messages(th, all) { if let b = m.botId, !ids.contains(b) { ids.append(b) } }
        for t in tasks(th, allTasks) where !ids.contains(t.projectId) { ids.append(t.projectId) }
        return ids.compactMap { id in projects.first { $0.id == id } }
    }

    /// "@all" (or "@everyone") names every bot in the group, as on the Mac (ALL_NAME in shared/groups.ts).
    static let allName = "all"
    static let allWords = ["all", "everyone"]

    /// Names drawn as orange tags in a group: its bots, and "all" / "everyone" once there's more than one bot.
    static func tagNames(_ bots: [String]) -> [String] {
        bots.count > 1 ? bots + allWords : bots
    }

    /// The "@all" row shows over the box for a bare "@" or the start of "all" / "everyone", when there's more than one bot.
    static func suggestsAll(_ query: String, bots: [Project]) -> Bool {
        let q = normName(query)
        return bots.count > 1 && allWords.contains { $0.hasPrefix(q) }
    }

    /// The bots a message @mentions, by id. "@Surfers dev" and "@surfers-dev" both match "Surfers dev"; the longest
    /// name wins, so "@Surfers dev ops" picks "Surfers dev ops" over "Surfers dev". "@all" or "@everyone" names every
    /// bot, unless a bot is called that. Each bot once, in order.
    static func mentions(_ text: String, bots: [Project]) -> [String] {
        mentions(text, names: bots.map { ($0.id, $0.name) })
    }

    static func mentions(_ text: String, names: [(id: String, name: String)]) -> [String] {
        func norm(_ s: String) -> [Character] {
            Array(s.lowercased().replacingOccurrences(of: "[-_]+", with: " ", options: .regularExpression))
        }
        let sorted = names.sorted { $0.name.count > $1.name.count }.map { (id: $0.id, name: norm($0.name)) }
        let lower = norm(text)
        var out: [String] = []
        for (i, ch) in lower.enumerated() where ch == "@" {
            // An @ inside a word ("me@designer.com") is an email, not a mention.
            if i > 0, lower[i - 1].isASCII, lower[i - 1].isLetter || lower[i - 1].isNumber { continue }
            let rest = lower[(i + 1)...]
            let hit = sorted.first { b in
                guard !b.name.isEmpty, rest.starts(with: b.name) else { return false }
                let after = rest.dropFirst(b.name.count).first
                return !(after.map { $0.isASCII && ($0.isLetter || $0.isNumber) } ?? false)
            }
            if let hit {
                if !out.contains(hit.id) { out.append(hit.id) }
            } else if let word = allWords.first(where: { rest.starts(with: Array($0)) }) {
                let after = rest.dropFirst(word.count).first
                if after.map({ $0.isASCII && ($0.isLetter || $0.isNumber) }) ?? false { continue }
                for b in names where !out.contains(b.id) { out.append(b.id) }
            }
        }
        return out
    }

    /// Where "@Name" sits in a text, in UTF-16 ranges, for the orange tags in the message box. Same rules as
    /// mentions(_:names:) and the Mac's mentionPattern: "@surfers-dev" matches "Surfers Dev", the longest name wins, and
    /// an @ inside a word (an email) is skipped.
    static func mentionRanges(_ text: String, names: [String]) -> [NSRange] {
        let alts = names.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.sorted { $0.count > $1.count }.map {
            NSRegularExpression.escapedPattern(for: $0.trimmingCharacters(in: .whitespaces)).replacingOccurrences(of: "(?:\\ |\\s|[-_])+", with: "[\\\\s_-]+", options: .regularExpression)
        }
        guard !alts.isEmpty, let re = try? NSRegularExpression(pattern: "(^|[^\\p{L}\\p{N}_])(@(?:" + alts.joined(separator: "|") + "))(?![\\p{L}\\p{N}_])", options: [.caseInsensitive]) else { return [] }
        return re.matches(in: text, range: NSRange(location: 0, length: (text as NSString).length)).map { $0.range(at: 2) }
    }

    /// What a "Ask one bot" chip puts in the box: what you typed, then "@Name" and a non-breaking space,
    /// so the name stays one piece and the caret is ready for the ask.
    static func mention(_ name: String, into draft: String) -> String {
        let head = String(draft.reversed().drop(while: \.isWhitespace).reversed())
        let kept = head.isEmpty ? "" : head + " "
        return kept + "@" + name + "\u{00A0}"
    }

    /// "N replies · x of y done": the line under a thread card.
    static func cardLine(_ th: GroupThread, _ messages: [Message]) -> String {
        let msgs = self.messages(th, messages)
        let replies = msgs.filter { $0.role == "assistant" }.count
        var out = "\(replies) \(replies == 1 ? "reply" : "replies")"
        let plan = th.plan ?? []
        if !plan.isEmpty { out += " · \(plan.filter { $0.state == "done" }.count) of \(plan.count) done" }
        let fresh = unread(th, messages)
        if fresh > 0 { out += " · \(fresh) new" }
        return out
    }

    /// "after Designer, Writer" under a plan step that waits on others, or "waiting on you" when its task asks.
    static func planNote(_ item: PlanItem, plan: [PlanItem], task: AgentTask?, projects: [Project]) -> String? {
        if item.state == "todo", let after = item.after, !after.isEmpty {
            let names = after.map { id in
                plan.first { $0.id == id }.flatMap { step in projects.first { $0.id == step.botId }?.name } ?? "another step"
            }
            return "after " + names.joined(separator: ", ")
        }
        if task?.status == "needs" { return "waiting on you" }
        return nil
    }

    /// Group threads, open ones first, each part newest first. Same order as the Mac's feed.
    static func feed(_ g: ChatGroup, threads: [GroupThread], tasks: [AgentTask]) -> [GroupThread] {
        let mine = threads.filter { $0.groupId == g.id }
        let open = mine.filter { status($0, tasks) != "done" }.sorted { $0.lastActivity > $1.lastActivity }
        let done = mine.filter { status($0, tasks) == "done" }.sorted { $0.lastActivity > $1.lastActivity }
        return open + done
    }

    /// The group screen as a chat: every thread's first post, oldest at the top and newest at the bottom.
    static func posts(_ g: ChatGroup, threads: [GroupThread]) -> [GroupThread] {
        threads.filter { $0.groupId == g.id }.sorted { $0.createdAt != $1.createdAt ? $0.createdAt < $1.createdAt : $0.id < $1.id }
    }

    // MARK: - What a thread's hidden tasks made

    /*
     * A thread is the only place you see a bot's work: the task each bot runs for it stays hidden. What the task makes
     * (pages, images, forms) shows under that bot's reply in the thread, its pull requests and Next steps too.
     * Same rules as threadLayout and threadNext in the Mac's app/src/shared/groups.ts. Keep the two in step.
     */

    /// Roles from a hidden task's own chat that show in the thread.
    static let extraRoles = ["artifact", "image", "form"]

    struct Layout {
        /// The thread's own messages to show, oldest first (the old "started a task" cards are left out).
        var items: [Message] = []
        /// What a bot's task made, keyed by the thread reply it goes under: that bot's first reply posted after it.
        var under: [String: [Message]] = [:]
        /// What came after a bot's last reply (it's still working, or made something and waits on you), by bot, oldest first.
        var tail: [(botId: String, msgs: [Message])] = []
        /// Older versions of an artifact that's shown again later in the thread.
        var older: Set<String> = []
        /// v1, v2… for each artifact, counted per bot and title.
        var version: [String: Int] = [:]
    }

    /// Lays out a thread: its own messages, plus each hidden task's artifacts, images and forms placed under the reply
    /// that task's bot posted next in the thread. An artifact shown again with the same title under the same reply
    /// shows once, at its newest version.
    static func layout(_ th: GroupThread, messages: [Message], tasks all: [AgentTask]) -> Layout {
        var out = Layout()
        out.items = messages.filter { $0.threadId == th.id && !($0.role == "card" && $0.cardTaskId != nil) }
        var botOf: [String: String] = [:]
        for t in tasks(th, all) { botOf[t.id] = t.projectId }
        let extras = messages.enumerated()
            .filter { _, m in
                guard let tid = m.taskId, botOf[tid] != nil, extraRoles.contains(m.role) else { return false }
                return m.role != "artifact" || !(m.attachments ?? []).isEmpty
            }
            .sorted { a, b in a.element.at != b.element.at ? a.element.at < b.element.at : a.offset < b.offset }
            .map(\.element)
        func key(_ m: Message) -> String { (botOf[m.taskId ?? ""] ?? "") + "\n" + m.text }
        var newest: [String: String] = [:]
        var count: [String: Int] = [:]
        for m in extras where m.role == "artifact" {
            let k = key(m)
            let v = (count[k] ?? 0) + 1
            count[k] = v
            out.version[m.id] = v
            newest[k] = m.id
        }
        out.older = Set(extras.filter { $0.role == "artifact" && newest[key($0)] != $0.id }.map(\.id))
        var tails: [String: [Message]] = [:]
        var tailOrder: [String] = []
        for m in extras {
            let bot = botOf[m.taskId ?? ""] ?? ""
            let reply = out.items.first { $0.role == "assistant" && $0.botId == bot && $0.at >= m.at }
            var list = reply.map { out.under[$0.id] ?? [] } ?? tails[bot] ?? []
            // An older version shown again under the same reply goes; one under an earlier reply stays, marked as updated.
            if m.role == "artifact", let same = list.firstIndex(where: { $0.role == "artifact" && $0.text == m.text }) {
                list.remove(at: same)
            }
            list.append(m)
            if let reply {
                out.under[reply.id] = list
            } else {
                if tails[bot] == nil { tailOrder.append(bot) }
                tails[bot] = list
            }
        }
        out.tail = tailOrder.map { (botId: $0, msgs: tails[$0] ?? []) }
        return out
    }

    /// Whether a thread reply's choice card (`> [!CHOOSE]`) still takes taps, as on the Mac: it stays open until you
    /// write in the thread or that same bot sends a newer card. Other bots talking don't close it.
    static func choiceOpen(_ m: Message, in msgs: [Message]) -> Bool {
        ChoiceCards.isOpen(m, in: msgs) { $0.botId == m.botId }
    }

    /// A bot's suggested next steps in a thread: under which reply, whether they still take taps, and which you sent.
    struct Next: Equatable, Sendable {
        /// The same for the chips under a reply: the task's steps, not what it is doing this second.
        static func == (a: Next, b: Next) -> Bool {
            a.task.id == b.task.id && a.task.projectId == b.task.projectId && a.task.nextSteps == b.task.nextSteps
                && a.replyId == b.replyId && a.open == b.open && a.picked == b.picked
        }

        let task: AgentTask
        /// The thread reply they go under. Empty: after that bot's last message (it finished without a reply here).
        let replyId: String
        let open: Bool
        /// The step you sent, or -1.
        let picked: Int
    }

    /// "@Surfers Dev merge it" → "merge it": a step you tapped is posted with the bot's name first.
    private static func stripMention(_ text: String, name: String) -> String {
        let pattern = "^\\s*@" + NSRegularExpression.escapedPattern(for: name) + "\\s*"
        return text.replacingOccurrences(of: pattern, with: "", options: [.regularExpression, .caseInsensitive])
    }

    private static func normStep(_ s: String) -> String {
        s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces).lowercased()
    }

    /// Next steps for each bot task in the thread that finished with some. Like a task's own Next card: they go under
    /// the bot's last reply before your first message after it finished, and go quiet once you write in the thread.
    static func next(_ th: GroupThread, messages: [Message], tasks all: [AgentTask], bots: [(id: String, name: String)]) -> [Next] {
        let items = messages.filter { $0.threadId == th.id }
        var out: [Next] = []
        for t in tasks(th, all) {
            let steps = t.nextSteps ?? []
            if steps.isEmpty { continue }
            let since = t.readyAt ?? 0
            let firstOwner = items.first { $0.role == "user" && $0.at > since }
            let before = items.filter { firstOwner == nil || $0.at < firstOwner!.at }
            let reply = before.last { $0.role == "assistant" && $0.botId == t.projectId && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            let name = bots.first { $0.id == t.projectId }?.name ?? ""
            let answer = firstOwner.map { normStep(name.isEmpty ? $0.text : stripMention($0.text, name: name)) } ?? ""
            out.append(Next(
                task: t,
                replyId: reply?.id ?? "",
                open: firstOwner == nil && !t.busy && (t.status == "ready" || t.status == "done"),
                picked: answer.isEmpty ? -1 : steps.firstIndex { normStep($0.label) == answer } ?? -1
            ))
        }
        return out
    }

    static func next(_ th: GroupThread, messages: [Message], tasks all: [AgentTask], bots: [Project]) -> [Next] {
        next(th, messages: messages, tasks: all, bots: bots.map { (id: $0.id, name: $0.name) })
    }

    /// "@Surfers Dev Merge PR #42": what a tapped next step posts in the thread, so it goes to that bot.
    static func stepMessage(_ botName: String, _ label: String) -> String {
        "@" + botName + " " + label
    }

    /// The pull requests of a thread's hidden tasks (opened by one, or pushed to by one), closed ones left out.
    /// Open ones first. Same rule as the Mac's prOfTask.
    static func prs(_ th: GroupThread, tasks allTasks: [AgentTask], prs all: [PullRequest]) -> [PullRequest] {
        let ids = Set(tasks(th, allTasks).map(\.id))
        return all.filter { pr in pr.state != "closed" && (ids.contains(pr.taskId) || (pr.alsoTasks ?? []).contains { ids.contains($0) }) }
            .sorted { a, b in a.isOpen != b.isOpen ? a.isOpen : (a.number ?? 0) < (b.number ?? 0) }
    }

    /// What the thread's tasks made, newest version of each: artifacts and images, oldest first.
    static func made(_ layout: Layout) -> [Message] {
        let all = layout.under.values.flatMap { $0 } + layout.tail.flatMap { $0.msgs }
        return all.filter { ($0.role == "artifact" && !layout.older.contains($0.id)) || $0.role == "image" }
            .sorted { $0.at < $1.at }
    }

    /// "1 page · 2 pictures · 1 PR": the short summary on a post's replies line. Empty when nothing was made.
    static func madeSummary(_ made: [Message], prs: Int) -> String {
        var counts: [(word: String, plural: String, n: Int)] = []
        func add(_ word: String, _ plural: String) {
            if let i = counts.firstIndex(where: { $0.word == word }) { counts[i].n += 1 } else { counts.append((word, plural, 1)) }
        }
        for m in made {
            let kind = m.role == "image" ? FileKind.image : FileKind(name: m.attachments?.first?.name ?? "")
            switch kind {
            case .html: add("page", "pages")
            case .image: add("picture", "pictures")
            case .markdown: add("document", "documents")
            case .pdf: add("PDF", "PDFs")
            default: add("file", "files")
            }
        }
        if prs > 0 { counts.append(("PR", "PRs", prs)) }
        return counts.map { "\($0.n) \($0.n == 1 ? $0.word : $0.plural)" }.joined(separator: " · ")
    }

    /// "3 of 5": how far the bots' checklists in a thread got, all together. Nil when none has one.
    static func progress(_ th: GroupThread, _ all: [AgentTask]) -> (done: Int, total: Int)? {
        let items = tasks(th, all).flatMap { $0.checklist ?? [] }
        return items.isEmpty ? nil : (items.filter(\.done).count, items.count)
    }

    // MARK: - @ in the message box

    /// The "@" being typed before the caret, as UTF-16 offsets (what UITextView counts in): where the "@" is and what
    /// follows it so far. Only at the start or after a space, on one line, and not starting with a space.
    /// The model a bot is on in a thread: its open task there, else the bot's own (a new task starts on that).
    /// As botModel in the Mac's groups.tsx.
    static func model(of bot: Project, tasks: [AgentTask]) -> ModelStamp {
        if let t = tasks.last(where: { $0.projectId == bot.id && $0.status != "done" }) {
            return ModelStamp(agent: t.agent ?? "claude", model: t.model, effort: t.effort)
        }
        return ModelStamp(agent: bot.agent ?? "claude", model: bot.model ?? "", effort: bot.effort)
    }

    /// A bot's name made short for its model tag: the words it shares at the start with another bot of the group go,
    /// so "Surfers Dev" next to "Surfers Social" reads "Dev". A name that shares nothing stays whole.
    static func shortName(_ name: String, among names: [String]) -> String {
        let words = name.split(whereSeparator: \.isWhitespace).map(String.init)
        let others = names.filter { $0 != name }.map { Set($0.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)) }
        var i = 0
        while i < words.count - 1, others.contains(where: { $0.contains(words[i].lowercased()) }) { i += 1 }
        return i == 0 ? name : words[i...].joined(separator: " ")
    }

    /// The move a thread task is waiting to make on its next reply: the latest switch line with no reply from its bot after it.
    static func openSwitch(_ task: AgentTask, in msgs: [Message]) -> ModelSwitch? {
        guard let line = msgs.last(where: { $0.switched?.taskId == task.id }) else { return nil }
        let replied = msgs.contains { $0.at > line.at && $0.role == "assistant" && $0.botId == task.projectId }
        return replied ? nil : line.switched
    }

    static func mentionQuery(_ text: String, caret: Int) -> (start: Int, query: String)? {
        let ns = text as NSString
        guard caret >= 0, caret <= ns.length else { return nil }
        let before = ns.substring(to: caret) as NSString
        let at = before.range(of: "@", options: .backwards)
        guard at.location != NSNotFound else { return nil }
        if at.location > 0 {
            let prev = before.substring(with: NSRange(location: at.location - 1, length: 1))
            guard prev.allSatisfy(\.isWhitespace) else { return nil }
        }
        let query = before.substring(from: at.location + 1)
        guard query.count <= 40, !query.contains(where: \.isNewline), !(query.first?.isWhitespace ?? false) else { return nil }
        return (at.location, query)
    }

    private static func normName(_ s: String) -> String {
        s.lowercased().replacingOccurrences(of: "[-_\u{00A0}]", with: " ", options: .regularExpression)
    }

    /// The group's bots a partial name matches: the start of any word of the name, any case. All of them for a bare "@".
    static func suggest(_ query: String, bots: [Project]) -> [Project] {
        let q = normName(query)
        if q.isEmpty { return bots }
        return bots.filter { b in
            let name = normName(b.name)
            if name.hasPrefix(q) { return true }
            var i = name.startIndex
            while let space = name[i...].firstIndex(of: " ") {
                i = name.index(after: space)
                if name[i...].hasPrefix(q) { return true }
            }
            return false
        }
    }

    /// Picking a suggestion: "@Full Name " in place of the "@" and the partial name, and where the caret goes after it.
    static func fillMention(_ text: String, start: Int, caret: Int, name: String) -> (text: String, caret: Int) {
        let ns = text as NSString
        let lo = max(0, min(start, ns.length))
        let hi = max(lo, min(caret, ns.length))
        let put = "@" + name + " "
        return (ns.replacingCharacters(in: NSRange(location: lo, length: hi - lo), with: put), lo + (put as NSString).length)
    }

    /// The name group messages use for you: "@you".
    static let ownerNames = ["you"]

    /// Where "@Name" mentions of the group's bots (and "@you", owner true) are in a text, as UTF-16 ranges, for the
    /// orange tags. Same matching as mentions: any case, "-" or "_" for a space, the longest name, not inside a word.
    static func mentionSpans(_ text: String, names: [String]) -> [(range: NSRange, owner: Bool)] {
        let all = (names.map { (name: $0, owner: false) } + ownerNames.map { (name: $0, owner: true) })
            .filter { !$0.name.isEmpty }
            .sorted { $0.name.utf16.count > $1.name.utf16.count }
            .map { (name: normName($0.name) as NSString, owner: $0.owner) }
        let lower = normName(text) as NSString
        guard lower.length == (text as NSString).length else { return [] }
        func wordy(_ c: unichar) -> Bool { c < 128 && (Character(UnicodeScalar(c)!).isLetter || Character(UnicodeScalar(c)!).isNumber) }
        var out: [(range: NSRange, owner: Bool)] = []
        var i = 0
        while i < lower.length {
            defer { i += 1 }
            guard lower.character(at: i) == 64 else { continue }
            if i > 0, wordy(lower.character(at: i - 1)) { continue }
            for n in all where i + 1 + n.name.length <= lower.length {
                guard lower.substring(with: NSRange(location: i + 1, length: n.name.length)) == n.name as String else { continue }
                let end = i + 1 + n.name.length
                if end < lower.length, wordy(lower.character(at: end)) { continue }
                out.append((NSRange(location: i, length: 1 + n.name.length), n.owner))
                i = end - 1
                break
            }
        }
        return out
    }
}
