import Foundation

// How tasks look on the phone: the four statuses and their words, the board's one meta line per card, and where
// artifact cards sit in a chat. No SwiftUI here, so the rules can be tested.

/// The four statuses the owner sees. The Mac's stored value for the last one stays "done"; it reads Resolved.
enum StatusKind: String, CaseIterable {
    case working, needs, ready, resolved

    /// From the Mac's value. Nil for a word a newer Mac might send.
    init?(_ raw: String) {
        switch raw {
        case "working": self = .working
        case "needs": self = .needs
        case "ready": self = .ready
        case "done": self = .resolved
        default: return nil
        }
    }

    /// The value the Mac stores and sends.
    var raw: String { self == .resolved ? "done" : rawValue }

    var word: String {
        switch self {
        case .working: return "Working"
        case .needs: return "Needs you"
        case .ready: return "Ready"
        case .resolved: return "Resolved"
        }
    }
}

/// The board: columns in the Mac's order, and the one short line under each card's title.
enum BoardLook {
    static let columns: [StatusKind] = [.working, .needs, .ready, .resolved]
    /// Resolved shows this many, newest first, then "Show all N".
    static let resolvedLimit = 10

    struct Meta: Equatable {
        let text: String
        /// A ready to merge pull request: the words go green.
        var ready = false
        /// A pull request needs a fix (failed check or conflicts): the words go red, as on the PRs pill.
        var fail = false
        /// An SF Symbol that stands for the words left out of text (fewer words, more icons; the Mac's taskMeta icon).
        var symbol: String? = nil
        /// The full words for VoiceOver, when the symbol replaced some of them.
        var spoken: String? = nil
        /// What VoiceOver reads for the line.
        var label: String { spoken.map { $0 + ", " + text } ?? text }
    }

    /// How a Resolved task ended, as a symbol and its word (the Mac's endLook).
    static func end(merged: Bool, closed: Bool) -> (symbol: String, word: String) {
        merged ? ("arrow.triangle.merge", "Merged") : closed ? ("xmark.circle", "Closed") : ("checkmark.circle", "Resolved")
    }

    /// What it's doing in plain words or the time; the question, shortened; the PR; or how it ended.
    static func meta(_ task: AgentTask, prs: [PullRequest], now: Date = Date()) -> Meta {
        switch StatusKind(task.status) {
        case .working:
            // Raw commands are judged before the reply marks come out, since ReplyWords drops the backticks.
            let raw = task.line.trimmingCharacters(in: .whitespacesAndNewlines)
            let line = ReplyWords.line(raw)
            if !line.isEmpty && !looksRaw(raw) { return Meta(text: shorten(line)) }
            if let step = task.workflow?.line { return Meta(text: shorten(step)) }
            return Meta(text: Words.ago(task.createdAt, now: now), symbol: "timer", spoken: "Started")
        case .needs:
            if let q = task.question?.text, !q.isEmpty { return Meta(text: shorten(q.replacingOccurrences(of: "`", with: ""))) }
            return Meta(text: "Waiting for you")
        case .ready:
            // Same order as the PRs pill: one that needs a fix first, then one still running, then one ready.
            let open = prs.filter(\.isOpen)
            let fails = open.filter { $0.tone == "fail" }.count
            if let pr = open.first(where: { $0.tone == "fail" }) ?? open.first(where: { $0.tone == "wait" }) ?? open.first(where: \.isReady) ?? open.first {
                let word = pr.statusWord.prefix(1).lowercased() + pr.statusWord.dropFirst()
                if open.count > 1 {
                    let unmade = open.filter { $0.stage == "untracked" }.count
                    let what = fails > 0 ? "\(fails) failing" : pr.stage == "untracked" ? "\(unmade) not created yet" : word
                    return Meta(text: "\(open.count) PRs · " + what, ready: pr.isReady, fail: fails > 0)
                }
                guard let n = pr.number else { return Meta(text: pr.statusWord) }
                return Meta(text: "#\(n) \(word)", ready: pr.isReady, fail: fails > 0)
            }
            if let settled = task.settled { return self.settled(settled.kind, prs: prs) }
            return Meta(text: Words.ago(task.readyAt ?? task.updatedAt, now: now), symbol: "eye", spoken: "Ready for review")
        case .resolved:
            let merged = prs.contains { $0.state == "merged" } || (task.worktrees ?? []).contains { $0.merged == true }
            let closed = !prs.isEmpty && prs.allSatisfy { $0.state == "closed" }
            let how = end(merged: merged, closed: closed)
            return Meta(text: Words.day(task.updatedAt, now: now), symbol: how.symbol, spoken: how.word)
        case nil:
            return Meta(text: Words.ago(task.updatedAt, now: now))
        }
    }

    /// A Ready task whose work is settled, in the Mac's words (settledLook): "Merged #47 #48 #51" (the newest three,
    /// then +N), "Closed" or "Finished".
    static func settled(_ kind: String, prs: [PullRequest]) -> Meta {
        switch kind {
        case "finished": return Meta(text: "Finished", symbol: "checkmark.circle", spoken: "Finished, nothing to merge")
        case "closed": return Meta(text: "Closed", symbol: "xmark.circle", spoken: "Closed without merging")
        default:
            let nums = Array(Set(prs.filter { $0.state == "merged" }.compactMap(\.number))).sorted()
            let shown = nums.suffix(3).map { "#\($0)" }.joined(separator: " ")
            let words = ["Merged", shown, nums.count > 3 ? "+\(nums.count - 3)" : ""].filter { !$0.isEmpty }.joined(separator: " ")
            return Meta(text: words, symbol: "arrow.triangle.merge", spoken: "Merged")
        }
    }

    /// A command, a path or code the agent echoed, which the board leaves out.
    static func looksRaw(_ s: String) -> Bool {
        if s.contains("`") || s.hasPrefix("$") || s.contains("&&") || s.contains(" | ") || s.contains(" --") { return true }
        // A path: a slash inside a word, like src/ui/app.tsx or ~/code.
        return s.split(separator: " ").contains { word in
            let w = word.trimmingCharacters(in: .punctuationCharacters)
            return w.contains("/") && w.count > 1 && !w.hasPrefix("http")
        }
    }

    /// The first line, cut at a word near 70 characters.
    static func shorten(_ s: String, max: Int = 70) -> String {
        let first = s.split(whereSeparator: \.isNewline).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? s
        guard first.count > max else { return first }
        let cut = first.prefix(max)
        let end = cut.lastIndex(of: " ").map { cut[..<$0] } ?? cut
        return end.trimmingCharacters(in: .punctuationCharacters.union(.whitespaces)) + "…"
    }
}

/// Where artifact cards sit in a chat. Stored order stays as the Mac sends it; only the drawing changes.
enum ChatTurns {
    /// An artifact made during a turn shows after that turn's last reply, and an artifact shown again with the same
    /// title shows once, at the end of the newest turn that made it. A turn starts at each message you sent.
    static func arrange(_ messages: [Message]) -> [Message] {
        var newest: [String: String] = [:]
        for m in messages where m.role == "artifact" { newest[m.text] = m.id }
        var out: [Message] = []
        out.reserveCapacity(messages.count)
        var turn: [Message] = []
        func flush() {
            let artifacts = turn.filter { $0.role == "artifact" && newest[$0.text] == $0.id }
            var rest = turn.filter { $0.role != "artifact" }
            if let i = rest.lastIndex(where: { $0.role == "assistant" }) {
                rest.insert(contentsOf: artifacts, at: i + 1)
            } else {
                rest += artifacts
            }
            out += rest
            turn = []
        }
        for m in messages {
            if m.role == "user" { flush() }
            turn.append(m)
        }
        flush()
        return out
    }

    /// Which version this is: how many artifacts in the chat have its title, up to and including it.
    static func version(of message: Message, in messages: [Message]) -> Int {
        var n = 0
        for m in messages where m.role == "artifact" && m.text == message.text {
            n += 1
            if m.id == message.id { break }
        }
        return max(n, 1)
    }
}

extension Words {
    /// "just now", "5 min ago", "9:41 AM" earlier today, then "yesterday", a weekday or "12 Nov".
    static func ago(_ ms: Double, now: Date = Date()) -> String {
        let s = now.timeIntervalSince1970 - ms / 1000
        if s < 60 { return "just now" }
        if s < 3600 { return "\(Int(s / 60)) min ago" }
        let d = Date(timeIntervalSince1970: ms / 1000)
        if Calendar.current.isDate(d, inSameDayAs: now) { return d.formatted(date: .omitted, time: .shortened) }
        return day(ms, now: now)
    }

    /// "today", "yesterday", a weekday within the week, else "12 Nov".
    static func day(_ ms: Double, now: Date = Date()) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let cal = Calendar.current
        if cal.isDate(d, inSameDayAs: now) { return "today" }
        if let y = cal.date(byAdding: .day, value: -1, to: now), cal.isDate(d, inSameDayAs: y) { return "yesterday" }
        if now.timeIntervalSince(d) < 6 * 86_400 { return d.formatted(.dateTime.weekday(.wide)) }
        return d.formatted(.dateTime.day().month(.abbreviated))
    }
}

/// How a question's answers are laid out on Home's compact card.
enum QuestionLook {
    struct Compact: Equatable {
        /// Side by side, as buttons.
        var row: [Int] = []
        /// One under the other, as buttons, one line each.
        var stack: [Int] = []
        /// Words only, under the buttons.
        var small: [Int] = []
        /// Answers left out here: they are on the task.
        var more = 0
    }

    /// The most answers stacked on a compact card.
    static let stackLimit = 3

    /// A permission puts its first and last answers (Allow, Deny) side by side and the ones between ("Always allow…")
    /// as words under them. One or two short answers sit side by side. Anything else stacks, three at most.
    static func compact(kind: String, options: [String]) -> Compact {
        let n = options.count
        if kind == "permission", n >= 2 { return Compact(row: [0, n - 1], small: Array(1..<(n - 1))) }
        if n <= 2, !options.contains(where: { $0.count > 14 }) { return Compact(row: Array(0..<n)) }
        let shown = min(n, stackLimit)
        return Compact(stack: Array(0..<shown), more: n - shown)
    }
}

/// The project's task sheet, opened from a project's counts on Home or the name pill in a task: the open tasks
/// grouped needs you first (what you came for), then working, then ready; Resolved folded into one line.
enum TaskSheetLook {
    static let open: [StatusKind] = [.needs, .working, .ready]

    struct Group: Equatable {
        let kind: StatusKind
        let ids: [String]
    }

    /// Each open status that has tasks, newest change first.
    static func groups(_ tasks: [AgentTask]) -> [Group] {
        open.compactMap { kind in
            let ids = tasks.filter { $0.status == kind.raw }.sorted { $0.updatedAt > $1.updatedAt }.map(\.id)
            return ids.isEmpty ? nil : Group(kind: kind, ids: ids)
        }
    }

    /// Resolved tasks, newest first, behind "Resolved · N".
    static func resolved(_ tasks: [AgentTask]) -> [String] {
        tasks.filter { $0.status == StatusKind.resolved.raw }.sorted { $0.updatedAt > $1.updatedAt }.map(\.id)
    }

    /// The counts on a project's row at Home: needs you, working, ready, only the ones above zero.
    /// Empty when nothing is open, and then the row shows none.
    struct Count: Equatable {
        let kind: StatusKind
        let count: Int
    }

    static func counts(_ tasks: [AgentTask]) -> [Count] {
        open.compactMap { kind in
            let n = tasks.filter { $0.status == kind.raw }.count
            return n > 0 ? Count(kind: kind, count: n) : nil
        }
    }

    /// "2 need you, 1 working", for VoiceOver.
    static func spoken(_ counts: [Count]) -> String {
        counts.map { c in
            switch c.kind {
            case .needs: return c.count == 1 ? "1 needs you" : "\(c.count) need you"
            default: return "\(c.count) \(c.kind.word.lowercased())"
            }
        }.joined(separator: ", ")
    }

    /// Under the Tasks tab's title: how many are open, and across how many crew members.
    static func subtitle(open: Int, crew: Int) -> String {
        if open == 0 { return "All clear" }
        if crew <= 1 { return open == 1 ? "1 open" : "\(open) open" }
        return "\(open) open across \(crew) crew members"
    }

    /// How many tasks are not resolved.
    static func openCount(_ tasks: [AgentTask]) -> Int {
        tasks.reduce(0) { $0 + ($1.status == StatusKind.resolved.raw ? 0 : 1) }
    }

    /// Tasks for one project, or every task when `projectId` is nil.
    static func filter(_ tasks: [AgentTask], projectId: String?) -> [AgentTask] {
        guard let projectId else { return tasks }
        return tasks.filter { $0.projectId == projectId }
    }

    /// Projects that have at least one task, kept in the owner's sidebar order, for the Tasks tab's filter chips.
    static func projectsWithTasks(in projects: [Project], tasks: [AgentTask]) -> [Project] {
        let ids = Set(tasks.map(\.projectId))
        return projects.filter { ids.contains($0.id) }
    }

    /// One task on the Tasks board: what the board needs to place it. A task's step changes its line and when it last
    /// changed, not this, so the board reads a list of these (StateIndex.board) and stays still while tasks work.
    struct Entry: Equatable, Sendable {
        let id: String
        let projectId: String
        let status: String
    }

    /// The board's list: every task, newest change first. Changes when a status changes, a task comes or goes, or two
    /// tasks swap places by their last change.
    static func entries(_ tasks: [AgentTask]) -> [Entry] {
        tasks.sorted { $0.updatedAt > $1.updatedAt }.map { Entry(id: $0.id, projectId: $0.projectId, status: $0.status) }
    }

    /// Same as groups(_:) for tasks, from the board's list (already newest first).
    static func groups(_ entries: [Entry]) -> [Group] {
        open.compactMap { kind in
            let ids = entries.filter { $0.status == kind.raw }.map(\.id)
            return ids.isEmpty ? nil : Group(kind: kind, ids: ids)
        }
    }

    static func resolved(_ entries: [Entry]) -> [String] {
        entries.filter { $0.status == StatusKind.resolved.raw }.map(\.id)
    }

    static func openCount(_ entries: [Entry]) -> Int {
        entries.reduce(0) { $0 + ($1.status == StatusKind.resolved.raw ? 0 : 1) }
    }

    /// The counts on a project's row, from its tasks' statuses alone.
    static func counts(statuses: [String]) -> [Count] {
        open.compactMap { kind in
            let n = statuses.filter { $0 == kind.raw }.count
            return n > 0 ? Count(kind: kind, count: n) : nil
        }
    }

    /// Open tasks across all workspaces, needs you first, then working, then ready, newest change first.
    static func openTasks(in tasks: [AgentTask], limit: Int = 5) -> [AgentTask] {
        var out: [AgentTask] = []
        for kind in open {
            let matching = tasks.filter { $0.status == kind.raw }.sorted { $0.updatedAt > $1.updatedAt }
            out.append(contentsOf: matching)
            if out.count >= limit { break }
        }
        return Array(out.prefix(limit))
    }
}

/// A project's memory counts, for the row inside the centre pill sheet and the pill's unseen dot.
struct MemorySummary: Equatable {
    let total: Int
    let unseen: Int

    init(projectId: String, notes: [Note]) {
        let own = notes.filter { $0.projectId == projectId }
        total = own.count
        unseen = own.filter { $0.unseen == true }.count
    }

    /// Trailing count text on the Memory row inside project/bot details.
    var countText: String {
        total == 0 ? "None" : total == 1 ? "1 note" : "\(total) notes"
    }
}

/// Quick one-tap resolve directly from a board card: only Ready tasks, since Working asks first and Needs you is waiting.
enum QuickResolve {
    static func allowed(_ task: AgentTask) -> Bool {
        task.status == StatusKind.ready.raw
    }
}

/// The name pill in the middle of a chat's header, as on the Mac: centred between back and ⋯, as wide as its name
/// up to what's left once both sides keep the room the wider of them needs, so it stays centred and a long name
/// ends in "…" inside it.
enum HeaderPill {
    /// Room kept on each side for back (arrow, avatar, badges) and the ⋯: what they take and the bar's margin,
    /// measured on the task screen. It was 100, which cut titles at about 17 characters with room to spare (P24).
    static let side: Double = 84
    static let minWidth: Double = 120

    /// What the back button's unread count (or yellow dot) adds to its width, sitting after the face.
    static let badgeRoom: Double = 14

    /// `badge`: the back button shows a count or dot after the face. The pill is centred, so it gives that room up on
    /// both sides and never runs under the back button.
    static func maxWidth(screen: Double, badge: Bool = false) -> Double {
        max(minWidth, screen - 2 * (side + (badge ? badgeRoom : 0)))
    }
}

/// Mark as resolved in the task's … menu, with the Mac's rules: hidden on a Resolved task, and only a Working task
/// asks first, since it stops. The Mac closes it without an agent turn; its branch stays and writing to it reopens it.
enum ResolveRule {
    static func shows(_ t: AgentTask) -> Bool { t.status != "done" }
    static func asksFirst(_ t: AgentTask) -> Bool { t.status == "working" }
}
