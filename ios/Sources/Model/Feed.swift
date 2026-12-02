import Foundation

// What bot chats and group threads share, as on the Mac (app/src/ui/threads.tsx there): a feed where everyone posts
// from the left with a face and a name, work (a task, or a group's thread) as a card with small count pills, and the
// thread or task you had open kept per chat.

/// Who said a message in a feed, for the face-and-name heads: you, the bot, or nobody (a line from the app).
enum FeedSender: Equatable {
    case you, bot
}

enum Feed {
    static func sender(_ m: Message) -> FeedSender? {
        if m.role == "user" { return .you }
        if m.role == "system" || m.blocked != nil { return nil }
        // Another bot's question to this one stands on its own, without this bot's face over it.
        if m.role == "talk" { return m.talk?.side == "asked" ? nil : .bot }
        return .bot
    }

    /// The messages that get a face and a name over them: the first of each sender's messages in a row, again after a
    /// stamp or ten minutes. Same rule as the Mac's needsHead.
    static func heads(_ messages: [Message], stamps: Set<Int> = []) -> Set<String> {
        var out = Set<String>()
        var prev: (who: FeedSender, at: Double)?
        for (i, m) in messages.enumerated() {
            if stamps.contains(i) { prev = nil }
            guard let who = sender(m) else { prev = nil; continue }
            if prev == nil || prev!.who != who || m.at - prev!.at > 600_000 {
                out.insert(m.id)
                prev = (who, m.at)
            }
        }
        return out
    }
}

/// What a task or a thread made, for its pills: pull requests, artifacts, images, progress, a live computer, and a
/// question waiting on you.
struct WorkCounts: Equatable {
    var prs: [PullRequest] = []
    var artifacts = 0
    var images = 0
    var done = 0
    var total = 0
    var computer: String?
    var asks: String?

    var isEmpty: Bool { prs.isEmpty && artifacts == 0 && images == 0 && total == 0 && computer == nil && asks == nil }

    /// Counts for one task, from what the index already counted in its chat (StateIndex.TaskMade).
    static func of(task: AgentTask, made: StateIndex.TaskMade, prs: [PullRequest]) -> WorkCounts {
        let list = task.checklist ?? []
        return WorkCounts(prs: prs, artifacts: made.artifacts, images: made.images, done: list.filter(\.done).count, total: list.count)
    }

    /// Counts for some tasks: their artifacts (one per title), images and checklists, with the pull requests given.
    static func of(tasks: [AgentTask], messages: [Message], prs: [PullRequest]) -> WorkCounts {
        let ids = Set(tasks.map(\.id))
        let mine = messages.filter { $0.taskId.map(ids.contains) ?? false }
        let titles = Set(mine.filter { $0.role == "artifact" }.map(\.text))
        let list = tasks.flatMap { $0.checklist ?? [] }
        return WorkCounts(
            prs: prs,
            artifacts: titles.count,
            images: mine.filter { $0.role == "image" }.count,
            done: list.filter(\.done).count,
            total: list.count
        )
    }
}

/// The thread open in each group and the task open in each bot, kept on the phone: coming back to a group or bot from
/// somewhere else opens it as you left it. Going Back from the thread or task closes it for good.
enum OpenMemory {
    static let key = "surfers.opened"

    private static func pairs(_ path: [Route]) -> [(at: Int, parent: String, child: Route)] {
        var out: [(Int, String, Route)] = []
        for i in path.indices.dropLast() {
            switch (path[i], path[i + 1]) {
            case (.group(let g), .thread): out.append((i, g, path[i + 1]))
            case (.project(let p), .task): out.append((i, p, path[i + 1]))
            default: break
            }
        }
        return out
    }

    /// What's open after the path changed: every group or bot with its thread or task open now; one you went Back
    /// from (the path now ends at it) is closed.
    static func update(_ map: [String: Route], old: [Route], new: [Route]) -> [String: Route] {
        var map = map
        for p in pairs(old) where Array(new) == Array(old.prefix(p.at + 1)) { map[p.parent] = nil }
        for p in pairs(new) { map[p.parent] = p.child }
        return map
    }

    /// When a group or bot was just opened on its own and had a thread or task open: the path with it open again.
    static func reopen(_ map: [String: Route], old: [Route], new: [Route]) -> [Route]? {
        guard new.count == old.count + 1, Array(new.dropLast()) == old, let last = new.last else { return nil }
        switch last {
        case .group(let id), .project(let id):
            guard let child = map[id] else { return nil }
            return new + [child]
        default:
            return nil
        }
    }

    static func load(_ defaults: UserDefaults = .standard) -> [String: Route] {
        let raw = defaults.dictionary(forKey: key) as? [String: String] ?? [:]
        return raw.compactMapValues { v in
            if v.hasPrefix("thread:") { return .thread(String(v.dropFirst(7))) }
            if v.hasPrefix("task:") { return .task(String(v.dropFirst(5))) }
            return nil
        }
    }

    static func save(_ map: [String: Route], _ defaults: UserDefaults = .standard) {
        let raw = map.compactMapValues { r -> String? in
            switch r {
            case .thread(let id): return "thread:" + id
            case .task(let id): return "task:" + id
            default: return nil
            }
        }
        defaults.set(raw, forKey: key)
    }
}
