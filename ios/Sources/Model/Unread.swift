import Foundation

/// Unread badges: finished work you haven't looked at yet. The same rules as the Mac app
/// (app/src/shared/unread.ts). "Needs you" is not counted: it has its own yellow dot.
enum Unread {
    /// A lead (or bot) reply counts once per reply, even when it came in several text blocks. Quiet replies (a turn
    /// that only started tasks) don't count.
    static func lead(_ p: Project, _ messages: [Message]) -> Int { lead(p, messages[...], after: "") }

    /// The messages the count looks at: the bot's own chat, without runs, memory lines, progress notes and quiet turns.
    /// The bot's own "done" or "needs you" line (Message.news) is the task's news: its Ready or yellow dot counts it.
    private static func counts(_ p: Project, _ m: Message) -> Bool {
        m.projectId == p.id && m.taskId == nil && m.role != "run" && m.role != "memory" && !m.isProgressNote && m.quiet != true && m.news == nil
    }

    /// The same count over the end of a chat. `after`: who spoke last before it (`speaker`). A long chat that changed
    /// at its end is counted again only from the change: the count before, less the old end, plus the new one.
    static func lead(_ p: Project, _ messages: ArraySlice<Message>, after: String) -> Int {
        let seen = p.seenAt ?? .infinity
        var n = 0
        var prev = after
        for m in messages where counts(p, m) {
            if m.role == "assistant" && m.at > seen && prev != "assistant" { n += 1 }
            prev = m.role
        }
        return n
    }

    /// The role of the last counted message before `index`, "" when there is none.
    static func speaker(_ p: Project, _ messages: [Message], before index: Int) -> String {
        var i = min(index, messages.count) - 1
        while i >= 0 {
            if counts(p, messages[i]) { return messages[i].role }
            i -= 1
        }
        return ""
    }

    /// A task counts once it is Ready and you haven't opened it since.
    static func task(_ t: AgentTask) -> Bool {
        guard t.status == "ready", let ready = t.readyAt else { return false }
        return ready > (t.seenAt ?? .infinity)
    }

    static func project(_ p: Project, _ snap: Snapshot) -> Int {
        lead(p, snap.messages) + snap.ownTasks.filter { $0.projectId == p.id && task($0) }.count
    }
}
