import Foundation

/// A bot's chat works like a group (owner's pick, 2026-11-27): quick answers stay in the chat, and work the bot starts
/// hangs under your message that asked for it, as a thread with its status, pills and a replies line. The task's card
/// message is still sent by the Mac; the chat shows the task under that message instead. Mirrors the Mac's
/// app/src/shared/bot-threads.ts: keep both in step.
enum BotThreads {
    struct Layout: Equatable, Sendable {
        /// Your message id → the ids of the tasks hanging under it, oldest first.
        var under: [String: [String]] = [:]
        /// Card messages shown under a message instead, so the chat leaves them out.
        var hidden: Set<String> = []
        /// Tasks the lead sent a message to rather than started (sentKey(message, task)) → "reopened" or "sent".
        var sent: [String: String] = [:]
    }

    /// The key of Layout.sent: your message and the task hanging under it.
    static func sentKey(_ msgId: String, _ taskId: String) -> String { msgId + " " + taskId }

    /// A task hangs under the message it came from (fromMessageId); an older task without one hangs under your message
    /// right before its card. A task a routine or another task started keeps its card. A task the lead sent a message to
    /// (cardSent) also hangs under your message that led there, tagged; with no such message it keeps its tagged card.
    static func layout(_ msgs: [Message], tasks: [AgentTask]) -> Layout {
        var out = Layout()
        let byId = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let yours = Set(msgs.filter { $0.role == "user" }.map(\.id))
        var placed = Set<String>()
        var lastYours = ""
        for m in msgs {
            if m.role == "user" { lastYours = m.id }
            guard m.role == "card", let tid = m.cardTaskId, let t = byId[tid], t.threadId == nil else { continue }
            if let how = m.cardSent, !how.isEmpty {
                // The lead sent it a message: it hangs under your message that led there too, tagged, unless it's there.
                guard let from = m.cardFrom, yours.contains(from) else { continue }
                out.hidden.insert(m.id)
                if out.under[from]?.contains(t.id) == true { continue }
                out.sent[sentKey(from, t.id)] = how
                out.under[from, default: []].append(t.id)
                continue
            }
            guard !placed.contains(t.id) else { continue }
            let host: String
            if let from = t.fromMessageId, !from.isEmpty {
                host = yours.contains(from) ? from : ""
            } else {
                host = (t.routineId ?? "").isEmpty && (t.handedFrom ?? "").isEmpty ? lastYours : ""
            }
            guard !host.isEmpty else { continue }
            placed.insert(t.id)
            out.hidden.insert(m.id)
            out.under[host, default: []].append(t.id)
        }
        return out
    }

    /// Your message a reply answered: the last message of yours at or before it. "Move to a thread" starts there.
    static func askedBy(_ msgs: [Message], _ id: String) -> Message? {
        guard let at = msgs.firstIndex(where: { $0.id == id }) else { return nil }
        return msgs[...at].last { $0.role == "user" }
    }

    /// The messages of a bot's own chat that offer Reply in thread (yours) or Move to a thread (a reply): those whose
    /// message of yours (askedBy) has no thread under it yet. Worked out once for the chat: each row asking it read the
    /// whole chat, so every reply drew again on every step of the bot's lead.
    static func threadable(_ msgs: [Message], under: [String: [String]]) -> Set<String> {
        var out = Set<String>()
        var host: String?
        for m in msgs {
            if m.role == "user" { host = m.id }
            guard m.role == "user" || m.role == "assistant", m.taskId == nil, (m.groupId ?? "").isEmpty,
                  let host, under[host] == nil else { continue }
            out.insert(m.id)
        }
        return out
    }
}
