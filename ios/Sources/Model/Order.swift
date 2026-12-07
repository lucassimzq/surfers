import Foundation

/// Home's one list of bots and groups, mixed.
enum SideOrder {
    /// Bots and groups in one list, latest worked first (matching Mac's latestFirst in shared/order.ts):
    /// pinned rows come first in the order they were pinned, then the rest by lastActivity descending.
    /// Hidden bots (`hiddenFromSidebar == true`) are excluded. Ties keep their order (groups before bots).
    static func latestFirst(projects: [Project], groups: [ChatGroup]) -> [SideRow] {
        let visibleBots = projects.filter { $0.hiddenFromSidebar != true }.map(SideRow.bot)
        let indexed = (groups.map(SideRow.group) + visibleBots).enumerated().map { ($0.offset, $0.element) }
        return indexed.sorted { a, b in
            let pa = a.1.pinnedAt ?? 0
            let pb = b.1.pinnedAt ?? 0
            if pa > 0 || pb > 0 {
                if pa > 0 && pb > 0 { return pa != pb ? pa < pb : a.0 < b.0 }
                return pa > 0
            }
            if a.1.lastActivity != b.1.lastActivity { return a.1.lastActivity > b.1.lastActivity }
            return a.0 < b.0
        }.map(\.1)
    }
}

/// One row of Home's Chats list: a bot or a group.
enum SideRow: Identifiable, Hashable {
    case bot(Project)
    case group(ChatGroup)

    var id: String {
        switch self {
        case .bot(let p): return p.id
        case .group(let g): return g.id
        }
    }

    var name: String {
        switch self {
        case .bot(let p): return p.name
        case .group(let g): return g.name
        }
    }

    var lastActivity: Double {
        switch self {
        case .bot(let p): return p.lastActivity
        case .group(let g): return g.lastActivity
        }
    }

    var pinnedAt: Double? {
        switch self {
        case .bot(let p): return p.pinnedAt
        case .group(let g): return g.pinnedAt
        }
    }
}
