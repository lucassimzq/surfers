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

    /// Home's list as it is drawn: with anything pinned, a "Pinned" heading over the pins and "Latest" over the rest
    /// (the Mac's Pinned block in its sidebar). With nothing pinned there are no headings at all.
    /// `rows` is already in latestFirst order, so the pins lead it.
    static func items(_ rows: [SideRow]) -> [HomeItem] {
        let pins = rows.prefix { $0.pinnedAt != nil }
        guard !pins.isEmpty else { return rows.map(HomeItem.row) }
        let rest = rows.dropFirst(pins.count)
        return [.heading(.pinned)] + pins.map(HomeItem.row) + (rest.isEmpty ? [] : [.heading(.latest)]) + rest.map(HomeItem.row)
    }
}

/// One line of Home's list: a heading or a chat.
enum HomeItem: Identifiable, Hashable {
    enum Heading: String { case pinned = "Pinned", latest = "Latest" }
    case heading(Heading)
    case row(SideRow)

    var id: String {
        switch self {
        case .heading(let h): return "heading:" + h.rawValue
        case .row(let r): return r.id
        }
    }
}

/// What a sideways swipe on a Home row offers, as Messages and Mail do. From the left edge: Pin or Unpin. From the
/// right: Mark as read when there is something new, and Mute for a crew member (groups have no mute).
/// The first of `trailing` is the one a full swipe does.
enum HomeSwipe: Equatable {
    case pin, unpin, read, mute, unmute

    static func leading(_ row: SideRow) -> HomeSwipe { row.pinnedAt != nil ? .unpin : .pin }

    static func trailing(_ row: SideRow, unread: Int) -> [HomeSwipe] {
        var out: [HomeSwipe] = unread > 0 ? [.read] : []
        if case .bot(let p) = row { out.append(p.muted == true ? .unmute : .mute) }
        return out
    }

    /// One short word under the icon.
    var word: String {
        switch self {
        case .pin: return "Pin"
        case .unpin: return "Unpin"
        case .read: return "Read"
        case .mute: return "Mute"
        case .unmute: return "Unmute"
        }
    }

    /// What VoiceOver says for it: the menu's own words, where one short word could be misheard.
    var spoken: String {
        switch self {
        case .pin: return "Pin to top"
        case .unpin: return "Unpin"
        case .read: return "Mark as read"
        case .mute: return "Mute notifications"
        case .unmute: return "Turn notifications on"
        }
    }

    var symbol: String {
        switch self {
        case .pin: return "pin.fill"
        case .unpin: return "pin.slash.fill"
        case .read: return "envelope.open.fill"
        case .mute: return "bell.slash.fill"
        case .unmute: return "bell.fill"
        }
    }
}

/// A Home row's sizes (owner's pick 2026-12-15, calmer lists after Grok Bot's): a 48pt face 20pt from the edge with
/// 14pt to the words, in a row 76pt tall with 4pt between rows. Shared by crew and group rows.
enum HomeRowLook {
    static let face: CGFloat = 48
    static let gap: CGFloat = 14
    static let side: CGFloat = 20
    static let vertical: CGFloat = 14
    static let between: CGFloat = 4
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
