import SwiftUI

/// Make a bot, the same few fields as the Mac's New bot: its face (guessed from the name until you tap it and pick
/// one), a name and what it should do. Folders and apps come later: it asks for them when it needs them.
@MainActor
struct NewBotSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// Called with the new one's id, so Home can open it.
    var created: (String) -> Void
    @State private var name = ""
    @State private var job = ""
    /// The face you picked. Until you pick, it is guessed from the name and job, as on the Mac.
    @State private var picked: String?
    @State private var pickedAccessory: String?
    @State private var faces = false
    @State private var busy = false
    @FocusState private var onName: Bool

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var avatar: String { picked ?? Avatars.suggest(name + " " + job) }
    private var accessory: String { pickedAccessory ?? Avatars.defaultAccessory(for: avatar) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 6) {
                        Button { withAnimation(.snappy) { faces.toggle() } } label: {
                            AvatarView(id: avatar, accessory: accessory, size: 84)
                                .animation(.bouncy(duration: 0.3), value: "\(avatar):\(accessory)")
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Face: \(Avatars.face(avatar).name). Change it")
                        let lookName = accessory == "none" ? Avatars.face(avatar).name : "\(Avatars.face(avatar).name) · \(Avatars.accessory(accessory).name)"
                        Text((picked != nil || pickedAccessory != nil) ? "\(lookName) · your pick" : trimmed.isEmpty ? "Tap to pick a cat and accessory" : "\(lookName) · picked from the name")
                            .font(.footnote)
                            .foregroundStyle(Theme.ink3)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .listRowBackground(Color.clear)
                if faces {
                    Section {
                        AvatarPicker(
                            avatar: Binding(get: { avatar }, set: { picked = $0 }),
                            accessory: $pickedAccessory
                        )
                            .listRowInsets(EdgeInsets(top: 10, leading: 8, bottom: 10, trailing: 8))
                    }
                    .listRowBackground(Theme.raised)
                }
                Section {
                    TextField("Surfers finance", text: $name)
                        .focused($onName)
                        .submitLabel(.done)
                } header: {
                    FormHead("Name")
                }
                .listRowBackground(Theme.raised)
                Section {
                    TextField("Keep the books: sort expenses each month and chase missing receipts.", text: $job, axis: .vertical)
                        .lineLimit(3...8)
                } header: {
                    FormHead("What should it do?", trailing: "Optional")
                } footer: {
                    Text("It asks for the folders and apps it needs when it needs them.")
                }
                .listRowBackground(Theme.raised)
            }
            .paperForm()
            .navigationTitle("New crew member")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("Add") { create() }.accessibilityLabel("Add to crew").disabled(trimmed.isEmpty) }
                }
            }
            .onAppear { onName = true }
        }
        .tint(Theme.ink)
        .notices()
        // A stray swipe down shouldn't throw away what you typed. Cancel still closes.
        .interactiveDismissDisabled(busy || !trimmed.isEmpty || !job.isEmpty)
    }

    private func create() {
        busy = true
        Task { @MainActor in
            let id = await store.create(name: trimmed, job: job.trimmingCharacters(in: .whitespacesAndNewlines), avatar: avatar, avatarAccessory: pickedAccessory)
            busy = false
            if let id {
                dismiss()
                created(id)
            }
        }
    }
}

/// A bot's settings, short as on the Mac's Details: the big avatar (tap to change it) and the name
/// (tap to edit, Return saves), then Agent, Commands, Sandbox, folders as chips, More, and Delete at the bottom.
/// Each change goes to the Mac as you make it.
@MainActor
struct ProjectSettings: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let project: Project
    /// Called after it was deleted, so the screen behind can close too.
    var deleted: () -> Void
    /// What's on screen, and what the Mac last took. A change between the two is sent at once.
    @State private var draft: Draft
    @State private var sent: Draft
    /// Sandboxes on the Mac and on your other devices, once the Mac has listed them.
    @State private var sandboxes: [Choice] = []
    @State private var busy = false
    @State private var asking = false
    @State private var pickingLook = false
    @State private var addingFolder = false
    /// Open tasks still use a repo you took out: the change waiting on Remove anyway, what to go back to, and the tasks.
    @State private var inUse: (patch: [String: Any], before: Draft, tasks: [FolderInUse])?
    @State private var askingRemove = false
    @State private var editingName = false
    @State private var nameText = ""
    @State private var nameEmpty = false
    @FocusState private var onName: Bool

    struct Draft: Equatable {
        var name: String
        var job: String
        var avatar: String
        var avatarAccessory: String?
        var folders: [Folder]
        var computer: String
        var commands: String
        var allow: [String]
        var mcp: Set<String>
        var agent: String
        var model: String
        var effort: String

        init(_ p: Project) {
            name = p.name
            job = p.job ?? ""
            avatar = p.avatarId
            avatarAccessory = p.avatarAccessory
            folders = p.folders ?? []
            computer = p.computer ?? ""
            commands = p.commands ?? Words.defaultCommands
            allow = p.allowCommands ?? []
            mcp = Set(p.mcp ?? [])
            agent = p.agent ?? "claude"
            model = p.model ?? ""
            effort = p.effort ?? Words.defaultEffort
        }

        /// What to send the Mac: only what differs from where it started.
        func changes(from start: Draft) -> [String: Any] {
            var out: [String: Any] = [:]
            let name = self.name.trimmingCharacters(in: .whitespacesAndNewlines)
            if name != start.name, !name.isEmpty { out["name"] = name }
            if job != start.job { out["job"] = job }
            if avatar != start.avatar { out["avatar"] = avatar }
            if avatarAccessory != start.avatarAccessory { out["avatarAccessory"] = avatarAccessory ?? "" }
            if folders != start.folders { out["folders"] = folders.map(\.path) }
            if computer != start.computer { out["computer"] = computer }
            if commands != start.commands { out["commands"] = commands }
            if allow != start.allow { out["allowCommands"] = allow }
            if mcp != start.mcp { out["mcp"] = mcp.sorted() }
            if agent != start.agent { out["agent"] = agent }
            if model != start.model || agent != start.agent { out["model"] = model }
            if effort != start.effort || agent != start.agent { out["effort"] = effort }
            return out
        }
    }

    init(project: Project, deleted: @escaping () -> Void) {
        self.project = project
        self.deleted = deleted
        _draft = State(initialValue: Draft(project))
        _sent = State(initialValue: Draft(project))
    }

    /// The project as the Mac has it now, for the Agent menu, which saves on its own.
    private var live: Project { store.project(project.id) ?? project }

    var body: some View {
        NavigationStack {
            Form {
                Section { top }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
                if pickingLook {
                    Section {
                        AvatarPicker(avatar: $draft.avatar, accessory: $draft.avatarAccessory)
                            .listRowInsets(EdgeInsets(top: 10, leading: 8, bottom: 10, trailing: 8))
                    }
                    .listRowBackground(Theme.raised)
                }
                let apps = store.index.project(project.id).apps
                if !apps.isEmpty {
                    Section {
                        AppsGrid(apps: apps) { a in
                            dismiss()
                            store.artifactSmall = false
                            store.openArtifact = a.message
                        }
                    } header: { FormHead("Apps", trailing: "\(apps.count)") }
                    .listRowBackground(Theme.raised)
                }
                Section {
                    let mem = MemorySummary(projectId: project.id, notes: store.live.notes)
                    NavigationLink { Memory(projectId: project.id) } label: {
                        HStack(spacing: 8) {
                            Text("Memory")
                            Spacer(minLength: 8)
                            if mem.unseen > 0 {
                                Text("\(mem.unseen) new")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(Theme.onInk)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(Theme.ink, in: Capsule())
                            }
                            Text(mem.countText)
                                .foregroundStyle(Theme.ink3)
                                .lineLimit(1)
                        }
                    }
                    NavigationLink { RoutinesList(project: live) { dismiss() } } label: {
                        row("Routines", RoutineWords.count(store.routines[project.id] ?? []))
                    }
                }
                .listRowBackground(Theme.raised)
                Section {
                    NavigationLink { JobEditor(job: $draft.job) } label: {
                        Text(draft.job.isEmpty ? "What should it do?" : draft.job)
                            .foregroundStyle(draft.job.isEmpty ? Theme.ink3 : Theme.ink)
                            .lineLimit(3)
                    }
                } header: { FormHead("What it does") }
                .listRowBackground(Theme.raised)
                Section {
                    HStack {
                        Text("Agent")
                        Spacer(minLength: 8)
                        LeadModel(project: live)
                    }
                    Picker("Commands", selection: $draft.commands) {
                        ForEach(Words.commandModes) { Text($0.label).tag($0.id) }
                    }
                    .pickerStyle(.menu)
                    Picker("Sandbox", selection: $draft.computer) {
                        Text("None").tag("")
                        ForEach(sandboxes) { Text($0.label).tag($0.id) }
                        if !draft.computer.isEmpty && !sandboxes.contains(where: { $0.id == draft.computer }) {
                            Text(draft.computer == "mac:browser" ? "My browser" : "Picked on your \(Desktop.word)").tag(draft.computer)
                        }
                    }
                    .pickerStyle(.menu)
                } footer: {
                    Text(Words.commandModes.first { $0.id == draft.commands }?.note ?? "")
                }
                .listRowBackground(Theme.raised)
                Section { folderChips } header: { FormHead("Folders", trailing: "Optional") } footer: {
                    if draft.folders.contains(where: { !$0.isGit }) { Text("Touch and hold a plain folder to let it change files, or make it read only.") }
                }
                    .listRowBackground(Theme.raised)
                Section {
                    NavigationLink { McpScreen(mcp: $draft.mcp) } label: {
                        row("MCP servers", draft.mcp.isEmpty ? "None" : "\(draft.mcp.count) on")
                    }
                    if draft.commands != "all" {
                        NavigationLink { AllowedScreen(allow: $draft.allow) } label: {
                            row("Always allowed commands", draft.allow.isEmpty ? "None" : "\(draft.allow.count)")
                        }
                    }
                    if !(live.folders ?? []).isEmpty {
                        NavigationLink {
                            Form { ProjectCopySection(project: live) }
                                .paperForm()
                                .navigationTitle("Worktrees")
                                .navigationBarTitleDisplayMode(.inline)
                        } label: { row("Worktrees", live.workIn == "folder" ? "Same folder" : "One per task") }
                    }
                    if (live.folders ?? []).contains(where: \.isGit) {
                        NavigationLink {
                            Form { ProjectCommitSection(project: live) }
                                .paperForm()
                                .navigationTitle("Commits as")
                                .navigationBarTitleDisplayMode(.inline)
                        } label: { CommitAsRow(project: live) }
                    }
                    if store.busy(live) {
                        Button("Stop everything running") { Task { @MainActor in await store.stop(project: live) } }
                    }
                } header: { FormHead("More") }
                .listRowBackground(Theme.raised)
                Section {
                    Button("Delete crew member", role: .destructive) { asking = true }
                        .font(.callout.weight(.medium))
                        .frame(maxWidth: .infinity)
                        .disabled(busy)
                }
                .listRowBackground(Color.clear)
            }
            .paperForm()
            .navigationTitle("Crew member settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .confirmationDialog("Delete \u{201C}\(project.name)\u{201D}?", isPresented: $asking, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { delete() }
            } message: {
                Text("Its chat, tasks, Apps and memory are deleted, with the working folders its tasks made. Your folders and git branches stay.")
            }
            .confirmationDialog("Remove \(removingNames) anyway?", isPresented: $askingRemove, titleVisibility: .visible) {
                Button("Remove anyway", role: .destructive) { removeAnyway() }
                // Tapping outside the sheet runs this too.
                Button("Keep it", role: .cancel) { keepFolder() }
            } message: {
                Text(inUseText(inUse?.tasks ?? []))
            }
            .sheet(isPresented: $addingFolder) {
                FolderPicker(taken: Set(draft.folders.map(\.path))) { draft.folders.append($0) }
                    .notices()
            }
        }
        .tint(Theme.ink)
        .notices()
        .task {
            await store.loadAgents()
            await store.loadRoutines(of: project.id)
            await loadSandboxes()
        }
        .onChange(of: draft) { send() }
    }

    /// The big avatar and the name. Tap the avatar for the picker under it, the name to edit it in place.
    private var top: some View {
        VStack(spacing: 6) {
            Button { withAnimation(.snappy) { pickingLook.toggle() } } label: {
                AvatarView(id: draft.avatar, accessory: draft.avatarAccessory, size: 96)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(pickingLook ? "Close the face picker" : "Change the face")
            if editingName {
                TextField("Name", text: $nameText)
                    .font(.title3.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .focused($onName)
                    .submitLabel(.done)
                    .onSubmit { commitName() }
                    .onChange(of: onName) { _, on in if !on { commitName(leaving: true) } }
                    .padding(.horizontal, 24)
                if nameEmpty {
                    Text("A name is needed").font(.footnote).foregroundStyle(Theme.ink3)
                }
            } else {
                Button {
                    nameText = draft.name
                    editingName = true
                    onName = true
                } label: {
                    Text(draft.name).font(.title3.weight(.semibold)).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Edit the name")
            }
            Text(draft.folders.isEmpty ? "Crew member" : draft.folders.count == 1 ? "Crew member · 1 folder" : "Crew member · \(draft.folders.count) folders")
                .font(.footnote)
                .foregroundStyle(Theme.ink3)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    /// Return saves. An empty name isn't taken: the field stays open, or goes back to the old name when you leave it.
    private func commitName(leaving: Bool = false) {
        guard editingName else { return }
        let t = nameText.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty {
            if leaving {
                nameEmpty = false
                editingName = false
            } else {
                nameEmpty = true
                onName = true
            }
            return
        }
        nameEmpty = false
        editingName = false
        draft.name = t
    }

    private var folderChips: some View {
        Flow(spacing: 8) {
            ForEach(draft.folders, id: \.path) { folder in
                // What the Mac has now, so a change from the menu shows at once without waiting on the draft.
                let canChange = (live.folders ?? []).first { $0.path == folder.path }?.canChange == true
                HStack(spacing: 6) {
                    Image(systemName: folder.isGit ? "arrow.triangle.branch" : "folder").font(.caption).foregroundStyle(Theme.ink2)
                    Text(folder.name).font(.subheadline).lineLimit(1)
                    if !folder.isGit {
                        Text(canChange ? "can change" : "read only").font(.caption).foregroundStyle(Theme.ink3)
                    }
                    Button { draft.folders.removeAll { $0.path == folder.path } } label: {
                        CentredSymbol("xmark", size: 11, weight: .bold).foregroundStyle(Theme.ink3)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Remove \(folder.name)")
                }
                .padding(.leading, 10)
                .padding(.trailing, 8)
                .frame(height: 32)
                .background(Theme.hover, in: Capsule())
                .contentShape(.contextMenuPreview, Capsule())
                .contextMenu {
                    if !folder.isGit {
                        if canChange {
                            Button("Make read only", systemImage: "lock") { setCanChange(folder, false) }
                        } else {
                            Button("Let it change files", systemImage: "pencil") { setCanChange(folder, true) }
                        }
                    }
                    Button("Remove", systemImage: "minus.circle", role: .destructive) { draft.folders.removeAll { $0.path == folder.path } }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(folder.isGit ? folder.path : "\(folder.path), \(canChange ? "can change files" : "read only")")
                .accessibilityActions {
                    if !folder.isGit {
                        Button(canChange ? "Make read only" : "Let it change files") { setCanChange(folder, !canChange) }
                    }
                }
            }
            Button { addingFolder = true } label: {
                HStack(spacing: 4) {
                    Image(systemName: "plus").font(.caption.weight(.semibold))
                    Text("Add")
                }
                .font(.subheadline.weight(.medium))
                    .padding(.horizontal, 10)
                    .frame(height: 32)
                    .overlay { Capsule().strokeBorder(Theme.edge) }
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Add folder")
        }
        .padding(.vertical, 4)
    }

    /// A plain folder's read only or can change, saved on its own (the Mac takes { path: true or false }).
    private func setCanChange(_ folder: Folder, _ on: Bool) {
        Task { @MainActor in await store.update(live, ["canChange": [folder.path: on]]) }
    }

    private func row(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title)
            Spacer(minLength: 8)
            if !value.isEmpty { Text(value).foregroundStyle(Theme.ink3).lineLimit(1) }
        }
    }

    /// Sends what changed since the Mac last took something. If the Mac refuses, the screen goes back to what it has.
    private func send() {
        let patch = draft.changes(from: sent)
        guard !patch.isEmpty else { return }
        let before = sent
        sent = draft
        Task { @MainActor in
            guard patch["folders"] != nil else {
                if !(await store.update(project, patch)) { sent = before; draft = before }
                return
            }
            guard let tasks = await store.updateFolders(project, patch) else { return }
            if tasks.isEmpty { sent = before; draft = before } else { inUse = (patch, before, tasks); askingRemove = true }
        }
    }

    /// Remove anyway: the same change again, with leave to close or trim the open tasks that use the repo.
    private func removeAnyway() {
        guard let ask = inUse else { return }
        inUse = nil
        var patch = ask.patch
        patch["removeAnyway"] = true
        Task { @MainActor in
            if !(await store.update(project, patch)) { sent = ask.before; draft = ask.before }
        }
    }

    /// Kept the repo after all: the screen goes back to what the Mac has.
    private func keepFolder() {
        guard let ask = inUse else { return }
        inUse = nil
        sent = ask.before
        draft = ask.before
    }

    /// Which open tasks close and which go on, for the Remove anyway question.
    private func inUseText(_ tasks: [FolderInUse]) -> String {
        let closing = tasks.filter(\.only).map { "\u{2022} \($0.title)" }
        let going = tasks.filter { !$0.only }.map { "\u{2022} \($0.title)" }
        var out = tasks.count == 1 ? "An open task uses it. Its work in it is saved on its branch first, so nothing is lost." : "\(tasks.count) open tasks use it. Their work in it is saved on their branches first, so nothing is lost."
        if !closing.isEmpty { out += "\n\n" + (closing.count == 1 ? "Closes (nothing else to work on):" : "Close (nothing else to work on):") + "\n" + closing.joined(separator: "\n") }
        if !going.isEmpty { out += "\n\n" + "Goes on with its other folders, and its agent is told:" + "\n" + going.joined(separator: "\n") }
        return out
    }

    /// The repos the waiting change takes out, by name.
    private var removingNames: String {
        guard let ask = inUse else { return "it" }
        let names = ask.before.folders.filter { f in !draft.folders.contains { $0.path == f.path } }.map(\.name)
        return names.isEmpty ? "it" : names.joined(separator: " and ")
    }

    private func delete() {
        busy = true
        Task { @MainActor in
            let ok = await store.delete(project: project)
            busy = false
            if ok {
                dismiss()
                deleted()
            }
        }
    }

    private func loadSandboxes() async {
        guard let api = store.api, let all = try? await api.get("/api/computers", as: ComputersView.self) else { return }
        // Offline ones stay listed (Docker or OrbStack is closed on the Mac), so the pick isn't lost.
        sandboxes = all.local.map { Choice(id: "local:\($0.id)", label: $0.state == "offline" ? "\($0.name) (offline)" : $0.name) }
    }
}

/// What a bot does, on its own screen. Saved when you go back, as long as it changed.
private struct JobEditor: View {
    @Binding var job: String
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        Form {
            Section {
                TextField("What should it do?", text: $text, axis: .vertical)
                    .lineLimit(4...12)
                    .focused($focused)
            }
            .listRowBackground(Theme.raised)
        }
        .paperForm()
        .navigationTitle("What it does")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            text = job
            focused = true
        }
        .onDisappear {
            let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if t != job { job = t }
        }
    }
}

/// Which MCP servers from the Mac's library this project's agents get.
private struct McpScreen: View {
    @Environment(AppStore.self) private var store
    @Binding var mcp: Set<String>

    var body: some View {
        Form {
            Section {
                if store.live.mcpServers.isEmpty {
                    Text("No MCP servers yet. Add them on your \(Desktop.word).").foregroundStyle(Theme.ink3)
                }
                ForEach(apps.filter { $0.count == 1 }.flatMap { $0 }) { row($0, $0.name) }
            }
            .listRowBackground(Theme.raised)
            // An app with several accounts: each has its own switch, under the app's name.
            ForEach(apps.filter { $0.count > 1 }, id: \.first?.appKey) { accounts in
                Section(accounts.first?.appName ?? "") {
                    ForEach(accounts) { row($0, $0.account ?? $0.name) }
                }
                .listRowBackground(Theme.raised)
            }
        }
        .paperForm()
        .navigationTitle("MCP servers")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var apps: [[McpServer]] { McpServer.byApp(store.live.mcpServers) }

    private func row(_ server: McpServer, _ title: String) -> some View {
        Toggle(isOn: Binding(
            get: { mcp.contains(server.id) },
            set: { on in if on { mcp.insert(server.id) } else { mcp.remove(server.id) } }
        )) {
            Text(title)
            if let word = server.limitWord { Text(word) }
        }
    }
}

/// Commands you picked Always allow for. Removing one loses nothing, so it goes at once.
private struct AllowedScreen: View {
    @Binding var allow: [String]

    var body: some View {
        Form {
            Section {
                if allow.isEmpty {
                    Text("None yet. Tap Always allow when a task asks about a command.").foregroundStyle(Theme.ink3)
                }
                ForEach(allow, id: \.self) { rule in
                    HStack(spacing: 10) {
                        Text(rule).font(.callout.monospaced()).lineLimit(2)
                        Spacer(minLength: 0)
                        RemoveButton(label: "Stop always allowing \(rule)") { allow.removeAll { $0 == rule } }
                    }
                }
            }
            .listRowBackground(Theme.raised)
        }
        .paperForm()
        .navigationTitle("Always allowed")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Shared rows

/// A section heading as typed. Forms would shout it in capitals otherwise.
struct FormHead: View {
    let title: String
    var trailing = ""

    init(_ title: String, trailing: String = "") {
        self.title = title
        self.trailing = trailing
    }

    var body: some View {
        HStack {
            Text(title)
            Spacer(minLength: 0)
            if !trailing.isEmpty { Text(trailing) }
        }
        .textCase(nil)
        .font(.subheadline)
        .foregroundStyle(Theme.ink2)
    }
}

/// The small round minus at the end of a row.
struct RemoveButton: View {
    let label: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "minus.circle.fill").font(.body).foregroundStyle(Theme.ink3)
        }
        // Without this, a tap anywhere on a form row would press the button.
        .buttonStyle(.borderless)
        .accessibilityLabel(label)
    }
}

/// Browse the folders inside your home folder on the Mac, and choose the one you are in.
/// The Mac lists folder names only: no files, no hidden folders, nothing outside home.
@MainActor
struct FolderPicker: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// Folders already picked, shown with a tick.
    var taken: Set<String> = []
    var choose: (Folder) -> Void
    @State private var list: FolderList?
    @State private var failed: String?
    /// Names of the folders passed through, so the way back says "Home" and not a path.
    @State private var names: [String: String] = [:]
    @State private var loading = false

    var body: some View {
        NavigationStack {
            List {
                if let failed {
                    Text(failed).font(.callout).foregroundStyle(Theme.ink2)
                    if list == nil { Button("Try again") { go("") } }
                }
                if let list {
                    if let parent = list.parent {
                        Button { go(parent) } label: {
                            Label(names[parent] ?? (parent as NSString).lastPathComponent, systemImage: "chevron.left")
                        }
                    }
                    ForEach(list.folders, id: \.path) { folder in
                        Button { go(folder.path) } label: {
                            HStack(spacing: 12) {
                                Image(systemName: folder.isGit ? "arrow.triangle.branch" : "folder")
                                    .foregroundStyle(Theme.ink2)
                                    .frame(width: 24)
                                Text(folder.name).foregroundStyle(Theme.ink).lineLimit(1)
                                Spacer(minLength: 0)
                                if taken.contains(folder.path) { Image(systemName: "checkmark").foregroundStyle(Theme.ink2).accessibilityLabel("Added") }
                                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
                            }
                            .contentShape(Rectangle())
                        }
                    }
                    if list.folders.isEmpty {
                        Text("No folders inside").font(.callout).foregroundStyle(Theme.ink3)
                    }
                } else if failed == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .listStyle(.plain)
            .disabled(loading)
            .navigationTitle(list?.name ?? "Your \(Desktop.word)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                // Home itself can't be chosen from here: open a folder first.
                if let list, list.parent != nil {
                    let added = taken.contains(list.path)
                    Button(added ? "Already added" : "Choose \(list.name)") {
                        choose(Folder(path: list.path, name: list.name, isGit: list.isGit))
                        dismiss()
                    }
                    .buttonStyle(InkButton(wide: true))
                    .disabled(added)
                    .opacity(added ? 0.4 : 1)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(Theme.bg)
                }
            }
        }
        .tint(Theme.ink)
        .task { go("") }
    }

    /// Opens a folder. An empty path is the home folder. The list on screen stays if the Mac refuses.
    private func go(_ path: String) {
        guard let api = store.api, !loading else { return }
        loading = true
        Task { @MainActor in
            do {
                let next: FolderList = try await api.get("/api/folders?" + MacAPI.query(["path": path]))
                names[next.path] = next.name
                list = next
                failed = nil
            } catch {
                failed = MacAPI.why(error)
            }
            loading = false
        }
    }
}

// MARK: - Looks

/// Shows the store's failure line on a sheet. Sheets cover the one over the chat, so each needs its own.
@MainActor
struct Notices: ViewModifier {
    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) { NoticeBar() }
    }
}

extension View {
    func notices() -> some View { modifier(Notices()) }

    /// A grouped form on the app's own background.
    func paperForm() -> some View {
        scrollContentBackground(.hidden).screenBackground()
    }
}
