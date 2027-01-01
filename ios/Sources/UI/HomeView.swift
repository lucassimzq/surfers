import SwiftUI

/// Where a row leads.
extension AppStore {
    /// The screens a task opens to: its bot's chat, then the task. A bot's part of a group thread is hidden, so that
    /// opens the group, then the thread.
    func path(toTask id: String, project: String) -> [Route] {
        if let thId = task(id)?.threadId, let th = thread(thId) { return [.group(th.groupId), .thread(th.id)] }
        // A plain chat (a bot with no repo) has no task to open: its work shows in the chat, so the chat opens.
        if plainTask(id) { return [.project(project)] }
        return [.project(project), .task(id)]
    }

    /// Where the work on the Lock Screen lives. Nil: this phone doesn't know it.
    func path(toWork key: String) -> [Route]? {
        let id = String(key.drop { $0 != ":" }.dropFirst())
        if key.hasPrefix("task:") { return task(id).map { path(toTask: id, project: $0.projectId) } }
        if key.hasPrefix("thread:") { return thread(id).map { [.group($0.groupId), .thread(id)] } }
        return key.hasPrefix("lead:") && project(id) != nil ? [.project(id)] : nil
    }

    /// Whether this task's work shows in its bot's own chat only (CrewChat.plainTask).
    func plainTask(_ id: String) -> Bool {
        guard let t = task(id) else { return false }
        return CrewChat.plainTask(t, project(t.projectId))
    }
}

enum Route: Hashable {
    case project(String)
    case task(String)
    case sandbox(String)
    /// A group chat: its threads and the box that starts a new one.
    case group(String)
    case thread(String)
    /// Every task across the crew (GlobalBoardView), from Search's Tasks.
    case board
}

/// The app's one screen: the chat you are in, with the sidebar behind it (owner's pick 2026-12-27: there is no Home).
/// It opens in the chat you were in last. A swipe right, or the two lines at the top left, shows the sidebar
/// (SideView): who you talk to, your projects and Apps, and you, Search and + at its foot.
@MainActor
struct HomeView: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?
    /// The chat you are in, then what is open on top of it: a task, a thread, a computer, the board.
    @State private var path: [Route] = []
    /// The thread open in each group and the task open in each bot, so coming back to one opens it as you left it.
    @State private var opened: [String: Route]
    /// Whose home it is, for what it keeps.
    private let place: AccountPlace
    @State private var side: Side
    /// Project id selected in the board's filter chips, or nil for all workspaces.
    @State private var boardFilter: String?
    @State private var showMac = false
    @State private var making: Making?
    @State private var searching = false
    @State private var signingOut = false
    /// The project whose task sheet is open, from "All N tasks" in the sidebar.
    @State private var tasksOf: TasksOf?
    @State private var router = HomeRouter()
    /// The placeholder rows have shown for a few seconds with no state: a load that failed is said now (HomeLoadFailed).
    @State private var waited = false

    struct TasksOf: Identifiable { let id: String }

    enum Making: String, Identifiable {
        case bot, group
        var id: String { rawValue }
    }

    /// `side`: a test's own, to start open or in a chat of its choice. `open`: you came here from the sidebar's face,
    /// so the sidebar is what you look at (Accounts).
    init(side: Side? = nil, place: AccountPlace = .first, open: Bool = false) {
        self.place = place
        _side = State(wrappedValue: side ?? Side(open: open, place: place))
        _opened = State(wrappedValue: OpenMemory.load(place.defaults))
    }

    var body: some View {
        let _ = router.bind(path: $path, tasksOf: $tasksOf)
        SideDeck(side: side, swipes: path.count <= 1) {
            SideView(
                side: side,
                open: Self.chat(path),
                pick: { show($0, asLeft: false) },
                openTask: open(task:),
                openBoard: { tasksOf = TasksOf(id: $0) },
                search: { searching = true },
                make: { making = $0 },
                settings: { showMac = true },
                signOut: { signingOut = true }
            )
        } main: {
            chats
        }
        .sheet(isPresented: $showMac) { SettingsSheet() }
        .sheet(isPresented: $searching) {
            SearchSheet { go($0) }
                .notices()
        }
        .sheet(item: $making) { kind in
            switch kind {
            case .bot: NewBotSheet { id in go(.project(id)) }
            case .group: GroupSheet { id in go(.group(id)) }
            }
        }
        // A task from the sidebar's board opens on its project, so Back goes to the lead, as a notification does.
        .sheet(item: $tasksOf) { p in
            TaskSheet(projectId: p.id) { task in
                tasksOf = nil
                to(task.map { store.path(toTask: $0, project: p.id) } ?? [.project(p.id)])
            } close: {
                tasksOf = nil
            }
            .presentationDetents([.medium, .large])
            .presentationBackground(Theme.bg)
        }
        .confirmationDialog(SettingsSheet.signOutTitle(accounts?.said(store.place.id)), isPresented: $signingOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await store.signOut() } }
        }
        // Under the artifact, which can be opened from it; inside the values below, which it needs too.
        .overlay { CatchUpLayer(side: side) }
        // Outside the stack, not on its root: values set inside a stack don't reach pushed screens, so a project's
        // Board sheet couldn't open a task.
        // The same three closures every time this draws (HomeRouter): made here anew, they read as changed, and every
        // row of the chat underneath that reads one (MessageRow) drew again on each push and each Back.
        .environment(\.openTasks, router.openTasks)
        .environment(\.openRoute, router.openRoute)
        .environment(\.replaceTop, router.replaceTop)
        .environment(side)
        // The open artifact floats over everything, full screen or small, so you can chat while it's open.
        .overlay { ArtifactLayer() }
        // Signing out from the menu takes a call or two: said, and nothing else takes a tap meanwhile.
        .overlay { if store.leaving { Leaving() } }
        .overlay(alignment: .bottom) { NoticeBar() }
        .background { ArrivalWatch(side: side, chat: Self.chat(path), top: path.last) }
        // Notifications: registers when they're on. The asking is the primer's, before Home (NotifyPrimerView).
        .task { await AppDelegate.start() }
        // What you shared to Surfers from other apps since it was last open.
        .task { if let accounts { await accounts.sendShared() } else { await store.sendShared() } }
        .onAppear {
            side.go = { show($0, asLeft: $1) }
            side.openTask = open(task:)
            side.openRoute = go
            side.gone = { id in if Self.chat(path) == id { path = []; start() } }
            follow()
            start()
        }
        .onChange(of: path) { old, new in
            // Close the keyboard before the next screen slides in. Left up, UIKit brings it back when you swipe back
            // but SwiftUI doesn't lift the screen for it, so it covers the group or chat and its message box.
            Keyboard.close()
            remember(OpenMemory.update(opened, old: old, new: new))
            if let id = Self.chat(new) { side.visited(id) }
        }
        .onChange(of: store.openTarget) { follow() }
        .task(id: store.wantsCatchUp) { await catchUp() }
        .onChange(of: Talk.shared.wanted) { if Talk.shared.wanted != nil { clearForTalk() } }
        .onChange(of: store.loaded) {
            if store.loaded { waited = false }
            follow()
            start()
        }
        // Another computer has other chats.
        .onChange(of: store.relay.mac?.id) { old, _ in
            guard old != nil else { return }
            path = []
            start()
        }
    }

    // MARK: The chat

    /// The open chat is the stack's root, so there is nothing to go back to from it; a task or a thread is pushed on it.
    private var chats: some View {
        NavigationStack(path: Binding(get: { Array(path.dropFirst()) }, set: { path = Array(path.prefix(1)) + $0 })) {
            Group {
                if store.loaded, let first = path.first {
                    screen(first, root: true).id(first)
                } else {
                    blank
                }
            }
            .navigationDestination(for: Route.self) { screen($0, root: false) }
        }
    }

    @ViewBuilder private func screen(_ route: Route, root: Bool) -> some View {
        switch route {
        // Under the screen on top (a notification's task opens on its bot's chat): built after it (ProjectView).
        case .project(let id): ProjectView(id: id, covered: path.last != route, root: root)
        case .task(let id): TaskView(id: id)
        case .sandbox(let id): SandboxScreen(projectId: id)
        case .group(let id): GroupView(id: id, covered: path.last != route, root: root)
        case .thread(let id): ThreadView(id: id)
        case .board:
            GlobalBoardView(filter: $boardFilter) { task in open(task: task) }
                .screenBackground()
                .topFade()
                .navigationBarTitleDisplayMode(.inline)
        }
    }

    /// No chat to show: still loading, the computer is asleep and nothing of it is kept here, or there is no crew yet.
    private var blank: some View {
        ScrollView {
            VStack(spacing: 0) {
                if store.loaded {
                    if store.index.crew.isEmpty { HomeEmpty(new: { making = $0 }) }
                } else if store.reach == .down {
                    MacAsleep()
                } else if HomeWords.showsLoadFailure(failed: store.loadFailed, waited: waited) {
                    HomeLoadFailed(why: store.loadFailed ?? "").transition(.opacity)
                } else {
                    // The chat you were in last is what comes, so its shapes stand here already.
                    WaitShapes(.chat)
                        .containerRelativeFrame(.vertical) { h, _ in max(0, h - 84) } // its last bubble ends where the message box begins
                        .padding(.horizontal, 16)
                        .late()
                        .transition(.opacity)
                        // A few seconds of rows first: a first try that failed is often followed by one that works.
                        .task {
                            try? await Task.sleep(for: .seconds(HomeWords.loadPatience))
                            if !Task.isCancelled { waited = true }
                        }
                }
            }
            .padding(.vertical, 12)
            .animation(.easeOut(duration: 0.25), value: HomeWords.showsLoadFailure(failed: store.loadFailed, waited: waited))
            .noScrollToTop()
        }
        .surfRefresh { await store.refresh() }
        .screenBackground()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarLeading) { SideButton(chat: nil) } }
    }

    // MARK: Going somewhere

    /// From the widget: what is new, one thing at a time. Just started, the app has what it kept, and the Mac's own news
    /// a moment later; with nothing new there is only the app.
    private func catchUp() async {
        guard store.wantsCatchUp else { return }
        for _ in 0..<30 where Opening.shared.on || store.index.catchUp.isEmpty {
            try? await Task.sleep(for: .milliseconds(100))
            if Task.isCancelled { return }
        }
        store.wantsCatchUp = false
        side.catchUp(store.index.catchUp, than: nil)
    }

    /// The id of the chat a path is in.
    static func chat(_ path: [Route]) -> String? {
        switch path.first {
        case .project(let id), .group(let id): return id
        default: return nil
        }
    }

    /// The app opens in the chat you were in last, as you left it.
    private func start() {
        guard store.loaded, path.isEmpty, store.openTarget == nil, let row = RecentChats.first(side.recent, rows: store.sideRows) else { return }
        path = way(to: row, asLeft: true)
    }

    /// Opens a chat. `asLeft`: with the task or thread you had open in it, as the quick switch and the app's start do.
    /// A name in the sidebar opens the chat itself; a group keeps its thread, which the sidebar has no row for.
    private func show(_ row: SideRow, asLeft: Bool) { to(way(to: row, asLeft: asLeft)) }

    private func way(to row: SideRow, asLeft: Bool) -> [Route] {
        let first: Route
        let keeps: Bool
        switch row {
        case .bot(let p): (first, keeps) = (.project(p.id), asLeft)
        case .group(let g): (first, keeps) = (.group(g.id), asLeft || path.first != .group(g.id))
        }
        if keeps, let child = opened[row.id], stillThere(child) { return [first, child] }
        if opened[row.id] != nil {
            var next = opened
            next[row.id] = nil
            remember(next)
        }
        return [first]
    }

    private func open(task: AgentTask) { to(store.path(toTask: task.id, project: task.projectId)) }

    /// Opens what Search picked, or a crew member or group you just made.
    private func go(_ route: Route) {
        switch route {
        case .task(let id):
            if let t = store.task(id) { open(task: t) }
        case .thread(let id):
            if let th = store.thread(id) { to([.group(th.groupId), route]) }
        case .project, .group: to([route])
        case .sandbox, .board: to(path + [route])
        }
    }

    /// Every way to another chat ends here: the sidebar closes, and the chat changes in place. Only a screen on top of
    /// the same chat slides in or out.
    private func to(_ next: [Route]) {
        side.open = false
        guard next != path else { return }
        guard next.first != path.first, next.count > 1 || path.count > 1 else { return path = next }
        var now = Transaction()
        now.disablesAnimations = true
        withTransaction(now) { path = next }
    }

    private func remember(_ next: [String: Route]) {
        guard next != opened else { return }
        opened = next
        OpenMemory.save(next, place.defaults)
    }

    private func stillThere(_ route: Route?) -> Bool {
        switch route {
        case .thread(let id): return store.thread(id) != nil
        // Only a task still going: a resolved one is history, and the chat is what you came for.
        // Nor a plain chat's task: it was opened for its steps, once, and the chat is where its work shows.
        case .task(let id): return store.task(id).map { $0.status != "done" } ?? false && !store.plainTask(id)
        default: return false
        }
    }

    /// Puts away whatever covers the chat.
    private func clear() {
        showMac = false
        searching = false
        making = nil
        tasksOf = nil
        store.openArtifact = nil
        side.catching = nil
    }

    /// The Action button asked to talk: the chat you are in comes to the front, with its message box (Composer.talkAsAsked).
    private func clearForTalk() {
        clear()
        side.open = false
        switch path.last {
        case .board, .sandbox: path = Array(path.prefix(1))
        default: break
        }
    }

    /// A notification was tapped: its screen, on top of its project so Back goes to the lead.
    private func follow() {
        // A task's notification may be about a bot's part of a group thread, which opens the thread: wait for the state to know.
        guard let target = store.openTarget, store.loaded else { return }
        store.openTarget = nil
        clear()
        let next: [Route]
        switch target {
        // A group's messages carry the group's id where a bot's id would be.
        case .chat(let project): next = [store.group(project) != nil ? .group(project) : .project(project)]
        case .task(let project, let task), .review(let project, let task): next = store.path(toTask: task, project: project)
        case .work(let key):
            // Gone meanwhile, or a link from somewhere else: you stay where you are.
            guard let way = store.path(toWork: key) else { return }
            next = way
        }
        side.open = false
        guard next != path else { return }
        path = next
    }
}

/// Watches for something that starts to need you in a chat you are not in, and has the name at the top say so for a
/// moment (NamePill). The mark on the sidebar's button stays until you have been there. Said once, only as it
/// happens: what waited before the app opened is only on the button.
@MainActor
private struct ArrivalWatch: View {
    @Environment(AppStore.self) private var store
    let side: Side
    let chat: String?
    /// The screen in front: the chat itself, or a task or thread on it.
    let top: Route?
    @State private var known: Set<String>?

    var body: some View {
        let ids = store.loaded ? store.needsYou.map(\.id) : nil
        Color.clear
            .accessibilityHidden(true)
            .onChange(of: ids, initial: true) { _, ids in
                guard let ids else { return known = nil }
                let before = known
                known = Set(ids)
                guard let before, store.reach == .live, store.keptAt == nil, let t = store.needsYou.first(where: { !before.contains($0.id) }), !here(t) else { return }
                let th = t.threadId.flatMap { store.thread($0) }
                let name = th.flatMap { store.group($0.groupId)?.name } ?? store.project(t.projectId)?.name ?? "A crew member"
                side.arrival = Arrival(id: t.id, name: name)
                AccessibilityNotification.Announcement("\(name) needs you").post()
            }
            // Answered somewhere else meanwhile: nothing left to say.
            .onChange(of: ids) { _, ids in
                if let now = side.arrival, ids?.contains(now.id) != true { side.arrival = nil }
            }
            .task(id: side.arrival?.id) {
                guard side.arrival != nil else { return }
                try? await Task.sleep(for: Arrival.shown)
                if !Task.isCancelled { side.arrival = nil }
            }
    }

    /// It is on screen already: its own task or thread, or a card in the chat you are in.
    private func here(_ t: AgentTask) -> Bool {
        if let id = t.threadId, let th = store.thread(id) { return top == .thread(id) || top == .group(th.groupId) }
        return top == .task(t.id) || top == .project(t.projectId)
    }
}

/// Over a chat's message box while the computer can't be reached: what that means for what you send.
@MainActor
struct AsleepLine: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        if store.loaded, store.reach == .down {
            Text(HomeWords.asleep(store.relay.mac?.name))
                .font(.footnote)
                .foregroundStyle(Theme.ink3)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 24)
                .padding(.top, 8)
                .transition(.opacity)
        }
    }
}

/// What the screens call to move around, as closures that stay the same for as long as HomeView lives. SwiftUI
/// tells every reader of an environment value when it changes, and a closure made in body is a new one each time.
@MainActor
final class HomeRouter {
    private var path: Binding<[Route]>?
    private var tasksOf: Binding<HomeView.TasksOf?>?
    private(set) var openTasks: (String) -> Void = { _ in }
    private(set) var openRoute: (Route) -> Void = { _ in }
    private(set) var replaceTop: (Route) -> Void = { _ in }

    init() {
        openTasks = { [weak self] id in self?.tasksOf?.wrappedValue = HomeView.TasksOf(id: id) }
        openRoute = { [weak self] route in self?.path?.wrappedValue.append(route) }
        replaceTop = { [weak self] route in
            guard let path = self?.path, !path.wrappedValue.isEmpty else { return }
            var now = Transaction()
            now.disablesAnimations = true
            withTransaction(now) { path.wrappedValue[path.wrappedValue.count - 1] = route }
        }
    }

    /// Home's own state, handed over each time it draws (the bindings point at the same state every time).
    func bind(path: Binding<[Route]>, tasksOf: Binding<HomeView.TasksOf?>) {
        self.path = path
        self.tasksOf = tasksOf
    }
}

extension EnvironmentValues {
    /// Opens a project's task sheet, from the counts on its row in Search.
    @Entry var openTasks: (String) -> Void = { _ in }
    /// Pushes a route onto Home's NavigationStack (used by ProjectView's Board sheet).
    @Entry var openRoute: (Route) -> Void = { _ in }
    /// Swaps the screen on top of Home's NavigationStack for another, in place (a task switched from its title pill).
    @Entry var replaceTop: (Route) -> Void = { _ in }
}

/// Global Board across every project and bot, from Search's Tasks.
/// Project filter chips at the top; Needs you, Working, Ready, and collapsible Resolved below.
@MainActor
struct GlobalBoardView: View {
    @Environment(AppStore.self) private var store
    @Binding var filter: String?
    let openTask: (AgentTask) -> Void
    @State private var showResolved = false
    @State private var allResolved = false
    @State private var resolvedPulse = 0

    var body: some View {
        let _ = Redraws.note("GlobalBoardView")
        // The board's list, not the tasks: it changes when a status does, while the tasks change on every step. Each
        // card reads its own task.
        let all = store.index.board
        let openTotal = TaskSheetLook.openCount(all)
        let withTasks = Set(all.map(\.projectId))
        let workspaces = store.projects.filter { withTasks.contains($0.id) }
        let activeFilter = filter.flatMap { id in workspaces.contains { $0.id == id } ? id : nil }
        let entries = activeFilter.map { id in all.filter { $0.projectId == id } } ?? all
        let groups = TaskSheetLook.groups(entries)
        let resolved = TaskSheetLook.resolved(entries)

        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Tasks")
                        .font(.largeTitle.weight(.bold))
                    Text(TaskSheetLook.subtitle(open: openTotal, crew: workspaces.count))
                        .font(.subheadline)
                        .foregroundStyle(Theme.ink2)
                }
                .padding(.horizontal, 20)

                if workspaces.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            filterChip(title: "All · \(openTotal)", project: nil, active: activeFilter == nil)
                            ForEach(workspaces) { p in
                                filterChip(title: p.name, project: p, active: activeFilter == p.id)
                            }
                        }
                        .padding(.horizontal, 20)
                    }
                }

                VStack(alignment: .leading, spacing: 20) {
                    if groups.isEmpty && resolved.isEmpty {
                        VStack(spacing: 10) {
                            AppAvatar(size: 56)
                            Text("No tasks yet").font(.headline)
                            Text("Ask a crew member to work on something and its tasks will show up here.")
                                .font(.callout)
                                .foregroundStyle(Theme.ink2)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 24)
                        .padding(.top, 36)
                    } else {
                        if groups.isEmpty {
                            Text("Nothing open right now.")
                                .font(.callout)
                                .foregroundStyle(Theme.ink3)
                                .padding(.horizontal, 4)
                        }
                        ForEach(groups, id: \.kind) { g in
                            VStack(alignment: .leading, spacing: 8) {
                                HStack(spacing: 6) {
                                    StatusIcon(status: g.kind.raw).accessibilityHidden(true)
                                    Text(g.kind.word).font(.subheadline.weight(.semibold))
                                    Text("\(g.ids.count)").font(.subheadline).foregroundStyle(Theme.ink3)
                                }
                                .accessibilityElement(children: .combine)
                                .accessibilityAddTraits(.isHeader)
                                .padding(.horizontal, 4)
                                ForEach(g.ids, id: \.self) { id in card(id, showProject: activeFilter == nil) }
                            }
                        }
                        if !resolved.isEmpty {
                            let cut = !allResolved && resolved.count > BoardLook.resolvedLimit
                            VStack(alignment: .leading, spacing: 8) {
                                Button {
                                    withAnimation(.snappy) { showResolved.toggle() }
                                } label: {
                                    HStack(spacing: 8) {
                                        StatusIcon(status: "done")
                                        Text("Resolved · \(resolved.count)")
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(Theme.ink2)
                                        Spacer(minLength: 0)
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(Theme.ink3)
                                            .rotationEffect(.degrees(showResolved ? 90 : 0))
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 11)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line) }
                                    .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                }
                                .buttonStyle(CardPress(radius: 14))
                                .accessibilityLabel(showResolved ? "Hide resolved tasks" : "Show \(resolved.count) resolved")
                                if showResolved {
                                    ForEach(cut ? Array(resolved.prefix(BoardLook.resolvedLimit)) : resolved, id: \.self) { id in
                                        card(id, showProject: activeFilter == nil)
                                    }
                                    if cut {
                                        Button("Show all \(resolved.count)") { withAnimation(.snappy) { allResolved = true } }
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(Theme.ink2)
                                            .padding(.horizontal, 4)
                                            .padding(.top, 2)
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 12)
            .noScrollToTop()
        }
        .surfRefresh { await store.refresh() }
        .sensoryFeedback(.success, trigger: resolvedPulse)
        .onChange(of: workspaces.map(\.id)) { _, ids in
            if let f = filter, !ids.contains(f) { filter = nil }
        }
    }

    private func filterChip(title: String, project: Project?, active: Bool) -> some View {
        Button {
            withAnimation(.snappy) { filter = project?.id }
        } label: {
            HStack(spacing: 6) {
                if let project { ProjectAvatar(project: project, size: 18) }
                Text(title).lineLimit(1)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(active ? Theme.onInk : Theme.ink)
            .padding(.horizontal, project == nil ? 13 : 10)
            .padding(.vertical, 6)
            .background(active ? Theme.ink : Theme.raised, in: Capsule())
            // 44pt to the finger; the chip keeps its size.
            .frame(minHeight: Theme.hit)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    @ViewBuilder private func card(_ id: String, showProject: Bool) -> some View {
        if let t = store.task(id) {
            Button { openTask(t) } label: {
                BoardCard(
                    task: t,
                    project: showProject ? store.project(t.projectId) : nil,
                    onResolve: QuickResolve.allowed(t) ? { resolve(t) } : nil
                )
            }
            .buttonStyle(CardPress(radius: 14))
            .contextMenu {
                if ResolveRule.shows(t), !ResolveRule.asksFirst(t) {
                    Button("Mark as resolved", systemImage: "checkmark.circle") { resolve(t) }
                }
            }
        }
    }

    private func resolve(_ task: AgentTask) {
        Task { @MainActor in
            if await store.resolve(task: task) { resolvedPulse += 1 }
        }
    }
}

/// One bot in Search's results: face, name, what it last said, its open tasks counted by status (tap for the list),
/// and an ink count of what's new.
@MainActor
struct ProjectRow: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openTasks) private var openTasks
    @Environment(\.dynamicTypeSize) private var textSize
    let project: Project

    var body: some View {
        let _ = Redraws.note("ProjectRow")
        let slice = store.index.project(project.id)
        let unread = slice.totalUnread
        // With the Mac out of reach nothing is known to be running: no blue line, no running dot.
        let live = store.reach != .down
        // Statuses alone: the tasks themselves change on every step they take, and this row shows none of that.
        let statuses = slice.ownStatuses
        let counts = TaskSheetLook.counts(statuses: statuses)
        // Calmer rows (HomeRowLook): a smaller face with room round it, and quiet words unless something is new.
        HStack(spacing: HomeRowLook.gap) {
            ProjectAvatar(project: project, size: HomeRowLook.face, running: live && slice.busy)
            VStack(alignment: .leading, spacing: 2) {
                // The counts sit on the name's line, so what it last said keeps the whole width of its own line and
                // every row is the same height.
                HStack(spacing: 6) {
                    Text(project.name).font(.body.weight(.semibold)).lineLimit(1)
                    if project.muted == true {
                        Image(systemName: "bell.slash.fill")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Theme.ink3)
                            .accessibilityLabel("Notifications muted")
                    }
                    Spacer(minLength: 0)
                    StatusCounts(counts: counts) { openTasks(project.id) }
                    // At the largest text sizes the counts and the time left no room for the name: the time gives way.
                    if !(textSize.isAccessibilitySize && !counts.isEmpty) {
                        Text(Words.when(project.lastActivity)).font(.caption).foregroundStyle(unread > 0 ? Theme.ink2 : Theme.ink4)
                            .lineLimit(1)
                            .layoutPriority(1)
                    }
                }
                HStack(spacing: 8) {
                    Text(line)
                        .font(.subheadline)
                        .foregroundStyle(project.leadBusy && live ? Theme.work : unread > 0 ? Theme.ink : Theme.ink3)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    // The counts carry the yellow dot when a task needs you; the lone dot stays for the lead itself.
                    if slice.needs, !statuses.contains("needs") { NeedsDot() }
                    if unread > 0 { UnreadBadge(count: unread) }
                }
            }
        }
        .padding(.horizontal, HomeRowLook.side)
        .padding(.vertical, HomeRowLook.vertical)
        .contentShape(Rectangle())
    }

    private var line: String {
        if project.leadBusy { return project.leadStep?.isEmpty == false ? project.leadStep! : "Thinking" }
        if let b = store.blocked(project) { return Words.blocked(b) }
        return project.lastLine.isEmpty ? (project.job ?? "No messages yet") : ReplyWords.line(project.lastLine)
    }
}


/// The question on a task, with its answers. Shown on a task card in the chat, and on the task itself.
@MainActor
struct QuestionBody: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    let task: AgentTask
    var onYellow = false
    /// With the mark before the question. A row that already has the task's own mark leaves it out.
    var headed = true
    /// On its yellow card (AskCard): whether the mark is there yet, and where it is.
    var marked = true
    var place: (CGRect) -> Void = { _ in }
    @State private var tapped = 0
    @State private var answered = 0

    @ViewBuilder private func head(_ q: Question) -> some View {
        if onYellow, headed { AskHead(text: q.text, marked: marked, place: place) } else { Text(ReplyWords.line(q.text)).font(.callout).fixedSize(horizontal: false, vertical: true) }
    }

    private func send(_ option: String) {
        tapped += 1
        Task { @MainActor in
            if await store.answer(task, option) { answered += 1 }
        }
    }

    /// One answer as a button. The first is the main one for a permission or a step; the rest are quiet.
    private func answerButton(_ q: Question, _ i: Int, wrap: Bool, sending: String?) -> some View {
        let option = q.options[i]
        let quiet = ((q.kind == "permission" || q.step == true) && i > 0) || q.kind == "computer"
        return Button { send(option) } label: {
            WaitLabel(option, on: sending == option)
        }
        .buttonStyle(InkButton(quiet: quiet, wide: true, wrap: wrap, fill: onYellow ? Theme.answer : Theme.hover))
        // The others fade while one is on its way; the tapped one stays bright with its spinner.
        .opacity(sending == nil || sending == option ? 1 : 0.45)
        .accessibilityValue(sending == option ? "Sending" : "")
    }

    /// The agent you asked to carry on with, while that call is on its way.
    @State private var continuing: String?
    @State private var form = false

    var body: some View {
        if let q = task.question, q.kind == "form", task.threadId != nil, let formId = q.formId {
            // A bot's part of a group thread is hidden: its form opens right here.
            VStack(alignment: .leading, spacing: 12) {
                head(q)
                Button("Answer") { form = true }
                    .buttonStyle(InkButton(wide: true))
            }
            .sheet(isPresented: $form) { FormSheet(messageId: formId) }
        } else if let q = task.question, q.kind == "error", let agent = q.signIn {
            // Its AI's sign-in expired: Sign in, then Continue, the same as the Mac.
            SignInCard(agent: agent, task: true, retry: { await store.answer(task, q.options.first ?? "Continue") }, instead: { a in await store.continueTask(task, on: a) }, inline: true)
                .padding(onYellow ? 4 : 0)
        } else if let q = task.question, q.kind == "form" {
            // The form itself opens from the task, where its questions are.
            VStack(alignment: .leading, spacing: 12) {
                head(q)
                // In a plain chat the form is in the bot's chat itself.
                Button("Answer") { openRoute(store.plainTask(task.id) ? .project(task.projectId) : .task(task.id)) }
                    .buttonStyle(InkButton(wide: true))
            }
        } else if let q = task.question {
            VStack(alignment: .leading, spacing: 12) {
                head(q)
                if let detail = q.detail, !detail.isEmpty {
                    Text(detail)
                        .font(.footnote.monospaced())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(onYellow ? Theme.sigInk.opacity(0.1) : Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
                }
                if q.kind == "computer" {
                    // A sign-in handed to you: the screen has its own Done — hand back bar.
                    Button { openRoute(.sandbox(task.projectId)) } label: {
                        Label("Open the computer", systemImage: "display")
                    }
                    .buttonStyle(InkButton(wide: true))
                }
                if !q.options.isEmpty {
                    // The tapped answer turns into a spinner at once and stays that way until the question is gone,
                    // kept in the store so every place showing this question agrees. Only a failed send brings them back.
                    let sending = store.sendingAnswer(q.id)
                    // The first answer is the main one. A long list gets a row each, and a long answer wraps onto more lines.
                    let wide = q.options.count > 2 || q.options.contains { $0.count > 14 }
                    let layout = wide ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
                    layout {
                        ForEach(q.options.indices, id: \.self) { i in answerButton(q, i, wrap: wide, sending: sending) }
                    }
                    // Out of reach, an answer could only fail: the buttons wait for the Mac.
                    .disabled(sending != nil || store.reach == .down)
                    .opacity(store.reach == .down ? 0.45 : 1)
                    .animation(.snappy(duration: 0.2), value: sending)
                    if store.reach == .down {
                        Label("Answer when your \(Desktop.word) wakes", systemImage: "moon.zzz").font(.footnote).foregroundStyle(onYellow ? Theme.sigInk : Theme.ink2)
                    }
                }
                if q.kind == "error", let alt = store.readyAgents.first(where: { $0 != (task.agent ?? "claude") }) {
                    Button {
                        continuing = alt
                        Task { @MainActor in
                            if await store.continueTask(task, on: alt) { answered += 1 }
                            continuing = nil
                        }
                    } label: {
                        Label { WaitLabel("Continue on \(Words.agent(alt)) instead", on: continuing == alt) } icon: { AgentMark(id: alt, size: 15) }
                    }
                    .buttonStyle(InkButton(quiet: true, wide: true, fill: onYellow ? Theme.answer : Theme.hover))
                    .disabled(continuing != nil || store.sendingAnswer(q.id) != nil)
                }
            }
            .sensoryFeedback(.impact(weight: .light), trigger: tapped)
            .sensoryFeedback(.success, trigger: answered)
        }
    }
}

/// You at the bottom left of the sidebar: the Captain cat in a glass circle, with a dot for the computer: green when
/// connected, blue while connecting, grey when it can't be reached.
@MainActor
struct YouFace: View {
    let reach: AppStore.Reach
    /// Something needs you in your other account.
    var needs = false

    var body: some View {
        Drawing(reach: reach)
            .frame(width: Self.circle, height: Self.circle)
            .modifier(SideGlass(shape: Circle()))
            .contentShape(Circle())
            .overlay {
                if needs {
                    // On the circle's edge, where it is half past one: across from the computer's dot.
                    let out = Self.circle / 2 * CGFloat(0.5).squareRoot()
                    MarkView(mark: .needs, size: Self.mark)
                        .background { Circle().fill(Theme.bg).padding(-Self.ring) }
                        .offset(x: out, y: -out)
                }
            }
            .accessibilityHidden(true)
    }

    static let mark: CGFloat = 14

    /// The cat and its dot, in one Canvas. `dot: false` only for the test that checks the face is centred.
    struct Drawing: View {
        let reach: AppStore.Reach
        var dot = true

        var body: some View {
            let colour = YouFace.dotColor(reach)
            Canvas { ctx, box in
                if let cat = ctx.resolveSymbol(id: 0) {
                    // The cat's own shape doesn't fill its box evenly (room above the ears): moved so the face itself
                    // sits in the middle of the circle (Tests/YouFaceTests measures it).
                    let o = CGPoint(x: box.width * YouFace.shift.width, y: box.height * YouFace.shift.height)
                    ctx.draw(cat, in: CGRect(origin: o, size: box))
                }
                guard dot else { return }
                // The dot on the bottom right, cut out of the face with a clear ring so the glass shows around it.
                let d = YouFace.dot
                let ring = YouFace.ring
                let c = CGPoint(x: box.width - d / 2, y: box.height - d / 2)
                var cut = ctx
                cut.blendMode = .clear
                cut.fill(Path(ellipseIn: CGRect(x: c.x - d / 2 - ring, y: c.y - d / 2 - ring, width: d + ring * 2, height: d + ring * 2)), with: .color(.black))
                ctx.fill(Path(ellipseIn: CGRect(x: c.x - d / 2, y: c.y - d / 2, width: d, height: d)), with: .color(colour))
            } symbols: {
                CatAvatarView(id: "captain", size: YouFace.size, blink: false).tag(0)
            }
            .frame(width: YouFace.size, height: YouFace.size)
        }
    }

    /// The face inside its glass circle.
    static let size: CGFloat = 32
    /// The glass circle around the face, as big as + at the other end of the foot.
    static let circle: CGFloat = SideLook.circle
    static let dot: CGFloat = 9
    static let ring: CGFloat = 2
    /// How far the cat moves inside its box, as a share of it. None now: CatAvatar's frame is centred on the head's
    /// own drawn box, so the cat is centred everywhere (it used to sit 4 px low of 96 at 3x and needed -4/96 here).
    /// Across it is centred to the half pixel an odd 81 px wide cat can't avoid in an even box.
    static let shift = CGSize.zero

    static func dotColor(_ reach: AppStore.Reach) -> Color {
        reach == .live ? Theme.add : reach == .down ? Theme.ink3 : Theme.work
    }

    static func spoken(_ reach: AppStore.Reach) -> String {
        reach == .live ? "connected" : reach == .down ? "can't be reached" : "connecting"
    }

    /// The line under a computer's name in the menu.
    static func state(of id: String, current: String?, reach: AppStore.Reach, online: Set<String>) -> String {
        if id == current {
            return reach == .live ? "Connected" : reach == .down ? "Can't be reached" : "Connecting"
        }
        return online.contains(id) ? "Online" : "Asleep"
    }
}

/// The short line at the bottom: what just happened, or why something failed (a warning mark before the words).
/// Goes away on its own. With Undo, it carries the button.
@MainActor
struct NoticeBar: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        if let notice = store.shown {
            HStack(spacing: 10) {
                if let symbol = notice.symbol {
                    Image(systemName: symbol)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.onInk)
                        .accessibilityHidden(true)
                }
                Text(notice.text)
                    .font(.subheadline.weight(.medium))
                    .multilineTextAlignment(notice.symbol == nil && notice.undo == nil && notice.copy == nil ? .center : .leading)
                if notice.undo != nil || notice.copy != nil {
                    Button(notice.copy == nil ? "Undo" : "Copy") {
                        notice.undo?()
                        if let words = notice.copy { UIPasteboard.general.string = words }
                        withAnimation { store.notice = nil }
                    }
                    .font(.subheadline.weight(.bold))
                    .frame(minHeight: Theme.hit)
                    .contentShape(Rectangle())
                    .padding(.vertical, -11)
                }
            }
            .foregroundStyle(Theme.onInk)
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .background(Theme.ink, in: RoundedRectangle(cornerRadius: Theme.Radius.panel, style: .continuous))
            .padding(.horizontal, 16)
            // Over a chat's message box, not on top of it.
            .padding(.bottom, Self.lift)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .task(id: notice.id) {
                try? await Task.sleep(for: .seconds(Notice.seconds(notice.text, undo: notice.undo != nil || notice.copy != nil)))
                // Only this line: a newer one has its own time.
                if !Task.isCancelled, store.shown?.id == notice.id { withAnimation { store.notice = nil } }
            }
            .onTapGesture { withAnimation { store.notice = nil } }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(notice.kind == .error ? "Error: \(notice.text)" : notice.text)
            .accessibilityHint("Tap to dismiss")
        }
    }

    /// Room for a chat's message box under it.
    static let lift: CGFloat = 76

    nonisolated static func seconds(_ text: String) -> Double { Notice.seconds(text) }
}


/// The empty screen when the Mac can't be reached and nothing from it is kept on the phone yet: what's wrong and what to do.
@MainActor
struct MacAsleep: View {
    @Environment(AppStore.self) private var store
    /// "MacBook Pro is asleep", or "Your Mac is asleep" when its name isn't known (sentence case, not "your Mac").
    nonisolated static func headline(_ name: String?) -> String {
        guard let name = name?.trimmingCharacters(in: .whitespaces), !name.isEmpty else { return "Your \(Desktop.word) is asleep" }
        return "\(name) is asleep"
    }

    /// How long Try again waits for the Mac before saying it didn't answer.
    static let patience: TimeInterval = 8

    /// Whether Try again's wait is over: the Mac answered, or the patience ran out.
    static func waitOver(reach: AppStore.Reach, waited: TimeInterval) -> Bool {
        reach == .live || waited >= patience
    }

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "moon.zzz").font(.system(size: 34)).foregroundStyle(Theme.ink3)
            Text(Self.headline(store.relay.mac?.name)).font(.headline)
            Text("Wake it and make sure Surfers is open there. Your chats show up here as soon as it answers.")
                .font(.callout)
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
            MacRetry()
                .padding(.top, 6)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 32)
        .padding(.top, 40)
    }
}

/// Try again for a Mac that can't be reached, on Home and in Settings: a spinner while it really checks (up to
/// MacAsleep.patience), then what it found. One view, so both places behave the same.
@MainActor
struct MacRetry: View {
    @Environment(AppStore.self) private var store
    var wide = false
    @State private var trying = false
    /// What the last Try again found.
    @State private var result: String?

    var body: some View {
        VStack(spacing: 10) {
            if let result {
                Text(result).font(.footnote).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
                    .frame(maxWidth: wide ? .infinity : nil)
            }
            Button {
                trying = true
                result = nil
                store.connect()
                Task { @MainActor in
                    // Until the Mac answers or it is clear it won't: the spinner follows the real check.
                    let start = Date()
                    while !MacAsleep.waitOver(reach: store.reach, waited: Date().timeIntervalSince(start)) {
                        try? await Task.sleep(for: .milliseconds(250))
                    }
                    trying = false
                    if store.reach != .live { result = "Still no answer from \(store.macName)." }
                }
            } label: {
                WaitLabel("Try again", on: trying)
            }
            .buttonStyle(InkButton(wide: wide))
            .disabled(trying)
        }
    }
}

/// The empty screen when the Mac is there but its state didn't load (the call failed, or it answered in a way this app can't
/// read): why, and Try again. The placeholder rows used to go on forever with no word.
@MainActor
struct HomeLoadFailed: View {
    @Environment(AppStore.self) private var store
    let why: String
    @State private var trying = false

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle").font(.system(size: 30)).foregroundStyle(Theme.ink3)
            Text(HomeWords.loadFailed(store.macName)).font(.headline).multilineTextAlignment(.center)
            if !why.isEmpty {
                Text(why).font(.callout).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
            }
            Button {
                trying = true
                Task { @MainActor in
                    await store.refresh()
                    trying = false
                }
            } label: {
                WaitLabel("Try again", on: trying)
            }
            .buttonStyle(InkButton())
            .disabled(trying)
            .padding(.top, 6)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 32)
        .padding(.top, 40)
    }
}

/// Over Home while you are being signed out: nothing takes a tap, and it says what is happening.
struct Leaving: View {
    var body: some View {
        ZStack {
            Theme.bg.opacity(0.6).ignoresSafeArea()
            HStack(spacing: 10) {
                WaitMark().foregroundStyle(Theme.ink3)
                Text("Signing out…").font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .background(Theme.raised, in: Capsule())
        }
        .accessibilityElement(children: .combine)
    }
}

/// Home's words and rules that have no view of their own, so they can be tested.
enum HomeWords {
    /// How long the placeholder rows show before a failed load is said.
    static let loadPatience: TimeInterval = 4

    /// Whether Home says its state didn't load: a try failed, and the rows have had their few seconds.
    static func showsLoadFailure(failed: String?, waited: Bool) -> Bool {
        failed != nil && waited
    }

    /// "Couldn't load from MacBook Pro", or "from your Mac" when its name isn't known.
    static func loadFailed(_ macName: String) -> String { "Couldn't load from \(macName)" }

    /// Over the + menu's rows while the Mac is out of reach, or not reached yet.
    static func needsDesktop(_ macName: String, connecting: Bool = false) -> String {
        connecting ? "Connecting to \(macName)…" : "Needs \(macName) awake"
    }

    /// Over a chat's message box while the computer is out of reach. Its name isn't always known.
    static func asleep(_ name: String?) -> String { MacAsleep.headline(name) + ". Messages go when it wakes." }

    /// Under New group with no crew member to put in one.
    static let groupNeedsCrew = "Add a crew member first"
}

/// No crew yet: what a crew member is, and a button to make one.
@MainActor
struct HomeEmpty: View {
    var new: (HomeView.Making) -> Void

    var body: some View {
        VStack(spacing: 10) {
            AppAvatar(size: 72)
            Text("Nothing here yet").font(.headline)
            Text("You're the captain. Each crew member takes on a job for you on your \(Desktop.word). Add a few and put them in a group to work together.")
                .font(.callout)
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
            Button("New crew member") { new(.bot) }
                .buttonStyle(InkButton())
                .padding(.top, 6)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 28)
        .padding(.top, 40)
    }
}
