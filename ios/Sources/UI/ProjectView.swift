import SwiftUI

/// One bot: its chat, thumb-reachable Apps and Board pills above the message box,
/// and Details + Memory inside the centre glass pill.
@MainActor
struct ProjectView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    let id: String
    @Environment(\.dismiss) private var dismiss
    @State private var showSettings = false
    @State private var showUsage = false
    @State private var showBoard = false
    @State private var sandbox = false
    /// Typing: the pills hide and the queue folds to its count, so a small phone still shows the chat.
    @State private var keyboard = false

    var body: some View {
        if let project = store.index.project(id).project ?? store.project(id) {
            content(project)
        } else {
            Gone(what: "This was removed")
        }
    }

    private func content(_ project: Project) -> some View {
        let _ = Redraws.note("ProjectView")
        let unseenNotes = store.index.project(id).unseenNotes
        return chat(project)
            .screenBackground()
            .navigationTitle(project.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // The avatar and name in the middle open settings and Memory, as the chat title does on the Mac.
                ToolbarItem(placement: .principal) {
                    NamePill(title: project.name, dot: unseenNotes > 0) {
                        ProjectAvatar(project: project, size: 28, live: true)
                    } action: {
                        showSettings = true
                    }
                    .accessibilityLabel("\(project.name), crew member settings and memory\(unseenNotes > 0 ? ", \(unseenNotes) new notes" : "")")
                }
                .ownBackground()
                ToolbarItem(placement: .topBarTrailing) {
                    // Which AI, Board, the sandbox and Stop, in one ⋯ as in a task, so the pill keeps its room.
                    Menu {
                        AgentChip(project: project, inMenu: true)
                        UsageMenuButton(agent: project.agent ?? "claude") { showUsage = true }
                        Button("Board", systemImage: "rectangle.stack") { showBoard = true }
                        if project.computer?.isEmpty == false {
                            Button("Sandbox", systemImage: "display") { sandbox = true }
                        }
                        if store.busy(project) {
                            Button("Stop everything running", systemImage: "stop.circle") {
                                Task { @MainActor in await store.stop(project: project) }
                            }
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel("More")
                }
            }
            .navigationDestination(isPresented: $sandbox) { SandboxScreen(projectId: id) }
            .sheet(isPresented: $showUsage) { UsageSheet(agent: project.agent ?? "claude") }
            .sheet(isPresented: $showSettings) {
                ProjectSettings(project: project) { dismiss() }
            }
            .sheet(isPresented: $showBoard) {
                TaskSheet(projectId: id, showLead: false) { taskId in
                    showBoard = false
                    if let taskId { openRoute(.task(taskId)) }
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
        let working = project.leadBusy && !(ends?.runAtEnd ?? false) ? (project.leadStep?.isEmpty == false ? project.leadStep! : "Thinking") : nil
        var resume: (() -> Void)?
        if !project.leadBusy {
            resume = { Task { @MainActor in await store.message(project: project, "Continue where you left off.") } }
        }
        return MessageList(
            look: nil,
            chat: "p:" + id,
            quoteKey: "p:" + id,
            working: working,
            health: project.leadHealth,
            agentId: project.agent ?? "claude",
            onRetryStalled: { Task { @MainActor in await store.retry(project: project) } },
            onSwitchStalled: { a in Task { @MainActor in await store.move(project, to: a) } },
            busy: project.leadBusy,
            onContinue: resume,
            onNext: { step in
                Task { @MainActor in await store.message(project: project, step) }
            },
            speaker: BotFace(project)
        )
            // Your @tags of the other bots show orange, as in a group.
            // From the names alone: the bots themselves change on every step any of them takes.
            .environment(\.mentionNames, store.index.crew.filter { $0.id != project.id }.map(\.name))
            .overlay {
                if ends?.empty == true && store.loaded {
                    Starters(project: project)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if !keyboard {
                        ProjectPills(projectId: id, openBoard: { showBoard = true })
                    }
                    QueueTray(projectId: project.id, busy: project.leadBusy, collapsed: keyboard)
                    // The other bots: tagging one makes this bot ask it (ask_crew).
                    CrewComposer(except: project.id, composer: Composer(
                        placeholder: ComposerWords.chat(busy: project.leadBusy),
                        draftKey: "p:" + id,
                        projectId: project.id,
                        busy: project.leadBusy,
                        onStop: { _ = await store.stop(project: project) },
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
            .environment(\.chatTone, Avatars.tone(for: project.avatarId))
            // Looking at the chat clears its unread count, now and as replies arrive.
            .onAppear {
                store.seen(project: project)
                store.onScreen = "p:" + id
            }
            .onDisappear { if store.onScreen == "p:" + id { store.onScreen = nil } }
            // On a new message too: the Mac's seen mark and another reply can land together, unread staying at 1.
            .onChange(of: store.index.project(id).leadUnread) { store.seen(project: project) }
            .onChange(of: ends?.lastId) { store.seen(project: project) }
    }
}

/// Over the project chat's message box (same slot as PrsPill in a task): quick thumb access to the Board
/// (with open task counts by status) and the bot's Apps.
@MainActor
struct ProjectPills: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    let openBoard: () -> Void
    @State private var showApps = false

    var body: some View {
        let slice = store.index.project(projectId)
        let tasks = slice.ownTasks
        let apps = slice.apps
        let counts = TaskSheetLook.counts(tasks)
        if !tasks.isEmpty || !apps.isEmpty {
            HStack(spacing: 8) {
                if let newest = apps.first {
                    Button { showApps = true } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "square.grid.2x2")
                                .foregroundStyle(Theme.app)
                                .accessibilityHidden(true)
                            Text("Apps").foregroundStyle(Theme.ink2)
                            Text("\(apps.count)").fontWeight(.semibold).foregroundStyle(Theme.ink).monospacedDigit()
                        }
                    }
                    .buttonStyle(GlassPillPress())
                    .accessibilityLabel("Apps: \(newest.title)\(apps.count > 1 ? ", \(apps.count - 1) more" : "")")
                    .sheet(isPresented: $showApps) { AppsSheet(projectId: projectId) }
                }
                if !tasks.isEmpty {
                    Button(action: openBoard) {
                        HStack(spacing: 6) {
                            Image(systemName: "rectangle.split.3x1").foregroundStyle(Theme.ink2).accessibilityHidden(true)
                            Text("Board").foregroundStyle(Theme.ink2)
                            if counts.isEmpty {
                                Text("\(tasks.count)").fontWeight(.semibold).foregroundStyle(Theme.ink)
                            } else {
                                ForEach(counts, id: \.kind) { c in StatusCount(count: c) }
                            }
                        }
                        .foregroundStyle(Theme.ink)
                    }
                    .buttonStyle(GlassPillPress())
                    .accessibilityLabel(counts.isEmpty ? "Board, \(tasks.count) resolved" : "Board, \(TaskSheetLook.spoken(counts))")
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
        }
    }
}

/// Every task of a project, grouped by where it stands, as on the Mac: Working, Needs you, Ready, Resolved.
/// Each card is the title and one short line; Resolved shows the newest ten until you ask for all.
@MainActor
struct Board: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    var askInChat: () -> Void = {}
    @State private var allResolved = false

    var body: some View {
        let tasks = store.index.project(projectId).ownTasks
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                ForEach(BoardLook.columns, id: \.self) { kind in
                    let rows = tasks.filter { $0.status == kind.raw }.sorted { $0.updatedAt > $1.updatedAt }
                    if !rows.isEmpty {
                        let cut = kind == .resolved && !allResolved && rows.count > BoardLook.resolvedLimit
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 6) {
                                StatusIcon(status: kind.raw).accessibilityHidden(true)
                                Text(kind.word).font(.subheadline.weight(.semibold))
                                Text("\(rows.count)").font(.subheadline).foregroundStyle(Theme.ink3)
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityAddTraits(.isHeader)
                            .padding(.horizontal, 4)
                            ForEach(cut ? Array(rows.prefix(BoardLook.resolvedLimit)) : rows) { task in
                                NavigationLink(value: Route.task(task.id)) { BoardCard(task: task) }
                                    .buttonStyle(CardPress(radius: 14))
                            }
                            if cut {
                                Button("Show all \(rows.count)") { withAnimation(.snappy) { allResolved = true } }
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(Theme.ink2)
                                    .padding(.horizontal, 4)
                                    .padding(.top, 2)
                            }
                        }
                    }
                }
                if tasks.isEmpty, let project = store.project(projectId) {
                    BoardEmpty(project: project, askInChat: askInChat)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
    }
}

/// One task on the board: optional project tag (on the global Tasks tab), its title (two lines at most),
/// one short meta line, unread badge or "Here" label, and a quick Resolve button on Ready cards.
@MainActor
struct BoardCard: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    /// Shown on the global Tasks tab so you know which workspace a task belongs to.
    var project: Project? = nil
    /// Highlighted when opened from this task's own header pill.
    var here = false
    /// Quick one-tap resolve for Ready cards right from the board.
    var onResolve: (() -> Void)? = nil

    var body: some View {
        let meta = BoardLook.meta(task, prs: store.prs(of: task.id))
        let resolved = task.status == "done"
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
                if let onResolve {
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
                if Unread.task(task) { UnreadBadge(count: 1) }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(here ? Theme.hover : resolved ? Color.clear : Theme.raised, in: shape)
        .overlay { if resolved && !here { shape.strokeBorder(Theme.line) } }
        .contentShape(shape)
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
                            Image(systemName: "ellipsis").foregroundStyle(Theme.ink3).frame(width: 30, height: 24)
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
        .solidTopEdge()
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

/// Change a note's words. Opened from Memory or from Edit on a "Saved to memory" line.
@MainActor
struct NoteEditSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let note: Note
    var onDelete: (() -> Void)?
    @State private var text = ""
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
                    Button("Save") {
                        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard t != note.text else { return dismiss() }
                        Task { @MainActor in if await store.edit(note: note, t) { dismiss() } }
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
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
