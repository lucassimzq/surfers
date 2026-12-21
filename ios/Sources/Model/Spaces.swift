import Foundation

/// One app, two features (owner's pick 2026-12-20, "Crews and Projects"; the Mac's rules are app/src/shared/spaces.ts,
/// keep the two in step). Crews is who you talk to: crew with no repo, and groups. Projects is where code gets built:
/// every crew that has a git repo, with its jobs under it. On iPhone the tab bar at the bottom of Home switches
/// between the two (owner's pick 2026-12-22, icons only).
enum Space: String, CaseIterable, Hashable {
    case crews, projects

    var label: String { self == .crews ? "Crews" : "Projects" }
    /// The tab's icon; the Mac's rail uses the same two shapes (a chat bubble and a branch).
    var symbol: String { self == .crews ? "bubble.left" : "arrow.triangle.branch" }
}

enum Spaces {
    /// How many resolved jobs a project's list shows once you open them; the rest stay behind "Show all".
    static let resolvedShown = 20

    /// Where a crew lives: a repo makes it a project, anything else is a crew you chat with.
    static func of(_ p: Project?) -> Space { CrewChat.chatShape(p) == .work ? .projects : .crews }

    /// Home's rows for one space, in the order they came (latest first, pins leading): groups are always Crews.
    static func rows(_ rows: [SideRow], in space: Space) -> [SideRow] {
        rows.filter { row in
            switch row {
            case .group: return space == .crews
            case .bot(let p): return of(p) == space
            }
        }
    }

    /// Tasks latest active first, as the Mac's latestTasks: working ones on top, newest started first (sorting them
    /// by updatedAt would swap them on every step); the rest by when they last changed.
    static func latest(_ tasks: [AgentTask]) -> [AgentTask] {
        func live(_ t: AgentTask) -> Int { t.status == "working" ? 1 : 0 }
        return tasks.enumerated().sorted { a, b in
            let (x, y) = (a.element, b.element)
            if live(x) != live(y) { return live(x) > live(y) }
            if live(x) == 1 {
                if x.createdAt != y.createdAt { return x.createdAt > y.createdAt }
            } else if x.updatedAt != y.updatedAt {
                return x.updatedAt > y.updatedAt
            }
            if x.createdAt != y.createdAt { return x.createdAt > y.createdAt }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// A project's open jobs in the order its list shows them: what needs you first, then what is working, then what
    /// is ready. Inside each, latest active first. Resolved jobs are left out: they fold into one line.
    static func projectJobs(_ tasks: [AgentTask]) -> [AgentTask] {
        func rank(_ t: AgentTask) -> Int {
            switch t.status {
            case "needs": return 0
            case "working": return 1
            case "ready": return 2
            default: return 3
            }
        }
        return latest(tasks.filter { $0.status != "done" }).enumerated().sorted { a, b in
            rank(a.element) != rank(b.element) ? rank(a.element) < rank(b.element) : a.offset < b.offset
        }.map(\.element)
    }

    /// A project's resolved jobs, the one resolved last on top.
    static func resolvedJobs(_ tasks: [AgentTask]) -> [AgentTask] {
        tasks.enumerated().filter { $0.element.status == "done" }.sorted { a, b in
            let (x, y) = (a.element, b.element)
            if x.updatedAt != y.updatedAt { return x.updatedAt > y.updatedAt }
            if x.createdAt != y.createdAt { return x.createdAt > y.createdAt }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// One line of the Projects list.
    enum Item: Identifiable, Hashable {
        /// A project's heading. `open` counts its open jobs (shown when folded) and `needs` says one of them waits on you.
        case head(Project, folded: Bool, open: Int, needs: Bool)
        case job(AgentTask)
        /// The line that folds a project's resolved jobs away, with how many there are.
        case resolved(project: String, count: Int, open: Bool)
        /// "Show all N", under the first `resolvedShown` resolved jobs.
        case more(project: String, count: Int)

        var id: String {
            switch self {
            case .head(let p, _, _, _): return "head:" + p.id
            case .job(let t): return t.id
            case .resolved(let p, _, _): return "resolved:" + p
            case .more(let p, _): return "more:" + p
            }
        }
    }

    /// The Projects list as it is drawn: each project's heading, then (unless it is folded) its open jobs, the
    /// "Resolved" line when it has any, the resolved jobs once that line is opened, and "Show all" past the first 20.
    static func items(_ projects: [Project], tasks: (String) -> [AgentTask], folded: Set<String>, resolvedOpen: Set<String>, showAll: Set<String>) -> [Item] {
        var out: [Item] = []
        for p in projects {
            let own = tasks(p.id)
            let open = projectJobs(own)
            let isFolded = folded.contains(p.id)
            out.append(.head(p, folded: isFolded, open: open.count, needs: open.contains { $0.status == "needs" }))
            if isFolded { continue }
            out += open.map(Item.job)
            let done = resolvedJobs(own)
            guard !done.isEmpty else { continue }
            let shown = resolvedOpen.contains(p.id)
            out.append(.resolved(project: p.id, count: done.count, open: shown))
            guard shown else { continue }
            let all = showAll.contains(p.id) || done.count <= resolvedShown
            out += (all ? done : Array(done.prefix(resolvedShown))).map(Item.job)
            if !all { out.append(.more(project: p.id, count: done.count)) }
        }
        return out
    }

    /// The folded projects as they are kept on the phone: ids joined by commas.
    static func folded(_ raw: String) -> Set<String> { Set(raw.split(separator: ",").map(String.init)) }
    static func raw(_ folded: Set<String>) -> String { folded.sorted().joined(separator: ",") }
}

/// The sizes of the Projects list (in step with the Mac's project and job rows): a heading with a fold arrow, a 32pt
/// face and the name; under it one line per job, its status mark centred under the face and its title under the name.
enum ProjectsLook {
    /// From the screen's edge to the fold arrow's box.
    static let side: CGFloat = 12
    static let fold: CGFloat = 28
    static let face: CGFloat = 32
    /// Between the face and the name.
    static let gap: CGFloat = 12
    static let head: CGFloat = 52
    static let job: CGFloat = 44
    /// Room over every project but the first.
    static let between: CGFloat = 10
    /// Where a job's status column starts: under the project's face.
    static var faceX: CGFloat { side + fold }
}
