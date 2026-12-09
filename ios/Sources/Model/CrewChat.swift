import Foundation

/// A bot's own chat reads like a friend talking to you (owner's pick 2026-12-07, "B + C mix"):
/// - The bot's reply to you always shows, with its face, and the work it started sits inside that reply as rows that
///   change in place (status, live step, question, done). Your bubble carries no thread stubs any more.
/// - It writes again only when that work is done or waits on you: Message.news, written by the Mac.
/// - Routine runs speak as the bot: a run with news is a message of its own, a quiet one says nothing and folds into
///   one digest per day, drawn where that day's last quiet run is.
/// Mirrors the Mac's app/src/shared/crew-chat.ts: keep both in step.
enum CrewChat {
    struct Layout: Equatable, Sendable {
        /// The bot's reply → the ids of the tasks drawn inside it, oldest first: the work it started from your message.
        var rows: [String: [String]] = [:]
        /// The reply → your message it answered (for the Sent and Reopened tags, BotThreads.sentKey).
        var hosts: [String: String] = [:]
        /// Your message → tasks with no reply of the bot to sit in. They show in a bubble of their own after it.
        var loose: [String: [String]] = [:]
        /// The card of a day's last quiet routine run → that day's quiet runs, oldest first. The digest draws there.
        var digest: [String: [String]] = [:]
        /// Quiet routine run cards drawn inside a digest instead of on their own.
        var folded: Set<String> = []
        /// Routine run cards that speak as the bot (not folded).
        var runCards: Set<String> = []
        /// Task id → its "ask" news message that still waits on you. Its row points down to it instead of asking twice.
        var asking: [String: String] = [:]
        /// Task id → its newest "done" or "said" news message: only that one offers the task's next steps.
        var latestDone: [String: String] = [:]
        /// Rows that carry the bot's face (heads), and "work-<your message id>" for loose work.
        var heads: Set<String> = []
        /// Where the read of the chat stood just before its last message of yours, so the next change reads on from
        /// there instead of the whole chat (a long chat is 20,000 messages). Not part of what the layout says.
        var scan: Scan?

        static func == (a: Layout, b: Layout) -> Bool {
            a.rows == b.rows && a.hosts == b.hosts && a.loose == b.loose && a.digest == b.digest && a.folded == b.folded
                && a.runCards == b.runCards && a.asking == b.asking && a.latestDone == b.latestDone && a.heads == b.heads
        }
    }

    /// The state of reading a chat from the top, up to some message.
    struct Reading: Sendable {
        var replyTo: [String: String] = [:]
        var yours = ""
        var dayCard: [String: String] = [:]
        var dayRuns: [String: [String]] = [:]
        var order: [String] = []
        var latestDone: [String: String] = [:]
        var asking: [String: String] = [:]
        var runCards: Set<String> = []
        var folded: Set<String> = []
    }

    /// A read stopped just before the chat's last message of yours (`at` in the list, `rowAt` in the drawn rows), with
    /// what it was read with. Your message starts a fresh burst and a fresh reply, so reading on from it is exact as
    /// long as nothing before it changed: the same messages up to it, the same tasks, the same work under your messages.
    struct Scan: Sendable {
        var at: Int
        var id: String
        var reading: Reading
        var tasks: [AgentTask]
        var under: [String: [String]]
        var rowAt: Int
        var heads: Set<String>
    }

    /// A routine run that finished with nothing new (finish quiet: true): it never speaks up on its own.
    static func quietRun(_ t: AgentTask?) -> Bool {
        guard let t else { return false }
        return !(t.routineId ?? "").isEmpty && t.quiet == true && t.status == "done"
    }

    /// A routine run's card (role "card", a task a routine started, outside any group thread).
    static func isRunCard(_ m: Message, _ t: AgentTask?) -> Bool {
        guard m.role == "card", let t else { return false }
        return !(t.routineId ?? "").isEmpty && t.threadId == nil
    }

    /// The day a time falls on, on this device's clock, as a key.
    static func localDay(_ at: Double) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: at / 1000))
        return "\(c.year ?? 0)-\(c.month ?? 0)-\(c.day ?? 0)"
    }

    /// Whether an "ask" news message still matches what its task waits on.
    static func stillAsks(_ m: Message, _ t: AgentTask?) -> Bool {
        guard let t, let news = m.news, news.kind == "ask", t.status == "needs" else { return false }
        return news.ask == "pick" ? t.question == nil : t.question?.id == news.ask
    }

    /// Rows of a quiet turn (Message.quiet) that stay out of the chat: its worked row and notes. Its reply shows.
    static func hushed(_ m: Message) -> Bool { m.quiet == true && (m.role == "run" || m.progress == true) }

    /// How a bot's chat draws its work, routine runs and news. `msgs`: the chat as the index keeps it (cards hanging
    /// under your messages and hushed rows already left out). `under`: BotThreads.layout's tasks under your messages.
    static func layout(_ msgs: [Message], tasks: [AgentTask], under: [String: [String]], day: (Double) -> String = localDay) -> Layout {
        layout(msgs, tasks: tasks, under: under, day: day, resume: nil)
    }

    /// The layout, reading on from `resume` (the state just before message `resume.at`) when given. Also returns the
    /// state just before the last message of yours, for the next change to read on from.
    static func layout(_ msgs: [Message], tasks: [AgentTask], under: [String: [String]], day: (Double) -> String = localDay, resume: (at: Int, reading: Reading)?) -> Layout {
        let byId = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var r = resume?.reading ?? Reading()
        // One pass over the chat: the bot's last reply to each message of yours before your next one (news and replies
        // about a task's request aren't that reply: they are about other work), quiet routine runs a day at a time,
        // and each task's newest "ask" and "done".
        let lastYours = msgs.lastIndex { $0.role == "user" } ?? -1
        var kept: Reading?
        var i = resume?.at ?? 0
        while i < msgs.count {
            let m = msgs[i]
            if i == lastYours { kept = r }
            i += 1
            switch m.role {
            case "user":
                r.yours = m.id
            case "assistant":
                if let news = m.news, let about = m.fromTask {
                    // "said": in a plain chat, what the task's turn ended on. Its newest word offers the next steps too.
                    if news.kind == "done" || news.kind == "said" { r.latestDone[about.id] = m.id }
                    else if news.kind == "ask" { r.asking[about.id] = stillAsks(m, byId[about.id]) ? m.id : nil }
                } else if !r.yours.isEmpty, m.progress != true, m.fromTask == nil, said(m.text) {
                    r.replyTo[r.yours] = m.id
                }
            case "card":
                let t = m.cardTaskId.flatMap { byId[$0] }
                guard isRunCard(m, t) else { continue }
                guard quietRun(t) else { r.runCards.insert(m.id); continue }
                r.folded.insert(m.id)
                let key = day(m.at)
                if r.dayCard[key] == nil { r.order.append(key) }
                r.dayCard[key] = m.id
                r.dayRuns[key, default: []].append(t!.id)
            default:
                continue
            }
        }
        var out = Layout()
        out.latestDone = r.latestDone
        out.asking = r.asking
        out.runCards = r.runCards
        out.folded = r.folded
        for (id, list) in under {
            if let reply = r.replyTo[id] {
                out.rows[reply, default: []].append(contentsOf: list)
                out.hosts[reply] = id
            } else {
                out.loose[id] = list
            }
        }
        for key in r.order { if let card = r.dayCard[key] { out.digest[card] = r.dayRuns[key] } }
        if let kept, lastYours >= 0 { out.scan = Scan(at: lastYours, id: msgs[lastYours].id, reading: kept, tasks: tasks, under: under, rowAt: -1, heads: []) }
        return out
    }

    /// Text with something in it. Stops at the first character that isn't a space, so a long reply costs nothing.
    static func said(_ text: String) -> Bool { text.unicodeScalars.contains { !CharacterSet.whitespacesAndNewlines.contains($0) } }

    /// Where the bot's face goes: on the first thing it says after you, or after a time line. What it says: its replies
    /// and news, routine runs and the day's digest, and work of their own. A run's steps, memory and data lines,
    /// cards and artifacts neither carry the face nor end the burst. `rows`: the chat as drawn (ChatLook.rows).
    static func heads(_ rows: [Message], layout: Layout, stamps: Set<String>) -> Set<String> {
        heads(rows, layout: layout, stamps: stamps, from: 0, heads: [], keepAt: -1).heads
    }

    /// Faces from row `from` on, on top of `heads` (the faces before it, read when `from` is a message of yours).
    /// `kept`: the faces before row `keepAt`.
    static func heads(_ rows: [Message], layout: Layout, stamps: Set<String>, from: Int, heads start: Set<String>, keepAt: Int) -> (heads: Set<String>, kept: Set<String>) {
        var heads = start
        var kept = Set<String>()
        var open = true
        var i = from
        while i < rows.count {
            let m = rows[i]
            if i == keepAt { kept = heads }
            i += 1
            if stamps.contains(m.id) { open = true }
            if m.role == "user" {
                open = true
                if layout.loose[m.id] != nil { heads.insert("work-" + m.id); open = false }
                continue
            }
            let says = (m.role == "assistant" && m.progress != true && said(m.text))
                || layout.runCards.contains(m.id) || layout.digest[m.id] != nil
            guard says else { continue }
            if open { heads.insert(m.id) }
            open = false
        }
        return (heads, kept)
    }

    /// The layout with its faces, for a chat drawn as `rows` with time lines at `stamps`. `before`: the layout of the
    /// chat at the last change, and `same`: how many of its messages from the top are still the same. Then only the
    /// chat from its last message of yours on is read again.
    static func look(_ raw: [Message], rows: [Message], stamps: Set<String>, tasks: [AgentTask], under: [String: [String]], before: Layout? = nil, same: Int = 0) -> Layout {
        let scan = before?.scan
        let resumes = scan.map { s in s.at < raw.count && s.at <= same && raw[s.at].id == s.id && s.tasks == tasks } ?? false
        var out = layout(raw, tasks: tasks, under: under, resume: resumes ? (scan!.at, scan!.reading) : nil)
        let lastRow = rows.lastIndex { $0.role == "user" } ?? -1
        // Faces before your last message only change with the work under your messages.
        let rowFrom: Int
        if resumes, let s = scan, s.under == under, s.rowAt >= 0, s.rowAt < rows.count, rows[s.rowAt].id == s.id { rowFrom = s.rowAt } else { rowFrom = 0 }
        let faces = heads(rows, layout: out, stamps: stamps, from: rowFrom, heads: rowFrom > 0 ? scan!.heads : [], keepAt: lastRow)
        out.heads = faces.heads
        if out.scan != nil, lastRow >= 0, rows[lastRow].id == out.scan!.id {
            out.scan!.rowAt = lastRow
            out.scan!.heads = faces.kept
        }
        return out
    }

    /// What a quiet routine digest says on top: "4 routine runs, nothing new." One routine says its own name, as a
    /// friend would ("Daily email check ran 3 times, nothing new.").
    static func digestLine(_ runs: [AgentTask]) -> String {
        var seen = Set<String>()
        let routines = runs.compactMap(\.routineId).filter { seen.insert($0).inserted }
        if routines.count == 1, let first = runs.first {
            return runs.count == 1 ? "\(first.title): nothing new." : "\(first.title) ran \(runs.count) times, nothing new."
        }
        return "\(runs.count) routine runs, nothing new."
    }

    /// What a routine run found, in its own words: its finish summary, or its last line when it has none.
    static func runSaid(_ t: AgentTask) -> String {
        let s = (t.summary ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return s.isEmpty ? t.line.trimmingCharacters(in: .whitespacesAndNewlines) : s
    }
}

/// One crew, two chat shapes (owner's pick 2026-12-07, after studying Qoder's Projects and Bots): bots stay one kind,
/// and the app picks how a bot's own chat reads from its folders.
/// - plain, a bot with no repo: just replies. The work it started is one quiet line inside its reply, what that work
///   says lands in the chat in full (Message.news "said", written by the Mac), and what it made (pages, images,
///   forms) shows there too. No task to open.
/// - work, a bot with a repo: rows that open the task, pull requests and the board, as before.
/// Give a bot a repo and it gets tasks; take it away and its chat is plain again. Nobody picks a kind.
/// Mirrors the Mac's app/src/shared/crew-chat.ts: keep both in step.
extension CrewChat {
    enum Shape: Equatable, Sendable { case plain, work }

    /// How a bot's own chat reads: work once it has a repo to change, plain otherwise.
    static func chatShape(_ p: Project?) -> Shape { chatShape(p?.folders) }
    static func chatShape(_ folders: [Folder]?) -> Shape { (folders ?? []).contains { $0.isGit } ? .work : .plain }

    /// Whether a task's work shows in its bot's own chat only: a plain chat, and work that speaks there (started from
    /// a message of yours, or a routine run). Opening such a task opens the chat. Group thread work stays in its thread.
    static func plainTask(_ t: AgentTask?, _ p: Project?) -> Bool {
        guard let t, t.threadId == nil else { return false }
        return (!(t.fromMessageId ?? "").isEmpty || !(t.routineId ?? "").isEmpty) && chatShape(p) == .plain
    }

    /// Roles from a task's own chat that show in a plain bot chat: what the work made for you. As in a group thread.
    static let plainExtraRoles: Set<String> = ["artifact", "image", "form"]

    /// A message of a task's own chat that a plain bot chat shows: a page with its file, an image, a form.
    static func isPlainExtra(_ m: Message) -> Bool {
        plainExtraRoles.contains(m.role) && (m.role != "artifact" || !(m.attachments ?? []).isEmpty)
    }

    /// What a bot's work made, from its tasks' own chats, oldest first (group thread work stays in its thread).
    static func plainExtras(_ tasks: [AgentTask], messagesOf: (String) -> [Message]) -> [Message] {
        var out: [Message] = []
        for t in tasks where t.threadId == nil { out.append(contentsOf: messagesOf(t.id).filter(isPlainExtra)) }
        // Stable, so two things made at the same moment keep the order they were made in.
        return out.enumerated().sorted { a, b in a.element.at != b.element.at ? a.element.at < b.element.at : a.offset < b.offset }.map(\.element)
    }

    /// A plain chat as one list: the bot's own chat with what its work made put in by time. The chat's order is kept.
    static func withExtras(_ chat: [Message], _ extras: [Message]) -> [Message] {
        guard !extras.isEmpty else { return chat }
        var out: [Message] = []
        out.reserveCapacity(chat.count + extras.count)
        var i = 0
        for m in chat {
            while i < extras.count, extras[i].at < m.at { out.append(extras[i]); i += 1 }
            out.append(m)
        }
        out.append(contentsOf: extras[i...])
        return out
    }

    /// The bot's plain speech about its work: what a task said ("said"), or its summary when it finished without a
    /// word ("done").
    static func plainSaid(_ m: Message) -> Bool {
        guard m.fromTask != nil, let kind = m.news?.kind else { return false }
        return kind == "said" || kind == "done"
    }

    /// What a task said last, in full: its newest reply that isn't a progress note. A plain chat shows a routine run by it.
    static func lastSaid(_ taskMsgs: [Message]) -> String {
        for m in taskMsgs.reversed() where m.role == "assistant" && !m.isProgressNote {
            let text = m.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { return text }
        }
        return ""
    }

    /// Next steps that only make sense with a task to look at ("Mark it done"): a plain chat leaves them out.
    static func plainSteps(_ steps: [NextStep]?) -> [NextStep] {
        (steps ?? []).filter { $0.label.trimmingCharacters(in: .whitespacesAndNewlines).range(of: #"^mark (it |this )?(as )?(done|resolved)$"#, options: [.regularExpression, .caseInsensitive]) == nil }
    }
}
