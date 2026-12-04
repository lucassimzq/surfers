import SwiftUI

// Each task works on its own copy of your repo (a git worktree in <repo>/.surfers/worktrees on the Mac),
// on a type/slug branch. The same pieces as the Mac: the branch chip and its details, the overlap
// line on task cards, the project's "Where tasks work" settings, and Settings, Storage.

enum CopyWords {
    static func ago(_ ms: Double) -> String {
        let m = max(0, Int((Date().timeIntervalSince1970 * 1000 - ms) / 60000))
        if m < 1 { return "just now" }
        if m < 60 { return m == 1 ? "1 minute ago" : "\(m) minutes ago" }
        let h = Int((Double(m) / 60).rounded())
        if h < 24 { return h == 1 ? "1 hour ago" : "\(h) hours ago" }
        let d = Int((Double(h) / 24).rounded())
        return d == 1 ? "1 day ago" : "\(d) days ago"
    }

    static func size(_ mb: Int?) -> String {
        guard let mb else { return "" }
        if mb < 1 { return "Under 1 MB" }
        if mb >= 1024 { return String(format: "%.1f GB", Double(mb) / 1024) }
        return "\(mb) MB"
    }
}

/// Under the task's status: its branch, or "Your folder". Tapping it shows the same details as the Mac's popover.
struct CopyChip: View {
    let task: AgentTask
    @State private var open = false

    var body: some View {
        if let trees = task.worktrees, !trees.isEmpty {
            Button { open = true } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.triangle.branch").font(.caption2.weight(.semibold))
                    Text(task.inPlace == true ? "Your folder" : (task.branch ?? "")).lineLimit(1).truncationMode(.middle)
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.ink2)
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .overlay(Capsule().stroke(Theme.line))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(task.inPlace == true ? "Works in the same folder" : "Worktree on \(task.branch ?? "")")
            .sheet(isPresented: $open) {
                CopySheet(task: task)
                    .notices()
                    .presentationDetents([.medium, .large])
                    .presentationBackground(Theme.bg)
                    .presentationDragIndicator(.visible)
            }
        }
    }
}

struct CopySheet: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask

    var body: some View {
        let trees = task.worktrees ?? []
        let live = trees.filter { $0.merged != true && $0.removed != true }
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(task.inPlace == true ? "Same folder" : "Worktree").font(.headline)
                Text(lead(trees, live)).font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                if task.inPlace != true {
                    row("Branch", task.branch ?? "", mono: true)
                    ForEach(trees, id: \.path) { w in
                        let many = trees.count > 1
                        let name = w.folderName ?? ""
                        row(many ? name : "Started from", "\(many ? "From " : "")\(w.baseBranch ?? "") at \(String((w.baseCommit ?? "").prefix(7))), \(CopyWords.ago(task.createdAt))")
                        if let left = w.leftOut, !left.isEmpty {
                            row("Not included", "Your uncommitted \(left.count == 1 ? "file" : "files") \(left.joined(separator: ", ")). Commit first if the task needs them.")
                        }
                        if let s = task.setup?.first(where: { $0.folderName == name }), s.command != nil || !s.copied.isEmpty {
                            row("Setup", setupLine(s))
                        }
                    }
                    Button { store.copy(task.branch, said: "Branch name copied") } label: { Text("Copy branch name") }
                        .buttonStyle(InkButton(quiet: true, wide: true))
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .screenBackground()
    }

    private func lead(_ trees: [WorktreeRef], _ live: [WorktreeRef]) -> String {
        if task.inPlace == true { return "This task works in the same folder as you on the \(Desktop.word), on whatever branch it is on. Other tasks that also work there wait their turn." }
        if live.isEmpty { return "This task's worktree was removed when it ended. Its work is on \(task.branch ?? "its branch")." }
        let names = trees.compactMap(\.folderName).joined(separator: ", ")
        return "This task works in its own worktree of \(names). Your folder on the \(Desktop.word) doesn't change until you merge."
    }

    private func setupLine(_ s: CopySetup) -> String {
        var parts: [String] = []
        if let c = s.command {
            parts.append(s.running == true ? "\(c) is running" : s.ok == true ? "\(c) ran in \(s.seconds ?? 0)s" : "\(c) failed")
        }
        if !s.copied.isEmpty { parts.append("Copied \(s.copied.joined(separator: ", "))") }
        return parts.joined(separator: ". ")
    }

    private func row(_ k: String, _ v: String, mono: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(k).font(.footnote).foregroundStyle(Theme.ink3).frame(width: 96, alignment: .leading)
            Text(v).font(mono ? .footnote.monospaced() : .footnote).foregroundStyle(Theme.ink).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// On a task card: another open task changed some of the same files. Grey, since nothing is needed from you yet.
struct OverlapLine: View {
    let task: AgentTask
    @State private var open = false

    var body: some View {
        if let list = task.overlaps, !list.isEmpty, task.status != "done" {
            let n = list.reduce(0) { $0 + $1.files.count }
            VStack(alignment: .leading, spacing: 6) {
                Button { withAnimation(.snappy) { open.toggle() } } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "circle.circle").font(.caption2).foregroundStyle(Theme.ink3)
                        Text("Overlaps with \"\(list[0].title)\"\(list.count > 1 ? " and \(list.count - 1) more" : "") · \(n) \(n == 1 ? "file" : "files")")
                            .multilineTextAlignment(.leading)
                    }
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.ink2)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(Theme.bg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
                if open {
                    ForEach(list, id: \.taskId) { o in
                        Text("\(o.title) also changed \(o.files.joined(separator: ", ")).").font(.footnote).foregroundStyle(Theme.ink2)
                    }
                    Text("Each task has its own worktree, so they don't overwrite each other. Whichever you merge second may need Update from main first.")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
            }
        }
    }
}

/// Project settings: where tasks work (worktrees or the same folder) and the setup for each worktree.
@MainActor
struct ProjectCopySection: View {
    @Environment(AppStore.self) private var store
    let project: Project
    @State private var view: CopySettingsView?
    @State private var drafts: [String: String] = [:]
    @State private var adding = ""
    /// The settings didn't come back: Try again instead of waiting forever.
    @State private var failed = false

    var body: some View {
        let inFolder = project.workIn == "folder"
        Group {
            Section {
                choice(!inFolder, "copy", "Worktrees", "One git worktree per task, in .surfers/worktrees. Tasks run side by side and you merge each one.")
                choice(inFolder, "folder", "Same folder", "Tasks edit your folder directly, one at a time.")
            } header: { Text("Where tasks work") } footer: {
                Text("You can still ask it to run one task \(inFolder ? "in a worktree" : "in the same folder").")
            }
            if !inFolder {
                Section("Worktree setup") {
                    if view == nil {
                        if failed { LoadFailed { await load() } } else { ProgressView() }
                    }
                    ForEach(view?.folders ?? [], id: \.path) { f in
                        VStack(alignment: .leading, spacing: 6) {
                            Text((view?.folders.count ?? 0) > 1 ? "Setup command for \(f.name)" : "Setup command").font(.subheadline.weight(.semibold))
                            TextField(f.guess.isEmpty ? "Like npm ci" : f.guess, text: Binding(get: { drafts[f.path] ?? f.command }, set: { drafts[f.path] = $0 }))
                                .font(.footnote.monospaced())
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .onSubmit { save(f) }
                            Text(f.custom ? (f.command.isEmpty ? "Nothing runs. Clear the box to use the app's guess." : "Runs in every new worktree before the task starts.") : f.guess.isEmpty ? "No lock file found, so nothing runs." : "Guessed from your lock files. Runs in every new worktree.")
                                .font(.footnote).foregroundStyle(Theme.ink3)
                        }
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Also copy these files").font(.subheadline.weight(.semibold))
                        ForEach(view?.copyFiles ?? [], id: \.self) { x in
                            HStack {
                                Text(x).font(.footnote.monospaced())
                                Spacer()
                                Button { setFiles((view?.copyFiles ?? []).filter { $0 != x }) } label: { Image(systemName: "xmark.circle.fill") }
                                    .buttonStyle(.plain).foregroundStyle(Theme.ink3)
                                    .accessibilityLabel("Stop copying \(x)")
                            }
                        }
                        TextField("Add, like .env.local", text: $adding)
                            .font(.footnote.monospaced())
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            // Not before the list is in: added to an empty list, it replaced the Mac's whole list (P22).
                            .disabled(view == nil)
                            .onSubmit {
                                let v = adding.trimmingCharacters(in: .whitespaces)
                                guard !v.isEmpty, view != nil else { return }
                                setFiles((view?.copyFiles ?? []) + [v])
                                adding = ""
                            }
                    }
                }
            }
        }
        .listRowBackground(Theme.raised)
        .task(id: project.id) { await load() }
    }

    private func load() async {
        failed = false
        view = await store.copySettings(project)
        failed = view == nil
    }

    private func choice(_ on: Bool, _ value: String, _ title: String, _ sub: String) -> some View {
        Button {
            guard !on else { return }
            Task { if await store.update(project, ["workIn": value]) { await load() } }
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").foregroundStyle(on ? Theme.ink : Theme.ink3)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(Theme.ink)
                    Text(sub).font(.footnote).foregroundStyle(Theme.ink3)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func save(_ f: CopySettingsView.FolderSetup) {
        let v = (drafts[f.path] ?? f.command).trimmingCharacters(in: .whitespaces)
        drafts[f.path] = nil
        let value: Any = v == f.guess ? NSNull() : v
        Task { if await store.update(project, ["setup": [f.path: value]]) { await load() } }
    }

    private func setFiles(_ list: [String]) {
        guard view != nil else { return }
        Task { if await store.update(project, ["copyFiles": list]) { await load() } }
    }
}

/// The More row for Commits as: the name in use, with a warning mark when GitHub refused the email, as on the Mac.
@MainActor
struct CommitAsRow: View {
    @Environment(AppStore.self) private var store
    let project: Project
    @State private var view: CommitAsView?

    var body: some View {
        HStack {
            Text("Commits as")
            Spacer(minLength: 8)
            if view?.warn != nil {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.wait).accessibilityLabel("Needs a look")
            }
            Text(view?.current.name ?? "").foregroundStyle(Theme.ink3).lineLimit(1)
        }
        .onAppear { Task { view = await store.commitAs(project) } }
    }
}

/// Project settings, More, Commits as: who the project's commits are by (the Mac's Details, Commits as).
@MainActor
struct ProjectCommitSection: View {
    @Environment(AppStore.self) private var store
    let project: Project
    @State private var view: CommitAsView?
    @State private var failed = false
    @State private var editing = false
    @State private var name = ""
    @State private var email = ""

    var body: some View {
        Section {
            if let view {
                let use = editing ? "custom" : view.setting.use
                choice(use == "git", "Your git settings", view.git.name.isEmpty && view.git.email.isEmpty ? "Not set on your \(Desktop.word)" : "\(view.git.name.isEmpty ? "No name" : view.git.name)\n\(view.git.email.isEmpty ? "No email" : view.git.email)") { set("git") }
                choice(use == "github", "Your GitHub private address", view.github.map { "\($0.name)\n\($0.email)" } ?? "Sign in to GitHub on your \(Desktop.word) (Settings, Accounts) to use it.") { set("github") }
                    .disabled(view.github == nil)
                choice(use == "custom", "Custom", "A name and email of your choice.") {
                    name = view.setting.name ?? view.current.name
                    email = view.setting.email ?? view.current.email
                    editing = true
                }
                if use == "custom" {
                    TextField("Name", text: Binding(get: { editing ? name : view.setting.name ?? "" }, set: { name = $0; editing = true }))
                        .textContentType(.name)
                    TextField("Email, like name@example.com", text: Binding(get: { editing ? email : view.setting.email ?? "" }, set: { email = $0; editing = true }))
                        .font(.callout.monospaced())
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if editing {
                        Button("Save") { saveCustom() }
                            .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || email.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                if let warn = view.warn {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(warn, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(Theme.waitInk)
                        if view.github != nil && view.setting.use != "github" {
                            Button("Use private address") { set("github") }.font(.footnote.weight(.semibold))
                        }
                    }
                }
            } else if failed {
                LoadFailed { await loadCommitAs() }
            } else {
                ProgressView()
            }
        } header: {
            Text("Commits as")
        } footer: {
            if let view {
                Text("Every commit in this project uses \(view.current.name) <\(view.current.email)>: the agents' and the \(Desktop.word)'s own. You can also ask the agent in chat to change it." + (view.hint.map { "\n\n" + $0 } ?? ""))
            }
        }
        .listRowBackground(Theme.raised)
        .task(id: project.id) { await loadCommitAs() }
    }

    private func loadCommitAs() async {
        failed = false
        view = await store.commitAs(project)
        failed = view == nil
    }

    private func choice(_ on: Bool, _ title: String, _ sub: String, _ pick: @escaping () -> Void) -> some View {
        Button {
            guard !on else { return }
            pick()
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").foregroundStyle(on ? Theme.ink : Theme.ink3)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(Theme.ink)
                    Text(sub).font(.footnote).foregroundStyle(Theme.ink3)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func set(_ use: String) {
        editing = false
        Task { if let v = await store.setCommitAs(project, use: use) { view = v } }
    }

    private func saveCustom() {
        let n = name.trimmingCharacters(in: .whitespaces), e = email.trimmingCharacters(in: .whitespaces)
        Task {
            if let v = await store.setCommitAs(project, use: "custom", name: n, email: e) {
                view = v
                editing = false
            }
        }
    }
}

/// Settings, Storage: every task copy on the Mac, and removing the ones left behind. Branches stay.
@MainActor
struct StorageScreen: View {
    @Environment(AppStore.self) private var store
    @State private var list: [CopyView]?
    @State private var failed = false
    @State private var confirming: [String]?

    private func loadCopies() async {
        failed = false
        list = await store.copies()
        failed = list == nil
    }

    var body: some View {
        List {
            Section {
                if let list {
                    if list.isEmpty { Text("No task copies on your \(Desktop.word).").foregroundStyle(Theme.ink3) }
                    ForEach(list) { c in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(c.taskTitle ?? "From a task that is gone").font(.subheadline.weight(.semibold))
                                Text([c.projectName, c.branch, c.leftover ? "Left behind" : Words.status(c.status ?? "working")].compactMap { $0 }.joined(separator: " · "))
                                    .font(.footnote).foregroundStyle(Theme.ink3)
                            }
                            Spacer(minLength: 0)
                            Text(CopyWords.size(c.mb)).font(.footnote).foregroundStyle(Theme.ink3)
                        }
                        .swipeActions {
                            if c.leftover { Button("Remove", role: .destructive) { confirming = [c.path] } }
                        }
                    }
                } else if failed {
                    LoadFailed { await loadCopies() }
                } else {
                    Text("Measuring…").foregroundStyle(Theme.ink3)
                }
            } footer: {
                Text("Task worktrees live in each repo's .surfers/worktrees folder (.ao/worktrees for older ones). Removing one left behind keeps its branch, and work not on the branch yet is saved to it first.")
            }
            let left = (list ?? []).filter(\.leftover)
            if left.count > 1 {
                Section { Button("Remove \(left.count) leftover worktrees", role: .destructive) { confirming = left.map(\.path) } }
            }
        }
        .navigationTitle("Storage")
        .task { await loadCopies() }
        .confirmationDialog("Remove \(confirming?.count == 1 ? "this worktree" : "\(confirming?.count ?? 0) worktrees")?", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }), titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                let paths = confirming ?? []
                Task {
                    if await store.removeCopies(paths) { list = await store.copies() }
                }
            }
        } message: { Text("Their branches stay on your \(Desktop.word).") }
    }
}

/// In place of settings that didn't come back from the Mac: why, and Try again. They used to spin forever.
struct LoadFailed: View {
    let retry: () async -> Void
    @State private var trying = false

    var body: some View {
        HStack(spacing: 10) {
            Text("Couldn't load this from your \(Desktop.word).").font(.footnote).foregroundStyle(Theme.ink3)
            Spacer(minLength: 8)
            if trying {
                ProgressView()
            } else {
                Button("Try again") {
                    trying = true
                    Task { @MainActor in
                        await retry()
                        trying = false
                    }
                }
                .font(.footnote.weight(.semibold))
            }
        }
        .frame(minHeight: 44)
    }
}
