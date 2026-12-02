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
    /// Of the stored messages, for the screen around the list: the last one is a live run showing what it does.
    var runAtEnd = false
    /// Where a task's Next card goes (NextCard.place).
    var next = NextCard.Place(replyId: nil, answered: false)
    /// The agent has replied at all.
    var replied = false
    /// The newest message as stored: a new one marks the chat seen again even when its unread count stays the same.
    var lastId: String?

    /// What the screen around the list reads (ChatEnds). Changes far less often than the rows.
    var ends: ChatEnds { ChatEnds(runAtEnd: runAtEnd, next: next, replied: replied, empty: rows.isEmpty, lastId: lastId) }

    /// `raw`: the chat's messages as stored. `busy`: its agent is at work (a task with no question, or a bot's lead).
    /// `threadsUnder`: in a bot's own chat, the tasks hanging under your messages.
    static func make(_ raw: [Message], busy: Bool, threadsUnder: [String: [String]]? = nil) -> ChatLook {
        let folded = ProgressNotes.layout(raw, busy: busy)
        let rows = ChatTurns.arrange(folded.shown)
        var look = ChatLook(rows: rows, notes: folded.notes, live: busy ? folded.live : nil)
        let lastSaid = rows.last { $0.role == "user" || $0.role == "assistant" }
        look.latest = lastSaid?.role == "assistant" ? lastSaid?.id : nil
        look.openCard = ChoiceCards.open(in: rows)
        look.lastReply = rows.last { $0.role == "assistant" }?.id
        if let reply = look.lastReply, var i = rows.firstIndex(where: { $0.id == reply }) {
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
