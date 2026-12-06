import Foundation
import Observation

/// Your own order of projects and bots, the same as the Mac's sidebar: nothing reorders itself, new ones go on top.
/// The Mac keeps it (`PUT /api/projects/order`, docs/phone-api.md) and sends projects in that order. A Mac too old for
/// that call answers 404; then the order is kept on this phone instead, quietly.
enum SidebarOrder {
    /// The listed ids first, in that order, then the rest as they were. Unknown and repeated ids are ignored.
    static func byIds<T: Identifiable>(_ items: [T], _ ids: [String]) -> [T] where T.ID == String {
        var left = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [T] = []
        for id in ids { if let x = left.removeValue(forKey: id) { out.append(x) } }
        return out + items.filter { left[$0.id] != nil }
    }

    /// The order kept on this phone (older Macs): ones it hasn't seen yet are new, so they go on top.
    static func newOnTop<T: Identifiable>(_ items: [T], _ ids: [String]) -> [T] where T.ID == String {
        let known = Set(ids)
        return items.filter { !known.contains($0.id) } + byIds(items.filter { known.contains($0.id) }, ids)
    }

    /// The whole list with one section (bots or projects) in its new order, each in the slots that section had.
    static func replacing(_ all: [String], section: [String]) -> [String] {
        let inSection = Set(section)
        var next = section.makeIterator()
        return all.map { inSection.contains($0) ? (next.next() ?? $0) : $0 }
    }

    /// Where a dragged row lands: `tops` and `heights` of every row as laid out before the drag, `from` its index,
    /// `dy` how far it moved. A row gives way once the dragged row's edge passes its midpoint.
    static func dropIndex(tops: [CGFloat], heights: [CGFloat], from: Int, dy: CGFloat) -> Int {
        let top = tops[from] + dy
        let bottom = top + heights[from]
        var to = from
        if dy < 0 {
            for i in stride(from: from - 1, through: 0, by: -1) {
                if top < tops[i] + heights[i] / 2 { to = i } else { break }
            }
        } else if dy > 0 {
            for i in (from + 1)..<max(from + 1, tops.count) {
                if bottom > tops[i] + heights[i] / 2 { to = i } else { break }
            }
        }
        return to
    }

    /// How far row `i` slides while row `from` is held over slot `to`: down when dragging up, up when dragging down.
    static func shift(_ i: Int, from: Int, to: Int, step: CGFloat) -> CGFloat {
        if i == from { return 0 }
        if to < from, i >= to, i < from { return step }
        if to > from, i <= to, i > from { return -step }
        return 0
    }

    /// Where the dragged row ends up, from where it started.
    static func settle(tops: [CGFloat], heights: [CGFloat], from: Int, to: Int) -> CGFloat {
        if to < from { return tops[to] - tops[from] }
        if to > from { return tops[to] + heights[to] - (tops[from] + heights[from]) }
        return 0
    }

    static func move(_ ids: [String], from: Int, to: Int) -> [String] {
        guard ids.indices.contains(from) else { return ids }
        var out = ids
        let x = out.remove(at: from)
        out.insert(x, at: min(max(0, to), out.count))
        return out
    }
}

/// Home's one list of bots and groups, mixed, in your order. Same rule as the Mac's sideIds.
enum SideOrder {
    /// The ids to show: the ones in `order` that still exist, each once, in that order, with every group (in the
    /// Mac's order) and then every bot (in the Mac's order) not in it on top, so new ones show first. With no order
    /// (older Macs), that is all groups and then all bots.
    static func ids(projects: [Project], groups: [ChatGroup], order: [String]?) -> [String] {
        let all = groups.map(\.id) + projects.map(\.id)
        let exists = Set(all)
        var known: [String] = []
        var seen = Set<String>()
        for id in order ?? [] where exists.contains(id) && seen.insert(id).inserted { known.append(id) }
        return all.filter { !seen.contains($0) } + known
    }

    /// The listed ids first, in that order, then the rest as they were. Unknown and repeated ids are ignored.
    static func byIds(_ ids: [String], _ order: [String]) -> [String] {
        SidebarOrder.byIds(ids.map(Key.init), order).map(\.id)
    }

    /// The order kept on this phone (older Macs): ids it hasn't seen yet are new, so they go on top.
    static func newOnTop(_ ids: [String], _ kept: [String]) -> [String] {
        SidebarOrder.newOnTop(ids.map(Key.init), kept).map(\.id)
    }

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

    private struct Key: Identifiable { let id: String }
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

    /// The rows for `ids`, skipping ids that are neither.
    static func rows(_ ids: [String], projects: [Project], groups: [ChatGroup]) -> [SideRow] {
        let bots = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let gs = Dictionary(groups.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return ids.compactMap { id in bots[id].map(SideRow.bot) ?? gs[id].map(SideRow.group) }
    }
}

/// What a Home row offers when you hold it and let go without dragging (dragging reorders).
enum RowActions {
    enum Action: String, Hashable {
        case read = "Mark as read"
        case board = "Board"
    }

    /// How far the finger may drift during a hold and still count as not dragging.
    static let slack: CGFloat = 6

    /// Only what would do something: nothing to mark when nothing is new, no board for a group or a crew member without tasks.
    static func of(_ row: SideRow, unread: Int, hasTasks: Bool) -> [Action] {
        var out: [Action] = []
        if unread > 0 { out.append(.read) }
        if case .bot = row, hasTasks { out.append(.board) }
        return out
    }

    /// The row was let go where it was picked up, without having been moved.
    static func wasHoldOnly(from: Int, to: Int, reach: CGFloat) -> Bool {
        from == to && reach <= slack
    }
}

/// Saves your order to the Mac, or keeps it on this phone when the Mac is too old to have the call.
@MainActor
@Observable
final class OrderKeeper {
    enum Outcome: Equatable { case saved, keptHere, failed(String) }

    /// The order kept on this phone, for a Mac that answered 404. Nil once the Mac keeps it.
    private(set) var local: [String]?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let key: String

    init(defaults: UserDefaults = .standard, key: String = "projectOrder") {
        self.defaults = defaults
        self.key = key
        local = defaults.stringArray(forKey: key)
    }

    /// Projects as Home shows them: the Mac's order, or the one kept here.
    func apply(_ projects: [Project]) -> [Project] {
        guard let local else { return projects }
        return SidebarOrder.newOnTop(projects, local)
    }

    /// Home's mixed list of bot and group ids: the Mac's order, or the one kept here.
    func apply(ids: [String]) -> [String] {
        guard let local else { return ids }
        return SideOrder.newOnTop(ids, local)
    }

    /// `send` makes the call (method, path, body): `MacAPI.send` in the app, a stand-in in tests.
    func save(_ ids: [String], send: (String, String, [String: Any]) async throws -> Void) async -> Outcome {
        do {
            try await send("PUT", "/api/projects/order", ["ids": ids])
            keep(nil)
            return .saved
        } catch let e as APIError where e.status == 404 {
            keep(ids)
            return .keptHere
        } catch {
            return .failed(MacAPI.why(error))
        }
    }

    private func keep(_ ids: [String]?) {
        local = ids
        if let ids { defaults.set(ids, forKey: key) } else { defaults.removeObject(forKey: key) }
    }
}
