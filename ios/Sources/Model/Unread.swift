import Foundation

/// Unread badges: finished work you haven't looked at yet. The same rules as the Mac app
/// (app/src/shared/unread.ts). "Needs you" is not counted: it has its own yellow dot.
enum Unread {
    /// A lead (or bot) reply counts once per reply, even when it came in several text blocks. Quiet replies (a turn
    /// that only started tasks) don't count.
    static func lead(_ p: Project, _ messages: [Message]) -> Int { lead(p, messages[...], after: "") }

    /// The messages the count looks at: the bot's own chat, without runs, memory lines, progress notes and quiet turns.
    /// The bot's own "done" or "needs you" line (Message.news) is the task's news: its Ready or yellow dot counts it.
    /// In a plain chat (CrewChat.chatShape) there is no task to open, so what its work said counts as a reply of the bot.
    private static func counts(_ p: Project, _ m: Message, plain: Bool) -> Bool {
        m.projectId == p.id && m.taskId == nil && m.role != "run" && m.role != "memory" && !m.isProgressNote && m.quiet != true
            && (m.news == nil || (plain && CrewChat.plainSaid(m)))
    }

    /// The same count over the end of a chat. `after`: who spoke last before it (`speaker`). A long chat that changed
    /// at its end is counted again only from the change: the count before, less the old end, plus the new one.
    static func lead(_ p: Project, _ messages: ArraySlice<Message>, after: String) -> Int {
        let seen = p.seenAt ?? .infinity
        let plain = CrewChat.chatShape(p) == .plain
        var n = 0
        var prev = after
        for m in messages where counts(p, m, plain: plain) {
            if m.role == "assistant" && m.at > seen && prev != "assistant" { n += 1 }
            prev = who(m, seen: seen)
        }
        return n
    }

    /// Who spoke, with the bot's words already seen told apart: a reply that comes after one you saw is new, even with
    /// nothing of yours between them (a plain chat's "On it." you read, then what its work said).
    private static func who(_ m: Message, seen: Double) -> String {
        m.role == "assistant" && m.at <= seen ? "seen" : m.role
    }

    /// Who spoke last (see `who`) among the counted messages before `index`, "" when there is none.
    static func speaker(_ p: Project, _ messages: [Message], before index: Int) -> String {
        let plain = CrewChat.chatShape(p) == .plain
        let seen = p.seenAt ?? .infinity
        var i = min(index, messages.count) - 1
        while i >= 0 {
            if counts(p, messages[i], plain: plain) { return who(messages[i], seen: seen) }
            i -= 1
        }
        return ""
    }

    /// A task counts once it is Ready and you haven't opened it since.
    static func task(_ t: AgentTask) -> Bool {
        guard t.status == "ready", let ready = t.readyAt else { return false }
        return ready > (t.seenAt ?? .infinity)
    }

    /// Finished tasks that opening this chat sees: in a plain chat the chat is where their work shows, and they have
    /// no page of their own (the Mac's seen mark takes them with the chat, and their Ready ping with them).
    static func chatSeesTasks(_ p: Project, _ ownTasks: [AgentTask]) -> Bool {
        CrewChat.chatShape(p) == .plain && ownTasks.contains { $0.projectId == p.id && task($0) }
    }

    static func project(_ p: Project, _ snap: Snapshot) -> Int {
        // A plain chat (a bot with no repo) has no task to open: what its work said counted above, as a reply.
        if CrewChat.chatShape(p) == .plain { return lead(p, snap.messages) }
        return lead(p, snap.messages) + snap.ownTasks.filter { $0.projectId == p.id && task($0) }.count
    }
}
