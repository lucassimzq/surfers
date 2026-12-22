import SwiftUI

/// Home's Projects tab as rows of its List: each project is a heading you can fold, with its jobs under it, one line
/// each: the status mark and the title, what needs you first, then working, then ready, and the resolved ones behind
/// one "Resolved" line (Spaces.items; the Mac's Projects list in App.tsx). The heading opens the project's own chat,
/// where new jobs start; a job opens on top of that chat, so Back goes to it.
@MainActor
struct ProjectsRows: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    let projects: [Project]
    var openTask: (AgentTask) -> Void
    /// The folded projects, kept on this phone.
    @AppStorage("surfers-projects-folded") private var foldedRaw = ""
    @State private var resolvedOpen: Set<String> = []
    @State private var showAll: Set<String> = []

    var body: some View {
        let items = Spaces.items(projects, tasks: { store.index.project($0).ownTasks }, folded: Spaces.folded(foldedRaw), resolvedOpen: resolvedOpen, showAll: showAll)
        ForEach(items) { item in
            switch item {
            case .head(let p, let folded, let open, let needs):
                ProjectHead(project: p, folded: folded, open: open, needs: needs, fold: { fold(p.id) }) { openRoute(.project(p.id)) }
                    .padding(.top, p.id == projects.first?.id ? 0 : ProjectsLook.between)
                    .homeRow()
            case .job(let t):
                JobRow(task: t) { openTask(t) }.homeRow()
            case .resolved(let id, let count, let open):
                FoldRow(words: "Resolved", count: count, open: open) { toggle(&resolvedOpen, id) }.homeRow()
            case .more(let id, let count):
                FoldRow(words: "Show all \(count)", count: nil, open: nil) { showAll.insert(id) }.homeRow()
            }
        }
    }

    private func fold(_ id: String) {
        var now = Spaces.folded(foldedRaw)
        toggle(&now, id)
        foldedRaw = Spaces.raw(now)
    }

    private func toggle(_ set: inout Set<String>, _ id: String) {
        if set.contains(id) { set.remove(id) } else { set.insert(id) }
    }
}

/// A project's heading: the fold arrow, its face and its name. Folded, it counts its open jobs and carries their
/// yellow dot; open, it shows what is new in its own chat.
@MainActor
struct ProjectHead: View {
    @Environment(AppStore.self) private var store
    let project: Project
    let folded: Bool
    let open: Int
    let needs: Bool
    var fold: () -> Void
    var tap: () -> Void

    var body: some View {
        let slice = store.index.project(project.id)
        let live = store.reach != .down
        HStack(spacing: 0) {
            Button(action: fold) {
                // symbols: chevron.right, chevron.down
                CentredSymbol(folded ? "chevron.right" : "chevron.down", size: 12, weight: .semibold)
                    .foregroundStyle(Theme.ink3)
                    .frame(width: ProjectsLook.fold, height: ProjectsLook.head)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(folded ? "Show \(project.name)'s jobs" : "Hide \(project.name)'s jobs")
            Button(action: tap) {
                HStack(spacing: ProjectsLook.gap) {
                    ProjectAvatar(project: project, size: ProjectsLook.face, running: live && slice.busy)
                    Text(project.name).font(.body.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                    if project.muted == true {
                        Image(systemName: "bell.slash.fill")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Theme.ink3)
                            .accessibilityLabel("Notifications muted")
                    }
                    Spacer(minLength: 8)
                    if folded {
                        if needs { NeedsDot() }
                        if open > 0 { Text("\(open)").font(.subheadline).monospacedDigit().foregroundStyle(Theme.ink3) }
                    } else if slice.leadUnread > 0 {
                        UnreadBadge(count: slice.leadUnread)
                    }
                }
                .frame(height: ProjectsLook.head)
                .padding(.trailing, HomeRowLook.side)
                .contentShape(Rectangle())
            }
            .buttonStyle(RowPress())
            .accessibilityHint("Opens its chat")
        }
        .padding(.leading, ProjectsLook.side)
        .contextMenu {
            let pinned = project.pinnedAt != nil
            Button(pinned ? "Unpin" : "Pin to top", systemImage: pinned ? "pin.slash" : "pin") { store.setPinned(.bot(project), !pinned) }
            let muted = project.muted == true
            Button(muted ? "Turn notifications on" : "Mute notifications", systemImage: muted ? "bell" : "bell.slash") { store.setMuted(project, !muted) }
        }
    }
}

/// One job under its project: the status mark under the project's face and the title under its name. Nothing else:
/// no time, no preview (owner's pick 2026-12-20). A job with something new keeps ink and carries the count.
@MainActor
struct JobRow: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    var tap: () -> Void

    var body: some View {
        let count = store.index.task(task.id).new
        let new = count > 0
        let done = task.status == "done"
        Button(action: tap) {
            HStack(spacing: ProjectsLook.gap) {
                StatusIcon(status: task.status).frame(width: ProjectsLook.face)
                Text(task.title)
                    .font(new ? .body.weight(.semibold) : .body)
                    .foregroundStyle(new ? Theme.ink : done ? Theme.ink3 : Theme.ink2)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if new { UnreadBadge(count: count) }
            }
            .frame(minHeight: ProjectsLook.job)
            .padding(.leading, ProjectsLook.faceX)
            .padding(.trailing, HomeRowLook.side)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(task.title), \(Words.status(task.status))\(new ? ", \(count) new" : "")")
        .accessibilityAddTraits(.isButton)
    }
}

/// The quiet line that opens a project's resolved jobs ("Resolved", with their count), and "Show all" under the
/// first twenty: the green check where a job's status mark sits, so it reads as one more line of the project.
@MainActor
struct FoldRow: View {
    let words: String
    /// How many jobs are behind it; nil for "Show all", which says it in its words.
    let count: Int?
    /// Whether the jobs behind it are showing; nil for a line that only opens.
    let open: Bool?
    var tap: () -> Void

    var body: some View {
        Button(action: tap) {
            HStack(spacing: ProjectsLook.gap) {
                Group {
                    if count != nil { StatusIcon(status: "done") } else { Color.clear.frame(height: 1) }
                }
                .frame(width: ProjectsLook.face)
                Text(words).font(.body).foregroundStyle(Theme.ink3).lineLimit(1)
                Spacer(minLength: 8)
                if let count { Text("\(count)").font(.subheadline).monospacedDigit().foregroundStyle(Theme.ink3) }
                if let open {
                    // symbols: chevron.down, chevron.right
                    CentredSymbol(open ? "chevron.down" : "chevron.right", size: 11, weight: .semibold).foregroundStyle(Theme.ink4)
                }
            }
            .frame(minHeight: ProjectsLook.job)
            .padding(.leading, ProjectsLook.faceX)
            .padding(.trailing, HomeRowLook.side)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(count.map { "\(words), \($0)" } ?? words)
        .accessibilityAddTraits(.isButton)
    }
}

/// Projects with nothing in it: what makes a crew member a project.
struct ProjectsEmpty: View {
    var body: some View {
        VStack(spacing: 8) {
            Text("No projects yet").font(.headline)
            Text("A crew member with a code folder shows up here, with its jobs under it. Add the folder on your \(Desktop.word).")
                .font(.callout)
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 28)
        .padding(.top, 60)
    }
}
