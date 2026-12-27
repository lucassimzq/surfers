import Foundation

/// One app, two features (owner's pick 2026-12-20, "Crews and Projects"; the Mac's rules are app/src/shared/spaces.ts,
/// keep the two in step). Crews is who you talk to: crew with no repo, and groups. Projects is where code gets built:
/// every crew that has a git repo, with its tasks under it. On iPhone they are two sections of one list (SideList;
/// owner's pick 2026-12-27).
enum Space: String, CaseIterable, Hashable {
    case crews, projects
}

enum Spaces {
    /// Where a crew lives: a repo makes it a project, anything else is a crew you chat with.
    static func of(_ p: Project?) -> Space { CrewChat.chatShape(p) == .work ? .projects : .crews }

    /// The rows of one space, in the order they came (latest first, pins leading): groups are always Crews.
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

}
