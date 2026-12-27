import Foundation

/// Apps: artifacts you come back to. An artifact is something you look at once and belongs to its chat; an App keeps
/// its own data in a live store and belongs to whoever made it: a bot (in its own chats) or a group (in one of its
/// threads, `artifact.groupId`). A change updates the same App with its data kept. In a group, the group's Apps and
/// its crew's Apps are both at hand (Apps.inGroup). Same rules as the Mac's app/src/shared/apps.ts.
enum Apps {
    /// One App of a bot: its newest version, which version that is, and its icon.
    struct BotApp: Identifiable, Hashable {
        /// The newest artifact message for this App. Open this one.
        let message: Message
        let version: Int
        /// The emoji on its icon ("" when the agent gave none: show the first letter).
        let icon: String
        var id: String { message.text }
        var title: String { message.text }
    }

    static func isApp(_ m: Message) -> Bool { m.role == "artifact" && m.artifact?.app == true }

    /// Whose App it is, which is also whose live store its page reads: the group it was made in, or its bot.
    static func owner(_ m: Message) -> String {
        if let g = m.artifact?.groupId, !g.isEmpty { return g }
        return m.projectId
    }

    private static func listed(_ m: Message) -> Bool {
        (m.groupId ?? "").isEmpty && isApp(m) && !(m.attachments ?? []).isEmpty
    }

    /// Whether `x` is a version of the same App as `m`: same owner, same title.
    private static func same(_ x: Message, _ m: Message) -> Bool {
        listed(x) && x.text == m.text && owner(x) == owner(m)
    }

    /// A bot's Apps, newest first: one per title at its newest version, from any of its chats. A group's Apps aren't in it.
    static func of(_ projectId: String, in messages: [Message]) -> [BotApp] {
        build(messages) { $0.projectId == projectId && ($0.artifact?.groupId ?? "").isEmpty }
    }

    /// A group's own Apps (made in its threads, by any of its crew), newest first.
    static func ofGroup(_ groupId: String, in messages: [Message]) -> [BotApp] {
        build(messages) { $0.artifact?.groupId == groupId }
    }

    /// A thread's Apps pill: the group's own Apps, then each crew member's Apps (shared while in the group).
    static func inGroup(_ group: ChatGroup, in messages: [Message]) -> (own: [BotApp], crew: [(botId: String, apps: [BotApp])]) {
        let crew = group.members.map { (botId: $0, apps: of($0, in: messages)) }.filter { !$0.apps.isEmpty }
        return (ofGroup(group.id, in: messages), crew)
    }

    /// Every App of every bot and group, newest first: the sidebar's Apps.
    static func all(in messages: [Message]) -> [BotApp] { build(messages) { _ in true } }

    private static func build(_ messages: [Message], _ keep: (Message) -> Bool) -> [BotApp] {
        var byTitle: [String: BotApp] = [:]
        var order: [String] = []
        for m in messages where listed(m) && keep(m) {
            // Whose it is too: two bots can each have a "Watchlist" (Apps.all).
            let key = owner(m) + "\n" + m.text
            let was = byTitle[key]
            if was == nil { order.append(key) }
            let icon = (m.artifact?.icon).flatMap { $0.isEmpty ? nil : $0 } ?? was?.icon ?? ""
            byTitle[key] = BotApp(message: m, version: (was?.version ?? 0) + 1, icon: icon)
        }
        return order.compactMap { byTitle[$0] }.sorted { $0.message.at > $1.message.at }
    }

    /// The newest version of the App `m` is a version of.
    static func newest(of m: Message, in messages: [Message]) -> Message? {
        messages.last { same($0, m) }
    }

    /// Which version of its App `m` is, counted over all the bot's chats.
    static func version(of m: Message, in messages: [Message]) -> Int {
        var n = 0
        for x in messages {
            if same(x, m) { n += 1 }
            if x.id == m.id { break }
        }
        return max(1, n)
    }

    /// The icon emoji, kept from an earlier version when this one gave none.
    static func icon(of m: Message, in messages: [Message]) -> String {
        if let i = m.artifact?.icon, !i.isEmpty { return i }
        let list = (m.artifact?.groupId).map { ofGroup($0, in: messages) } ?? of(m.projectId, in: messages)
        return list.first { $0.title == m.text }?.icon ?? ""
    }

    /// Icon colours (hex), the same list and pick as the Mac, so an App has one colour everywhere.
    static let tints: [UInt32] = [0x0B6A5D, 0xC2501A, 0x2F5BFF, 0x8250DF, 0xB42318, 0x17753A, 0x2F8FCB, 0x8A4B00]

    static func tint(_ title: String) -> UInt32 {
        var h: UInt32 = 0
        for c in title.lowercased().unicodeScalars { h = h &* 31 &+ c.value }
        return tints[Int(h % UInt32(tints.count))]
    }

    /// What shows on the icon when the agent gave no emoji: the title's first letter.
    static func letter(_ title: String) -> String {
        title.trimmingCharacters(in: .whitespaces).first.map { String($0).uppercased() } ?? "A"
    }
}
