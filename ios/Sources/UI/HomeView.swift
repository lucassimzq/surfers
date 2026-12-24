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
    /// Every task across the crew (GlobalBoardView), from Home's "working · ready" line or Search's Tasks.
    case board
}

/// The first screen: what needs you, then your groups and bots, one row each. Your face at the top left (its menu
/// picks the computer and opens Settings), + at the top right, and Search floating at the bottom within thumb reach.
/// Tasks open from the "working · ready" line, from Search's Tasks, and from each crew member's Board pill.
@MainActor
struct HomeView: View {
    @Environment(AppStore.self) private var store
    @State private var path: [Route] = []
    /// The thread open in each group and the task open in each bot, so coming back to one opens it as you left it.
    @State private var opened = OpenMemory.load()
    /// Project id selected in the board's filter chips, or nil for all workspaces.
    @State private var boardFilter: String?
    @State private var showMac = false
    @State private var making: Making?
    /// Search is open: on iOS 26 right here on Home, before that as a sheet.
    @State private var searching = false
    @State private var query = ""
    @State private var scope = SearchScope.all
    @State private var signingOut = false
    /// The project whose task sheet is open, from the counts on its row.
    @State private var tasksOf: TasksOf?
    /// The path was just set by a notification: it opens exactly that screen, not the task last open there.
    @State private var followed = false
    @State private var router = HomeRouter()
    /// Which of Home's lists is showing: Crews or Projects (kept on this phone), or Search on iOS 26.
    @State private var tab = HomeTab.crews
    @AppStorage("surfers-space") private var spaceRaw = Space.crews.rawValue
    /// The placeholder rows have shown for a few seconds with no state: a load that failed is said now (HomeLoadFailed).
    @State private var waited = false
    @Environment(\.accessibilityReduceMotion) private var calm
    @Environment(\.colorScheme) private var scheme

    struct TasksOf: Identifiable { let id: String }

    enum Making: String, Identifiable {
        case bot, group
        var id: String { rawValue }
    }

    var body: some View {
        let _ = router.bind(path: $path, tasksOf: $tasksOf)
        home
            .sheet(isPresented: $showMac) { SettingsSheet() }
            .sheet(isPresented: Binding(get: { searching && !HomeSearch.inline }, set: { searching = $0 })) {
                SearchSheet { go($0) }
                    .notices()
            }
            .sheet(item: $making) { kind in
                switch kind {
                case .bot: NewBotSheet { id in path.append(.project(id)) }
                case .group: GroupSheet { id in path.append(.group(id)) }
                }
            }
            // A task straight from Home, stacked on its project so Back goes to the lead, as a notification does.
            .sheet(item: $tasksOf) { p in
                TaskSheet(projectId: p.id) { task in
                    tasksOf = nil
                    path = task.map { store.path(toTask: $0, project: p.id) } ?? [.project(p.id)]
                } close: {
                    tasksOf = nil
                }
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.bg)
            }
            .confirmationDialog("Sign out of this iPhone?", isPresented: $signingOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await store.signOut() } }
            }
        // Outside the stacks, not on a root: values set inside a stack don't reach pushed screens, so a project's
        // Board sheet couldn't open a task.
        // The same three closures every time Home draws (HomeRouter): made here anew, they read as changed, and every
        // row of the chat underneath that reads one (MessageRow) drew again on each push and each Back.
        .environment(\.openTasks, router.openTasks)
        .environment(\.openRoute, router.openRoute)
        .environment(\.replaceTop, router.replaceTop)
        // The open artifact floats over everything, full screen or small, so you can chat while it's open.
        .overlay { ArtifactLayer() }
        // Signing out from the menu takes a call or two: said, and nothing else takes a tap meanwhile.
        .overlay { if store.leaving { Leaving() } }
        .overlay(alignment: .bottom) { NoticeBar() }
        // Notifications: registers when they're on. The asking is the primer's, before Home (NotifyPrimerView).
        .task { await AppDelegate.start() }
        // What you shared to Surfers from other apps since it was last open.
        .task { await store.sendShared() }
        .onAppear {
            tab = HomeTab(Space(rawValue: spaceRaw) ?? .crews)
            follow()
        }
        .onChange(of: tab) { _, now in
            // The list you were in is kept; Search is a visit, so leaving it comes back to that list.
            if let space = now.space { spaceRaw = space.rawValue }
        }
        .onChange(of: path) { old, new in
            // Whatever opens (a row, a notification, a search result), Home is on its list when you come back.
            if old.isEmpty, let space = space(of: new.first) { tab = HomeTab(space) }
            // Close the keyboard before the next screen slides in. Left up, UIKit brings it back when you swipe back
            // but SwiftUI doesn't lift the screen for it, so it covers the group or chat and its message box.
            Keyboard.close()
            // Opening a group or bot on its own opens the thread or task you had open there, if it's still around.
            let byNotification = followed
            followed = false
            if !byNotification, let again = OpenMemory.reopen(opened, old: old, new: new), stillThere(again.last) {
                path = again
                return
            }
            let next = OpenMemory.update(opened, old: old, new: new)
            if next != opened {
                opened = next
                OpenMemory.save(next)
            }
        }
        .onChange(of: store.openTarget) { follow() }
        .onChange(of: store.loaded) { follow() }
    }

    /// The + menu's rows. Out of reach they wait, under a line that says why (the section's title).
    @ViewBuilder private func newRows(live: Bool) -> some View {
        Button("New crew member", systemImage: "face.smiling") { making = .bot }
            .disabled(!live)
        Button { making = .group } label: {
            Label("New group", systemImage: "person.3")
            if live, store.live.projects.isEmpty { Text(HomeWords.groupNeedsCrew) }
        }
        .disabled(!live || store.live.projects.isEmpty)
    }

    /// Home's two lists behind Apple's own tab bar (owner's pick 2026-12-22: Crews and Projects, icons only). On
    /// iOS 26 Search is the bar's round button on the right, and its field and results take Home over while you
    /// search; earlier iOS keeps the floating Search pill over each list, which opens Search as a sheet.
    @ViewBuilder private var home: some View {
        if #available(iOS 26, *) {
            // The tab bar is the root and each tab has a stack of its own: inside one outer stack the bar never
            // turns into the search field. Pushed screens hide the bar (stack).
            TabView(selection: $tab) {
                Tab(value: HomeTab.crews) { stack(.crews) { list(.crews) } } label: { tabIcon(.crews) }
                Tab(value: HomeTab.projects) { stack(.projects) { list(.projects) } } label: { tabIcon(.projects) }
                Tab(value: HomeTab.search, role: .search) {
                    stack(.search) { results.searchable(text: $query, prompt: SearchSheet.prompt) }
                }
            }
            // Picking the Search tab turns the tab bar into the field, with the keyboard up. The field is the
            // system's to open: asking for it as well (searchable's isPresented) is refused with "already borrowed".
            .tabViewSearchActivation(.searchTabSelection)
            .tint(Theme.ink)
        } else {
            stack(nil) {
                TabView(selection: $tab) {
                    list(.crews).tabItem { tabIcon(.crews) }.tag(HomeTab.crews)
                    list(.projects).tabItem { tabIcon(.projects) }.tag(HomeTab.projects)
                }
                .tint(Theme.ink)
            }
        }
    }

    /// Home's one path, as the tab showing sees it: the other tabs' stacks stay at their root.
    private func path(in t: HomeTab?) -> Binding<[Route]> {
        guard let t else { return $path }
        return Binding(get: { tab == t ? path : [] }, set: { if tab == t { path = $0 } })
    }

    /// A navigation stack with Home's top bar and the screens it opens. On iOS 26 each tab has one; before that
    /// one holds the whole tab view.
    private func stack<Root: View>(_ t: HomeTab?, @ViewBuilder root: () -> Root) -> some View {
        NavigationStack(path: path(in: t)) {
            root()
                .screenBackground()
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { youMenu }
                    ToolbarItem(placement: .topBarTrailing) {
                        // Always opens: out of reach, or with nobody to group yet, its rows say why they wait. Greyed
                        // out with no word, it looked broken.
                        Menu {
                            if store.reach == .live {
                                newRows(live: true)
                            } else {
                                Section(HomeWords.needsDesktop(store.macName, connecting: store.reach == .connecting)) { newRows(live: false) }
                            }
                        } label: {
                            CentredSymbol("plus", size: 20, weight: .semibold)
                        }
                        .tint(Theme.ink)
                        .accessibilityLabel("New")
                    }
                }
                .navigationDestination(for: Route.self) { route in
                    Group {
                        switch route {
                        // Under the screen on top (a notification's task opens on its bot's chat): built after it (ProjectView).
                        case .project(let id): ProjectView(id: id, covered: path.last != route)
                        case .task(let id): TaskView(id: id)
                        case .sandbox(let id): SandboxScreen(projectId: id)
                        case .group(let id): GroupView(id: id)
                        case .thread(let id): ThreadView(id: id)
                        case .board:
                            GlobalBoardView(filter: $boardFilter) { task in
                                path = store.path(toTask: task.id, project: task.projectId)
                            }
                            .screenBackground()
                            .topFade()
                            .navigationBarTitleDisplayMode(.inline)
                        }
                    }
                    .toolbar(.hidden, for: .tabBar)
                }
        }
    }

    /// A tab's icon with no word under it; VoiceOver still says which list it is. Projects carries a yellow dot
    /// while one of its jobs waits on you and you are in Crews (the Mac's yellow dot on its switch). The dot is drawn
    /// into the icon: the tab bar's own badge is red, and yellow is the one colour that means Needs you.
    @ViewBuilder private func tabIcon(_ space: Space) -> some View {
        if space == .projects, tab != .projects, projectsNeed {
            Image(uiImage: HomeTab.dotted(space.symbol, dark: scheme == .dark)).accessibilityLabel("\(space.label), needs you")
        } else {
            Image(systemName: space.symbol).accessibilityLabel(space.label)
        }
    }

    /// Whether a job in Projects waits on you.
    private var projectsNeed: Bool {
        store.needsYou.contains { Spaces.of(store.project($0.projectId)) == .projects }
    }

    /// Search's results, in the tab bar's Search tab.
    private var results: some View {
        SearchResults(query: query, scope: $scope) { route, message in
            store.focusMessage = message
            searching = false
            query = ""
            tab = HomeTab(Space(rawValue: spaceRaw) ?? .crews)
            go(route)
        }
        .topFade()
    }

    /// The list a route belongs to: a crew's or a job's by its crew, a group's is Crews.
    private func space(of route: Route?) -> Space? {
        switch route {
        case .project(let id), .sandbox(let id): return store.project(id).map { Spaces.of($0) }
        case .task(let id): return store.task(id).flatMap { store.project($0.projectId) }.map { Spaces.of($0) }
        case .group, .thread: return .crews
        case .board, nil: return nil
        }
    }

    /// Opens what Search picked: a task on top of its bot (or its group thread), anything else on Home.
    private func go(_ route: Route) {
        if case .task(let id) = route, let t = store.task(id) {
            path = store.path(toTask: id, project: t.projectId)
        } else {
            path.append(route)
        }
    }

    /// Your face at the top left, with the computer's state as a dot on it. Its menu picks which computer to talk to
    /// (when there's more than one), and opens Settings.
    private var youMenu: some View {
        let macs = store.relay.macs
        let current = store.relay.mac?.id
        return Menu {
            if !macs.isEmpty {
                Section(Desktop.title) {
                    ForEach(macs) { m in
                        Button {
                            store.use(mac: m.id)
                        } label: {
                            Text(m.name)
                            Text(YouFace.state(of: m.id, current: current, reach: store.reach, online: store.relay.online))
                            if m.id == current { Image(systemName: "checkmark") }
                        }
                    }
                }
            }
            Section {
                Button("Settings", systemImage: "gearshape") { showMac = true }
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right") { signingOut = true }
            }
        } label: {
            YouFace(reach: store.reach)
        }
        .accessibilityLabel("You, \(store.relay.mac?.name ?? Desktop.title) \(YouFace.spoken(store.reach))")
    }

    /// A List, for the rows' sideways swipes (Pin, Mark as read, Mute): only the system's own list has them, with
    /// the feel people know from Messages. Everything else in it is drawn as it was in a plain scroll view (homeRow).
    private func list(_ space: Space) -> some View {
        let _ = Redraws.note("HomeChats")
        let gap: CGFloat = 26
        let rows = store.loaded ? Spaces.rows(store.sideRows, in: space) : []
        let order = rows.map(\.id)
        return List {
            Color.clear.frame(height: 12).noScrollToTop().homeRow()
            // With nothing kept and the Mac asleep, MacAsleep below says it once: no blank headline above it.
            // The headline and the yellow cards are Crews': Projects shows what needs you on its own job lines.
            if space == .crews, store.loaded || store.reach != .down { hero.padding(.bottom, gap).homeRow() }
            if space == .crews, store.reach != .down, let card = store.live.updateCard {
                UpdateCardView(card: card).padding(.horizontal, 20).padding(.bottom, gap).homeRow()
            }
            if space == .crews, !store.needsYou.isEmpty {
                NeedsYouCards(open: { path = store.path(toTask: $0.id, project: $0.projectId) })
                    .padding(.bottom, gap)
                    .homeRow()
            }
            if !store.loaded && store.reach != .down {
                if HomeWords.showsLoadFailure(failed: store.loadFailed, waited: waited) {
                    HomeLoadFailed(why: store.loadFailed ?? "")
                        .transition(.opacity)
                        .homeRow()
                } else {
                    FoamRows()
                        .transition(.opacity)
                        // A few seconds of rows first: a first try that failed is often followed by one that works.
                        .task {
                            try? await Task.sleep(for: .seconds(HomeWords.loadPatience))
                            if !Task.isCancelled { waited = true }
                        }
                        .homeRow()
                }
            }
            if !store.loaded && store.reach == .down {
                MacAsleep().homeRow()
            }
            if store.loaded, space == .crews {
                // One row per chat: pinned first, then latest worked on top, matching the Mac's Crews list.
                if !rows.isEmpty {
                    LatestRows(rows: rows)
                }
                if store.live.projects.isEmpty {
                    HomeEmpty(new: { making = $0 }).padding(.top, rows.isEmpty ? 0 : gap).homeRow()
                }
            }
            if store.loaded, space == .projects {
                let projects = rows.compactMap { row -> Project? in
                    if case .bot(let p) = row { return p }
                    return nil
                }
                if projects.isEmpty {
                    ProjectsEmpty().homeRow()
                } else {
                    ProjectsRows(projects: projects) { path = store.path(toTask: $0.id, project: $0.projectId) }
                }
            }
            Color.clear.frame(height: 12).homeRow()
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 1)
        .topFade()
        .modifier(HomeSearch(searching: $searching))
        .surfRefresh { await store.refresh() }
        .animation(.easeOut(duration: 0.25), value: store.loaded)
        .animation(.easeOut(duration: 0.25), value: HomeWords.showsLoadFailure(failed: store.loadFailed, waited: waited))
        // Rows glide to their new place when the order changes (a pin, or a chat that just got a reply).
        .animation(calm ? .easeInOut(duration: 0.1) : .snappy(duration: 0.28), value: order)
        .onChange(of: store.loaded) { if store.loaded { waited = false } }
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

    /// A notification was tapped: its screen, on top of its project so Back goes to the lead.
    private func follow() {
        // A task's notification may be about a bot's part of a group thread, which opens the thread: wait for the state to know.
        guard let target = store.openTarget, store.loaded else { return }
        store.openTarget = nil
        showMac = false
        searching = false
        query = ""
        making = nil
        tasksOf = nil
        store.openArtifact = nil
        let next: [Route]
        switch target {
        // A group's messages carry the group's id where a bot's id would be.
        case .chat(let project): next = [store.group(project) != nil ? .group(project) : .project(project)]
        case .task(let project, let task), .review(let project, let task): next = store.path(toTask: task, project: project)
        }
        guard next != path else { return }
        followed = true
        path = next
    }

    private var hero: some View {
        let n = store.needsYou.count
        return VStack(alignment: .leading, spacing: 6) {
            Text(!store.loaded ? " " : n == 0 ? "All clear" : n == 1 ? "1 needs you" : "\(n) need you")
                .font(.largeTitle.weight(.bold))
                .contentTransition(.numericText())
                .animation(.snappy, value: n)
            if store.reach == .down {
                // With the copy kept on the phone: say how old it is.
                Label(store.keptAt.map { "\(store.macName) is asleep. As of \(Date(timeIntervalSince1970: $0 / 1000).formatted(date: .omitted, time: .shortened)); messages you send go when it wakes." }
                      ?? "Can't reach \(store.macName). It may be asleep, or the app is closed there.", systemImage: "moon.zzz")
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
            } else if store.loaded {
                let working = store.index.workingCount
                let ready = store.index.readyCount
                if working > 0 || ready > 0 {
                    Button {
                        path.append(.board)
                    } label: {
                        HStack(spacing: 6) {
                            if working > 0 { StatusCount(count: .init(kind: .working, count: working)) }
                            if working > 0 && ready > 0 {
                                Text("·").foregroundStyle(Theme.ink3)
                            }
                            if ready > 0 { StatusCount(count: .init(kind: .ready, count: ready)) }
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(Theme.ink3)
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 6)
                        .background(Theme.raised, in: Capsule())
                        .overlay { Capsule().strokeBorder(Theme.line) }
                    }
                    .buttonStyle(CardPress(radius: 14))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel([working > 0 ? "\(working) working" : nil, ready > 0 ? "\(ready) ready" : nil].compactMap { $0 }.joined(separator: ", "))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityHint("Opens every task")
                } else {
                    Text("Nothing is running")
                        .font(.subheadline)
                        .foregroundStyle(Theme.ink2)
                }
            }
        }
        .padding(.horizontal, 20)
    }
}

/// The bots and groups on Home as rows of its List: a Pinned block first (in pin order), then the rest, latest worked
/// on top (matching the Mac's sidebar). Rows glide when their order changes.
/// Swipe a row from the left to pin or unpin it, from the right for Mark as read and Mute (the system's own list
/// swipe, as in Messages and Mail); holding a row keeps the full menu.
@MainActor
struct LatestRows: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openTasks) private var openTasks
    @Environment(\.openRoute) private var openRoute
    let rows: [SideRow]

    var body: some View {
        ForEach(SideOrder.items(rows)) { item in
            switch item {
            case .heading(let h):
                HomeHeading(words: h.rawValue, first: h == .pinned).homeRow()
            case .row(let row):
                chat(row).homeRow()
            }
        }
    }

    private func chat(_ row: SideRow) -> some View {
        let pinned = row.pinnedAt != nil
        let new = unread(row)
        return Button { openRoute(route(row)) } label: { label(row) }
            .buttonStyle(RowPress())
            .padding(.vertical, HomeRowLook.between / 2)
            .contextMenu {
                Button(pinned ? "Unpin" : "Pin to top", systemImage: pinned ? "pin.slash" : "pin") {
                    store.setPinned(row, !pinned)
                }
                if new > 0 {
                    Button("Mark as read", systemImage: "envelope.open") { markRead(row) }
                }
                if case .bot(let p) = row {
                    if hasTasks(row) {
                        Button("Board", systemImage: "rectangle.stack") { openTasks(p.id) }
                    }
                    let muted = p.muted == true
                    Button(muted ? "Turn notifications on" : "Mute notifications", systemImage: muted ? "bell" : "bell.slash") {
                        store.setMuted(p, !muted)
                    }
                }
            }
            .swipeActions(edge: .leading, allowsFullSwipe: true) { swipe(HomeSwipe.leading(row), row) }
            .swipeActions(edge: .trailing, allowsFullSwipe: new > 0) {
                ForEach(HomeSwipe.trailing(row, unread: new), id: \.self) { swipe($0, row) }
            }
    }

    /// One swipe button. Neutral grey, and the app's blue for Mark as read: never yellow, which only means Needs you.
    private func swipe(_ action: HomeSwipe, _ row: SideRow) -> some View {
        Button {
            switch action {
            case .pin: store.setPinned(row, true)
            case .unpin: store.setPinned(row, false)
            case .read: markRead(row)
            case .mute: if case .bot(let p) = row { store.setMuted(p, true) }
            case .unmute: if case .bot(let p) = row { store.setMuted(p, false) }
            }
        } label: {
            Label(action.word, systemImage: action.symbol)
        }
        .accessibilityLabel(action.spoken)
        .tint(action == .read ? Theme.swipeRead : Theme.swipe)
    }

    private func unread(_ row: SideRow) -> Int {
        switch row {
        case .bot(let p): return store.index.project(p.id).totalUnread
        case .group(let g): return store.index.group(g.id).unread
        }
    }

    private func hasTasks(_ row: SideRow) -> Bool {
        if case .bot(let p) = row { return !store.index.project(p.id).ownStatuses.isEmpty }
        return false
    }

    private func markRead(_ row: SideRow) {
        switch row {
        case .bot(let p): store.markRead(project: p)
        case .group(let g): store.markRead(group: g)
        }
    }

    private func route(_ row: SideRow) -> Route {
        switch row {
        case .bot(let p): return .project(p.id)
        case .group(let g): return .group(g.id)
        }
    }

    @ViewBuilder
    private func label(_ row: SideRow) -> some View {
        switch row {
        case .bot(let p): ProjectRow(project: p)
        case .group(let g): GroupRow(group: g)
        }
    }
}

/// "Pinned" and "Latest" over Home's two blocks: small and quiet, in line with the faces.
struct HomeHeading: View {
    let words: String
    /// The first heading sits right under what is above the list; the next one gets room over it.
    var first = true

    var body: some View {
        Text(words)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.ink3)
            .padding(.horizontal, HomeRowLook.side)
            .padding(.top, first ? 0 : 14)
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// A part of Home's List drawn as before it was a List: edge to edge, no separator, no cell background.
    func homeRow() -> some View {
        listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }
}

/// What Home's pushed screens call to move around, as closures that stay the same for as long as Home lives. SwiftUI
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
    /// Opens a project's task sheet on Home, from the counts on its row.
    @Entry var openTasks: (String) -> Void = { _ in }
    /// Pushes a route onto Home's NavigationStack (used by ProjectView's Board sheet).
    @Entry var openRoute: (Route) -> Void = { _ in }
    /// Swaps the screen on top of Home's NavigationStack for another, in place (a task switched from its title pill).
    @Entry var replaceTop: (Route) -> Void = { _ in }
}

/// Global Board across every project and bot, from Home's "working · ready" line and Search's Tasks.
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

/// One bot on Home: face, name, what it last said, its open tasks counted by status (tap for the list),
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
                    // No pin mark: a pinned chat sits under Home's Pinned heading.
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
        if let b = store.blocked(project) { return b.why == "off" ? "Connect an AI" : "\(Words.agent(b.agent)) hit its usage limit" }
        return project.lastLine.isEmpty ? (project.job ?? "No messages yet") : ReplyWords.line(project.lastLine)
    }
}


/// The cards at the top of Home: one per task waiting on you. Swipe sideways for the next one.
@MainActor
struct NeedsYouCards: View {
    @Environment(AppStore.self) private var store
    var open: (AgentTask) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 10) {
                ForEach(store.needsYou) { task in
                    VStack(alignment: .leading, spacing: 12) {
                        Button { open(task) } label: {
                            HStack(spacing: 10) {
                                if let p = store.project(task.projectId) { ProjectAvatar(project: p, size: 30) }
                                // A bot's part of a group thread reads as the thread: its title, and who asks in which group.
                                let th = task.threadId.flatMap { store.thread($0) }
                                let where_ = th.flatMap { store.group($0.groupId) }.map { " in " + $0.name } ?? ""
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(th?.title ?? task.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                                    Text((store.project(task.projectId)?.name ?? "") + where_).font(.caption).foregroundStyle(Theme.sigInk.opacity(0.75)).lineLimit(1)
                                }
                                Spacer(minLength: 0)
                                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).opacity(0.5)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(CardPress(radius: 10))
                        QuestionBody(task: task, onYellow: true, compact: true)
                    }
                    .padding(16)
                    .foregroundStyle(Theme.sigInk)
                    .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: Theme.Radius.panel, style: .continuous))
                    .containerRelativeFrame(.horizontal)
                }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.viewAligned)
        .scrollIndicators(.hidden)
        .contentMargins(.horizontal, 20, for: .scrollContent)
        .animation(.snappy, value: store.needsYou.map(\.id))
    }
}

/// The question on a task, with its answers. Shown on Home, on a task card in the chat, and on the task itself.
@MainActor
struct QuestionBody: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    var onYellow = false
    /// Home's cards: the question in two lines, the command in one, Allow and Deny side by side.
    var compact = false
    @State private var tapped = 0
    @State private var answered = 0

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
            if sending == option {
                HStack(spacing: 8) {
                    ProgressView().tint(quiet ? Theme.ink : Theme.onInk)
                    Text(option).lineLimit(1)
                }
            } else {
                Text(option)
            }
        }
        .buttonStyle(InkButton(quiet: quiet, wide: true, wrap: wrap))
        // The others fade while one is on its way; the tapped one stays bright with its spinner.
        .opacity(sending == nil || sending == option ? 1 : 0.45)
        .accessibilityValue(sending == option ? "Sending" : "")
    }

    /// A lesser answer on Home's compact card ("Always allow npm install"): words only, still a full-height tap.
    private func smallAnswer(_ q: Question, _ i: Int, sending: String?) -> some View {
        let option = q.options[i]
        return Button { send(option) } label: {
            HStack(spacing: 6) {
                if sending == option { ProgressView().controlSize(.small) }
                Text(option).font(.footnote.weight(.semibold)).underline().lineLimit(1)
            }
            .frame(maxWidth: .infinity, minHeight: Theme.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.vertical, -8)
        .opacity(sending == nil || sending == option ? 1 : 0.45)
        .accessibilityValue(sending == option ? "Sending" : "")
    }

    /// The agent you asked to carry on with, while that call is on its way.
    @State private var continuing: String?
    @State private var form = false

    var body: some View {
        if let q = task.question, q.kind == "form", task.threadId != nil, let formId = q.formId {
            // A bot's part of a group thread is hidden: its form opens right here.
            VStack(alignment: .leading, spacing: 10) {
                Text(ReplyWords.line(q.text)).font(.callout)
                Button("Answer") { form = true }
                    .buttonStyle(InkButton(wide: true))
            }
            .sheet(isPresented: $form) { FormSheet(messageId: formId) }
        } else if let q = task.question, q.kind == "error", let agent = q.signIn {
            // Its AI's sign-in expired: Sign in, then Continue, the same as the Mac.
            SignInCard(agent: agent, task: true, retry: { await store.answer(task, q.options.first ?? "Continue") }, instead: { a in await store.continueTask(task, on: a) }, inline: true)
        } else if let q = task.question, q.kind == "form" {
            // The form itself opens from the task, where its questions are.
            VStack(alignment: .leading, spacing: 10) {
                Text(ReplyWords.line(q.text)).font(.callout)
                // In a plain chat the form is in the bot's chat itself.
                NavigationLink(value: store.plainTask(task.id) ? Route.project(task.projectId) : Route.task(task.id)) { Text("Answer") }
                    .buttonStyle(InkButton(wide: true))
            }
        } else if let q = task.question {
            VStack(alignment: .leading, spacing: 10) {
                Text(ReplyWords.line(q.text)).font(.callout).lineLimit(compact ? 2 : nil).fixedSize(horizontal: false, vertical: true)
                if let detail = q.detail, !detail.isEmpty {
                    Text(detail)
                        .font(.footnote.monospaced())
                        .lineLimit(compact ? 1 : nil)
                        .truncationMode(.middle)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(onYellow ? Theme.sigInk.opacity(0.1) : Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
                }
                if q.kind == "computer" {
                    // A sign-in handed to you: the screen has its own Done — hand back bar.
                    NavigationLink(value: Route.sandbox(task.projectId)) {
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
                    Group {
                        if compact {
                            // Home: short enough that the chats under it stay on the first screen. Everything is on the task.
                            let plan = QuestionLook.compact(kind: q.kind, options: q.options)
                            if !plan.row.isEmpty {
                                HStack(spacing: 8) {
                                    ForEach(plan.row, id: \.self) { i in answerButton(q, i, wrap: false, sending: sending) }
                                }
                            }
                            if !plan.stack.isEmpty {
                                VStack(spacing: 8) {
                                    ForEach(plan.stack, id: \.self) { i in answerButton(q, i, wrap: false, sending: sending) }
                                }
                            }
                            ForEach(plan.small, id: \.self) { i in smallAnswer(q, i, sending: sending) }
                            if plan.more > 0 {
                                Text(plan.more == 1 ? "1 more answer on the task" : "\(plan.more) more answers on the task")
                                    .font(.footnote)
                                    .opacity(0.75)
                            }
                        } else {
                            let layout = wide ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
                            layout {
                                ForEach(q.options.indices, id: \.self) { i in answerButton(q, i, wrap: wide, sending: sending) }
                            }
                        }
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
                        if continuing == alt { ProgressView().tint(Theme.ink) } else {
                            Label { Text("Continue on \(Words.agent(alt)) instead") } icon: { AgentMark(id: alt, size: 15) }
                        }
                    }
                    .buttonStyle(InkButton(quiet: true, wide: true))
                    .disabled(continuing != nil || store.sendingAnswer(q.id) != nil)
                }
            }
            .sensoryFeedback(.impact(weight: .light), trigger: tapped)
            .sensoryFeedback(.success, trigger: answered)
        }
    }
}

/// You at the top left of Home: the Captain cat with a dot for the computer: green when connected, blue while
/// connecting, grey when it can't be reached. Cat and dot are one Canvas: iOS 27's toolbar glass recolours separate
/// shapes inside a toolbar item (white in dark mode), but leaves a Canvas drawing alone.
@MainActor
struct YouFace: View {
    let reach: AppStore.Reach

    var body: some View {
        Group {
            if #available(iOS 26, *) {
                // The toolbar's own glass, as round and as far from the edge as +'s on every phone: it fits its circle to
                // an icon-sized item, and the face draws past that. At its full size the glass was a wide capsule; with
                // glass of our own it sat 14pt too far in.
                Drawing(reach: reach).frame(width: 20, height: 20)
            } else {
                Drawing(reach: reach)
                    .frame(width: Self.circle, height: Self.circle)
                    .modifier(GlassCircle())
                    .contentShape(Circle())
            }
        }
        .accessibilityHidden(true)
    }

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
    /// The glass circle around the face: as big as the toolbar's circle around + beside it.
    static let circle: CGFloat = 44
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

/// Plain glass (the interactive kind can take the touch before the menu does); a raised circle before iOS 26.
private struct GlassCircle: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.glassEffect(.regular, in: Circle())
        } else {
            content.background(Theme.raised, in: Circle())
        }
    }
}

/// Which of Home's tabs is showing.
enum HomeTab: Hashable {
    case crews, projects, search

    init(_ space: Space) { self = space == .crews ? .crews : .projects }

    /// The list it shows; nil for Search.
    var space: Space? {
        switch self {
        case .crews: return .crews
        case .projects: return .projects
        case .search: return nil
        }
    }

    /// A tab icon with the Needs you mark at its top right, as one picture in its own colours (the tab bar tints a
    /// plain symbol whole, and its own badge is red and can't be recoloured on iOS 26).
    @MainActor static func dotted(_ symbol: String, dark: Bool) -> UIImage {
        let ink = UIColor(Theme.ink).resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light))
        let glyph = (UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 23, weight: .medium)) ?? UIImage())
            .withTintColor(ink, renderingMode: .alwaysOriginal)
        let dot: CGFloat = 13
        // Room on both sides, so the glyph stays in the middle of its tab with the mark hanging off its corner.
        let size = CGSize(width: glyph.size.width + dot * 2, height: glyph.size.height + dot)
        return UIGraphicsImageRenderer(size: size).image { _ in
            glyph.draw(at: CGPoint(x: dot, y: dot / 2))
            // The mark the task itself wears (MarkArt), small.
            let yellow = UIColor(Theme.need).resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light))
            guard let cg = UIGraphicsGetCurrentContext() else { return }
            cg.translateBy(x: size.width - dot, y: 0)
            cg.scaleBy(x: dot / MarkArt.grid, y: dot / MarkArt.grid)
            cg.setLineCap(.round)
            cg.setLineWidth(2.6)
            cg.setStrokeColor(yellow.cgColor)
            cg.setFillColor(yellow.cgColor)
            cg.addPath(MarkArt.arc(0.5).cgPath)
            cg.strokePath()
            cg.addPath(MarkArt.dots([3, 4, 5], radius: 1.3).cgPath)
            cg.fillPath()
        }.withRenderingMode(.alwaysOriginal)
    }
}

/// Search on Home. On iOS 26 it is the tab bar's own round Search button (HomeView.home), and the results show on
/// Home itself, so this adds nothing. Earlier iOS gets a floating pill of our own over each list, which opens Search
/// as a sheet.
struct HomeSearch: ViewModifier {
    @Binding var searching: Bool

    static var inline: Bool { if #available(iOS 26, *) { true } else { false } }

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
        } else {
            content.safeAreaInset(edge: .bottom) {
                Button { searching = true } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").fontWeight(.semibold)
                        Text(SearchSheet.prompt)
                        Spacer(minLength: 0)
                    }
                    .font(.body)
                    .foregroundStyle(Theme.ink2)
                    .padding(.horizontal, 16)
                    .frame(height: 48)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay { Capsule().strokeBorder(Theme.line) }
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
                .accessibilityLabel("Search")
            }
        }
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
                    .multilineTextAlignment(notice.symbol == nil && notice.undo == nil ? .center : .leading)
                if let undo = notice.undo {
                    Button("Undo") {
                        undo()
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
            // Over the floating tab bar and a chat's message box, not on top of them.
            .padding(.bottom, Self.lift)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .task(id: notice.id) {
                try? await Task.sleep(for: .seconds(Notice.seconds(notice.text, undo: notice.undo != nil)))
                // Only this line: a newer one has its own time.
                if !Task.isCancelled, store.shown?.id == notice.id { withAnimation { store.notice = nil } }
            }
            .onTapGesture { withAnimation { store.notice = nil } }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(notice.kind == .error ? "Error: \(notice.text)" : notice.text)
            .accessibilityHint("Tap to dismiss")
        }
    }

    /// Room for the tab bar (or a chat's message box) under it.
    static let lift: CGFloat = 76

    nonisolated static func seconds(_ text: String) -> Double { Notice.seconds(text) }
}


/// Home when the Mac can't be reached and nothing from it is kept on the phone yet: what's wrong and what to do.
@MainActor
struct MacAsleep: View {
    @Environment(AppStore.self) private var store
    /// "MacBook Pro is asleep", or "Your Mac is asleep" when its name isn't known (sentence case, not "your Mac").
    static func headline(_ name: String?) -> String {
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
                if trying { ProgressView().tint(Theme.onInk) } else { Text("Try again") }
            }
            .buttonStyle(InkButton(wide: wide))
            .disabled(trying)
        }
    }
}

/// Home when the Mac is there but its state didn't load (the call failed, or it answered in a way this app can't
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
                if trying { ProgressView().tint(Theme.onInk) } else { Text("Try again") }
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
                ProgressView()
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

    /// Under New group with no crew member to put in one.
    static let groupNeedsCrew = "Add a crew member first"
}

/// Home with nothing on it yet: what a bot is, and a button to make one.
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
