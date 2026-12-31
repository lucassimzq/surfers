import Foundation

/// Everything a bot's or a task's chat lays out from its messages, worked out off the main thread (StateIndex.compute,
/// for the chats you have opened), as ThreadLook is for threads. Laid out on the main thread on every step of a working
/// task (progress notes folded, turns arranged, stamps, heads, the open choice card) it took about 14 ms a step on a
/// busy Mac's state, a whole frame. The index hands the screen a new one only when it differs, so a step is drawn as
/// its run row and the working line, and nothing else is worked out again.
struct ChatLook: Equatable, Sendable {
    /// The rows, in the order they draw: progress notes folded away (ProgressNotes), artifacts after their turn (ChatTurns).
    var rows: [Message] = []
    /// The notes folded into each run, by the run message's id.
    var notes: [String: [Message]] = [:]
    /// The background job reports each run's turn was about, by the run message's id (AppSent.layout).
    var jobs: [String: [Message]] = [:]
    /// The newest note of the running turn, as the working line. Nil when the agent isn't at work.
    var live: String?
    /// The agent's reply, when it is the last thing said: only it offers next-step buttons.
    var latest: String?
    /// The reply whose choice card takes taps (ChoiceCards.open).
    var openCard: String?
    var lastReply: String?
    /// The last artifact card right after the last reply, or the reply itself: the Next card goes under it.
    var underReply: String?
    /// Rows with a time line above them (Stamp.before). The words are made as the row draws, so "Today" stays true.
    var stamps: Set<String> = []
    /// Rows with a face and a name over them in a feed (Feed.heads).
    var heads: Set<String> = []
    /// Rows that offer Reply in thread or Move to a thread (BotThreads.threadable). Only in a bot's own chat.
    var threadable: Set<String> = []
    /// The emoji on your messages, by message id (Reactions).
    var shows: [String: [Reactions.Shown]] = [:]
    /// Of the stored messages, for the screen around the list: the last one is a live run showing what it does.
    var runAtEnd = false
    /// Where a task's Next card goes (NextCard.place).
    var next = NextCard.Place(replyId: nil, answered: false)
    /// The agent has replied at all.
    var replied = false
    /// The newest message as stored: a new one marks the chat seen again even when its unread count stays the same.
    var lastId: String?
    /// In a bot's own chat: where its work, news, routine runs and face go (CrewChat). Nil in task chats.
    var crew: CrewChat.Layout?

    /// Told apart by the small parts first and the rows from the end, where chats change: two looks of a long chat
    /// that differ in the newest row are told apart at once, not after reading every row before it.
    static func == (a: ChatLook, b: ChatLook) -> Bool {
        a.lastId == b.lastId && a.live == b.live && a.latest == b.latest && a.openCard == b.openCard && a.lastReply == b.lastReply
            && a.underReply == b.underReply && a.runAtEnd == b.runAtEnd && a.next == b.next && a.replied == b.replied
            && a.crew == b.crew && StateIndex.Facts.same(a.rows, b.rows) && a.stamps == b.stamps && a.heads == b.heads && a.threadable == b.threadable && a.shows == b.shows && a.notes == b.notes && a.jobs == b.jobs
    }

    /// What the screen around the list reads (ChatEnds). Changes far less often than the rows.
    var ends: ChatEnds { ChatEnds(runAtEnd: runAtEnd, next: next, replied: replied, empty: rows.isEmpty, lastId: lastId) }

    /// `raw`: the chat's messages as stored. `busy`: its agent is at work (a task with no question, or a bot's lead).
    /// `threadsUnder`: in a bot's own chat, the tasks hanging under your messages.
    /// `before`: the chat as it was at the last update, with its look. Then only the turns from the change on are laid
    /// out again and the rest is kept (`tail`), so a reply streaming into a long chat costs a few turns, not the chat.
    /// `tasks`: in a bot's own chat, its own tasks, for where its work and routine runs go (CrewChat). `shape`: its
    /// chat's shape (CrewChat.chatShape), since only a work chat folds its news into updates cards.
    static func make(_ raw: [Message], busy: Bool, threadsUnder: [String: [String]]? = nil, tasks: [AgentTask]? = nil, shape: CrewChat.Shape = .work, from before: Before? = nil) -> ChatLook {
        var look = laid(raw, busy: busy, threadsUnder: threadsUnder, from: before)
        look.crew = tasks.map { crew(raw, look: look, tasks: $0, under: threadsUnder ?? [:], shape: shape, before: before) }
        return look
    }

    /// The bot chat's CrewChat layout for a look made from `raw`. Worked out on the whole chat every time: a quiet
    /// routine run moves the digest of its row, which a look made from the changed turns on wouldn't see.
    static func crew(_ raw: [Message], look: ChatLook, tasks: [AgentTask], under: [String: [String]], shape: CrewChat.Shape = .work, before: Before? = nil) -> CrewChat.Layout {
        CrewChat.look(raw, tasks: tasks, under: under, shape: shape, before: before?.look.crew, same: before.map { sameFromTop(raw, $0) } ?? 0)
    }

    /// How many messages from the top are the same as at the last change (Facts.changedFrom when the index knows it).
    static func sameFromTop(_ raw: [Message], _ before: Before) -> Int {
        let old = before.raw
        let n = min(old.count, raw.count)
        if let known = before.differs { return min(n, known) }
        if old.count == raw.count, old.withUnsafeBufferPointer({ a in raw.withUnsafeBufferPointer { b in a.baseAddress == b.baseAddress } }) { return n }
        // Chats change at the end: check from the newest kept message of yours backwards is enough for reading on,
        // but the whole prefix has to match, so compare from the top only up to where the read would start.
        guard let at = before.look.crew?.scan?.at, at <= n else { return 0 }
        for i in 0..<at where old[i] != raw[i] { return i }
        return at
    }

    private static func laid(_ raw: [Message], busy: Bool, threadsUnder: [String: [String]]?, from before: Before?) -> ChatLook {
        if let before, let look = tail(raw, busy: busy, threadsUnder: threadsUnder, before: before) { return look }
        let reports = AppSent.layout(raw)
        let folded = ProgressNotes.layout(reports.shown, busy: busy)
        let rows = ChatTurns.arrange(folded.shown)
        var look = ChatLook(rows: rows, notes: folded.notes, jobs: reports.jobs, live: busy ? folded.live : nil)
        let lastSaid = rows.last { $0.steers || ($0.role == "assistant" && !$0.isTold) }
        look.latest = lastSaid?.role == "assistant" ? lastSaid?.id : nil
        look.openCard = ChoiceCards.open(in: rows)
        look.lastReply = rows.last { $0.role == "assistant" && !$0.isTold }?.id
        // From the end: the last reply is near it, and from the start this read every row of a long chat.
        if let reply = look.lastReply, var i = rows.lastIndex(where: { $0.id == reply }) {
            while i + 1 < rows.count, rows[i + 1].role == "artifact" { i += 1 }
            look.underReply = rows[i].id
        }
        var stampAt = Set<Int>()
        for i in rows.indices where i == 0 || rows[i].at - rows[i - 1].at >= 3_600_000 {
            stampAt.insert(i)
            look.stamps.insert(rows[i].id)
        }
        look.heads = Feed.heads(rows, stamps: stampAt)
        look.threadable = threadsUnder.map { BotThreads.threadable(raw, under: $0) } ?? []
        look.runAtEnd = raw.runShowsAtEnd
        look.next = NextCard.place(raw)
        look.replied = raw.contains { $0.role == "assistant" }
        look.lastId = raw.last?.id
        look.shows = Reactions.shown(raw)
        return look
    }

    /// A chat at the update before: its messages as stored, the look made from them, and the threads under them.
    struct Before: Sendable {
        var raw: [Message]
        var look: ChatLook
        var threadsUnder: [String: [String]]?
        /// The first place where the list now differs from `raw`, when the index knows it (Facts.changedFrom): saves
        /// looking for it through the whole chat.
        var differs: Int? = nil
    }

    /// Chats shorter than this are laid out whole: there is nothing to save.
    static let tailFrom = 48
    /// How far back from the change a turn to start again from is looked for.
    static let tailReach = 2048

    /// The look of `raw`, made from the one before: everything up to a turn of yours before the first message that
    /// differs is kept as it was, and the turns from there on are laid out as a chat of their own and joined on.
    /// Nil when that can't be told to give the same as laying out the whole chat (`make` then does):
    ///  - a turn's notes, runs and artifacts fold within the turn (ProgressNotes, ChatTurns), so turns before the
    ///    change are untouched, unless an artifact title comes or goes after it (an older card with that title shows
    ///    or hides): the titles from the turn on must be the same as before;
    ///  - faces (Feed.heads) carry on from the row before, so the turn started from must have had a face over it
    ///    already: from there on the faces depend on nothing earlier;
    ///  - the threads under your messages decide Reply in thread for every row, so they must be the same.
    static func tail(_ raw: [Message], busy: Bool, threadsUnder: [String: [String]]?, before: Before) -> ChatLook? {
        let old = before.raw
        guard raw.count >= tailFrom, before.threadsUnder == threadsUnder else { return nil }
        var differs = min(old.count, raw.count)
        // The same list (another part of the state changed): only the last turn can differ, by whether it is running.
        if let known = before.differs {
            differs = min(differs, known)
        } else if !(old.count == raw.count && old.withUnsafeBufferPointer({ a in raw.withUnsafeBufferPointer { b in a.baseAddress == b.baseAddress } })) {
            for i in 0..<differs where old[i] != raw[i] { differs = i; break }
        }
        var start = -1
        var i = differs - 1
        let stop = max(0, differs - tailReach)
        while i > stop {
            if raw[i].role == "user", before.look.heads.contains(raw[i].id) { start = i; break }
            i -= 1
        }
        guard start > 0 else { return nil }
        func titles(_ list: ArraySlice<Message>) -> Set<String> { Set(list.lazy.filter { $0.role == "artifact" }.map(\.text)) }
        guard titles(old[start...]) == titles(raw[start...]) else { return nil }
        let first = raw[start]
        guard let cut = before.look.rows.lastIndex(where: { $0.id == first.id }) else { return nil }

        let end = make(Array(raw[start...]), busy: busy, threadsUnder: threadsUnder)
        var look = before.look
        let gone = look.rows[cut...]
        for m in gone {
            look.stamps.remove(m.id)
            look.heads.remove(m.id)
        }
        for m in old[start...] {
            look.threadable.remove(m.id)
            if m.role == "run" { look.notes[m.id] = nil; look.jobs[m.id] = nil }
        }
        // The first row of the part laid out again always gets a time line there; whether it has one is as before.
        let stamped = before.look.stamps.contains(first.id)
        look.rows.replaceSubrange(cut..., with: end.rows)
        look.notes.merge(end.notes) { _, new in new }
        look.jobs.merge(end.jobs) { _, new in new }
        look.stamps.formUnion(end.stamps)
        if !stamped { look.stamps.remove(first.id) }
        look.heads.formUnion(end.heads)
        look.threadable.formUnion(end.threadable)
        // An emoji can sit on a message from before the change, so these are read from the whole chat.
        look.shows = Reactions.shown(raw)
        look.live = end.live
        look.latest = end.latest
        look.openCard = end.openCard
        look.runAtEnd = end.runAtEnd
        look.lastId = end.lastId
        if end.lastReply != nil {
            look.lastReply = end.lastReply
            look.underReply = end.underReply
        } else {
            // No reply in the turns laid out again: the last one before them, and the artifact cards right after it.
            let rows = look.rows
            look.lastReply = nil
            look.underReply = nil
            if var at = rows[..<cut].lastIndex(where: { $0.role == "assistant" && !$0.isTold }) {
                look.lastReply = rows[at].id
                while at + 1 < rows.count, rows[at + 1].role == "artifact" { at += 1 }
                look.underReply = rows[at].id
            }
        }
        if end.next.replyId != nil {
            look.next = end.next
        } else if let reply = raw[..<start].last(where: { $0.role == "assistant" && !$0.isProgressNote }) {
            // You wrote after it: the turn laid out again starts with your message.
            look.next = NextCard.Place(replyId: reply.id, answered: true)
        } else {
            look.next = end.next
        }
        look.replied = end.replied || raw[..<start].contains { $0.role == "assistant" }
        return look
    }

    /// Whether a chat's agent is at work, by the chat's key ("t:<task>" or "p:<bot>"): what its screen passes as busy.
    static func busy(_ key: String, task: AgentTask?, project: Project?) -> Bool {
        if key.hasPrefix("t:") { return (task?.busy ?? false) && task?.question == nil }
        return project?.leadBusy ?? false
    }

    /// The keys of chats that have a look ("t:<task>" or "p:<bot>"); thread ids are kept in the same watch list.
    static func isChat(_ key: String) -> Bool { key.hasPrefix("t:") || key.hasPrefix("p:") }
}

/// What a chat's screen reads about its chat, around the list: kept apart from the rows, which change on every step of
/// a working task, so the screen (its bar, its message box) doesn't draw again with them.
struct ChatEnds: Equatable, Sendable {
    var runAtEnd = false
    var next = NextCard.Place(replyId: nil, answered: false)
    var replied = false
    var empty = true
    var lastId: String?
}
