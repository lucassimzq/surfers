import Foundation

/// The sidebar's one list (owner's pick 2026-12-27: the app has no Home, it opens in the last chat with this behind
/// it): Pinned, Crews (groups too), Projects and Apps. A project shows its tasks under it: the open chat's all but the
/// resting ones, any other's only what needs you.
enum SideList {
    enum Section: String, CaseIterable, Hashable {
        case pinned, crews, projects, apps

        var word: String {
            switch self {
            case .pinned: return "Pinned"
            case .crews: return "Crews"
            case .projects: return "Projects"
            case .apps: return "Apps"
            }
        }

        /// Pinned is what you want at hand, so it never folds.
        var folds: Bool { self != .pinned }
    }

    enum Item: Identifiable, Hashable {
        /// `needs`: folded, with something inside that waits for you.
        case head(Section, folded: Bool, needs: Bool)
        case chat(SideRow)
        case task(id: String, title: String, mark: TaskMark)
        /// "All N tasks", under the open project's.
        case more(project: String, count: Int)
        case app(Apps.BotApp)
        /// Classic's row: a big face, the name, and the chat's last words under it.
        case big(SideRow)
        /// Classic has no headings, only air: the number says which one it is, from the top.
        case gap(Int)
        /// Classic's quiet line for the chats it leaves out: "10 more", or "Fewer" once they are out.
        case rest(count: Int, out: Bool)
        /// The same for the Apps: "4 Apps", or "Hide Apps".
        case apps(count: Int, out: Bool)

        var id: String {
            switch self {
            case .head(let s, _, _): return "head:" + s.rawValue
            case .chat(let r): return r.id
            case .task(let id, _, _): return "task:" + id
            case .more(let p, _): return "more:" + p
            case .app(let a): return "app:" + Apps.owner(a.message) + ":" + a.title
            // The same chat in either size, so it glides from one to the other.
            case .big(let r): return r.id
            case .gap(let n): return "gap:\(n)"
            case .rest: return "rest"
            case .apps: return "apps"
            }
        }

        /// The chat it is a row of, in either size.
        var row: SideRow? {
            switch self {
            case .chat(let r), .big(let r): return r
            default: return nil
            }
        }
    }

    /// The list as it is drawn. `rows` come in SideOrder.latestFirst order (pins lead), `open` is the chat on screen.
    static func items(rows: [SideRow], apps: [Apps.BotApp], tasks: (String) -> [AgentTask], needs: (SideRow) -> Bool, open: String?, folded: Set<Section>, now: Double = TaskSections.ms()) -> [Item] {
        var out: [Item] = []
        func add(_ row: SideRow) {
            out.append(.chat(row))
            guard case .bot(let p) = row, Spaces.of(p) == .projects else { return }
            let own = tasks(p.id)
            let split = TaskSections.split(own, now: now)
            let shown: [TaskSection] = p.id == open ? [.needs, .ready, .working] : [.needs]
            for section in shown {
                for t in split[section] ?? [] { out.append(.task(id: t.id, title: t.title, mark: TaskSections.mark(t, now: now))) }
            }
            if p.id == open, !own.isEmpty { out.append(.more(project: p.id, count: own.count)) }
        }
        func section(_ s: Section, _ list: [SideRow]) {
            guard !list.isEmpty else { return }
            let shut = s.folds && folded.contains(s)
            out.append(.head(s, folded: shut, needs: shut && list.contains(where: needs)))
            if !shut { list.forEach(add) }
        }
        let pins = rows.filter { $0.pinnedAt != nil }
        let rest = rows.filter { $0.pinnedAt == nil }
        section(.pinned, pins)
        section(.crews, Spaces.rows(rest, in: .crews))
        section(.projects, Spaces.rows(rest, in: .projects))
        if !apps.isEmpty {
            let shut = folded.contains(.apps)
            out.append(.head(.apps, folded: shut, needs: false))
            if !shut { out += apps.map(Item.app) }
        }
        return out
    }

    /// Classic always shows this many of the latest chats, so a morning doesn't start with an empty list…
    static let least = 3
    /// …and never more than this many just because they moved today, so a busy day stays a short list.
    static let most = 6

    /// Classic's list (owner's pick 2027-01-01; the Mac's Classic has everyone in the list instead, see DESIGN.md): your
    /// pins, then the latest chats, as big rows; everything else behind one line, and the Apps behind another. A chat
    /// with something for you always shows, and so does the open one, unless the rest is out: then it stays where you
    /// tapped it.
    static func classic(rows: [SideRow], apps: [Apps.BotApp], waits: (SideRow) -> Bool, open: String?, restOut: Bool, appsOut: Bool, now: Double = TaskSections.ms()) -> [Item] {
        let today = Calendar.current.startOfDay(for: Date(timeIntervalSince1970: now / 1000)).timeIntervalSince1970 * 1000
        var pins: [SideRow] = []
        var latest: [SideRow] = []
        var rest: [SideRow] = []
        var at = 0
        for row in rows {
            guard row.pinnedAt == nil else {
                pins.append(row)
                continue
            }
            let recent = at < least || (at < most && row.lastActivity >= today)
            at += 1
            if recent || waits(row) || (row.id == open && !restOut) { latest.append(row) } else { rest.append(row) }
        }
        var out: [Item] = pins.map(Item.big)
        var gaps = 0
        func gap() {
            guard !out.isEmpty else { return }
            out.append(.gap(gaps))
            gaps += 1
        }
        if !latest.isEmpty {
            gap()
            out += latest.map(Item.big)
        }
        guard !rest.isEmpty || !apps.isEmpty else { return out }
        gap()
        if !rest.isEmpty {
            out.append(.rest(count: rest.count, out: restOut))
            if restOut { out += rest.map(Item.chat) }
        }
        if !apps.isEmpty {
            out.append(.apps(count: apps.count, out: appsOut))
            if appsOut { out += apps.map(Item.app) }
        }
        return out
    }

    /// What a new chat's last line says before anybody spoke (the server's own words), which is nothing to show.
    private static let unsaid: Set<String> = ["Nothing running", "No threads yet"]

    /// What stands under a name in Classic: why it can't go on, else what it asks you, else its last words, else what it
    /// is for. Never what it is doing right now: that changes every few seconds, and a list that keeps moving is hard
    /// to leave alone.
    static func words(blocked: String?, asks: String?, last: String, about: String?) -> String {
        if let blocked { return blocked }
        if let asks, !asks.isEmpty { return asks }
        let said = unsaid.contains(last) ? "" : ReplyWords.line(last)
        return said.isEmpty ? about ?? "" : said
    }

    /// The folded sections as they are kept on the phone: names joined by commas.
    static func folded(_ raw: String) -> Set<Section> { Set(raw.split(separator: ",").compactMap { Section(rawValue: String($0)) }) }
    static func raw(_ folded: Set<Section>) -> String { folded.map(\.rawValue).sorted().joined(separator: ",") }
}

/// What waits in the chats you are not in, beside the two lines on the sidebar's button. One mark, never two: the yellow one
/// says a chat needs you, else a count of what is new.
struct SideNews: Equatable {
    var needs = false
    var new = 0

    var shows: Bool { needs || new > 0 }

    var spoken: String {
        [needs ? "a chat needs you" : nil, new > 0 ? "\(new) new" : nil].compactMap { $0 }.joined(separator: ", ")
    }
}

/// The chats you were in last, newest first: what holding the sidebar's button or a task's Back offers, and where the
/// app opens. Kept on this phone.
enum RecentChats {
    static let key = "surfers.recentChats"
    static let kept = 12
    static let shown = 5

    static func add(_ id: String, to list: [String]) -> [String] {
        guard list.first != id else { return list }
        return Array(([id] + list.filter { $0 != id }).prefix(kept))
    }

    /// The menu's rows: where you were, then whoever worked last to fill it up; never the chat you are in.
    static func menu(_ recent: [String], rows: [SideRow], open: String?) -> [SideRow] {
        let byId = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let were = recent.compactMap { byId[$0] }
        let others = rows.filter { r in !recent.contains(r.id) }.sorted { $0.lastActivity > $1.lastActivity }
        return Array((were + others).filter { $0.id != open }.prefix(shown))
    }

    /// The chat the app opens in: the last one you were in that is still there, else whoever worked last.
    static func first(_ recent: [String], rows: [SideRow]) -> SideRow? {
        let byId = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return recent.lazy.compactMap { byId[$0] }.first ?? rows.max { $0.lastActivity < $1.lastActivity }
    }

    static func load(_ defaults: UserDefaults = .standard) -> [String] { defaults.stringArray(forKey: key) ?? [] }
    static func save(_ list: [String], _ defaults: UserDefaults = .standard) { defaults.set(list, forKey: key) }
}

/// How the sidebar looks, picked in Settings and kept on this phone. Classic: your pins and the latest chats as big rows
/// with their last words. Compact: every chat on one line, in sections.
enum SideStyle: String, CaseIterable, Identifiable {
    case classic, compact

    static let key = "surfers.sideStyle"
    var id: String { rawValue }
    var word: String { self == .classic ? "Classic" : "Compact" }
}

/// The sidebar's sizes. A row is one line: a 32pt face 20pt from the edge, 12pt, the name. Its foot's round buttons
/// have their middles under the faces' middles.
enum SideLook {
    static let row: CGFloat = 48
    static let taskRow: CGFloat = 44
    static let head: CGFloat = 40
    static let face: CGFloat = 32
    static let mark: CGFloat = 18
    static let gap: CGFloat = 12
    static let side: CGFloat = 20
    /// How far the open chat's highlight sits from the edges.
    static let inset: CGFloat = 8
    static let radius: CGFloat = 16
    static let circle: CGFloat = 44
    /// From the edge to the foot's round buttons: their middles then sit under the faces' middles.
    static func foot(_ style: SideStyle) -> CGFloat { side + column(style) / 2 - circle / 2 }
    /// How wide the faces' column is. In Classic the small faces of the rest have their middles under the big ones.
    static func column(_ style: SideStyle) -> CGFloat { style == .classic ? bigFace : face }
    /// From the edge to where the names start.
    static func names(_ style: SideStyle) -> CGFloat { side + column(style) + (style == .classic ? bigGap : gap) }

    // Classic's big rows.
    static let bigRow: CGFloat = 72
    static let bigFace: CGFloat = 48
    static let bigGap: CGFloat = 14
    static let bigRadius: CGFloat = 20
    /// Between two big rows, and what a section adds to it.
    static let apart: CGFloat = 8
    static let section: CGFloat = 20

    /// How much of the chat stays in view beside the open sidebar.
    static let peek: CGFloat = 92

    static func width(_ screen: CGFloat) -> CGFloat { max(200, min(320, screen - peek)) }
}

/// The rules of the swipe that opens and closes the sidebar, apart from the views so they can be tested.
enum SideSwipe {
    /// A swipe that starts this close to the left edge always opens the sidebar, even over something that scrolls sideways.
    static let edge: CGFloat = 28
    /// Faster than this many sidebar widths a second, the finger's direction decides; slower, the half it was let go in.
    static let flick: CGFloat = 0.9

    /// Whether a drag is sideways enough to be this one, and the right way.
    static func begins(dx: CGFloat, dy: CGFloat, open: Bool) -> Bool {
        abs(dx) > 1.2 * abs(dy) && (open || dx > 0)
    }

    /// Where the chat sits under the finger: it follows it, and gives way less and less past the open place.
    static func place(_ x: CGFloat, width: CGFloat) -> CGFloat {
        if x <= 0 { return 0 }
        guard x > width else { return x }
        let over = x - width
        return width + 60 * over / (over + 160)
    }

    static func opens(x: CGFloat, speed: CGFloat, width: CGFloat) -> Bool {
        if abs(speed) > flick * width { return speed > 0 }
        return x > width / 2
    }
}
