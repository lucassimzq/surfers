import Foundation

/// One app, two features (owner's pick 2026-12-20, "Crews and Projects"; the Mac's rules are app/src/shared/spaces.ts,
/// keep the two in step). Crews is who you talk to: crew with no repo, and groups. Projects is where code gets built:
/// every crew that has a git repo, with its tasks under it in sections (TaskSections). On iPhone the tab bar at the bottom of Home switches
/// between the two (owner's pick 2026-12-22, icons only).
enum Space: String, CaseIterable, Hashable {
    case crews, projects

    var label: String { self == .crews ? "Crews" : "Projects" }
    /// The tab's icon; the Mac's rail uses the same two shapes (a chat bubble and a branch).
    var symbol: String { self == .crews ? "bubble.left" : "arrow.triangle.branch" }
}

enum Spaces {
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

    /// One line of the Projects list.
    enum Item: Identifiable, Hashable {
        /// A project's heading. `needs` says one of its tasks waits on you (shown when folded).
        case head(Project, folded: Bool, needs: Bool)
        /// A section's heading: how many tasks, how many of them still wait for you (Idle), and, folded, whose tasks it hides.
        case section(project: String, TaskSection, count: Int, folded: Bool, waiting: Int, hidden: [String])
        case job(AgentTask, TaskSection)
        /// Nothing waits for you in this project.
        case clear(project: String)
        /// "Show all N", under a section's first rows.
        case more(project: String, TaskSection, count: Int)
        /// "Resolve N finished…", under Idle.
        case finished(project: String, [AgentTask])

        var id: String {
            switch self {
            case .head(let p, _, _): return "head:" + p.id
            case .section(let p, let s, _, _, _, _): return "section:\(p):\(s.rawValue)"
            case .job(let t, _): return t.id
            case .clear(let p): return "clear:" + p
            case .more(let p, let s, _): return "more:\(p):\(s.rawValue)"
            case .finished(let p, _): return "finished:" + p
            }
        }
    }

    /// A section of a project, as `flipped` and `showAll` keep it.
    static func key(_ project: String, _ section: TaskSection) -> String { project + ":" + section.rawValue }

    /// The Projects list as it is drawn: each project's heading, then (unless it is folded) its tasks in sections.
    /// `flipped`: the sections you folded or opened against how they start.
    static func items(_ projects: [Project], tasks: (String) -> [AgentTask], prs: (AgentTask) -> [PullRequest] = { _ in [] }, folded: Set<String>, flipped: Set<String>, showAll: Set<String>, now: Double = TaskSections.ms()) -> [Item] {
        var out: [Item] = []
        for p in projects {
            let own = tasks(p.id)
            let split = TaskSections.split(own, now: now)
            let isFolded = folded.contains(p.id)
            out.append(.head(p, folded: isFolded, needs: split[.needs] != nil))
            if isFolded || own.isEmpty { continue }
            if split[.needs] == nil { out.append(.clear(project: p.id)) }
            for section in TaskSection.allCases {
                guard let list = split[section] else { continue }
                let key = key(p.id, section)
                let shut = section.foldedAtFirst != flipped.contains(key)
                let waiting = section == .idle ? list.filter { $0.status == "needs" }.count : 0
                out.append(.section(project: p.id, section, count: list.count, folded: shut, waiting: waiting, hidden: shut ? list.map(\.id) : []))
                if shut { continue }
                let cut = list.count > section.shown && !showAll.contains(key)
                out += (cut ? Array(list.prefix(section.shown)) : list).map { Item.job($0, section) }
                if cut { out.append(.more(project: p.id, section, count: list.count)) }
                if section == .idle {
                    let done = TaskSections.finished(list, prs: prs)
                    if !done.isEmpty { out.append(.finished(project: p.id, done)) }
                }
            }
        }
        return out
    }

    /// The folded projects as they are kept on the phone: ids joined by commas.
    static func folded(_ raw: String) -> Set<String> { Set(raw.split(separator: ",").map(String.init)) }
    static func raw(_ folded: Set<String>) -> String { folded.sorted().joined(separator: ",") }
}

/// The sizes of the Projects list (in step with the Mac's project and job rows): a heading with a fold arrow, a 32pt
/// face and the name; under it the tasks in sections, each with its mark centred under the face and its title under the name.
enum ProjectsLook {
    /// From the screen's edge to the fold arrow's box.
    static let side: CGFloat = 12
    static let fold: CGFloat = 28
    static let face: CGFloat = 32
    /// Between the face and the name.
    static let gap: CGFloat = 12
    static let head: CGFloat = 52
    static let job: CGFloat = 44
    static let mark: CGFloat = 22
    static let section: CGFloat = 40
    /// A section's words start where the marks do.
    static var sectionX: CGFloat { faceX + (face - mark) / 2 }
    /// Room over every project but the first.
    static let between: CGFloat = 10
    /// Where a job's status column starts: under the project's face.
    static var faceX: CGFloat { side + fold }
}
