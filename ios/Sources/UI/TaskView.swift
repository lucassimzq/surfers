import SwiftUI

/// One task: what it was asked, what it did, and its question when it needs you.
@MainActor
struct TaskView: View {
    @Environment(AppStore.self) private var store
    /// The task on screen. The title's task list can switch it in place, so Back still returns to the lead.
    @State private var id: String
    @State private var switching = false
    @State private var keyboard = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.replaceTop) private var replaceTop
    @State private var asking = false
    @State private var viewing: FileOpen?
    @State private var answering = false
    /// Its branches, for Open pull request, Merge here and Update from main in the … menu.
    @State private var review: ReviewView?
    /// "pr", "merge", "update", "resolve" or "delete" while that call is on its way.
    @State private var repoBusy: String?
    @State private var askingMerge = false
    @State private var askingResolve = false
    @State private var repoDone = 0
    /// What a branch action from the ⋯ menu is doing, then how it went, over the message box. They used to show
    /// nothing for up to two minutes, and no result.
    @State private var repoLine: String?
    init(id: String) { _id = State(initialValue: id) }

    @State private var shots: TaskStepsView.ShotOpen?
    @State private var toRepo = false
    /// The worktree details that were under the branch chip, now in the task's menu (the Mac has them on right-click).
    @State private var showCopy = false
    @State private var showUsage = false

    var body: some View {
        // Not the task as it is now: its line changes on every step, and the screen around the chat doesn't show it.
        if let task = store.index.task(id).steady {
            content(task)
        } else {
            Gone(what: "This task was removed")
        }
    }

    private func waitsOnJobs(_ task: AgentTask) -> Bool {
        guard task.status == "working", !task.busy, task.question == nil, task.appStep == nil else { return false }
        return store.jobs(of: task.id).contains { $0.status == "running" }
    }

    private func content(_ task: AgentTask) -> some View {
        let _ = Redraws.note("TaskView")
        // The list reads the chat's rows itself (ChatLook, laid out off the main thread); the screen reads only what it
        // shows around them, so a step of the task draws its run row and not this screen.
        let ends = store.index.chat("t:" + id).ends
        let asks = task.status == "needs" && task.question != nil
        let files = task.report?.files ?? []
        let showReport = task.showsReport
        let checklist = task.checklist ?? []
        let next = ends?.next ?? NextCard.Place(replyId: nil, answered: false)
        // Only while they can be tapped: gone once you write or it works again.
        let steps = task.takesSteps && !next.answered ? NextStep.live(task.nextSteps ?? [], prs: store.live.prs.filter { $0.taskId == task.id }) : []
        // Resting until its background jobs end: the end of the chat says so, and the job pill steps aside.
        let waiting = waitsOnJobs(task)
        return MessageList(
            look: nil,
            chat: "t:" + id,
            quoteKey: "t:" + id,
            // The Mac's own step (saving, checking its pull request) shows even after the turn ended.
            working: task.appStep.map { $0 + "…" } ?? (task.busy && task.question == nil && !(ends?.runAtEnd ?? false) ? "Thinking" : nil),
            // While the live run ends the chat, the step is that run's live row instead (RunAtEnd.shown).
            appStep: task.appStep,
            health: task.question == nil ? task.liveHealth : nil,
            agentId: task.agent ?? "claude",
            onRetryStalled: { await store.retry(task: task) },
            onSwitchStalled: { a in await store.continueTask(task, on: a) },
            busy: task.busy && task.question == nil,
            // Shown at once and locked until the chat has it, like a typed message (AppStore.pick).
            onNext: { step, id in
                store.tap(store.taskTap(task, step, key: TapKey.idea(id, step)))
            },
            // An unanswered choice card always takes taps, with or without a Next card.
            onPick: { pick, id in
                store.tap(store.taskTap(task, pick, key: TapKey.pick(id)))
            },
            footer: waiting ? AnyView(WaitingOnJobs(taskId: task.id)) : showReport ? AnyView(report(task)) : nil,
            header: AnyView(VStack(alignment: .leading, spacing: 14) {
                // The whole title: the pill in the bar only has room for its start.
                Text(task.title)
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                BriefCard(taskId: task.id, text: task.brief, replied: ends?.replied ?? false)
                if task.workflow != nil { TaskStepsView(task: task) { shots = $0 } }
            }),
            aboveLatestReply: checklist.isEmpty ? nil : AnyView(ChecklistCard(items: checklist)),
            belowLatestReply: steps.isEmpty ? nil : AnyView(NextStepsCard(steps: steps, chat: "t:" + id) { label in
                var tap = store.taskTap(task, label, key: TapKey.step(task.id, last: store.lastOfYours(in: "t:" + task.id), label))
                tap.stale = { [store] in store.staleStep(task.id, label) }
                store.tap(tap)
            }),
            speaker: store.index.project(task.projectId).face
        )
            // A new list for another task (switched from the title pill), so it opens at its latest message too.
            .id("t:" + id)
            .navigationDestination(item: $viewing) { open in
                FileViewerScreen(taskId: open.taskId, files: files, index: open.index)
            }
            .navigationDestination(item: $shots) { o in
                FileViewerScreen(taskId: task.id, files: o.shots.map { ReportFile(path: $0, size: 0) }, index: o.index)
            }
            .sheet(isPresented: $showUsage) { UsageSheet(agent: task.agent ?? "claude").notices() }
            .sheet(isPresented: $showCopy) {
                CopySheet(task: task)
                    .notices()
                    .presentationDetents([.medium, .large])
                    .presentationBackground(Theme.bg)
                    .presentationDragIndicator(.visible)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if asks, task.question?.kind == "form", let formId = task.question?.formId {
                        // The form card is in the chat too; this keeps Answer in reach while you scroll.
                        HStack(spacing: 12) {
                            Text(ReplyWords.line(task.question?.text ?? "")).font(.callout)
                            Spacer(minLength: 0)
                            Button("Answer") { answering = true }
                                .buttonStyle(InkButton())
                        }
                        .padding(14)
                        .foregroundStyle(Theme.sigInk)
                        .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: Theme.Radius.panel, style: .continuous))
                        .padding(.horizontal, 12)
                        .padding(.top, 8)
                        .sheet(isPresented: $answering) { FormSheet(messageId: formId) }
                    } else if asks {
                        QuestionBody(task: task, onYellow: true)
                            .padding(16)
                            .foregroundStyle(Theme.sigInk)
                            .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: Theme.Radius.panel, style: .continuous))
                            .padding(.horizontal, 12)
                            .padding(.top, 8)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                    // Typing: the pills hide and the queue folds to its count, so a small phone still shows the chat.
                    if let repoLine {
                        HStack(spacing: 8) {
                            if repoBusy != nil { ProgressView().controlSize(.small) } else { Image(systemName: "checkmark").foregroundStyle(Theme.add) }
                            Text(repoLine).font(.footnote.weight(.medium)).foregroundStyle(Theme.ink2)
                        }
                        .padding(.horizontal, 14)
                        .frame(minHeight: 34)
                        .background(Theme.raised, in: Capsule())
                        .padding(.top, 8)
                        .transition(.opacity)
                        .accessibilityElement(children: .combine)
                    }
                    if !keyboard {
                        if !waiting { JobsPill(taskId: task.id) }
                        PrsPill(task: task)
                    }
                    QueueTray(projectId: task.projectId, taskId: task.id, busy: task.busy || task.status == "working", collapsed: keyboard)
                    // Open on a Resolved task too: what you send reopens it on the Mac.
                    CrewComposer(except: (task.threadId ?? "").isEmpty ? task.projectId : nil, composer: Composer(
                        placeholder: task.composerPlaceholder,
                        draftKey: "t:" + id,
                        projectId: task.projectId,
                        busy: task.busy || task.status == "working",
                        onStop: { await store.stop(task: task) },
                        onSendNow: { text, files in await store.message(task: task, text, files: files, mode: "interrupt") },
                        onSchedule: { text, files, kind, runAt, afterId in
                            await store.schedulePrompt(projectId: task.projectId, taskId: task.id, text: text, files: files, kind: kind, runAt: runAt, afterTaskId: afterId)
                        },
                        runLaterAfter: task.projectId,
                        runLaterExcept: task.id,
                        send: { text, files in await store.message(task: task, text, files: files) }
                    ))
                }
                .animation(.snappy, value: asks)
                .dockBackdrop()
            }
            .modifier(KeyboardUp(up: $keyboard))
            .screenBackground()
            .topFade()
            .navigationTitle(task.title)
            .navigationBarTitleDisplayMode(.inline)
            // Same as the Mac: back is an arrow + the project's avatar (no name; you know which project you're in),
            // and the avatar carries what's new elsewhere in the project. Edge swipe still goes back (SwipeBack.swift).
            // In the middle, the task's name pill; tap it for the project's other tasks.
            .navigationBarBackButtonHidden(true)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { BackToLead(task: task) { dismiss() } }
                ToolbarItem(placement: .principal) {
                    TaskNamePill(task: task) { switching = true }
                        .accessibilityLabel("\(task.title), \(Words.status(task.status))")
                        .accessibilityHint("Shows the crew member's tasks")
                }
                .ownBackground()
                ToolbarItem(placement: .topBarTrailing) { menu(task) }
            }
            .sheet(isPresented: $switching) {
                TaskSheet(projectId: task.projectId, current: task.id) { next in
                    switching = false
                    // The route names the task on screen too, so its notification and what's open per bot follow it.
                    if let next {
                        id = next
                        replaceTop(.task(next))
                    } else {
                        dismiss()
                    }
                } close: {
                    switching = false
                }
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.bg)
            }
            .confirmationDialog("Delete \u{201C}\(task.title)\u{201D}?", isPresented: $asking, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { delete(task) }
            } message: {
                Text("Its chat and working folder are deleted. The branch stays, so you can still find the work in git.")
            }
            .task(id: "\(task.id)|\(task.status)|\(task.busy)|\(store.prs(of: task.id).count)|\((task.worktrees ?? []).filter { $0.merged == true }.count)") { await loadReview(task) }
            .sensoryFeedback(.success, trigger: repoDone)
            .confirmationDialog(plan(task).mergeTitle, isPresented: $askingMerge, titleVisibility: .visible) {
                if plan(task).dirty.isEmpty {
                    Button("Merge") { repoAct("merge", task) { await store.merge($0) } }
                } else if plan(task).canOpenPr {
                    Button("Open pull request") { repoAct("pr", task) { await store.openPullRequest($0) } }
                }
            } message: {
                Text(plan(task).mergeMessage)
            }
            .confirmationDialog("Stop and resolve \u{201C}\(task.title)\u{201D}?", isPresented: $askingResolve, titleVisibility: .visible) {
                Button("Resolve") { resolve(task) }
            } message: {
                Text("It stops working now. Its branch stays, and writing to it reopens it.")
            }
            .onShowing { on in
                if on {
                    store.opened(task: task)
                    store.onScreen = "t:" + id
                    if !store.prs(of: task.id).isEmpty { store.refreshPRs() }
                } else if store.onScreen == "t:" + id {
                    store.onScreen = nil
                }
            }
            .onChange(of: id) {
                store.onScreen = "t:" + id
                if let t = store.task(id) { store.opened(task: t) }
            }
            .onChange(of: task.readyAt) { store.seen(task: task) }
            // A reply that comes in while you look at the job is seen as it lands.
            .onChange(of: store.index.task(id).new) { if store.onScreen == "t:" + id { store.seen(task: task) } }
    }

    /// The end of a finished task's thread: what it left behind. Files open in the viewer.
    private func report(_ task: AgentTask) -> some View {
        let r = task.report
        let files = r?.files ?? []
        let notes = task.status == "ready" ? (r?.notes ?? 0) : 0
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(task.status == "ready" ? "Finished" : "Resolved").font(.subheadline.weight(.semibold))
                if task.status == "ready" {
                    // Same words as the Mac's report heading.
                    let ended = task.readyAt.map { "Ended " + Date(timeIntervalSince1970: $0 / 1000).formatted(date: .omitted, time: .shortened) }
                    let what = (task.worktrees ?? []).isEmpty ? nil : (r?.addedToRepo ?? 0) > 0 ? "No code changed" : "No files changed in your repos"
                    let line = [what, ended].compactMap { $0 }.joined(separator: " · ")
                    if !line.isEmpty { Text(line).font(.caption).foregroundStyle(Theme.ink3) }
                }
            }
            if task.status == "ready", let why = r?.incomplete {
                Label(why + " Write to it to have it try again.", systemImage: "exclamationmark.triangle")
                    .font(.footnote).foregroundStyle(Theme.ink2)
            }
            if !files.isEmpty {
                TaskFilesList(files: files) { i in viewing = FileOpen(taskId: task.id, index: i) }
            }
            if notes > 0 {
                Text(notes == 1 ? "1 note for memory, waiting in Memory" : "\(notes) notes for memory, waiting in Memory")
                    .font(.footnote).foregroundStyle(Theme.ink2)
            }
            if task.status == "ready", (r?.addedToRepo ?? 0) > 0 {
                // The files are on its branch too, so you can still open a pull request or merge them. Same on the Mac.
                if toRepo {
                    repoButtons(task)
                } else {
                    Button("Want them in your repo?") { toRepo = true }
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(task.status == "ready" ? Theme.raised : Color.clear, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay {
            if task.status != "ready" { RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Theme.line) }
        }
    }

    /// Worktree, stop, mark as resolved and delete: what the Mac has on a task's right-click menu. The model is here too, so the
    /// message box stays one line.
    private func menu(_ task: AgentTask) -> some View {
        Menu {
            modelPicker(task)
            UsageMenuButton(agent: task.agent ?? "claude") { showUsage = true }
            if !(task.worktrees ?? []).isEmpty {
                Button("Worktree details", systemImage: "arrow.triangle.branch") { showCopy = true }
                Button("Copy branch name", systemImage: "doc.on.doc") { store.copy(task.branch, said: "Branch name copied") }
            }
            if task.busy || task.status == "working" {
                Button("Stop task", systemImage: "stop.circle") { stop(task) }
                    .disabled(repoBusy != nil)
            }
            // No fixed Ready buttons: the branch actions wait here, and the agent offers the fitting one as a next step.
            let p = plan(task)
            if !task.busy, !p.mergeable.isEmpty {
                Section {
                    if p.canOpenPr {
                        Button(p.pending.count > 1 ? "Open pull requests" : "Open pull request", systemImage: "arrow.triangle.pull") {
                            repoAct("pr", task) { await store.openPullRequest($0) }
                        }
                    }
                    Button("Merge here", systemImage: "arrow.triangle.merge") { askingMerge = true }
                    if let b = p.behind.first {
                        Button("Update from \(RepoPlan.branchName(b.baseBranch))", systemImage: "arrow.down.circle") { repoUpdate(task) }
                    }
                }
                .disabled(repoBusy != nil)
            }
            if ResolveRule.shows(task) {
                Button("Mark as resolved", systemImage: "checkmark.circle") {
                    if ResolveRule.asksFirst(task) { askingResolve = true } else { resolve(task) }
                }
                .disabled(repoBusy != nil)
            }
            Button("Delete task", systemImage: "trash", role: .destructive) { asking = true }
                .disabled(repoBusy != nil)
        } label: {
            MoreIcon()
        }
        .accessibilityLabel("More")
    }

    /// Resolving can take a while (the Mac stops the task first): the line over the message box says so, then how
    /// it went. It used to show nothing until it was done.
    private func resolve(_ task: AgentTask) {
        guard repoBusy == nil else { return }
        repoBusy = "resolve"
        withAnimation(.snappy) { repoLine = "Resolving…" }
        Task { @MainActor in
            let ok = await store.resolve(task: task)
            if ok { repoDone += 1 }
            repoBusy = nil
            await showOutcome(ok ? "Resolved" : nil)
        }
    }

    /// Stop from the ⋯ menu: the line says "Stopping…" until the Mac has taken it.
    private func stop(_ task: AgentTask) {
        guard repoBusy == nil else { return }
        repoBusy = "stop"
        withAnimation(.snappy) { repoLine = "Stopping…" }
        Task { @MainActor in
            let ok = await store.stop(task: task)
            repoBusy = nil
            await showOutcome(ok ? "Stopped" : nil)
        }
    }

    /// The same for Delete: "Deleting…" until the Mac has removed it, then back to the chat.
    private func delete(_ task: AgentTask) {
        guard repoBusy == nil else { return }
        repoBusy = "delete"
        withAnimation(.snappy) { repoLine = "Deleting…" }
        Task { @MainActor in
            let ok = await store.delete(task: task)
            repoBusy = nil
            if ok { dismiss() } else { withAnimation(.snappy) { repoLine = nil } }
        }
    }

    private func plan(_ task: AgentTask) -> RepoPlan { RepoPlan(review: review, prs: store.prs(of: task.id)) }

    /// Under a report that added files: they are on its branch too, so they can still go to the repo.
    private func repoButtons(_ task: AgentTask) -> some View {
        let p = plan(task)
        return VStack(spacing: 8) {
            if p.showsPr {
                Button { repoAct("pr", task) { await store.openPullRequest($0) } } label: {
                    if repoBusy == "pr" { ProgressView().tint(Theme.onInk) } else { Text(p.pending.count > 1 ? "Open pull requests" : "Open pull request") }
                }
                .buttonStyle(InkButton(wide: true))
            }
            if !p.mergeable.isEmpty {
                Button { askingMerge = true } label: {
                    if repoBusy == "merge" { ProgressView() } else { Text("Merge here") }
                }
                .buttonStyle(InkButton(quiet: true, wide: true))
            }
        }
        .disabled(repoBusy != nil)
    }

    private func repoAct(_ what: String, _ task: AgentTask, _ work: @escaping (AgentTask) async -> Bool) {
        guard repoBusy == nil else { return }
        repoBusy = what
        withAnimation(.snappy) { repoLine = what == "pr" ? "Opening pull request…" : "Merging…" }
        Task { @MainActor in
            let ok = await work(task)
            if ok {
                repoDone += 1
                await loadReview(task)
            }
            repoBusy = nil
            // A failure says why in the notice; a success says it here for a moment.
            await showOutcome(ok ? (what == "pr" ? "Pull request opened" : "Merged") : nil)
        }
    }

    private func repoUpdate(_ task: AgentTask) {
        guard repoBusy == nil else { return }
        repoBusy = "update"
        let base = plan(task).behind.first.map { RepoPlan.branchName($0.baseBranch) } ?? "main"
        withAnimation(.snappy) { repoLine = "Updating from \(base)…" }
        Task { @MainActor in
            let out = await store.updateFromBase(task)
            await loadReview(task)
            repoBusy = nil
            let clash = out?.clashes.count ?? 0
            await showOutcome(out == nil ? nil : clash > 0 ? "\(clash) \(clash == 1 ? "file clashes" : "files clash") with \(base)" : "Updated from \(base)")
        }
    }

    private func showOutcome(_ line: String?) async {
        withAnimation(.snappy) { repoLine = line }
        guard line != nil else { return }
        try? await Task.sleep(for: .seconds(3))
        if repoBusy == nil { withAnimation(.snappy) { repoLine = nil } }
    }

    /// Only a task with its own copy has branches to look at.
    private func loadReview(_ task: AgentTask) async {
        guard let api = store.api, !(task.worktrees ?? []).isEmpty, task.inPlace != true, !task.busy, task.status != "working" else { review = nil; return }
        review = try? await api.get("/api/tasks/\(task.id)/review")
    }

    /// The task's own model, a line in its ⋯ menu.
    private func modelPicker(_ task: AgentTask) -> ModelPicker {
        let agent = task.agent ?? "claude"
        let same = task.sessionId == nil || agent == (task.sessionAgent ?? "claude")
        return ModelPicker(
            agent: agent,
            model: task.model,
            effort: task.effort,
            note: same ? "Applies from the task’s next turn." : "Its next turn starts on \(Words.agent(agent)), with the conversation so far.",
            pick: { a, m, e in await store.set(task: task, agent: a, model: m, effort: e) },
            inMenu: true
        )
    }

}

/// Briefs you folded or opened, kept on this iPhone so a brief stays how you left it when you come back (same as
/// the Mac). Untouched, a brief is open until the task first replies, then folds to one line: by then the work is
/// what you came to read.
enum FoldedBriefs {
    static let key = "surfers.foldedBriefs"
    static let openKey = "surfers.openBriefs"
    static func contains(_ taskId: String) -> Bool {
        (UserDefaults.standard.stringArray(forKey: key) ?? []).contains(taskId)
    }
    static func opened(_ taskId: String) -> Bool {
        (UserDefaults.standard.stringArray(forKey: openKey) ?? []).contains(taskId)
    }
    /// Whether the brief shows folded: as you left it, or folded once the task has replied.
    static func folded(_ taskId: String, replied: Bool) -> Bool {
        if contains(taskId) { return true }
        if opened(taskId) { return false }
        return replied
    }
    static func set(_ taskId: String, folded: Bool) {
        save(key, taskId, folded)
        save(openKey, taskId, !folded)
    }
    private static func save(_ key: String, _ taskId: String, _ on: Bool) {
        var list = (UserDefaults.standard.stringArray(forKey: key) ?? []).filter { $0 != taskId }
        if on { list.append(taskId) }
        // Newest last, capped so deleted tasks don't pile up forever.
        UserDefaults.standard.set(Array(list.suffix(500)), forKey: key)
    }
    /// The first line with text, shown when the brief is folded.
    static func preview(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? text
    }
}

/// What the lead asked the task to do, at the top of its chat. Shown in full when the task starts; once it has
/// replied it folds to one quiet line ("Brief · …"). Tap to open or fold it. Same as the Mac's brief card.
struct BriefCard: View {
    let taskId: String
    let text: String
    var replied = false
    @State private var folded: Bool

    init(taskId: String, text: String, replied: Bool = false) {
        self.taskId = taskId
        self.text = Outside.shown(text)
        self.replied = replied
        _folded = State(initialValue: FoldedBriefs.folded(taskId, replied: replied))
    }

    var body: some View {
        if folded { quietLine } else { card }
    }

    /// Folded: one line on the chat's ground, no box.
    private var quietLine: some View {
        Button {
            withAnimation(.snappy) { folded = false }
            FoldedBriefs.set(taskId, folded: false)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "doc.text").font(.caption)
                Text("Brief · ").font(.footnote.weight(.semibold)) + Text(FoldedBriefs.preview(text)).font(.footnote)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption2.weight(.bold))
            }
            .lineLimit(1)
            .foregroundStyle(Theme.ink3)
            .frame(minHeight: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Show the brief")
        .onChange(of: taskId) { folded = FoldedBriefs.folded(taskId, replied: replied) }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(.snappy) { folded = true }
                FoldedBriefs.set(taskId, folded: true)
            } label: {
                HStack(spacing: 8) {
                    Text("Brief").font(.footnote).foregroundStyle(Theme.ink3)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.ink3)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Fold the brief")
            Text(text)
                .font(.callout)
                .foregroundStyle(Theme.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .onChange(of: taskId) { folded = FoldedBriefs.folded(taskId, replied: replied) }
    }
}

/// Top left of a task: back to the lead. The project's avatar shows the lead's unread replies plus other tasks'
/// (there's no sidebar on the phone), and a yellow dot when another task needs you.
/// The task's name pill. It reads what the back button beside it shows (a count takes room) in a view of its own:
/// read by the task screen, every step of a sibling task drew the whole screen again.
@MainActor
struct TaskNamePill: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    let action: () -> Void

    var body: some View {
        NamePill(title: task.title, status: task.status, mark: TaskSections.mark(task), crowded: BackToLead.news(store, task).shows, action: action)
    }
}

struct BackToLead: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    let back: () -> Void

    /// What's new in the rest of the project: replies and finished tasks you haven't seen, and whether another task
    /// needs you. `shows`: the button carries a mark for it, so it is wider.
    @MainActor static func news(_ store: AppStore, _ task: AgentTask) -> (count: Int, needs: Bool, shows: Bool) {
        let slice = store.index.project(task.projectId)
        let others = slice.ownTasks.filter { $0.id != task.id }
        let count = slice.leadUnread + others.reduce(0) { $0 + store.index.task($1.id).new }
        let needs = others.contains { TaskSections.needsNow($0) }
        return (count, needs, count > 0 || needs)
    }

    var body: some View {
        let project = store.project(task.projectId)
        let (count, needs, _) = Self.news(store, task)
        Button(action: back) {
            HStack(spacing: 4) {
                Image(systemName: "chevron.left").font(.body.weight(.semibold))
                // The arrow has air of its own on the right: 4pt less, so the face sits as far from it as from the count.
                if let project { ProjectAvatar(project: project, size: 24).padding(.leading, -4) }
                // What's new elsewhere in the project, after the face and not on top of it. One mark, so the title
                // keeps its room: the count, or the yellow dot when nothing is new but another task needs you.
                if count > 0 { UnreadBadge(count: count) } else if needs { NeedsDot() }
            }
            .foregroundStyle(Theme.ink)
            .padding(.trailing, count > 0 || needs ? 2 : 0)
            .chromeTextCap()
        }
        .accessibilityLabel("Back to \(project?.name ?? "the chat")\(count > 0 ? ", \(count) new" : "")\(needs ? ", another task needs you" : "")")
    }
}

/// Live pill over the task composer for app-managed background jobs. Hidden when empty.
@MainActor
struct JobsPill: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    @State private var open = false
    /// Jobs whose Stop is on its way.
    @State private var stoppingJobs: Set<String> = []

    private func elapsed(_ job: BackgroundJob, now: Date) -> String {
        let end = job.endedAt ?? (now.timeIntervalSince1970 * 1000)
        let s = max(1, Int((end - job.startedAt) / 1000))
        return s < 60 ? "\(s)s" : "\(s / 60)m" + (s % 60 > 0 ? " \(s % 60)s" : "")
    }

    var body: some View {
        let jobs = store.jobs(of: taskId)
        if !jobs.isEmpty {
            let running = jobs.filter { $0.status == "running" }
            let first = running.first ?? jobs.last!
            TimelineView(.periodic(from: .now, by: running.isEmpty ? 60 : 1)) { ctx in
                HStack {
                    Button { open = true } label: {
                        HStack(spacing: 6) {
                            if !running.isEmpty {
                                WorkDots()
                            } else {
                                Image(systemName: "terminal")
                                    .foregroundStyle(Theme.ink2)
                            }
                            Text(running.count > 1 ? "\(running.count) jobs running" : first.label)
                                .lineLimit(1)
                                .foregroundStyle(Theme.ink)
                            if running.isEmpty {
                                // Its result as a symbol: passed green check, stopped grey stop, failed red x.
                                let end = first.status == "done" ? ("checkmark.circle", "Passed", Theme.add) : first.status == "stopped" ? ("stop.circle", "Stopped", Theme.ink3) : ("xmark.circle", "Failed", Theme.del)
                                Image(systemName: end.0).foregroundStyle(end.2).accessibilityLabel(end.1)
                            } else {
                                // The longest silence among the running ones, once it is worth saying.
                                let quiet = running.map { $0.quietMs(now: ctx.date.timeIntervalSince1970 * 1000) }.max() ?? 0
                                Text(quiet > 0 ? "quiet \(BackgroundJob.quietWords(quiet))" : elapsed(first, now: ctx.date))
                                    .foregroundStyle(quiet > 0 ? Theme.wait : Theme.ink3)
                                    .monospacedDigit()
                            }
                        }
                    }
                    .buttonStyle(GlassPillPress())
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.top, 8)
            }
            .sheet(isPresented: $open) {
                NavigationStack {
                    List(jobs) { job in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text(job.label).font(.callout.weight(.semibold))
                                Spacer()
                                Text(job.status.capitalized).font(.caption).foregroundStyle(Theme.ink3)
                                if job.status == "running" {
                                    Button(stoppingJobs.contains(job.id) ? "Stopping…" : "Stop") {
                                        guard !stoppingJobs.contains(job.id) else { return }
                                        stoppingJobs.insert(job.id)
                                        Task { @MainActor in
                                            // Given back only when it failed: stopped, the row loses its button.
                                            if !(await store.stopJob(job.id)) { stoppingJobs.remove(job.id) }
                                        }
                                    }
                                    .font(.caption.weight(.semibold))
                                    .buttonStyle(.bordered)
                                    .disabled(stoppingJobs.contains(job.id))
                                }
                            }
                            Text(job.command)
                                .font(.caption.monospaced())
                                .foregroundStyle(Theme.ink2)
                            if let tail = job.tail, !tail.isEmpty {
                                Text(tail)
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(Theme.ink2)
                                    .padding(8)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .navigationTitle("Background jobs")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { Button("Done") { open = false } }
                    }
                }
                // Over the sheet: a Stop that failed said so on Home, underneath it.
                .notices()
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.bg)
            }
        }
    }
}
