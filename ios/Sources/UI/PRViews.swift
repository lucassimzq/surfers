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
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    /// The pull request as it was when opened; `pr` follows the Mac's state, so autofix's chip and buttons stay live.
    private let start: PullRequest
    @State private var details = Loader<PrDetails>()
    @State private var changes = Loader<RepoChanges>()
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
        let base = pr.base ?? changes.data?.baseBranch ?? "main"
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
        .task(id: "\(pr.id):\(pr.checks ?? ""):\(pr.state)") { await load(fresh: false) }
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
        async let b: Void = changes.get(store, "/api/prs/\(pr.id)/changes")
        _ = await (a, b)
    }

    private func label(_ t: Tab, _ d: PrDetails?) -> String {
        switch t {
        case .checks: return d.map { $0.checks.isEmpty ? "Checks" : "Checks \($0.checks.count)" } ?? "Checks"
        case .files: return changes.data.map { "Files \($0.files.count)" } ?? "Files"
        case .reviews: return d.map { $0.reviews.count + $0.comments.count > 0 ? "Reviews \($0.reviews.count + $0.comments.count)" : "Reviews" } ?? "Reviews"
        }
    }

    private func head(_ d: PrDetails?, base: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(pr.title ?? pr.label).font(.headline).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 6) {
                PrDot(pr: pr)
                Text(pr.statusWord).fontWeight(.semibold).foregroundStyle(Theme.pr(pr.tone, words: true))
                if let b = pr.branch { Text("· \(b) → \(base)").font(.caption.monospaced()).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle) }
            }
            .font(.footnote)
            if pr.state == "open", let af = pr.autofix { AutofixChip(autofix: af) }
            let behind = d?.behindBy ?? changes.data?.behind
            let verdict = PRView.verdict(d?.reviews ?? [])
            VStack(alignment: .leading, spacing: 3) {
                if let d, !d.checks.isEmpty { line(d.checks.contains { $0.state == "fail" } ? "xmark" : d.checks.contains(where: \.isRunning) ? "clock" : "checkmark", PRView.checkCounts(d.checks)) }
                if d != nil { line("person", verdict.text) }
                if pr.mergeable == .conflicts { line("exclamationmark.triangle", "Has conflicts with \(base)") } else if let behind, behind > 0 { line("arrow.down", "\(behind) behind \(base)") }
                if let n = changes.data?.uncommitted, n > 0 { line("pencil", "\(n) not committed yet") }
            }
            .font(.caption)
            .foregroundStyle(Theme.ink2)
        }
    }

    private func line(_ icon: String, _ text: String) -> some View {
        Label(text, systemImage: icon).labelStyle(.titleAndIcon)
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(Theme.ink2).padding(10).frame(maxWidth: .infinity, alignment: .leading).background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.small))
    }

    // MARK: Checks

    @ViewBuilder private func checksList(_ checks: [PrCheck], loading: Bool) -> some View {
        if loading {
            ProgressView().frame(maxWidth: .infinity).padding(.top, 20)
        } else if checks.isEmpty {
            Text(pr.number == nil ? "Checks run once the pull request is opened." : "No checks ran on the latest commit.").font(.footnote).foregroundStyle(Theme.ink3)
        } else {
            let order = ["fail", "running", "queued", "pass", "neutral", "skipped"]
            VStack(alignment: .leading, spacing: 2) {
                ForEach(checks.sorted { (order.firstIndex(of: $0.state) ?? 9, $0.name) < (order.firstIndex(of: $1.state) ?? 9, $1.name) }) { c in
                    CheckRowView(pr: pr, check: c, onRerun: { Task { await details.get(store, "/api/prs/\(pr.id)/details?fresh=1") } })
                }
            }
        }
    }

    // MARK: Files

    @ViewBuilder private func filesList(base: String) -> some View {
        if let c = changes.data {
            FilesListView(files: c.files, comments: details.data?.comments ?? [], empty: pr.state == "merged" ? "Merged. The host has no files to show." : "No file changes yet.") { f in
                if c.source == "host" { return DiffText(diff: f.patch ?? "", binary: f.patch == nil && f.added + f.removed == 0) }
                guard let api = store.api else { throw URLError(.notConnectedToInternet) }
                return try await api.get("/api/prs/\(pr.id)/file?" + MacAPI.query(["path": f.path]))
            } ask: { c in Task { await store.askCrew(taskId: pr.taskId, PRView.Ask.answer(pr, user: c.user, body: c.body, path: c.path, line: c.line)) } }
        } else if let e = changes.error {
            note(e)
        } else {
            ProgressView().frame(maxWidth: .infinity).padding(.top, 20)
        }
    }

    // MARK: Reviews

    @ViewBuilder private func reviewsList(_ d: PrDetails?) -> some View {
        if d == nil && pr.number != nil {
            ProgressView().frame(maxWidth: .infinity).padding(.top, 20)
        } else if let d, !(d.reviews.isEmpty && d.comments.isEmpty) {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(d.reviews) { r in
                    VStack(alignment: .leading, spacing: 5) {
                        (Text(r.user).bold() + Text(" ") + Text(Self.reviewWord(r.state)).foregroundColor(r.state == "approved" ? Theme.add : r.state == "changes" ? Theme.del : Theme.ink3).bold()).font(.footnote)
                        if let b = r.body { bubble(b) }
                        if r.state == "changes" { askButton("Ask crew: answer") { PRView.Ask.answer(pr, user: r.user, body: r.body) } }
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
                        askButton("Ask crew: answer") { PRView.Ask.answer(pr, user: c.user, body: c.body, path: c.path, line: c.line) }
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
                barButton("merge", "Merge", symbol: "arrow.triangle.merge", tint: Theme.add, strong: true) { PRView.Ask.merge(pr) }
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
                barButton("conflicts", "Ask crew: fix conflicts") { PRView.Ask.conflicts(pr, base: base) }
            } else if let behind = details.data?.behindBy ?? changes.data?.behind, behind > 0 {
                barButton("update", "Ask crew: update") { PRView.Ask.update(pr, base: base) }
            } else if pr.state == "untracked" {
                barButton("open", "Ask crew: open it") { "Open the pull request for \(pr.branch ?? pr.label)." }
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
    private func barButton(_ what: String, _ title: String, symbol: String? = nil, tint: Color = Theme.work, strong: Bool = false, send: (@MainActor (String) async -> Bool)? = nil, _ text: @escaping () -> String) -> some View {
        let sending = store.picking(in: "pr:" + pr.id) == what
        let on = store.prAsking(pr, what)
        return TapButton(chat: "pr:" + pr.id, label: what, radius: 25, height: 50, tap: {
            let t = store.prTap(pr, what, text())
            store.tap(send.map { Tap(chat: t.chat, key: t.key, label: t.label, stale: t.stale, send: $0) } ?? t)
        }) { look in
            HStack(spacing: 6) {
                if let symbol { Image(systemName: symbol) }
                Text(sending ? "Sending…" : on ? "Asked the crew" : title)
            }
            .foregroundStyle(look == .wait ? Theme.ink2 : strong || look == .fill ? Color.white : tint)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background { if look == .wait { Theme.edge } else if strong || look == .fill { tint } else { tint.opacity(0.15) } }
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
            CentredSymbol("ellipsis.circle", size: 17).accessibilityLabel("More")
        }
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
    /// Ask crew: fix it is on its way.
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
                        Button(asking ? "Sending…" : "Ask crew: fix it") {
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
        case "running": ProgressView().controlSize(.mini).frame(width: 16)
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

/// Changed files grouped by folder; a tap opens that file's diff.
struct FilesListView: View {
    let files: [ChangeFile]
    let comments: [PrComment]
    let empty: String
    let diff: (ChangeFile) async throws -> DiffText
    var ask: ((PrComment) -> Void)? = nil

    var body: some View {
        if files.isEmpty {
            Text(empty).font(.footnote).foregroundStyle(Theme.ink3)
        } else {
            let groups = Dictionary(grouping: files, by: \.folder).sorted { $0.key < $1.key }
            VStack(alignment: .leading, spacing: 2) {
                ForEach(groups, id: \.key) { g in
                    if !g.key.isEmpty { Text(g.key).font(.caption).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.head).padding(.top, 8) }
                    ForEach(g.value) { f in
                        NavigationLink {
                            FileDiffView(file: f, comments: comments.filter { $0.path == f.path }, load: diff, ask: ask)
                        } label: {
                            FileRow(file: f, notes: comments.filter { $0.path == f.path }.count)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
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
            Text(file.name).font(.subheadline).foregroundStyle(Theme.ink).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            if notes > 0 { Label("\(notes)", systemImage: "bubble.left").font(.caption2).foregroundStyle(Theme.waitInk) }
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

/// One file's diff, comments under their lines. Long lines scroll sideways inside the diff.
struct FileDiffView: View {
    let file: ChangeFile
    let comments: [PrComment]
    let load: (ChangeFile) async throws -> DiffText
    var ask: ((PrComment) -> Void)? = nil
    @State private var text: DiffText?
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.ink2).padding(16)
                } else if let text {
                    if text.binary == true {
                        Text("A binary file. Open it on the \(Desktop.word) to look at it.").font(.footnote).foregroundStyle(Theme.ink2).padding(16)
                    } else {
                        let lines = PRView.parse(text.diff)
                        ScrollView(.horizontal) {
                            LazyVStack(alignment: .leading, spacing: 0) {
                                ForEach(lines) { l in
                                    row(l)
                                    ForEach(PRView.comments(at: l, comments)) { c in note(c) }
                                }
                            }
                            .padding(.vertical, 6)
                        }
                        if text.truncated == true { Text("Cut at 160 KB.").font(.caption).foregroundStyle(Theme.ink3).padding(16) }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
                }
            }
        }
        .screenBackground()
        .navigationTitle(file.name)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: file.path) {
            do { text = try await load(file) } catch { self.error = MacAPI.why(error) }
        }
    }

    /// Rows are at least 18pt; unchanged lines get a faint zebra band on every other line so the eye keeps its line,
    /// while added and removed lines keep their tint (owner's pick 2026-12-06, same as the Mac's .df-line.z).
    private func row(_ l: DiffLine) -> some View {
        let sign = l.kind == .add ? "+" : l.kind == .del ? "−" : " "
        let bg: Color = l.kind == .add ? Theme.add.opacity(0.13) : l.kind == .del ? Theme.del.opacity(0.12) : l.kind == .hunk ? Theme.raised : PRView.zebra(l) ? Theme.ink.opacity(0.035) : .clear
        return HStack(spacing: 6) {
            // Number and sign never give way to a long line (they used to squeeze to nothing, shifting the code left).
            Text(l.kind == .hunk || l.kind == .meta ? "" : "\(l.kind == .del ? l.oldNo ?? 0 : l.newNo ?? 0)").fixedSize().frame(width: 34, alignment: .trailing).foregroundStyle(Theme.ink3)
            Text(sign).fixedSize().foregroundStyle(l.kind == .add ? Theme.add : l.kind == .del ? Theme.del : Theme.ink3)
            Text(l.text.isEmpty ? " " : l.text).foregroundStyle(l.kind == .hunk ? Theme.ink3 : Theme.ink).fixedSize()
        }
        .font(.caption2.monospaced())
        .padding(.trailing, 12)
        .frame(maxWidth: .infinity, minHeight: 18, alignment: .leading)
        .background(bg)
    }

    private func note(_ c: PrComment) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(c.user).font(.caption.bold())
            Text(c.body).font(.footnote).fixedSize(horizontal: false, vertical: true)
            if let ask { Button("Ask crew: answer") { ask(c) }.font(.caption.weight(.semibold)).foregroundStyle(Theme.work).buttonStyle(.plain) }
        }
        .padding(9)
        .frame(width: 300, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 9))
        .overlay(alignment: .leading) { Theme.wait.frame(width: 3) }
        .padding(.leading, 44)
        .padding(.vertical, 4)
    }
}

/// Work in a task's copy that no pull request has yet: its files, and a button to ask for one.
struct LocalChangesView: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    let repo: RepoChanges

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(repo.folderName): not in a pull request yet").font(.headline)
                        Text([repo.branch.map { "\($0) → \(repo.baseBranch)" }, repo.uncommitted.map { "\($0) not committed" }, repo.behind.map { "\($0) behind \(repo.baseBranch)" }].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(Theme.ink3)
                    }
                    FilesListView(files: repo.files, comments: [], empty: "No file changes yet.") { f in
                        guard let api = store.api else { throw URLError(.notConnectedToInternet) }
                        return try await api.get("/api/tasks/\(taskId)/changes/file?" + MacAPI.query(["folder": repo.folderName, "path": f.path]))
                    }
                }
                .padding(16)
            }
            if repo.inPlace != true {
                Button { Task { await store.askCrew(taskId: taskId, PRView.Ask.openPr(folder: repo.folderName)) } } label: { Text("Ask crew: open a PR").frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered).tint(Theme.work).controlSize(.large)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .overlay(alignment: .top) { Theme.line.frame(height: 1) }
            }
        }
        .screenBackground()
        .navigationTitle(repo.folderName)
        .navigationBarTitleDisplayMode(.inline)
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
