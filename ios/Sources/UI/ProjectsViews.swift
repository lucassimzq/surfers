import SwiftUI

/// Home's Projects tab as rows of its List: each project is a heading you can fold, with its tasks under it in
/// sections: Needs you, Ready, Working, Idle and Resolved (Spaces.items; the Mac's task-list.tsx). The heading opens the
/// project's own chat, where new tasks start; a task opens on top of that chat, so Back goes to it.
@MainActor
struct ProjectsRows: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    let projects: [Project]
    var openTask: (AgentTask) -> Void
    /// The folded projects, and the sections folded or opened by hand, kept on this phone.
    @AppStorage("surfers-projects-folded") private var foldedRaw = ""
    @AppStorage("surfers-sections") private var flippedRaw = ""
    @State private var showAll: Set<String> = []

    var body: some View {
        let items = Spaces.items(projects, tasks: { store.index.project($0).ownTasks }, prs: { store.index.task($0.id).prs }, folded: Spaces.folded(foldedRaw), flipped: Spaces.folded(flippedRaw), showAll: showAll)
        ForEach(items) { item in
            switch item {
            case .head(let p, let folded, let needs):
                ProjectHead(project: p, folded: folded, needs: needs, fold: { fold(p.id) }) { openRoute(.project(p.id)) }
                    .padding(.top, p.id == projects.first?.id ? 0 : ProjectsLook.between)
                    .homeRow()
            case .section(let id, let section, let count, let folded, let waiting, let hidden):
                SectionRow(section: section, count: count, folded: folded, waiting: waiting, hidden: hidden) {
                    var now = Spaces.folded(flippedRaw)
                    toggle(&now, Spaces.key(id, section))
                    flippedRaw = Spaces.raw(now)
                }.homeRow()
            case .job(let t, let section):
                JobRow(task: t, section: section) { openTask(t) }.homeRow()
            case .clear:
                Text("Nothing needs you")
                    .font(.subheadline).foregroundStyle(Theme.ink3)
                    .frame(maxWidth: .infinity, minHeight: ProjectsLook.section, alignment: .leading)
                    .padding(.leading, ProjectsLook.sectionX)
                    .homeRow()
            case .more(let id, let section, let count):
                MoreRow(words: "Show all \(count)") { showAll.insert(Spaces.key(id, section)) }.homeRow()
            case .finished(_, let tasks):
                FinishedRow(tasks: tasks).homeRow()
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

/// A project's heading: the fold arrow, its face and its name. Folded, it carries their yellow mark;
/// open, it shows what is new in its own chat.
@MainActor
struct ProjectHead: View {
    @Environment(AppStore.self) private var store
    let project: Project
    let folded: Bool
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

/// A task under its project: its mark under the project's face, its title under its name, how much is new in it, and when
/// it last replied. One you can act on (Needs you, Ready) has a second line: what it asks, its pull request, or what it made.
@MainActor
struct JobRow: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    let section: TaskSection
    var tap: () -> Void
    /// The title's line: the mark and the time centre on it. Grows with the text.
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 22

    var body: some View {
        let slice = store.index.task(task.id)
        let new = slice.new > 0
        let quiet = section == .idle || section == .resolved
        let mine = section == .needs || section == .ready
        let says = mine ? Self.says(task, prs: slice.prs) : nil
        Button(action: tap) {
            HStack(alignment: .top, spacing: ProjectsLook.gap) {
                StatusIcon(task: task, size: ProjectsLook.mark).frame(width: ProjectsLook.face, height: line)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 8) {
                        Text(task.title)
                            .font(new ? .body.weight(.semibold) : .body)
                            .foregroundStyle(new || mine ? Theme.ink : quiet ? Theme.ink3 : Theme.ink2)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        if new { UnreadBadge(count: slice.new) }
                        TimelineView(.everyMinute) { _ in
                            Text(TaskSections.age(task.lastReply)).font(.subheadline).monospacedDigit()
                                .foregroundStyle(new ? Theme.ink2 : Theme.ink4)
                                .fixedSize()
                                .frame(minWidth: 40, alignment: .trailing)
                        }
                    }
                    .frame(height: line)
                    if let says {
                        Text(says.text).font(.subheadline).lineLimit(1)
                            .foregroundStyle(says.fail ? Theme.del : says.ready ? Theme.add : says.wait ? Theme.waitInk : Theme.ink3)
                    }
                }
            }
            .padding(.vertical, says == nil ? (ProjectsLook.job - 22) / 2 : 9)
            .padding(.leading, ProjectsLook.faceX)
            .padding(.trailing, HomeRowLook.side)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(task.title), \(TaskSections.mark(task).word)\(says.map { ", " + $0.text } ?? "")\(new ? ", \(slice.new) new" : ""), last reply \(TaskSections.age(task.lastReply))")
        .accessibilityAddTraits(.isButton)
    }

    struct Says: Equatable {
        let text: String
        var ready = false
        var wait = false
        var fail = false
    }

    /// The second line, as the Mac's RowSays: nil when there is nothing worth saying.
    static func says(_ task: AgentTask, prs: [PullRequest]) -> Says? {
        let open = prs.filter(\.isOpen)
        if task.status == "needs" || !open.isEmpty {
            let meta = BoardLook.meta(task, prs: prs)
            return Says(text: meta.text, ready: meta.ready, wait: task.status != "needs" && !meta.ready && !meta.fail && open.contains { $0.tone == "wait" }, fail: meta.fail)
        }
        let made = BoardLook.shorten(ReplyWords.line(task.summary ?? ""))
        return made.isEmpty ? nil : Says(text: made)
    }
}

/// A section's heading: its name, how many, and the fold. Folded, it carries what is new inside it.
@MainActor
struct SectionRow: View {
    @Environment(AppStore.self) private var store
    let section: TaskSection
    let count: Int
    let folded: Bool
    let waiting: Int
    let hidden: [String]
    var tap: () -> Void

    var body: some View {
        let new = hidden.reduce(0) { $0 + store.index.task($1).new }
        Button(action: tap) {
            HStack(spacing: 6) {
                Text(section.word).font(.subheadline.weight(.semibold)).foregroundStyle(section == .needs ? Theme.ink : Theme.ink3)
                Text("\(count)").font(.subheadline).monospacedDigit().foregroundStyle(Theme.ink3)
                // symbols: chevron.right, chevron.down
                CentredSymbol(folded ? "chevron.right" : "chevron.down", size: 11, weight: .semibold).foregroundStyle(Theme.ink3)
                Spacer(minLength: 8)
                if waiting > 0 { Text("\(waiting) still waiting").font(.subheadline).foregroundStyle(Theme.ink3) }
                if new > 0 { UnreadBadge(count: new) }
            }
            .frame(minHeight: ProjectsLook.section)
            .padding(.leading, ProjectsLook.sectionX)
            .padding(.trailing, HomeRowLook.side)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(section.word), \(count)\(waiting > 0 ? ", \(waiting) still waiting for you" : "")\(new > 0 ? ", \(new) new" : "")")
        .accessibilityValue(folded ? "Folded" : "Open")
        .accessibilityAddTraits(.isButton)
    }
}

/// A quiet line under a section's rows, its words under their titles.
struct MoreRow: View {
    let words: String
    var tap: () -> Void

    var body: some View {
        Button(action: tap) {
            Text(words).font(.subheadline).foregroundStyle(Theme.ink3)
                .frame(maxWidth: .infinity, minHeight: ProjectsLook.job, alignment: .leading)
                .padding(.leading, ProjectsLook.faceX + ProjectsLook.face + ProjectsLook.gap)
                .padding(.trailing, HomeRowLook.side)
                .contentShape(Rectangle())
        }
        .buttonStyle(RowPress())
    }
}

/// "Resolve N finished…": asks first, and never touches one that waits for you.
@MainActor
struct FinishedRow: View {
    @Environment(AppStore.self) private var store
    let tasks: [AgentTask]
    @State private var asking = false

    var body: some View {
        MoreRow(words: "Resolve \(tasks.count) finished…") { asking = true }
            .confirmationDialog(tasks.count == 1 ? "Resolve 1 finished task?" : "Resolve \(tasks.count) finished tasks?", isPresented: $asking, titleVisibility: .visible) {
                Button("Resolve") {
                    let all = tasks
                    Task { for t in all { await store.resolve(task: t) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("They move to Resolved, and writing to one opens it again. Anything still waiting for you stays in Idle.")
            }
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
