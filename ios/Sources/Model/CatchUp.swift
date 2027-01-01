import Foundation

/// What is new across your chats, to go through one thing at a time (owner's pick 2027-01-01, "Catch up"): what waits
/// for you first, then what is ready for a look, then what was said. It is made of the same things the marks beside the
/// chats count, so it is there exactly while one of those is.
enum CatchUp {
    /// Where a thing lives, and where its card's name leads.
    enum Place: Hashable, Sendable {
        case task(String)
        /// A crew member's own chat.
        case chat(String)
        /// A thread of a group.
        case thread(String)

        /// The key of its messages in the index, and of its draft.
        var key: String {
            switch self {
            case .task(let id): return "t:" + id
            case .chat(let id): return "p:" + id
            case .thread(let id): return "th:" + id
            }
        }
    }

    /// Its order: what waits for you, what is ready, what was said.
    enum Kind: Int, Sendable { case asks, ready, said }

    struct Item: Identifiable, Equatable, Sendable {
        let place: Place
        let kind: Kind
        /// The chat it belongs to in the sidebar: a crew member's id or a group's.
        let chat: String
        /// When it last had news.
        let at: Double
        /// You have seen everything up to here. Its card shows what came after.
        let since: Double
        /// The questions that wait for you there, by id: another one is something new, whenever its chat last spoke.
        var asks: Set<String> = []
        /// How many times it was in this run before (Run.take).
        var again = 0

        var id: String { again == 0 ? place.key : "\(place.key)#\(again)" }
    }

    /// What waits for you first, and in each part the newest first, as the sidebar has its chats.
    static func ordered(_ items: [Item]) -> [Item] {
        items.sorted { a, b in
            if a.kind != b.kind { return a.kind.rawValue < b.kind.rawValue }
            if a.at != b.at { return a.at > b.at }
            return a.id < b.id
        }
    }

    /// One crew member's part: each task of its with news, and its own chat. `new`: how much is new in a task
    /// (Unread.new). `itself`: a form or a sign-in of the chat's own waits for you, and `asks` are their messages.
    static func items(of p: Project, tasks: [AgentTask], new: (String) -> Int, leadUnread: Int, itself: Bool, asks: Set<String> = [], lastAt: Double) -> [Item] {
        guard p.hiddenFromSidebar != true else { return [] }
        let plain = CrewChat.chatShape(p) == .plain
        var out: [Item] = []
        for t in tasks {
            let last = t.lastReply
            if TaskSections.needsNow(t) {
                out.append(Item(place: .task(t.id), kind: .asks, chat: p.id, at: last, since: t.seenAt ?? last, asks: [question(t)]))
            } else if !plain, new(t.id) > 0 {
                // A plain chat has no task to open: what its work said is a reply in the chat, counted below.
                out.append(Item(place: .task(t.id), kind: Unread.task(t) ? .ready : .said, chat: p.id, at: last, since: t.seenAt ?? last))
            }
        }
        if itself || leadUnread > 0 {
            out.append(Item(place: .chat(p.id), kind: itself ? .asks : .said, chat: p.id, at: lastAt, since: p.seenAt ?? lastAt, asks: itself ? asks : []))
        }
        return out
    }

    /// What a task asks, by its id. One that waits in words has none of its own: the words it said last stand for it.
    private static func question(_ t: AgentTask) -> String { t.question?.id ?? "\(t.id)@\(Int(t.lastReply))" }

    /// A group's thread, when it has something new or waits for you.
    static func item(of th: GroupThread, tasks: [AgentTask] = [], unread: Int, status: String, lastAt: Double) -> Item? {
        guard unread > 0 || status == "needs" else { return nil }
        var asks: Set<String> = []
        if status == "needs" {
            for t in tasks where t.status == "needs" { asks.insert(question(t)) }
            if let own = th.question { asks.insert("\(th.id):\(own.text)") }
        }
        return Item(place: .thread(th.id), kind: status == "needs" ? .asks : .said, chat: th.groupId, at: lastAt, since: th.seenAt ?? 0, asks: asks)
    }

    /// What the button beside the two lines says: the yellow mark while something waits for you, else how many things
    /// are new. The chat you are in isn't in it.
    static func news(_ items: [Item], than chat: String?) -> SideNews {
        items.reduce(into: SideNews()) { sum, item in
            guard item.chat != chat else { return }
            if item.kind == .asks { sum.needs = true }
            sum.new += 1
        }
    }

    // MARK: What a card shows

    /// At most this many messages of one thing: a card is for catching up, and its name opens the whole chat.
    static let shown = 8

    /// The messages of a card: what the crew said and made after `since`, and what you wrote since you `opened` it. A
    /// thing with nothing new of its own (a question you had already seen) keeps the last thing said, so it makes sense.
    static func messages(_ all: [Message], since: Double, opened: Double) -> [Message] {
        var start = all.count
        while start > 0, all[start - 1].at > since { start -= 1 }
        let fresh = all[start...].filter { says($0) || ($0.role == "user" && $0.at >= opened) }
        if fresh.contains(where: says) { return Array(fresh.suffix(shown)) }
        guard let last = all[..<start].last(where: says) else { return Array(fresh) }
        return [last] + fresh
    }

    /// Whether a message is something to read or answer: a reply, a page, a form, a request. Not the workings (runs,
    /// progress notes, task cards, grey lines), and not a reaction.
    static func says(_ m: Message) -> Bool {
        guard m.quiet != true, !m.isProgressNote else { return false }
        switch m.role {
        case "assistant": return !m.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (m.news == nil || CrewChat.plainSaid(m))
        case "artifact", "form", "access": return true
        default: return m.blocked != nil || m.handoff?.wait != nil
        }
    }

    /// What it is about, under its name: your own words it answers, for a chat.
    static func asked(_ all: [Message], before first: Message?) -> String? {
        let end = first.flatMap { f in all.lastIndex { $0.id == f.id } } ?? all.count
        return all[..<end].last { $0.role == "user" && !$0.text.isEmpty }.map { ReplyWords.line($0.text) }
    }
}

extension CatchUp {
    /// One time through: the things there were when it opened, in their order. What comes in meanwhile joins at the end,
    /// so the one you are reading never moves.
    struct Run: Equatable {
        private(set) var items: [Item]
        /// Which one is in front. Past the last: the end.
        var at = 0
        let opened: Double
        /// The questions you have had in front of you here, or knew of: those of the chat you were in, which was left out.
        private var seen: [Place: Set<String>]

        init(_ items: [Item], opened: Double, left: [Item] = []) {
            self.items = items
            self.opened = opened
            seen = Dictionary(left.map { ($0.place, $0.asks) }) { a, _ in a }
        }

        /// Nothing asked there but what you have seen.
        func knows(_ item: Item) -> Bool { item.asks.isSubset(of: seen[item.place] ?? []) }

        var current: Item? { items.indices.contains(at) ? items[at] : nil }
        var ended: Bool { at >= items.count }

        /// The Mac's state changed, or another card is in front: what is new and not in it yet goes to the end. Nothing
        /// leaves. A thing you have been through comes once more when it asks something else: the second permission
        /// right after the first.
        mutating func take(_ now: [Item]) {
            for item in now {
                let last = items.lastIndex { $0.place == item.place }
                if let last, last >= at {
                    // In front or still to come: its card has what it asks now.
                    if last == at { seen[item.place, default: []].formUnion(item.asks) }
                } else if !knows(item) || (last == nil && item.at >= opened) {
                    var item = item
                    item.again = items.filter { $0.place == item.place }.count
                    items.append(item)
                }
            }
        }
    }
}
