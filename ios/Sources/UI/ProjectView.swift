import SwiftUI

/// One bot: its chat, with its settings and Memory behind the name in the middle, and its Apps and Board in ⋯.
@MainActor
struct ProjectView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    let id: String
    /// Made under another screen: a notification opens a task on top of its bot's chat, both in one go.
    var covered = false
    /// The chat you are in, with the sidebar's button at its top left. False when it is pushed on another screen: Back.
    var root = false
    /// The screen has been built. Covered from the start, it waits until the task on top has slid in: built in the
    /// same frame, the two froze the slide (373 ms against 190 ms for the task alone, in a debug build).
    @State private var built = false
    /// Built while out of sight, with its first page's replies read (ChatWindow.prime).
    @State private var primed = false
    @Environment(\.dismiss) private var dismiss
    @Environment(Side.self) private var side: Side?
    @State private var showSettings = false
    @State private var showApps = false
    @State private var showUsage = false
    @State private var showBoard = false
    @State private var sandbox = false
    /// Typing: the queue folds to its count, so a small phone still shows the chat.
    @State private var keyboard = false

    var body: some View {
        if let project = store.index.project(id).project ?? store.project(id) {
            Group {
                if built || !covered {
                    content(project)
                } else {
                    Color.clear.screenBackground().navigationTitle(project.name).navigationBarTitleDisplayMode(.inline)
                        .toolbar { sideButton }
                }
            }
            // Back before the wait is over: built as it comes on screen.
            .onShowing(under: covered) { if $0, !built { built = true } }
            // Not .task: the task on top takes this screen out of the window, and that ends a .task's wait at once. The
            // chat was then built in the middle of the slide. Nor does the chat's own .task start out of sight, so its
            // first page is read here: ready when you swipe back.
            .onAppear {
                guard !built else { return }
                guard covered else { return built = true }
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(ChatWindow.covered))
                    guard !built else { return }
                    // The first ask starts laying the chat out (off the main thread too): it is there a moment later.
                    var look = store.chatLook("p:" + id)
                    for _ in 0..<40 where look == nil && !built {
                        try? await Task.sleep(for: .milliseconds(50))
                        look = store.chatLook("p:" + id)
                    }
                    await ChatWindow.prime(look?.rows ?? [])
                    guard !built else { return }
                    primed = true
                    built = true
                }
            }
        } else {
            Gone(what: "This was removed").onAppear { if root { side?.gone(id) } }
        }
    }

    @ToolbarContentBuilder private var sideButton: some ToolbarContent {
        if root { ToolbarItem(placement: .topBarLeading) { SideButton(chat: id) } }
    }

    private func content(_ project: Project) -> some View {
        let _ = Redraws.note("ProjectView")
        return chat(project)
            .screenBackground()
            .topFade()
            .navigationTitle(project.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                sideButton
                // The avatar and name in the middle open settings and Memory, as the chat title does on the Mac.
                ToolbarItem(placement: .principal) {
                    NamePill(title: project.name, spoken: "\(project.name), crew member settings and memory", chat: root ? id : nil) {
                        ProjectAvatar(project: project, size: 28, live: true)
                    } action: {
                        showSettings = true
                    }
                }
                .ownBackground()
                ToolbarItem(placement: .topBarTrailing) {
                    // Which AI, Apps, Board, the sandbox and Stop, in one ⋯ as in a task, so the pill keeps its room.
                    Menu {
                        AgentChip(project: project, inMenu: true)
                        UsageMenuButton(agent: project.agent ?? "claude") { showUsage = true }
                        if !store.index.project(id).apps.isEmpty {
                            Button("Apps", systemImage: "square.grid.2x2") { showApps = true }
                        }
                        // A plain chat (a bot with no repo) has no board: its work lives in the chat.
                        if CrewChat.chatShape(project) == .work {
                            Button("Board", systemImage: "rectangle.stack") { showBoard = true }
                        }
                        if project.hasSandbox {
                            Button("Sandbox", systemImage: "display") { sandbox = true }
                        }
                        if store.busy(project) {
                            Button("Stop everything running", systemImage: "stop.circle") {
                                // Said at once: the menu closes, and nothing else shows until the Mac has stopped them.
                                store.notice = "Stopping…"
                                Task { @MainActor in await store.stop(project: project) }
                            }
                        }
                    } label: {
                        MoreIcon()
                    }
                    .accessibilityLabel("More")
                }
            }
            .navigationDestination(isPresented: $sandbox) { SandboxScreen(projectId: id) }
            .sheet(isPresented: $showUsage) { UsageSheet(agent: project.agent ?? "claude").notices() }
            .sheet(isPresented: $showApps) { AppsSheet(projectId: id).notices() }
            .sheet(isPresented: $showSettings) {
                ProjectSettings(project: project) { dismiss() }
            }
            .sheet(isPresented: $showBoard) {
                TaskSheet(projectId: id, showLead: false) { taskId in
                    showBoard = false
                    if let taskId, !store.plainTask(taskId) { openRoute(.task(taskId)) }
                } close: {
                    showBoard = false
                }
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.bg)
            }
    }

    private func chat(_ project: Project) -> some View {
        // The list reads the chat's rows itself (ChatLook, laid out off the main thread); the screen reads only what it
        // shows around them.
        let ends = store.index.chat("p:" + id).ends
        let live = MidTurn.takes(project.agent)
        let running = store.runningJobs(inChatOf: project)
        let working = project.leadBusy && !(ends?.runAtEnd ?? false) ? (project.leadStep?.isEmpty == false ? project.leadStep! : "Thinking") : nil
        let offer = { [store] (label: String, key: String) in
            store.tap(Tap(chat: "p:" + project.id, key: key, label: label) { await store.message(project: project, label, idempotencyKey: $0) })
        }
        var resume: ((String) -> Void)?
        if !project.leadBusy {
            resume = { id in
                store.tap(Tap(chat: "p:" + project.id, key: TapKey.resume(id), label: ContinueLine.label, shown: ContinueLine.words) { [store] key in
                    await store.message(project: project, ContinueLine.words, idempotencyKey: key)
                })
            }
        }
        return MessageList(
            look: nil,
            chat: "p:" + id,
            primed: primed,
            quoteKey: "p:" + id,
            working: working,
            health: project.leadHealth,
            agentId: project.agent ?? "claude",
            onRetryStalled: { await store.retry(project: project) },
            onSwitchStalled: { a in await store.move(project, to: a) },
            busy: project.leadBusy,
            onContinue: resume,
            onNext: { step, id in offer(step, TapKey.idea(id, step)) },
            onPick: { pick, id in offer(pick, TapKey.pick(id)) }
        )
            // Your @tags of the other bots show orange, as in a group.
            // From the names alone: the bots themselves change on every step any of them takes.
            .environment(\.workCat, project.avatarId)
            .environment(\.mentionNames, store.index.crew.filter { $0.id != project.id }.map(\.name))
            .overlay {
                if ends?.empty == true && store.loaded {
                    Starters(project: project)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    AsleepLine()
                    QueueTray(projectId: project.id, busy: project.leadBusy, agent: project.agent, collapsed: keyboard)
                    RunningStrip(jobs: running)
                    // The other bots: tagging one makes this bot ask it (ask_crew).
                    CrewComposer(except: project.id, composer: Composer(
                        placeholder: ComposerWords.chat(busy: project.leadBusy, live: live),
                        draftKey: "p:" + id,
                        projectId: project.id,
                        busy: project.leadBusy,
                        live: live,
                        onStop: { await store.stop(project: project) },
                        onAfter: (project.leadBusy ? live : !running.isEmpty) ? { text, files in await store.message(project: project, text, files: files, mode: "after") } : nil,
                        onSendNow: { text, files in await store.message(project: project, text, files: files, mode: "interrupt") },
                        onSchedule: { text, files, kind, runAt, afterId in
                            await store.schedulePrompt(projectId: project.id, text: text, files: files, kind: kind, runAt: runAt, afterTaskId: afterId)
                        },
                        runLaterAfter: project.id,
                        send: { text, files in await store.message(project: project, text, files: files) }
                    ))
                }
                .dockBackdrop()
            }
            .modifier(KeyboardUp(up: $keyboard))
            // Looking at the chat clears its unread count, now and as replies arrive.
            // Not onAppear: under a task a notification opened, this chat "appears" without being seen (onShowing).
            .onShowing(under: covered) { on in
                if on {
                    store.seen(project: project)
                    store.onScreen = "p:" + id
                } else if store.onScreen == "p:" + id {
                    store.onScreen = nil
                }
            }
            // On a new message too: the Mac's seen mark and another reply can land together, unread staying at 1.
            // Only while it is the screen in front: under a task, a reply here stays unread until you come back.
            .onChange(of: store.index.project(id).leadUnread) { if store.onScreen == "p:" + id { store.seen(project: project) } }
            // A plain chat's task that turns Ready while you look at it: seen with the chat (Unread.chatSeesTasks).
            .onChange(of: Unread.chatSeesTasks(project, store.index.project(id).ownTasks)) { if store.onScreen == "p:" + id { store.seen(project: project) } }
            .onChange(of: ends?.lastId) { if store.onScreen == "p:" + id { store.seen(project: project) } }
    }
}

/// One task on the board: optional project tag (on the global board), its title (two lines at most),
/// one short meta line, unread badge or "Here" label, and a quick Resolve button on Ready cards.
@MainActor
struct BoardCard: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    /// Shown on the global board so you know which workspace a task belongs to.
    var project: Project? = nil
    /// Highlighted when opened from this task's own header pill.
    var here = false
    /// Quick one-tap resolve for Ready cards right from the board.
    var onResolve: (() -> Void)? = nil

    var body: some View {
        let meta = BoardLook.meta(task, prs: store.prs(of: task.id))
        let resolved = task.status == "done"
        // Being marked as resolved: the card dims and its chip turns into a spinner until the Mac has done it.
        let resolving = store.resolving.contains(task.id)
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                if let project {
                    HStack(spacing: 5) {
                        ProjectAvatar(project: project, size: 16)
                        Text(project.name)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.ink2)
                            .lineLimit(1)
                    }
                }
                Text(task.title)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(resolved ? Theme.ink2 : Theme.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 4) {
                    if let symbol = meta.symbol {
                        Image(systemName: symbol)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.symbolTint(symbol) ?? Theme.ink3)
                    }
                    Text(meta.text)
                        .font(.footnote.weight(meta.ready || meta.fail ? .semibold : .regular))
                        .foregroundStyle(meta.fail ? Theme.del : meta.ready ? Theme.add : task.status == "needs" ? Theme.sigInk : Theme.ink3)
                        .lineLimit(1)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(meta.label)
            }
            Spacer(minLength: 0)
            if here {
                Text("Here").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
            } else {
                if resolving {
                    ProgressView()
                        .controlSize(.small)
                        .frame(minWidth: Theme.hit, minHeight: Theme.hit)
                        .padding(.vertical, -9)
                        .accessibilityLabel("Resolving")
                } else if let onResolve {
                    Button(action: onResolve) {
                        HStack(spacing: 3) {
                            Image(systemName: "checkmark").font(.caption2.weight(.bold))
                            Text("Resolve").font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(Theme.ink2)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(Theme.bg, in: Capsule())
                        .overlay { Capsule().strokeBorder(Theme.edge) }
                        // 44pt to the finger: a near miss used to open the task instead.
                        .frame(minWidth: Theme.hit, minHeight: Theme.hit)
                        .contentShape(Rectangle())
                        .padding(.vertical, -9)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Mark \(task.title) as resolved")
                }
                if store.index.task(task.id).new > 0 { UnreadBadge(count: store.index.task(task.id).new) }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(here ? Theme.hover : resolved ? Color.clear : Theme.raised, in: shape)
        .overlay { if resolved && !here { shape.strokeBorder(Theme.line) } }
        .contentShape(shape)
        .opacity(resolving ? 0.55 : 1)
        .animation(.snappy(duration: 0.2), value: resolving)
    }
}

/// Notes every session of the project starts with. Agents' new and changed notes show New until you open it. Same as the Mac.
@MainActor
struct Memory: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    @State private var deleting: Note?
    @State private var editing: Note?
    /// Notes that were New when you came in keep the tag while you're here; opening Memory clears it on the Mac.
    @State private var fresh: Set<String> = []

    var body: some View {
        let all = store.live.notes.filter { $0.projectId == projectId }
        let notes: [Note] = Array(all.filter { fresh.contains($0.id) }.reversed()) + all.filter { !fresh.contains($0.id) }
        let words = all.reduce(0) { $0 + $1.text.split(whereSeparator: \.isWhitespace).count }
        let unseen = all.filter { $0.unseen == true }.map(\.id)
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if !notes.isEmpty, store.showsTip("memory"), let project = store.project(projectId) {
                    TipCard(id: "memory", title: "Memory belongs to \(project.name), not to the AI.", text: "If you move it to another AI, these notes come along.")
                }
                NavigationLink { MemoryChanges(projectId: projectId) } label: {
                    HStack(spacing: 8) {
                        Text("Recent changes").font(.callout).foregroundStyle(Theme.ink)
                        Spacer(minLength: 8)
                        CentredSymbol("chevron.right", size: 12, weight: .semibold).foregroundStyle(Theme.ink3)
                    }
                    .card()
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if notes.isEmpty {
                    Text("Every session of this crew member starts with these notes. Add one below, or ask the agent to remember something.")
                        .font(.callout)
                        .foregroundStyle(Theme.ink3)
                        .padding(.horizontal, 4)
                } else {
                    Text("About \(words) \(words == 1 ? "word goes" : "words go") into every turn")
                        .font(.footnote)
                        .foregroundStyle(Theme.ink3)
                        .padding(.horizontal, 4)
                }
                ForEach(notes) { note in
                    HStack(alignment: .top, spacing: 8) {
                        noteText(note, isNew: fresh.contains(note.id))
                        Spacer(minLength: 0)
                        Menu {
                            Button("Edit", systemImage: "pencil") { editing = note }
                            Button("Copy", systemImage: "doc.on.doc") { store.copy(note.text) }
                            Button("Delete", systemImage: "trash", role: .destructive) { deleting = note }
                        } label: {
                            CentredSymbol("ellipsis", size: 17).foregroundStyle(Theme.ink3).frame(width: 30, height: 24)
                                .frame(width: Theme.hit, height: Theme.hit)
                                .contentShape(Rectangle())
                                .padding(-10)
                        }
                        .accessibilityLabel("More")
                    }
                    .card()
                    .contentShape(Rectangle())
                    .onTapGesture { editing = note }
                    .accessibilityAction(named: "Edit") { editing = note }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .screenBackground()
        .navigationTitle("Memory")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !notes.isEmpty, let project = store.project(projectId) {
                ToolbarItem(placement: .topBarTrailing) {
                    ShareLink(item: project.memoryMarkdown(store.live.notes), preview: SharePreview("\(project.name) memory")) {
                        Text("Export")
                    }
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Composer(placeholder: "Add a note every task should know", draftKey: "note:" + projectId) { text, _ in
                await store.addNote(projectId: projectId, text)
            }
            .dockBackdrop()
        }
        .task(id: unseen) {
            guard !unseen.isEmpty else { return }
            fresh.formUnion(unseen)
            await store.seenNotes(projectId: projectId)
        }
        .sheet(item: $editing) { note in NoteEditSheet(note: note) { deleting = note } }
        // A note is gone for good, so it asks first.
        .confirmationDialog("Delete this note?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { note in
            Button("Delete", role: .destructive) { Task { @MainActor in await store.delete(note: note) } }
        } message: { note in
            Text(verbatim: "\u{201C}\(String(note.text.prefix(140)))\u{201D} is removed from memory. New sessions won't see it.")
        }
    }

    private func noteText(_ note: Note, isNew: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            // Inline Markdown, as in a reply: `code` and **bold** read as written, not as marks.
            (isNew ? Text("New · ").font(.callout.weight(.semibold)).foregroundStyle(Theme.ink) + Text(ReplyText.inline(note.text)).font(.callout) : Text(ReplyText.inline(note.text)).font(.callout))
            if let was = note.recentlyReplaced {
                (Text("Replaced ") + Text(was).strikethrough()).font(.footnote).foregroundStyle(Theme.ink3)
            }
            if !note.source.isEmpty { Text(note.source).font(.footnote).foregroundStyle(Theme.ink3) }
        }
    }
}

/// What was added to, changed in and removed from memory, newest first, with Edit and Undo. The chats don't say it.
/// Same as the Mac's Recent changes.
@MainActor
struct MemoryChanges: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    /// Shown instead of asking the Mac (screenshots in tests).
    var given: [MemoryChange]?
    @State private var list: [MemoryChange]?
    @State private var failed = false
    @State private var shown = 30
    @State private var editing: Note?
    @State private var undoing: String?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                Text("Memory looks after itself. This is what went in, changed or came out, in case one is wrong.")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink3)
                    .padding(.horizontal, 4)
                if let list {
                    if list.isEmpty {
                        Text("Nothing yet. What gets added, changed or removed from now on shows here.")
                            .font(.callout)
                            .foregroundStyle(Theme.ink3)
                            .padding(.horizontal, 4)
                    }
                    ForEach(list.prefix(shown)) { change in row(change) }
                    if list.count > shown {
                        Button("Show older") { shown += 30 }
                            .font(.callout.weight(.medium))
                            .foregroundStyle(Theme.ink2)
                            .frame(maxWidth: .infinity, minHeight: Theme.hit)
                    }
                } else if failed {
                    Button("Couldn't load the changes. Try again") { Task { @MainActor in await load() } }
                        .font(.callout)
                        .foregroundStyle(Theme.ink2)
                        .padding(.horizontal, 4)
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 24)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .screenBackground()
        .navigationTitle("Recent changes")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: store.live.notes) { await load() }
        .refreshable { await load() }
        .sheet(item: $editing) { note in NoteEditSheet(note: note) }
    }

    private func row(_ c: MemoryChange) -> some View {
        let quiet = c.undone == true || c.kind == "removed"
        let note = c.canEdit == true ? store.live.notes.first { $0.id == c.noteId } : nil
        return VStack(alignment: .leading, spacing: 4) {
            Text(ReplyText.inline(c.text)).font(.callout).foregroundStyle(quiet ? Theme.ink2 : Theme.ink)
            if let was = c.was, was != c.text {
                (Text("Was ") + Text(was).strikethrough()).font(.footnote).foregroundStyle(Theme.ink3)
            }
            Text(c.line).font(.footnote).foregroundStyle(Theme.ink3)
            if note != nil || c.canUndo == true {
                HStack(spacing: 20) {
                    if let note { Button("Edit") { editing = note }.frame(minHeight: Theme.hit) }
                    if c.canUndo == true {
                        Button("Undo") {
                            undoing = c.id
                            Task { @MainActor in
                                await store.undoMemory(c)
                                await load()
                                undoing = nil
                            }
                        }
                        .frame(minHeight: Theme.hit)
                        .disabled(undoing != nil)
                    }
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.ink2)
                .buttonStyle(.plain)
                .padding(.bottom, -10)
            }
        }
        .card()
    }

    private func load() async {
        var got = given
        if got == nil { got = await store.memoryChanges(projectId: projectId) }
        if let got { (list, failed) = (got, false) } else { failed = true }
    }
}

/// Change a note's words. Opened from Memory or from Edit in Recent changes.
@MainActor
struct NoteEditSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let note: Note
    var onDelete: (() -> Void)?
    @State private var text = ""
    @State private var saving = false
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 10) {
                TextField("Note", text: $text, axis: .vertical)
                    .font(.callout)
                    .lineLimit(3...10)
                    .focused($focused)
                    .padding(12)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
                Text(note.recentlyReplaced.map { "\(note.source) · replaced \u{201C}\($0)\u{201D}" } ?? note.source)
                    .font(.footnote)
                    .foregroundStyle(Theme.ink3)
                if let onDelete {
                    Button("Delete note", role: .destructive) {
                        dismiss()
                        onDelete()
                    }
                    .font(.callout.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.top, 6)
                }
                Spacer(minLength: 0)
            }
            .padding(16)
            .navigationTitle("Edit note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard t != note.text else { return dismiss() }
                        saving = true
                        Task { @MainActor in
                            if await store.edit(note: note, t) { dismiss() }
                            saving = false
                        }
                    } label: {
                        if saving { ProgressView() } else { Text("Save") }
                    }
                    .disabled(saving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        // Over the sheet: a Save the Mac refused said why underneath it, and looked like nothing happened.
        .notices()
        .presentationDetents([.medium, .large])
        .presentationBackground(Theme.bg)
        .presentationDragIndicator(.visible)
        .onAppear {
            text = note.text
            focused = true
        }
    }
}

extension View {
    /// The soft grey block rows and notes sit in.
    func card() -> some View {
        padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }
}

/// Shown when the thing a screen was about no longer exists.
struct Gone: View {
    let what: String

    var body: some View {
        Text(what)
            .font(.callout)
            .foregroundStyle(Theme.ink2)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .screenBackground()
    }
}

/// The lead's (or bot's) model, in the project's settings. Saved on the project, so new tasks start on it too, as on the Mac.
@MainActor
struct LeadModel: View {
    @Environment(AppStore.self) private var store
    let project: Project

    var body: some View {
        let agent = project.agent ?? "claude"
        let moved = project.leadSessionId != nil && (project.leadSessionAgent ?? "claude") != agent
        ModelPicker(
            agent: agent,
            model: project.model ?? "",
            effort: project.effort ?? Words.defaultEffort,
            note: moved ? "The next message starts on \(Words.agent(agent)), with the conversation so far." : "Applies from your next message. New tasks start on it too."
        ) { a, m, e in
            var patch: [String: Any] = [:]
            if let a { patch["agent"] = a }
            if let m { patch["model"] = m }
            if let e { patch["effort"] = e }
            _ = await store.update(project, patch)
        }
    }
}
