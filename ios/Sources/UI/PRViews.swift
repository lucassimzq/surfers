import SwiftUI

// A pull request's own page on the phone, pushed from the PRs sheet: Checks, Files and Reviews, with Merge and
// "Ask crew" at the bottom where the thumb is, and Open, Copy and Untrack in the ⋯ menu. Like the Mac's PR workspace,
// safe things happen at once (re-run a check, untrack, open, copy) and git or host actions go to the crew as a
// message in the task (or the thread): merge, close, update from the base, fix a check, answer a review.

extension AppStore {
    /// Sends a request to the crew member that works on a task: in its chat, or as a thread reply to its bot.
    @discardableResult
    func askCrew(taskId: String, _ text: String, key: String? = nil) async -> Bool {
        guard let task = snap.tasks.first(where: { $0.id == taskId }) else { fail("That task is gone."); return false }
        let ok: Bool
        if let thId = task.threadId, let th = thread(thId) {
            ok = await reply(in: th, Groups.stepMessage(project(task.projectId)?.name ?? "", text), idempotencyKey: key)
        } else {
            ok = await message(task: task, text, idempotencyKey: key)
        }
        if ok { notice = "Sent to the crew" }
        return ok
    }

    /// Something asked of the crew about a pull request, from a page where their chat isn't on screen.
    func prTap(_ pr: PullRequest, _ what: String, _ text: String) -> Tap {
        let chat = task(pr.taskId)?.threadId.map { "th:" + $0 } ?? "t:" + pr.taskId
        var t = Tap(chat: "pr:" + pr.id, key: TapKey.pr(pr.id, what, last: lastOfYours(in: chat)), label: what) { [self] in
            await askCrew(taskId: pr.taskId, text, key: $0)
        }
        if what == "merge" { t.stale = { [self] in live.prs.first { $0.id == pr.id }?.state != "open" } }
        return t
    }

    /// The crew has this and is on it, so its button doesn't offer it again.
    func prAsking(_ pr: PullRequest, _ what: String) -> Bool { prAsked[pr.id] == what && task(pr.taskId)?.busy == true }

    /// A step tapped or an option picked in a task's own chat.
    func taskTap(_ task: AgentTask, _ label: String, key: String) -> Tap {
        Tap(chat: "t:" + task.id, key: key, label: label) { [self] in await message(task: task, label, idempotencyKey: $0) }
    }

    /// The task offers other steps by now, such as after its pull request was merged elsewhere.
    func staleStep(_ taskId: String, _ label: String) -> Bool {
        guard let t = task(taskId), t.busy != true, let steps = t.nextSteps, !steps.isEmpty else { return false }
        return !NextStep.live(steps, prs: live.prs.filter { $0.taskId == taskId }).contains { $0.label == label }
    }
}

/// Loads something from the Mac when its key changes, keeping the last answer meanwhile.
@MainActor @Observable
final class Loader<T: Decodable & Sendable> {
    var data: T?
    var error: String?
    var loading = false
    func get(_ store: AppStore, _ path: String) async {
        guard let api = store.api else { error = "Can't reach \(store.macName)"; return }
        loading = true
        defer { loading = false }
        do {
            data = try await api.get(path, as: T.self)
            error = nil
        } catch {
            if data == nil { self.error = MacAPI.why(error) }
        }
    }
}

struct PRDetailView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    /// The pull request as it was when opened; `pr` follows the Mac's state, so autofix's chip and buttons stay live.
    private let start: PullRequest
    @State private var details = Loader<PrDetails>()
    /// Every file and its diff, read once and kept while this page is open (PRFiles.swift).
    @State private var files: PRFiles?
    @State private var tab: Tab?
    @State private var untracking = false
    /// The request to the crew that is on its way ("merge", "update", or the words themselves for a comment's
    /// answer): its button says "Sending…" and no other takes a tap, so nothing is asked twice.
    @State private var asking: String?
    /// Untrack and Close ask first: one stops following the pull request, the other has the crew close it.
    @State private var confirmUntrack = false
    @State private var confirmClose = false

    /// Asks the crew once: a second tap while it goes is dropped.
    private func ask(_ id: String, _ text: String) {
        guard asking == nil else { return }
        asking = id
        Task { @MainActor in
            await store.askCrew(taskId: pr.taskId, text)
            asking = nil
        }
    }

    private func untrack() {
        Task { @MainActor in
            untracking = true
            if await store.run({ try await $0.send("POST", "/api/prs/\(pr.id)/untrack") }) {
                store.notice = "Stopped following \(pr.label)"
                dismiss()
            }
            untracking = false
        }
    }

    init(pr: PullRequest) { start = pr }

    private var pr: PullRequest { store.live.prs.first { $0.id == start.id } ?? start }

    enum Tab: String, CaseIterable { case checks = "Checks", files = "Files", reviews = "Reviews" }

    var body: some View {
        let d = details.data
        let checks = d?.checks ?? []
        let fails = checks.filter { $0.state == "fail" }
        let shown = tab ?? (fails.isEmpty && pr.checks != "fail" ? .files : .checks)
        let base = pr.base ?? files?.list?.baseBranch ?? "main"
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    head(d, base: base)
                    Picker("Show", selection: Binding(get: { shown }, set: { tab = $0 })) {
                        ForEach(Tab.allCases, id: \.self) { t in Text(label(t, d)).tag(t) }
                    }
                    .pickerStyle(.segmented)
                    if let e = d?.error ?? details.error, shown != .files { note(e) }
                    switch shown {
                    case .checks: checksList(checks, loading: d == nil && pr.number != nil)
                    case .files: filesList(base: base)
                    case .reviews: reviewsList(d)
                    }
                }
                .padding(16)
            }
            .refreshable { await load(fresh: true) }
            if pr.isOpen { bar(fails: fails, base: base) }
        }
        .screenBackground()
        .navigationTitle(pr.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .primaryAction) { menu } }
        .confirmationDialog("Stop following \(pr.label)?", isPresented: $confirmUntrack, titleVisibility: .visible) {
            Button("Untrack", role: .destructive) { untrack() }
        } message: {
            Text("It leaves Surfers and stays on the host as it is. It comes back only if a task opens one from this branch again.")
        }
        .confirmationDialog("Ask the crew to close \(pr.label)?", isPresented: $confirmClose, titleVisibility: .visible) {
            Button("Ask crew to close it", role: .destructive) { ask("close", PRView.Ask.close(pr)) }
        } message: {
            Text("The crew member gets the request in its chat and closes the pull request without merging it.")
        }
        .task(id: "\(pr.id):\(pr.checks ?? ""):\(pr.state):\(pr.headSha ?? "")") { await load(fresh: false) }
        .onAppear { if files == nil { files = PRFiles(pr: pr.id, store: store) } }
        .modifier(fresh)
        .task(id: checks.contains(where: \.isRunning)) {
            // While checks run, ask again every 20 seconds.
            guard checks.contains(where: \.isRunning) else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                await details.get(store, "/api/prs/\(pr.id)/details")
            }
        }
    }

    private func load(fresh: Bool) async {
        async let a: Void = pr.number == nil ? () : details.get(store, "/api/prs/\(pr.id)/details" + (fresh ? "?fresh=1" : ""))
        if fresh { await files?.refresh(suspect: true).value }
        await a
    }

    private func label(_ t: Tab, _ d: PrDetails?) -> String {
        switch t {
        case .checks: return d.map { $0.checks.isEmpty ? "Checks" : "Checks \($0.checks.count)" } ?? "Checks"
        case .files: return files?.list.map { "Files \($0.files.count)" } ?? "Files"
        case .reviews: return d.map { $0.reviews.count + $0.comments.count > 0 ? "Reviews \($0.reviews.count + $0.comments.count)" : "Reviews" } ?? "Reviews"
        }
    }

    private func head(_ d: PrDetails?, base: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(pr.title ?? pr.label).font(.headline).fixedSize(horizontal: false, vertical: true)
            // One line, or with large text the branch on a line of its own, so neither is squeezed.
            let big = typeSize.isAccessibilitySize
            let line = big ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
            line {
                HStack(spacing: 6) {
                    PrDot(pr: pr)
                    Text(pr.statusWord).fontWeight(.semibold).foregroundStyle(Theme.pr(pr.tone, words: true))
                }
                if let b = pr.branch { Text((big ? "" : "· ") + "\(b) → \(base)").font(.caption.monospaced()).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle) }
            }
            .font(.footnote)
            if pr.state == "open", let af = pr.autofix { AutofixChip(autofix: af) }
            // Only what the tabs under it don't say: they have the checks and the reviews.
            if pr.isOpen, let behind = d?.behindBy ?? files?.list?.behind, behind > 0, pr.mergeable != .conflicts {
                Text("\(behind) commit\(behind == 1 ? "" : "s") behind \(base)").font(.caption).foregroundStyle(Theme.ink2)
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(Theme.ink2).padding(10).frame(maxWidth: .infinity, alignment: .leading).background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.small))
    }

    // MARK: Checks

    @ViewBuilder private func checksList(_ checks: [PrCheck], loading: Bool) -> some View {
        if loading {
            WaitShapes(.files(5)).late()
        } else if checks.isEmpty {
            Text(pr.number == nil ? "Checks run once the pull request is opened." : "No checks ran on the latest commit.").font(.footnote).foregroundStyle(Theme.ink3)
        } else {
            let order = ["fail", "running", "queued", "pass", "neutral", "skipped"]
            VStack(alignment: .leading, spacing: 2) {
                Text(PRView.checkCounts(checks)).font(.caption).foregroundStyle(Theme.ink3)
                ForEach(checks.sorted { (order.firstIndex(of: $0.state) ?? 9, $0.name) < (order.firstIndex(of: $1.state) ?? 9, $1.name) }) { c in
                    CheckRowView(pr: pr, check: c, onRerun: { Task { await details.get(store, "/api/prs/\(pr.id)/details?fresh=1") } })
                }
            }
        }
    }

    // MARK: Files

    @ViewBuilder private func filesList(base: String) -> some View {
        if let files {
            FilesListView(files: files, comments: details.data?.comments ?? [], empty: pr.state == "merged" ? "Merged. The host has no files to show." : "No file changes yet.", fresh: fresh) { c in
                Task { await store.askCrew(taskId: pr.taskId, PRView.Ask.answer(pr, user: c.user, body: c.body, path: c.path, line: c.line)) }
            }
        }
    }

    private var fresh: FilesFresh { FilesFresh(files: files, taskId: pr.taskId, sig: "\(pr.headSha ?? ""):\(pr.state)") }

    // MARK: Reviews

    @ViewBuilder private func reviewsList(_ d: PrDetails?) -> some View {
        if d == nil && pr.number != nil {
            WaitShapes(.lines(5)).padding(.top, 8).late()
        } else if let d, !(d.reviews.isEmpty && d.comments.isEmpty) {
            VStack(alignment: .leading, spacing: 14) {
                if !d.reviews.isEmpty { Text(PRView.verdict(d.reviews).text).font(.caption).foregroundStyle(Theme.ink3) }
                ForEach(d.reviews) { r in
                    VStack(alignment: .leading, spacing: 5) {
                        (Text(r.user).bold() + Text(" ") + Text(Self.reviewWord(r.state)).foregroundColor(r.state == "approved" ? Theme.add : r.state == "changes" ? Theme.del : Theme.ink3).bold()).font(.footnote)
                        if let b = r.body { bubble(b) }
                        if r.state == "changes" { askButton("Ask crew to answer") { PRView.Ask.answer(pr, user: r.user, body: r.body) } }
                    }
                }
                ForEach(d.comments) { c in
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(spacing: 4) {
                            Text(c.user).bold()
                            if let p = c.path { Text("on").foregroundStyle(Theme.ink3); Text(p + (c.line.map { ":\($0)" } ?? "")).font(.caption.monospaced()).foregroundStyle(Theme.ink2).lineLimit(1).truncationMode(.head) }
                        }
                        .font(.footnote)
                        bubble(c.body)
                        askButton("Ask crew to answer") { PRView.Ask.answer(pr, user: c.user, body: c.body, path: c.path, line: c.line) }
                    }
                }
            }
        } else {
            Text("No reviews or comments yet.").font(.footnote).foregroundStyle(Theme.ink3)
        }
    }

    static func reviewWord(_ s: String) -> String {
        switch s {
        case "approved": return "approved"
        case "changes": return "asked for changes"
        case "dismissed": return "review dismissed"
        default: return "commented"
        }
    }

    private func bubble(_ text: String) -> some View {
        Text(text).font(.subheadline).padding(10).frame(maxWidth: .infinity, alignment: .leading).background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.small))
    }

    private func askButton(_ title: String, _ text: @escaping () -> String) -> some View {
        let words = text()
        return Button(asking == words ? "Sending…" : title) { ask(words, words) }
            .font(.caption.weight(.semibold))
            .foregroundStyle(Theme.work)
            .buttonStyle(.plain)
            .disabled(asking != nil)
    }

    // MARK: Bottom bar and menu

    private func bar(fails: [PrCheck], base: String) -> some View {
        let stage = pr.stage
        return HStack(spacing: 8) {
            if pr.state == "open" {
                barButton("merge", "Merge", symbol: "arrow.triangle.merge", strong: true) { PRView.Ask.merge(pr) }
                    .disabled(stage == "fail" || stage == "conflicts" || stage == "draft")
                    .opacity(stage == "fail" || stage == "conflicts" || stage == "draft" ? 0.45 : 1)
            }
            if stage == "fail" && pr.state == "open" && pr.autofixing {
                // Autofix is on it: the crew has the failing logs.
                Button {} label: {
                    HStack(spacing: 6) {
                        AutofixSpin()
                        Text("Fixing checks…")
                    }
                    // The "…" ends in empty space of its own, which put the ink 0.8pt left of the button's middle
                    // (measured at 3x in AutofixTests' shots); this puts it back on centre.
                    .offset(x: 5.0 / 6)
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered).tint(Theme.work)
                .disabled(true)
                .accessibilityLabel("Fixing checks")
            } else if stage == "fail" {
                barButton("fix", "Fix checks", symbol: "arrow.clockwise", send: { [self] _ in await fixChecks(fails); return true }) { PRView.Ask.fix(pr, nil, failing: fails) }
            } else if stage == "conflicts" {
                barButton("conflicts", "Ask crew to fix conflicts") { PRView.Ask.conflicts(pr, base: base) }
            } else if let behind = details.data?.behindBy ?? files?.list?.behind, behind > 0 {
                barButton("update", "Ask crew to update") { PRView.Ask.update(pr, base: base) }
            } else if pr.state == "untracked" {
                barButton("open", "Ask crew to open it") { "Open the pull request for \(pr.branch ?? pr.label)." }
            }
        }
        // One request to the crew at a time: a second tap used to send it again.
        .disabled(asking != nil)
        .controlSize(.large)
        .font(.subheadline.weight(.semibold))
        .lineLimit(1)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Theme.bg)
        .overlay(alignment: .top) { Theme.line.frame(height: 1) }
    }

    /// One of the bar's buttons that ask the crew: it waits two seconds with Undo, then goes once (TapButton.swift).
    private func barButton(_ what: String, _ title: String, symbol: String? = nil, strong: Bool = false, send: (@MainActor (String) async -> Bool)? = nil, _ text: @escaping () -> String) -> some View {
        let sending = store.picking(in: "pr:" + pr.id) == what
        let on = store.prAsking(pr, what)
        return TapButton(chat: "pr:" + pr.id, label: what, radius: Theme.Radius.round, height: 44, tap: {
            let t = store.prTap(pr, what, text())
            store.tap(send.map { Tap(chat: t.chat, key: t.key, label: t.label, stale: t.stale, send: $0) } ?? t)
        }) { look in
            HStack(spacing: 6) {
                if let symbol { Image(systemName: symbol) }
                Text(sending ? "Sending…" : on ? "Asked the crew" : title)
            }
            .foregroundStyle(look == .wait ? Theme.ink2 : strong || look == .fill ? Theme.onInk : Theme.ink)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background { look == .wait ? Theme.edge : strong || look == .fill ? Theme.ink : Theme.hover }
            .clipShape(Capsule())
            .contentShape(Capsule())
        }
        .disabled(on)
    }

    /// Fix checks, as on the Mac: the task gets the failing logs now and autofix's count starts over. With no copy
    /// of its branch left on the Mac ({ started: false }), or an older Mac without the route, ask the crew in words.
    private func fixChecks(_ fails: [PrCheck]) async {
        struct Started: Decodable { let started: Bool }
        guard let api = store.api else { store.fail("Can't reach \(store.macName)"); return }
        let started: Bool
        do {
            let r: Started = try await api.call("POST", "/api/prs/\(pr.id)/fix")
            started = r.started
        } catch {
            started = false
        }
        if started { store.notice = "Fixing checks on \(pr.label)" } else { await store.askCrew(taskId: pr.taskId, PRView.Ask.fix(pr, nil, failing: fails)) }
    }

    /// The ⋯ menu's autofix item: off or back on for this pull request only.
    private func setAutofix(off: Bool) async {
        struct Note: Decodable { let note: String }
        guard let api = store.api else { store.fail("Can't reach \(store.macName)"); return }
        do {
            let r: Note = try await api.call("POST", "/api/prs/\(pr.id)/autofix", body: ["off": off])
            store.notice = r.note
        } catch {
            store.fail(MacAPI.why(error))
        }
    }

    private var menu: some View {
        let url = URL(string: pr.url).flatMap { $0.scheme == "https" ? $0 : nil }
        return Menu {
            if let url {
                Button(pr.state == "untracked" ? "Create in browser" : "Open in browser", systemImage: "safari") { openURL(url) }
                Button("Copy link", systemImage: "link") { store.copy(pr.url, said: "Link copied") }
            }
            if let b = pr.branch { Button("Copy branch name", systemImage: "doc.on.doc") { store.copy(b, said: "Branch name copied") } }
            Divider()
            Button("Untrack…", systemImage: "eye.slash") { confirmUntrack = true }
            if pr.state == "open" && pr.number != nil {
                let off = pr.autofixOff == true
                Button(PRView.autofixMenuTitle(pr), systemImage: off ? "wand.and.stars" : "wand.and.stars.inverse") { Task { await setAutofix(off: !off) } }
            }
            if pr.state == "open" {
                Button("Ask crew to close it…", systemImage: "xmark.circle") { confirmClose = true }
            }
        } label: {
            MoreIcon()
        }
        .accessibilityLabel("More")
        .disabled(untracking || asking != nil)
    }
}

/// One check: its icon, name and time, Re-run for an Actions job, and for a failed one the end of its log.
struct CheckRowView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let pr: PullRequest
    let check: PrCheck
    let onRerun: () -> Void
    @State private var open = false
    @State private var log: String?
    @State private var busy = false
    /// Ask crew to fix it is on its way.
    @State private var asking = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                icon
                Button { withAnimation(.snappy) { open.toggle() } } label: {
                    Text(check.name).font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                Text(check.took()).font(.caption.monospacedDigit()).foregroundStyle(Theme.ink3)
                if check.job != nil && !check.isRunning {
                    Button(busy ? "Starting…" : "Re-run") { Task { await rerun() } }.font(.caption.weight(.semibold)).buttonStyle(.bordered).controlSize(.mini).disabled(busy)
                }
            }
            if open && check.state == "fail" {
                if check.job != nil {
                    Text(log ?? "Reading the log…").font(.caption2.monospaced()).foregroundStyle(Theme.ink2).padding(9).frame(maxWidth: .infinity, alignment: .leading).background(Theme.raised, in: RoundedRectangle(cornerRadius: 8)).textSelection(.enabled)
                } else if let s = check.summary {
                    Text(s).font(.caption).foregroundStyle(Theme.ink3)
                }
                HStack(spacing: 12) {
                    if let u = check.url, let url = URL(string: u), url.scheme == "https" { Button("Full log") { openURL(url) }.font(.caption.weight(.semibold)).buttonStyle(.plain) }
                    if pr.state == "open" {
                        Button(asking ? "Sending…" : "Ask crew to fix it") {
                            guard !asking else { return }
                            asking = true
                            Task { @MainActor in
                                await store.askCrew(taskId: pr.taskId, PRView.Ask.fix(pr, check, failing: []))
                                asking = false
                            }
                        }
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.work).buttonStyle(.plain).disabled(asking)
                    }
                }
            }
        }
        .padding(.vertical, 6)
        .onAppear { if check.state == "fail" { open = true } }
        .task(id: open) {
            guard open, check.state == "fail", let job = check.job, log == nil, let api = store.api else { return }
            struct LogText: Decodable { let text: String }
            do { log = try await api.get("/api/prs/\(pr.id)/checks/\(job)/log", as: LogText.self).text } catch { log = MacAPI.why(error) }
        }
    }

    @ViewBuilder private var icon: some View {
        switch check.state {
        case "running": WaitMark(size: 12).foregroundStyle(Theme.wait).frame(width: 16)
        case "pass": Image(systemName: "checkmark").foregroundStyle(Theme.add).frame(width: 16)
        case "fail": Image(systemName: "xmark").foregroundStyle(Theme.del).frame(width: 16)
        case "queued": Image(systemName: "clock").foregroundStyle(Theme.wait).frame(width: 16)
        default: Image(systemName: "minus").foregroundStyle(Theme.ink3).frame(width: 16)
        }
    }

    private func rerun() async {
        guard let job = check.job else { return }
        busy = true
        if await store.run({ try await $0.send("POST", "/api/prs/\(pr.id)/checks/\(job)/rerun") }) {
            store.notice = "Running \"\(check.name)\" again"
            onRerun()
        }
        busy = false
    }
}

/// Keeps a pull request's files up to date while it, or one of its files, is on screen: when it changes, every ten
/// seconds while its crew member works on it, and when you come back to the app.
struct FilesFresh: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var phase
    let files: PRFiles?
    let taskId: String
    let sig: String

    func body(content: Content) -> some View {
        let busy = store.task(taskId)?.busy == true
        content
            .task(id: "\(sig)|\(files == nil)") { files?.sync(sig) }
            .task(id: busy) {
                guard busy else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(10))
                    if !Task.isCancelled { files?.refresh() }
                }
            }
            // Its last edits, once it stops.
            .onChange(of: busy) { _, now in if !now { files?.refresh(suspect: true) } }
            .onChange(of: phase) { _, now in if now == .active { files?.refresh(suspect: true) } }
    }
}

/// Changed files grouped by folder; a tap opens that file's diff, from which the others are one tap away.
struct FilesListView: View {
    let files: PRFiles
    let comments: [PrComment]
    let empty: String
    var fresh: FilesFresh?
    var ask: ((PrComment) -> Void)? = nil
    /// You saw it wait, so its numbers count up as they come. Else they are simply there.
    @State private var waited = false

    var body: some View {
        if files.list == nil {
            if let e = files.error {
                WaitFailed(why: e) { await files.refresh().value }
            } else {
                WaitShapes(.files(6)).late().onAppear { waited = true }
            }
        } else if files.ordered.isEmpty {
            Text(empty).font(.footnote).foregroundStyle(Theme.ink3)
        } else {
            let notes = Dictionary(grouping: comments.filter { $0.path != nil }, by: { $0.path! }).mapValues(\.count)
            LazyVStack(alignment: .leading, spacing: 2) {
                FilesSum(files: files.ordered, counts: waited)
                if let n = files.list?.uncommitted, n > 0 { Text("\(n) not committed yet").font(.caption).foregroundStyle(Theme.ink3) }
                ForEach(files.groups, id: \.folder) { g in
                    if !g.folder.isEmpty { Text(PRView.shortDir(g.folder)).font(.caption).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle).padding(.top, 8) }
                    ForEach(g.files) { f in
                        NavigationLink {
                            FileDiffView(files: files, path: f.path, comments: comments, fresh: fresh, ask: ask)
                        } label: {
                            FileRow(file: f, notes: notes[f.path] ?? 0)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }
}

/// How much changed in all: how many files, lines added and lines removed.
private struct FilesSum: View {
    let files: [ChangeFile]
    let counts: Bool
    @State private var here = false

    var body: some View {
        let on = here || !counts
        let added = files.reduce(0) { $0 + $1.added }, removed = files.reduce(0) { $0 + $1.removed }
        HStack(spacing: 8) {
            HStack(spacing: 4) {
                RollingText(on ? files.count : 0)
                Text(files.count == 1 ? "file" : "files")
            }
            .foregroundStyle(Theme.ink3)
            if added > 0 { RollingText("\(on ? added : 0)").modifier(Signed("+")).foregroundStyle(Theme.add) }
            if removed > 0 { RollingText("\(on ? removed : 0)").modifier(Signed("\u{2212}")).foregroundStyle(Theme.del) }
        }
        .font(.caption)
        .padding(.bottom, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(files.count) \(files.count == 1 ? "file" : "files"), \(added) lines added, \(removed) removed")
        .task { here = true }
    }

    /// The sign stands still while the number after it rolls.
    private struct Signed: ViewModifier {
        let sign: String
        init(_ sign: String) { self.sign = sign }
        func body(content: Content) -> some View { HStack(spacing: 0) { Text(sign); content } }
    }
}

/// A changed file in the list: its status as a plain coloured letter (no badge, owner's pick 2026-12-06, same as the
/// Mac), name, comment count and +/− counts. The letter sits in a fixed 16pt column so names line up;
/// FileRowCentreTests measures that its ink is centred in that column and in the row.
struct FileRow: View {
    let file: ChangeFile
    var notes = 0

    static func tint(_ status: String?) -> Color { status == "A" ? Theme.add : status == "D" ? Theme.del : status == "R" ? Theme.ink2 : Theme.waitInk }
    static let letterColumn: CGFloat = 16
    static let words = ["A": "Added", "M": "Changed", "D": "Deleted", "R": "Renamed"]

    var body: some View {
        HStack(spacing: 8) {
            let letter = file.status ?? "M"
            CentredLetter(letter: letter).fill(Self.tint(file.status))
                .frame(width: Self.letterColumn, height: Self.letterColumn)
                .accessibilityLabel(Self.words[letter] ?? letter)
            Text(file.name).font(.subheadline).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
            if notes > 0 { Label("\(notes)", systemImage: "bubble.left").font(.caption2).foregroundStyle(Theme.ink2) }
            if file.added > 0 { Text("+\(file.added)").font(.caption.monospacedDigit()).foregroundStyle(Theme.add) }
            if file.removed > 0 { Text("−\(file.removed)").font(.caption.monospacedDigit()).foregroundStyle(Theme.del) }
            Image(systemName: "chevron.right").font(.caption2).foregroundStyle(Theme.ink3)
        }
        .padding(.vertical, 7)
        .contentShape(Rectangle())
    }
}

/// A letter drawn as its glyph outline (caption2 bold), centred by the outline's own bounds both ways. As Text, SF's
/// side-bearings and line metrics left D and R up to a third of a point right and every capital 0.2pt high; the
/// message box's round icons are drawn as shapes for the same reason.
struct CentredLetter: Shape {
    let letter: String

    func path(in rect: CGRect) -> Path {
        let font = UIFont.systemFont(ofSize: UIFont.preferredFont(forTextStyle: .caption2).pointSize, weight: .bold) as CTFont
        var chars = Array(letter.utf16)
        var glyphs = [CGGlyph](repeating: 0, count: chars.count)
        guard chars.count == 1, CTFontGetGlyphsForCharacters(font, &chars, &glyphs, 1),
              let outline = CTFontCreatePathForGlyph(font, glyphs[0], nil) else { return Path() }
        let box = outline.boundingBoxOfPath
        // Glyph outlines are y-up; flip, then put the outline's centre on the rect's centre.
        var t = CGAffineTransform(translationX: rect.midX - box.midX, y: rect.midY + box.midY).scaledBy(x: 1, y: -1)
        return Path(outline.copy(using: &t) ?? outline)
    }
}

/// One file's diff, comments under their lines, long lines wrapped. ⌃ and ⌄ at the top go to the file before and after,
/// as in Mail; each keeps your place while the pull request is open.
struct FileDiffView: View {
    let files: PRFiles
    let comments: [PrComment]
    var fresh: FilesFresh?
    var ask: ((PrComment) -> Void)?
    @State private var path: String
    /// The line at the top, once you scrolled.
    @State private var top: Int?
    /// The file that is already at its place, so its first line coming back into view doesn't move you.
    @State private var placed: String?
    /// A look for changes has taken a moment: only then "Updating…" takes the place of the heading's words.
    @State private var late = false

    init(files: PRFiles, path: String, comments: [PrComment], fresh: FilesFresh? = nil, ask: ((PrComment) -> Void)? = nil) {
        self.files = files
        self.comments = comments
        self.fresh = fresh
        self.ask = ask
        _path = State(initialValue: path)
    }

    var body: some View {
        let at = files.ordered.firstIndex { $0.path == path }
        let old = files.isOld(path)
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if let at { head(files.ordered[at], old: old).id(-1) }
                    content(old: old) { line in proxy.scrollTo(line, anchor: .top) }
                }
                .scrollTargetLayout()
                .padding(.bottom, 24)
            }
            .scrollPosition(id: $top, anchor: .top)
            .id(path)
        }
        .screenBackground()
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    if let at, files.ordered.count > 1 { Text("\(at + 1) of \(files.ordered.count)").font(.caption2.monospacedDigit()).foregroundStyle(Theme.ink3) }
                }
                .accessibilityElement(children: .combine)
            }
            if files.ordered.count > 1 {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button { step(-1) } label: { CentredSymbol("chevron.up", size: 16, weight: .medium) }
                        .accessibilityLabel("Previous file").disabled((at ?? 0) == 0)
                    Button { step(1) } label: { CentredSymbol("chevron.down", size: 16, weight: .medium) }
                        .accessibilityLabel("Next file").disabled((at ?? 0) >= files.ordered.count - 1)
                }
            }
        }
        .modifier(fresh ?? FilesFresh(files: nil, taskId: "", sig: ""))
        .task(id: old) {
            late = false
            guard old, (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
            late = true
        }
        .onChange(of: path, initial: true) {
            files.showing = path
            files.open(path)
        }
        .onDisappear {
            leave()
            files.showing = nil
        }
    }

    private var name: String { path.split(separator: "/").last.map(String.init) ?? path }

    /// The file n before or after this one. This one's place is kept for coming back.
    private func step(_ n: Int) {
        let all = files.ordered
        guard let at = all.firstIndex(where: { $0.path == path }), all.indices.contains(at + n) else { return }
        leave()
        path = all[at + n].path
    }

    private func leave() {
        if let top { files.places[path] = top }
        top = nil
    }

    private func head(_ f: ChangeFile, old: Bool) -> some View {
        HStack(spacing: 8) {
            Text(PRView.shortDir(f.folder)).lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
            if files.error != nil {
                Button("Couldn’t check. Try again") { files.refresh() }.foregroundStyle(Theme.del).buttonStyle(.plain)
            } else if old, late {
                Text("Updating…")
            } else if f.status == "A" || f.status == "D" {
                Text(f.status == "A" ? "New file" : "Deleted")
            }
            if f.added > 0 { Text("+\(f.added)").monospacedDigit().foregroundStyle(Theme.add) }
            if f.removed > 0 { Text("−\(f.removed)").monospacedDigit().foregroundStyle(Theme.del) }
        }
        .font(.caption)
        .foregroundStyle(Theme.ink3)
        .padding(.horizontal, 16)
        .frame(minHeight: 32)
    }

    /// To where you left this file. Called as its first line is laid out: any sooner and there is nothing to scroll to.
    private func place(_ go: @escaping @MainActor (Int) -> Void) {
        guard placed != path else { return }
        placed = path
        if let line = files.places[path] { Task { @MainActor in go(line) } }
    }

    @ViewBuilder private func content(old: Bool, go: @escaping @MainActor (Int) -> Void) -> some View {
        if let d = files.diffs[path] {
            if d.binary {
                said("A binary file. Open it on the \(Desktop.word) to look at it.")
            } else if d.rows.isEmpty {
                let f = files.file(path)
                said(files.list?.source == "host" && f?.patch == nil && (f?.added ?? 0) + (f?.removed ?? 0) > 0 ? "The host doesn’t send changes this long. Open the pull request in the browser to see them." : "No line changes in this file.")
            } else {
                let whole = DiffRow.whole(d.rows)
                let mine = comments.filter { $0.path == path }
                ForEach(d.rows) { r in
                    VStack(alignment: .leading, spacing: 0) {
                        DiffRowView(row: r, whole: whole)
                        if !mine.isEmpty { ForEach(PRView.comments(at: r.line, mine)) { c in note(c) } }
                    }
                    // It may not be the file's changes any more: it steps back until the new ones are here.
                    .opacity(old ? 0.45 : 1)
                    .animation(.easeOut(duration: 0.14).delay(old ? 0.25 : 0), value: old)
                    .onAppear { if r.id == d.rows.first?.id { place(go) } }
                }
                if d.truncated { said("This file is long, so only its first part is here. Open it on the \(Desktop.word) to see all of it.") }
            }
        } else if let e = files.failed[path] ?? (files.list == nil ? files.error : nil) {
            WaitFailed(why: e) { files.open(path) }.padding(24)
        } else {
            WaitShapes(.code).frame(height: 420).padding(16).late()
        }
    }

    private func said(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(Theme.ink2).multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(24)
    }

    private func note(_ c: PrComment) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(c.user).font(.caption.bold())
            Text(c.body).font(.footnote).fixedSize(horizontal: false, vertical: true)
            if let ask { Button("Ask crew to answer") { ask(c) }.font(.caption.weight(.semibold)).foregroundStyle(Theme.work).buttonStyle(.plain).padding(.top, 2) }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.small))
        .padding(.leading, DiffRowView.gutter)
        .padding(.trailing, 16)
        .padding(.vertical, 6)
    }
}

/// A row of a diff, as on the Mac: one line number (the new one, or the old one on a removed line), the sign, and the
/// code, wrapped. Unchanged lines get a faint zebra band on every other line (owner's pick 2026-12-06, same as the Mac's
/// .df-line.z). A file that is all new, or gone, is plain code with a thin edge instead of a wall of one colour.
struct DiffRowView: View {
    let row: DiffRow
    let whole: DiffLine.Kind?
    static let gutter: CGFloat = 54
    /// One line longer than this (a minified file) is cut, with how much more there is.
    private static let long = 2000

    var body: some View {
        let l = row.line
        if row.kind == .gap {
            Text(row.text).font(.caption2).foregroundStyle(Theme.ink3).lineLimit(1)
                .padding(.leading, Self.gutter).padding(.trailing, 16)
                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text("\(l.newNo ?? l.oldNo ?? 0)").fixedSize().frame(width: 36, alignment: .trailing).foregroundStyle(Theme.ink4)
                Text(whole != nil ? "" : l.kind == .add ? "+" : l.kind == .del ? "−" : "").fixedSize().frame(width: Self.gutter - 36).foregroundStyle(l.kind == .add ? Theme.add : Theme.del)
                    .accessibilityLabel(l.kind == .add ? "added" : l.kind == .del ? "removed" : "")
                Text(words).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.caption2.monospaced())
            // A wrapped line's rows are as far apart as two lines are.
            .lineSpacing(4)
            .padding(.vertical, 2)
            .padding(.trailing, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(ground)
            .overlay(alignment: .leading) { if let whole { (whole == .add ? Theme.add : Theme.del).opacity(0.55).frame(width: 3) } }
        }
    }

    private var words: String {
        let t = row.text
        if t.isEmpty { return " " }
        guard t.utf8.count > Self.long else { return t }
        return t.prefix(Self.long) + "… \((t.count - Self.long).formatted()) more characters"
    }

    private var ground: Color {
        if whole != nil { return .clear }
        switch row.line.kind {
        case .add: return Theme.add.opacity(0.12)
        case .del: return Theme.del.opacity(0.12)
        default: return PRView.zebra(row.line) ? Theme.ink.opacity(0.035) : .clear
        }
    }
}

/// Work in a task's copy that no pull request has yet: its files, and a button to ask for one.
struct LocalChangesView: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    let repo: RepoChanges
    @State private var files: PRFiles?

    private var fresh: FilesFresh { FilesFresh(files: files, taskId: taskId, sig: repo.branch ?? "") }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(repo.folderName): not in a pull request yet").font(.headline)
                        Text([repo.branch.map { "\($0) → \(repo.baseBranch)" }, repo.behind.map { "\($0) behind \(repo.baseBranch)" }].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(Theme.ink3)
                    }
                    if let files { FilesListView(files: files, comments: [], empty: "No file changes yet.", fresh: fresh) }
                }
                .padding(16)
            }
            if repo.inPlace != true {
                Button { Task { await store.askCrew(taskId: taskId, PRView.Ask.openPr(folder: repo.folderName)) } } label: { Text("Ask crew to open a PR").frame(maxWidth: .infinity) }
                    .buttonStyle(InkButton(wide: true))
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .overlay(alignment: .top) { Theme.line.frame(height: 1) }
            }
        }
        .screenBackground()
        .navigationTitle(repo.folderName)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { if files == nil { files = PRFiles(task: taskId, repo: repo, store: store) } }
        .modifier(fresh)
    }
}


/// Autofix's chip on a pull request, as the Mac's: amber with a spinner while fixing, a quiet outline once it pushed a
/// fix, red when it stopped, with why (or the failing checks) on a line under it.
struct AutofixChip: View {
    let autofix: PrAutofix
    /// How much of the spinner's ring is drawn; tests draw it whole to measure its centre.
    var arc: CGFloat = 0.72

    var body: some View {
        let look = PRView.autofixLabel(autofix)
        let colour = look.tone == "wait" ? Theme.waitInk : look.tone == "fail" ? Theme.del : Theme.ink2
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                if autofix.state == "fixing" { AutofixSpin(arc: arc).foregroundStyle(Theme.wait) }
                Text(look.text)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(colour)
            .padding(.horizontal, 9)
            .frame(height: 22)
            .background {
                if look.tone == "quiet" {
                    Capsule().strokeBorder(Theme.line, lineWidth: 1)
                } else {
                    Capsule().fill((look.tone == "wait" ? Theme.wait : Theme.del).opacity(0.14))
                }
            }
            if let tip = look.tip {
                Text(tip).font(.caption).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A small ring that turns, drawn as a symmetric shape so it sits exactly centred (ProgressView's mini size isn't).
struct AutofixSpin: View {
    var size: CGFloat = 10
    var arc: CGFloat = 0.72
    @State private var turning = false
    /// Screenshot tests draw every spinner as a still, whole ring, so its centre can be measured in the shot.
    @MainActor static var still = false

    var body: some View {
        Circle()
            .trim(from: 0, to: Self.still ? 1 : arc)
            .stroke(style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
            .frame(width: size, height: size)
            .rotationEffect(.degrees(turning ? 360 : 0))
            .animation(.linear(duration: 0.9).repeatForever(autoreverses: false), value: turning)
            .onAppear { turning = !Self.still }
            .accessibilityHidden(true)
    }
}
