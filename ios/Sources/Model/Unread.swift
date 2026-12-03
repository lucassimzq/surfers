import Foundation

/// Unread badges: finished work you haven't looked at yet. The same rules as the Mac app
/// (app/src/shared/unread.ts). "Needs you" is not counted: it has its own yellow dot.
enum Unread {
    /// A lead (or bot) reply counts once per reply, even when it came in several text blocks. Quiet replies (a turn
    /// that only started tasks) don't count.
    static func lead(_ p: Project, _ messages: [Message]) -> Int {
        let seen = p.seenAt ?? .infinity
        var n = 0
        var prev = ""
        for m in messages where m.projectId == p.id && m.taskId == nil && m.role != "run" && m.role != "memory" && !m.isProgressNote && m.quiet != true {
            if m.role == "assistant" && m.at > seen && prev != "assistant" { n += 1 }
            prev = m.role
        }
        return n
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
