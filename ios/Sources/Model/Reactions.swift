import Foundation

/// Message.react: an agent put this emoji on your message instead of replying (the Mac's shared/reactions.ts).
struct Reaction: Decodable, Hashable, Sendable {
    let to: String
    @Lenient var later: Later? = nil

    /// The reply it promised, and what that waits for.
    struct Later: Decodable, Hashable, Sendable {
        var line: String = ""
        /// A scheduled reply's time (ms), written the phone's own way.
        @Lenient var when: Double? = nil
        /// The reply, once it came.
        @Lenient var came: String? = nil
        /// "lost" when none came, "closed" when its task was resolved first.
        @Lenient var over: String? = nil
    }
}

/// Emoji on messages, with the same rules as the Mac (app/src/shared/reactions.ts): an agent's emoji is a message of
/// its own (an older app shows it as a small reply), and the chats draw it on your bubble's corner instead. It counts
/// as a progress note everywhere else (Message.isProgressNote), so it is never a row, a reply, unread or found.
enum Reactions {
    /// The ones a reply's menu offers.
    static let offered = ["👍", "❤️", "👀", "😂", "🎉", "🙏"]

    /// One emoji as your message shows it.
    struct Shown: Hashable, Sendable {
        let id: String
        let emoji: String
        let at: Double
        var botId: String? = nil
        var line: Line? = nil
    }

    /// The quiet line under your message.
    enum Line: Hashable, Sendable {
        case waits(String)
        case came(String)
        case lost

        var words: String {
            switch self {
            case .waits(let s): return s
            case .came: return "Replied below"
            case .lost: return "No reply came"
            }
        }
    }

    /// What each message shows, by its id. `messages`: one chat, as stored.
    static func shown(_ messages: some BidirectionalCollection<Message>) -> [String: [Shown]] {
        var out: [String: [Shown]] = [:]
        for m in messages {
            guard let r = m.react else { continue }
            out[r.to, default: []].append(Shown(id: m.id, emoji: m.text, at: m.at, botId: m.botId, line: line(r, in: messages)))
        }
        return out
    }

    private static func line(_ r: Reaction, in messages: some BidirectionalCollection<Message>) -> Line? {
        guard let l = r.later else { return nil }
        if let came = l.came {
            // The reply right under your message needs no line that leads to it.
            let next = messages.drop { $0.id != r.to }.dropFirst().first { ($0.role == "user" || $0.role == "assistant") && !$0.isProgressNote }
            return next?.id == came ? nil : .came(came)
        }
        if let over = l.over { return over == "lost" ? .lost : nil }
        return .waits(l.when.map { "Replies " + at($0) } ?? l.line)
    }

    /// "at 15:30", "Monday at 9:00".
    static func at(_ ms: Double, now: Date = Date()) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let time = d.formatted(date: .omitted, time: .shortened)
        if Calendar.current.isDate(d, inSameDayAs: now) || d.timeIntervalSince(now) < 18 * 3600 { return "at " + time }
        if d.timeIntervalSince(now) < 6 * 24 * 3600 { return d.formatted(.dateTime.weekday(.wide)) + " at " + time }
        return "on " + d.formatted(.dateTime.day().month(.abbreviated))
    }
}
