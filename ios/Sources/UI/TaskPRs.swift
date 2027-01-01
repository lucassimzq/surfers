import SwiftUI

// A task's pull requests, as on the Mac: a PRs pill over the message box opens a sheet (one row per PR: title, status,
// short name, branch, and what's failing or waiting), and a row opens the PR's own page (PRViews.swift) with its checks,
// files and reviews. Work no pull request has yet shows as "Not in a PR yet". There are no fixed Ready buttons:
// the Mac decides when a task is done, the agent suggests next steps, and Open pull request, Merge here and Update from
// main wait in the task's … menu (RepoPlan).

enum PrWords {
    /// After a repo's file count: how many changes aren't committed yet. Nothing when all are.
    static func uncommitted(_ n: Int?) -> String {
        guard let n, n > 0 else { return "" }
        return " · \(n) not committed"
    }
}

extension AppStore {
    /// This task's pull requests, open ones first, then merged. Closed ones are left out.
    func prs(of taskId: String) -> [PullRequest] {
        index.task(taskId).prs
    }
}

/// Green ready to merge, amber checks running or waiting for review, red a failed check or conflicts,
/// purple merged, grey closed, draft or not opened yet.
struct PrDot: View {
    let pr: PullRequest
    var body: some View {
        if pr.checking == true {
            // The Mac is asking the host about it right now.
            WaitMark(size: 9).foregroundStyle(Theme.ink3)
        } else {
            Circle()
                .fill(Theme.pr(pr.tone))
                .frame(width: 7, height: 7)
                .accessibilityHidden(true)
        }
    }
}

/// Over the task's message box, like the Mac's PRs pill. Shows once the task has a pull request, or as Changes once it
/// changed files in a copy that no pull request has yet.
struct PrsPill: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    @State private var open = false

    var body: some View {
        let prs = store.prs(of: task.id)
        let changed = (task.worktrees ?? []).contains { $0.merged != true && !($0.changed ?? []).isEmpty }
        if !prs.isEmpty || changed {
            HStack {
                Button { open = true } label: {
                    HStack(spacing: 6) {
                        if prs.isEmpty {
                            Image(systemName: "chevron.left.forwardslash.chevron.right").foregroundStyle(Theme.ink2).accessibilityHidden(true)
                            Text("Changes").foregroundStyle(Theme.ink2)
                        } else {
                            PrPillLabel(prs: prs)
                        }
                    }
                }
                .buttonStyle(GlassPillPress())
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .sheet(isPresented: $open) { PrsSheet(taskId: task.id, only: Self.only(prs, task.worktrees ?? [])).onAppear { store.refreshPRs() } }
        }
    }
}

extension PrsPill {
    /// The one pull request to open straight away: there is no other, and no changed repo without one.
    static func only(_ prs: [PullRequest], _ copies: [WorktreeRef]) -> PullRequest? {
        guard prs.count == 1, let pr = prs.first else { return nil }
        return copies.contains { $0.merged != true && !($0.changed ?? []).isEmpty && $0.folderName != pr.folderName } ? nil : pr
    }
}

/// What the pill opens: the pull request's own page when there is just the one, else a list. One row per pull request
/// (a tap opens its page), work in no pull request yet, merged ones below a line.
struct PrsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var local: TaskChanges?
    let taskId: String
    /// A group thread's: every pull request of its bots' hidden tasks.
    var threadId: String? = nil

    /// Set as it opens, so the page you are reading isn't swapped for a list when a second one is opened.
    @State private var only: PullRequest?

    init(taskId: String, only: PullRequest? = nil) {
        self.taskId = taskId
        _only = State(initialValue: only)
    }

    init(threadId: String, only: PullRequest? = nil) {
        taskId = ""
        self.threadId = threadId
        _only = State(initialValue: only)
    }

    var body: some View {
        NavigationStack {
            if let only {
                PRDetailView(pr: only).toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            } else {
                list
            }
        }
        .tint(Theme.ink)
        // "Link copied" over the sheet: the one on the screen underneath is hidden by it.
        .notices()
        .presentationDetents(only == nil ? [.medium, .large] : [.large])
        .presentationBackground(Theme.bg)
        .presentationDragIndicator(.visible)
    }

    private var list: some View {
        let prs = threadId.map { store.index.thread($0).prs } ?? store.prs(of: taskId)
        let open = prs.filter(\.isOpen)
        let done = prs.filter { !$0.isOpen }
        return ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(open) { row($0) }
                    ForEach(localRepos(prs), id: \.folderName) { localRow($0) }
                    if !open.isEmpty && !done.isEmpty { Theme.line.frame(height: 1).padding(.vertical, 6) }
                    ForEach(done) { row($0) }
                }
                .padding(16)
            }
            .screenBackground()
            .task(id: taskId) {
                guard !taskId.isEmpty, let api = store.api else { return }
                local = try? await api.get("/api/tasks/\(taskId)/changes")
            }
            .navigationTitle(prs.isEmpty ? "Changes" : "Pull requests")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }

    /// Repos of this task's copies with changes no open pull request has.
    private func localRepos(_ prs: [PullRequest]) -> [RepoChanges] {
        (local?.repos ?? []).filter { r in
            !r.files.isEmpty && r.merged != true && !prs.contains { $0.isOpen && $0.folderName == r.folderName && ($0.branch == nil || r.branch == nil || $0.branch == r.branch) }
        }
    }

    private func localRow(_ r: RepoChanges) -> some View {
        NavigationLink { LocalChangesView(taskId: taskId, repo: r) } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "chevron.left.forwardslash.chevron.right").font(.subheadline).foregroundStyle(Theme.ink2).padding(.top, 2)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Not in a PR yet").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    Text("\(r.folderName) · \(r.files.count) file\(r.files.count == 1 ? "" : "s")\(PrWords.uncommitted(r.uncommitted))")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.ink3).padding(.top, 4)
            }
            .padding(.vertical, 10)
            .padding(.horizontal, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// One row per pull request: title, status with its short name ("slowjar #214"), branch.
    /// Tap opens its page (checks, files, reviews); press and hold to open it in the browser or copy the link or branch name.
    private func row(_ pr: PullRequest) -> some View {
        let url = URL(string: pr.url).flatMap { $0.scheme == "https" ? $0 : nil }
        return NavigationLink { PRDetailView(pr: pr) } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: pr.state == "merged" ? "arrow.triangle.merge" : "arrow.triangle.pull")
                    .font(.subheadline)
                    .foregroundStyle(pr.state == "merged" ? Theme.merge : pr.isOpen ? Theme.ink2 : Theme.ink3)
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 4) {
                    Text(pr.title ?? pr.label)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(pr.isOpen ? Theme.ink : Theme.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 6) {
                        PrDot(pr: pr)
                        Text(pr.statusWord)
                            .fontWeight(pr.tone == "quiet" ? .medium : .semibold)
                            .foregroundStyle(Theme.pr(pr.tone, words: true))
                        Text("· " + pr.label).fontWeight(.regular).foregroundStyle(Theme.ink3)
                        if pr.autofixing { Text("· Autofixing").foregroundStyle(Theme.waitInk) }
                    }
                    .font(.footnote.weight(.medium))
                    if let branch = pr.branch {
                        Text(branch).font(.caption.monospaced()).foregroundStyle(Theme.ink3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.ink3).padding(.top, 4)
            }
            .padding(.vertical, 10)
            .padding(.horizontal, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            if let url {
                Button(pr.state == "untracked" ? "Create pull request in browser" : "Open in browser", systemImage: "safari") { openURL(url) }
                Button("Copy link", systemImage: "link") { store.copy(pr.url, said: "Link copied") }
            }
            if let branch = pr.branch {
                Button("Copy branch name", systemImage: "doc.on.doc") { store.copy(branch, said: "Branch name copied") }
            }
        }
    }
}

// MARK: - Repo actions

/// What can be done with a finished task's branches, with the Mac's rules: open a pull request, merge here, update from
/// main. There are no fixed buttons for these any more; they sit quietly in the task's … menu, and the agent offers the
/// fitting one as a next step.
struct RepoPlan {
    let review: ReviewView?
    let prs: [PullRequest]

    /// Repos with changes that are not merged yet.
    var pending: [ReviewRepo] { review?.repos.filter { !$0.merged && !$0.files.isEmpty } ?? [] }

    /// A pull request can be opened when a pending repo lives on a git host and has no open one yet. The same rule as the Mac.
    var canOpenPr: Bool {
        pending.contains { repo in
            let host = repo.host ?? "none"
            return host != "none" && host != "other" && !prs.contains { $0.folderName == repo.folderName && $0.isOpen }
        }
    }

    /// Pending repos that have a branch to merge. A task that worked straight in your folder has none.
    var mergeable: [ReviewRepo] { pending.filter { $0.inPlace != true } }

    /// Your folder is on the base branch with files you haven't committed, so Merge here is refused. The same rule as the Mac.
    var dirty: [ReviewRepo] { mergeable.filter { $0.yourBranch == $0.baseBranch && ($0.yourChanges ?? 0) > 0 } }

    /// Pending repos whose base branch moved on since the task started.
    var behind: [ReviewRepo] { mergeable.filter { ($0.behind ?? 0) > 0 } }

    var showsPr: Bool { canOpenPr && !mergeable.isEmpty }

    /// One Merge: a repo with an open pull request is merged on that pull request, not here.
    var mergesHere: Bool { mergeable.contains { repo in !prs.contains { $0.isOpen && $0.folderName == repo.folderName } } }

    var mergeTitle: String {
        if !dirty.isEmpty { return "Can't merge here yet" }
        let bases = Set(mergeable.map(\.baseBranch)).sorted()
        return bases.count == 1 ? "Merge into \(Self.branchName(bases[0]))?" : "Merge \(mergeable.count) folders?"
    }

    /// What Merge here does to each of your folders, in the Mac's words.
    var mergeMessage: String {
        let multi = mergeable.count > 1
        let lines = mergeable.map { r -> String in
            let name = multi ? r.folderName : "Your \(r.folderName) folder"
            let n = r.yourChanges ?? 0
            if r.yourBranch == r.baseBranch && n > 0 {
                return "\(name) is on \(r.baseBranch) with \(n) \(n == 1 ? "file" : "files") you haven't committed. Merging now could mix them up. Commit or stash them, then merge again\(canOpenPr ? ", or open a pull request instead" : "")."
            }
            if r.yourBranch == r.baseBranch { return "\(name) is on \(r.baseBranch) with no changes, so its files update to include this task." }
            return "\(name) is on \(r.yourBranch ?? "another branch"), so it stays exactly as it is. \(Self.branchName(r.baseBranch)) gets the merge in the background."
        }
        return (lines + (dirty.isEmpty ? ["Nothing is pushed. After that, this task's copy is removed."] : [])).joined(separator: "\n\n")
    }

    static func branchName(_ b: String) -> String { !b.isEmpty && b != "HEAD" ? b : "start commit" }
}
