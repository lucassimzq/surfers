import Foundation

/// What Search finds, the same way as ⌘K on the Mac: projects and bots by name or job, groups by name, tasks by
/// title, and lead, task, group feed and thread messages by what was said (newest first, at most 40). Every word
/// typed has to be there.
enum Search {
    struct Hit: Identifiable, Hashable, Sendable {
        let message: Message
        /// The bot it is with; nil for a group's message.
        let project: Project?
        let task: AgentTask?
        /// A group's message: the group, and the thread it is in.
        var group: ChatGroup? = nil
        var thread: GroupThread? = nil
        /// The post that starts its thread: it opens in the group's feed, not inside the thread.
        var isPost = false
        /// The words around the match (snippet), cut where the search ran, off the main thread.
        var snippet = ""
        var id: String { message.id }
    }

    struct Results: Sendable {
        var projects: [Project] = []
        var groups: [ChatGroup] = []
        var tasks: [AgentTask] = []
        var messages: [Hit] = []
        var isEmpty: Bool { projects.isEmpty && groups.isEmpty && tasks.isEmpty && messages.isEmpty }
    }

    static let maxMessages = 40

    static func words(_ query: String) -> [String] {
        query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
    }

    static func find(_ query: String, in snap: Snapshot) -> Results {
        let ws = words(query)
        var out = Results()
        guard !ws.isEmpty else { return out }
        func has(_ text: String) -> Bool {
            let low = text.lowercased()
            return ws.allSatisfy { low.contains($0) }
        }
        let byId = Dictionary(snap.projects.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        out.projects = snap.projects.filter { has($0.name + " " + ($0.job ?? "")) }.sorted { $0.lastActivity > $1.lastActivity }
        out.groups = snap.groups.filter { has($0.name + " " + ($0.about ?? "")) }.sorted { $0.lastActivity > $1.lastActivity }
        out.tasks = snap.ownTasks.filter { byId[$0.projectId] != nil && has($0.title) }
        let groups = Dictionary(snap.groups.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let threads = Dictionary(snap.threads.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        // Each thread's first message of yours: the post in the group's feed.
        var posts: [String: String] = [:]
        if !threads.isEmpty {
            for m in snap.messages where m.role == "user" {
                if let th = m.threadId, m.groupId != nil || groups[m.projectId] != nil, posts[th] == nil { posts[th] = m.id }
            }
        }
        for (n, m) in snap.messages.reversed().enumerated() where out.messages.count < maxMessages {
            // A newer search took over: what this one finds is thrown away.
            if n % 512 == 0, Task.isCancelled { return out }
            guard m.role == "user" || m.role == "assistant" || m.app?.words != nil, !m.isProgressNote, !m.text.isEmpty, has(m.text) else { continue }
            if let g = groups[m.groupId ?? m.projectId] {
                // In a group: its feed or one of its threads.
                guard let tid = m.threadId, let th = threads[tid], th.groupId == g.id else { continue }
                out.messages.append(Hit(message: m, project: m.botId.flatMap { byId[$0] }, task: nil, group: g, thread: th, isPost: posts[tid] == m.id, snippet: snippet(m.text, ws)))
                continue
            }
            guard let p = byId[m.projectId] else { continue }
            var task: AgentTask?
            if let tid = m.taskId, !tid.isEmpty {
                // A bot's part of a group thread is hidden: its words are in the thread.
                guard let t = snap.tasks.first(where: { $0.id == tid }), t.threadId == nil else { continue }
                task = t
            }
            out.messages.append(Hit(message: m, project: p, task: task, snippet: snippet(m.text, ws)))
        }
        return out
    }

    /// A message as one line of plain words: no markdown marks, no line breaks.
    static func plain(_ text: String) -> String {
        var s = text.replacingOccurrences(of: "```[\\s\\S]*?```", with: " code ", options: .regularExpression)
        s = s.replacingOccurrences(of: "!?\\[([^\\]]*)\\]\\([^)]*\\)", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "[*_`#>~|]+", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespaces)
    }

    /// The words around the first match, starting at a word, with "…" when the start was cut. A long message is cut to
    /// a window around the match before its marks are taken out: cleaning all of a long reply took most of the time.
    static func snippet(_ text: String, _ ws: [String]) -> String {
        let window = bounds(text, ws)
        let flat = plain(window.map { String(text[$0]) } ?? text)
        let first = ws.compactMap { flat.range(of: $0, options: .caseInsensitive)?.lowerBound }.min() ?? flat.startIndex
        var start = flat.index(first, offsetBy: -36, limitedBy: flat.startIndex) ?? flat.startIndex
        if start > flat.startIndex, let space = flat[start...].firstIndex(of: " "), space < first {
            start = flat.index(after: space)
        }
        let end = flat.index(start, offsetBy: 160, limitedBy: flat.endIndex) ?? flat.endIndex
        let cut = start > flat.startIndex || (window.map { $0.lowerBound > text.startIndex } ?? false)
        return (cut ? "…" : "") + String(flat[start..<end])
    }

    /// Characters kept before and after the first match of a long message, before its marks are taken out.
    static let before = 300, after = 600

    /// The window of a long message around its first match, from the start of a word. Nil when it is short enough to
    /// clean whole.
    static func bounds(_ text: String, _ ws: [String]) -> Range<String.Index>? {
        guard text.utf8.count > before + after + 200 else { return nil }
        let first = ws.compactMap { text.range(of: $0, options: .caseInsensitive)?.lowerBound }.min() ?? text.startIndex
        var lo = text.index(first, offsetBy: -before, limitedBy: text.startIndex) ?? text.startIndex
        if lo > text.startIndex, let space = text[lo...].firstIndex(where: \.isWhitespace), space < first { lo = text.index(after: space) }
        let hi = text.index(first, offsetBy: after, limitedBy: text.endIndex) ?? text.endIndex
        return lo..<hi
    }
}
