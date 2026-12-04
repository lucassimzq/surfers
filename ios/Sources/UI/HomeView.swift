import SwiftUI

/// Where a row leads.
extension AppStore {
    /// The screens a task opens to: its bot's chat, then the task. A bot's part of a group thread is hidden, so that
    /// opens the group, then the thread.
    func path(toTask id: String, project: String) -> [Route] {
        if let thId = task(id)?.threadId, let th = thread(thId) { return [.group(th.groupId), .thread(th.id)] }
        return [.project(project), .task(id)]
    }
}

enum Route: Hashable {
    case project(String)
    case task(String)
    case sandbox(String)
    /// A group chat: its threads and the box that starts a new one.
    case group(String)
    case thread(String)
}

/// The first screen: Chats (what needs you, then your groups and bots, one row each) and Tasks (a global board across workspaces),
/// switched with the system tab bar (Liquid Glass on iOS 26).
@MainActor
struct HomeView: View {
    @Environment(AppStore.self) private var store
    @State private var path: [Route] = []
    /// The thread open in each group and the task open in each bot, so coming back to one opens it as you left it.
    @State private var opened = OpenMemory.load()
    @State private var tab: HomeTab = .chats
    /// Project id selected in the Tasks tab's filter chips, or nil for all workspaces.
    @State private var boardFilter: String?
    @State private var showMac = false
    @State private var making: Making?
    @State private var searching = false
    @State private var reordering = false
    /// The project whose task sheet is open, from the counts on its row.
    @State private var tasksOf: TasksOf?
    /// The path was just set by a notification: it opens exactly that screen, not the task last open there.
    @State private var followed = false

    enum HomeTab: String, CaseIterable {
        case chats = "Chats", tasks = "Tasks"
        var icon: String { self == .chats ? "bubble.left.and.bubble.right.fill" : "checklist" }
    }
    struct TasksOf: Identifiable { let id: String }

    enum Making: String, Identifiable {
        case bot, group
        var id: String { rawValue }
    }

    var body: some View {
        @Bindable var store = store
        NavigationStack(path: $path) {
            // The system tab bar, so on iOS 26 it is Apple's own Liquid Glass bar: icon over label, and the
            // selected pill swells and flows like water as you hold and slide. It lives inside the stack, so a pushed
            // chat covers it and the message box keeps the bottom of the screen.
            TabView(selection: $tab) {
                chatsBody
                    .screenBackground()
                    .tabItem { Label(HomeTab.chats.rawValue, systemImage: HomeTab.chats.icon) }
                    .tag(HomeTab.chats)
                GlobalBoardView(filter: $boardFilter) { task in
                    path = [.project(task.projectId), .task(task.id)]
                }
                .screenBackground()
                .tabItem { Label(HomeTab.tasks.rawValue, systemImage: HomeTab.tasks.icon) }
                // Only what needs you, the same number as the headline: working tasks don't raise a red badge.
                .badge(store.needsYou.count)
                .tag(HomeTab.tasks)
            }
            .tint(Theme.ink)
            // Same order as the Mac: your Mac on the left, then search before new on the right.
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showMac = true } label: { MacPill() }
                        .buttonStyle(.plain)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { searching = true } label: {
                        Image(systemName: "magnifyingglass").fontWeight(.semibold)
                    }
                    .tint(Theme.ink)
                    .accessibilityLabel("Search")
                    .disabled(!store.loaded)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("New crew member", systemImage: "face.smiling") { making = .bot }
                        Button("New group", systemImage: "person.3") { making = .group }
                            .disabled(store.live.projects.isEmpty)
                    } label: {
                        Image(systemName: "plus").fontWeight(.semibold)
                    }
                    .tint(Theme.ink)
                    .accessibilityLabel("New")
                    .disabled(store.reach != .live)
                }
            }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .project(let id): ProjectView(id: id)
                case .task(let id): TaskView(id: id)
                case .sandbox(let id): SandboxScreen(projectId: id)
                case .group(let id): GroupView(id: id)
                case .thread(let id): ThreadView(id: id)
                }
            }
            .sheet(isPresented: $showMac) { SettingsSheet() }
            .sheet(isPresented: $searching) {
                SearchSheet { route in
                    if case .task(let id) = route, let t = store.task(id) {
                        path = store.path(toTask: id, project: t.projectId)
                    } else {
                        path.append(route)
                    }
                }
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
                    path = task.map { [.project(p.id), .task($0)] } ?? [.project(p.id)]
                } close: {
                    tasksOf = nil
                }
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.bg)
            }
        }
        // On the stack itself, not its root: values set inside the stack don't reach pushed screens, so a project's
        // Board sheet couldn't open a task.
        .environment(\.openTasks) { tasksOf = TasksOf(id: $0) }
        .environment(\.openRoute) { path.append($0) }
        .environment(\.replaceTop) { route in
            guard !path.isEmpty else { return }
            var now = Transaction()
            now.disablesAnimations = true
            withTransaction(now) { path[path.count - 1] = route }
        }
        // The open artifact floats over everything, full screen or small, so you can chat while it's open.
        .overlay { ArtifactLayer() }
        .overlay(alignment: .bottom) { NoticeBar(text: $store.notice) }
        // Notifications: registers when they're on. The asking is the primer's, before Home (NotifyPrimerView).
        .task { await AppDelegate.start() }
        // What you shared to Surfers from other apps since it was last open.
        .task { await store.sendShared() }
        .onAppear { follow() }
        .onChange(of: path) { old, new in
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

    private var chatsBody: some View {
        let _ = Redraws.note("HomeChats")
        return ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                // With nothing kept and the Mac asleep, MacAsleep below says it once: no blank headline above it.
                if store.loaded || store.reach != .down { hero }
                if !store.needsYou.isEmpty { NeedsYouCards(open: { path = store.path(toTask: $0.id, project: $0.projectId) }) }
                if !store.loaded && store.reach != .down {
                    FoamRows()
                        .transition(.opacity)
                }
                if !store.loaded && store.reach == .down {
                    MacAsleep()
                }
                if store.loaded {
                    // One list, one row per chat: bots and groups mixed, in your own order, the same as the Mac's
                    // sidebar. Long-press a row and drag to change it.
                    let rows = store.sideRows
                    if !rows.isEmpty {
                        ReorderRows(rows: rows, spacing: 4, dragging: $reordering)
                    }
                    if store.live.projects.isEmpty {
                        HomeEmpty(new: { making = $0 })
                    }
                }
            }
            // Fill the width even when there's little to show (Mac asleep, nothing loaded yet). Without it the
            // scroll view shrinks to its content and the window's black shows down both sides.
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 12)
        }
        .scrollDisabled(reordering)
        .solidTopEdge()
        .surfRefresh { await store.refresh() }
        .animation(.easeOut(duration: 0.25), value: store.loaded)
    }

    private func stillThere(_ route: Route?) -> Bool {
        switch route {
        case .thread(let id): return store.thread(id) != nil
        // Only a task still going: a resolved one is history, and the chat is what you came for.
        case .task(let id): return store.task(id).map { $0.status != "done" } ?? false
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
                        withAnimation(.snappy) { tab = .tasks }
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
                    .accessibilityHint("Opens the Tasks tab")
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

/// The bots and groups on Home. Long-press one and drag it: the rows it passes slide out of the way (down when you drag
/// up, up when you drag down), it settles into its slot with a spring, and the order saves once, on drop. A light tap
/// of haptics on pick-up and drop. With Reduce Motion the rows still move, without the lift and the spring.
@MainActor
struct ReorderRows: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openTasks) private var openTasks
    @Environment(\.accessibilityReduceMotion) private var calm
    let rows: [SideRow]
    let spacing: CGFloat
    /// True while a row is held, so Home stops scrolling under the finger.
    @Binding var dragging: Bool
    @State private var heights: [String: CGFloat] = [:]
    @State private var held: Held?
    @State private var picked = 0
    @State private var dropped = 0
    /// The row whose actions are showing: it was held and let go without being dragged.
    @State private var acting: SideRow?

    struct Held: Equatable {
        let id: String
        let from: Int
        var dy: CGFloat = 0
        var to: Int
        var settling = false
        /// The furthest the finger went from where the hold began.
        var reach: CGFloat = 0
    }

    var body: some View {
        let ids = rows.map(\.id)
        let hs = ids.map { heights[$0] ?? 75 }
        let tops = hs.indices.map { i in hs[..<i].reduce(0) { $0 + $1 + spacing } }
        VStack(spacing: spacing) { ForEach(Array(rows.enumerated()), id: \.element.id) { i, p in
            let isHeld = held?.id == p.id
            let shift = held.map { h in SidebarOrder.shift(i, from: h.from, to: h.to, step: hs[h.from] + spacing) } ?? 0
            link(p)
                // A held row doesn't also open when the finger lifts.
                .disabled(isHeld)
                .buttonStyle(RowPress())
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { heights[p.id] = $0 }
                .background(isHeld ? Theme.raised : .clear, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
                .scaleEffect(isHeld && !calm && held?.settling != true ? 1.02 : 1)
                .shadow(color: .black.opacity(isHeld && !calm && held?.settling != true ? 0.18 : 0), radius: 20, y: 8)
                .offset(y: isHeld ? held!.dy : shift)
                .animation(isHeld ? nil : calm ? .easeInOut(duration: 0.1) : .timingCurve(0.65, 0, 0.35, 1, duration: 0.26), value: shift)
                .zIndex(isHeld ? 1 : 0)
                .modifier(HoldToDragRow(
                    began: { begin(p.id, i) },
                    moved: { dy in move(p.id, i, dy: dy, tops: tops, heights: hs) },
                    ended: { drop(p.id, tops: tops, heights: hs) },
                    cancelled: { slideBack() }
                ))
                .accessibilityActions {
                    if i > 0 { Button("Move up") { move(ids, i, i - 1) } }
                    if i < ids.count - 1 { Button("Move down") { move(ids, i, i + 1) } }
                    ForEach(RowActions.of(p, unread: unread(p), hasTasks: hasTasks(p)), id: \.self) { a in
                        Button(a.rawValue) { run(a, on: p) }
                    }
                }
        } }
        .sensoryFeedback(.impact(weight: .light), trigger: picked)
        .sensoryFeedback(.impact(weight: .light), trigger: dropped)
        .onChange(of: held != nil) { _, on in dragging = on }
        // Held and let go without dragging: what you can do with the row, as a long press does in other chat apps.
        .confirmationDialog(acting?.name ?? "", isPresented: Binding(get: { acting != nil }, set: { if !$0 { acting = nil } }), titleVisibility: .visible, presenting: acting) { row in
            ForEach(RowActions.of(row, unread: unread(row), hasTasks: hasTasks(row)), id: \.self) { a in
                Button(a.rawValue) { run(a, on: row) }
            }
        }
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

    private func run(_ action: RowActions.Action, on row: SideRow) {
        switch (action, row) {
        case (.read, .bot(let p)): store.markRead(project: p)
        case (.read, .group(let g)): store.markRead(group: g)
        case (.board, .bot(let p)): openTasks(p.id)
        default: break
        }
    }

    private func begin(_ id: String, _ i: Int) {
        guard held == nil else { return }
        withAnimation(.snappy(duration: 0.18)) { held = Held(id: id, from: i, to: i) }
        picked += 1
    }

    private func move(_ id: String, _ i: Int, dy: CGFloat, tops: [CGFloat], heights: [CGFloat]) {
        if held == nil { begin(id, i) }
        guard var h = held, h.id == id, !h.settling else { return }
        let lo = tops[0] - tops[i]
        let hi = tops[tops.count - 1] + heights[heights.count - 1] - (tops[i] + heights[i])
        h.dy = min(hi, max(lo, dy))
        h.reach = max(h.reach, abs(dy))
        h.to = SidebarOrder.dropIndex(tops: tops, heights: heights, from: i, dy: h.dy)
        held = h
    }

    private func drop(_ id: String, tops: [CGFloat], heights: [CGFloat]) {
        guard var h = held, h.id == id, !h.settling else { return }
        dropped += 1
        let ids = rows.map(\.id)
        h.settling = true
        let end = SidebarOrder.settle(tops: tops, heights: heights, from: h.from, to: h.to)
        withAnimation(calm ? .easeOut(duration: 0.1) : .spring(duration: 0.3, bounce: 0.25)) {
            h.dy = end
            held = h
        } completion: {
            // The rows take their new places and the offsets go in one step, so nothing jumps.
            var t = Transaction()
            t.disablesAnimations = true
            withTransaction(t) {
                if h.to != h.from { store.reorder(SidebarOrder.move(ids, from: h.from, to: h.to)) }
                held = nil
            }
            if RowActions.wasHoldOnly(from: h.from, to: h.to, reach: h.reach), let row = rows.first(where: { $0.id == id }),
               !RowActions.of(row, unread: unread(row), hasTasks: hasTasks(row)).isEmpty {
                acting = row
            }
        }
    }

    private func slideBack() {
        guard let h = held, !h.settling else { return }
        withAnimation(.timingCurve(0.65, 0, 0.35, 1, duration: 0.26)) { held = nil }
    }

    /// VoiceOver's Move up and Move down.
    private func move(_ ids: [String], _ from: Int, _ to: Int) {
        withAnimation(calm ? .easeInOut(duration: 0.1) : .timingCurve(0.65, 0, 0.35, 1, duration: 0.26)) {
            store.reorder(SidebarOrder.move(ids, from: from, to: to))
        }
    }

    @ViewBuilder
    private func link(_ row: SideRow) -> some View {
        switch row {
        case .bot(let p): NavigationLink(value: Route.project(p.id)) { ProjectRow(project: p) }
        case .group(let g): NavigationLink(value: Route.group(g.id)) { GroupRow(group: g) }
        }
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

/// Global Board across every project and bot, reached in one tap from the Tasks tab at the bottom of Home.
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
        }
        .solidTopEdge()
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
        // 130% of the old 44 pt avatar, with less room beside it: the shapes already have some empty space in them.
        HStack(spacing: 8) {
            ProjectAvatar(project: project, size: 57, running: live && slice.busy)
            VStack(alignment: .leading, spacing: 2) {
                // The counts sit on the name's line, so what it last said keeps the whole width of its own line and
                // every row is the same height.
                HStack(spacing: 8) {
                    Text(project.name).font(.body.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 0)
                    StatusCounts(counts: counts) { openTasks(project.id) }
                    // At the largest text sizes the counts and the time left no room for the name: the time gives way.
                    if !(textSize.isAccessibilitySize && !counts.isEmpty) {
                        Text(Words.when(project.lastActivity)).font(.caption).foregroundStyle(unread > 0 ? Theme.ink2 : Theme.ink3)
                            .lineLimit(1)
                            .layoutPriority(1)
                    }
                }
                HStack(spacing: 8) {
                    Text(line)
                        .font(.subheadline)
                        .foregroundStyle(project.leadBusy && live ? Theme.work : unread > 0 ? Theme.ink : Theme.ink2)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    // The counts carry the yellow dot when a task needs you; the lone dot stays for the lead itself.
                    if slice.needs, !statuses.contains("needs") { NeedsDot() }
                    if unread > 0 { UnreadBadge(count: unread) }
                }
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 20)
        .padding(.vertical, 9)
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
        } else if let q = task.question, q.kind == "form" {
            // The form itself opens from the task, where its questions are.
            VStack(alignment: .leading, spacing: 10) {
                Text(ReplyWords.line(q.text)).font(.callout)
                NavigationLink(value: Route.task(task.id)) { Text("Answer") }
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

/// The Mac's name and whether it can be reached, at the top left of Home.
@MainActor
struct MacPill: View {
    private static let glassPad: CGFloat = { if #available(iOS 26, *) { 6 } else { 0 } }()
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize

    /// The most the pill may take, so Search and + always keep their place (else iOS folds them into "…").
    static func maxWidth(screen: Double) -> Double { max(120, screen - 190) }

    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(store.reach == .live ? Theme.add : store.reach == .down ? Theme.ink3 : Theme.work)
                .frame(width: 7, height: 7)
            Text(store.relay.mac?.name ?? Desktop.title).font(.footnote.weight(.semibold)).lineLimit(1)
            // The AIs connected on the Mac. At large text sizes they give way to the name.
            if store.reach == .live && textSize < .xxLarge {
                ForEach(store.readyAgents, id: \.self) { AgentMark(id: $0, size: 12) }
            }
        }
        // As wide as it needs up to the limit, where the name ends in "…". Keep its ideal width: in the leading slot
        // the toolbar squeezed it down to a circle.
        .frame(maxWidth: Self.maxWidth(screen: NamePill<EmptyView>.screenWidth))
        .fixedSize()
        .toolbarChip(Capsule(), horizontal: 11, vertical: 6)
        // iOS 26's toolbar glass hugs its content; give the name and AIs the same breathing room as the search and + pill.
        .padding(.horizontal, Self.glassPad)
        .accessibilityLabel("\(store.relay.mac?.name ?? Desktop.title), \(store.reach == .live ? "connected" : store.reach == .down ? "can't be reached" : "connecting")")
    }
}

/// A short line at the bottom when something failed. Goes away on its own.
struct NoticeBar: View {
    @Binding var text: String?

    var body: some View {
        if let text {
            Text(text)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.onInk)
                .padding(.horizontal, 16)
                .padding(.vertical, 11)
                .multilineTextAlignment(.center)
                .background(Theme.ink, in: RoundedRectangle(cornerRadius: Theme.Radius.panel, style: .continuous))
                .padding(.horizontal, 16)
                // Over the floating tab bar and a chat's message box, not on top of them.
                .padding(.bottom, Self.lift)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: text) {
                    try? await Task.sleep(for: .seconds(Self.seconds(text)))
                    withAnimation { self.text = nil }
                }
                .onTapGesture { withAnimation { self.text = nil } }
                .accessibilityHint("Tap to dismiss")
        }
    }

    /// Room for the tab bar (or a chat's message box) under it.
    static let lift: CGFloat = 76

    /// Long enough to read: 4 seconds, and a second more for each 15 characters past 40, up to 10.
    static func seconds(_ text: String) -> Double {
        min(10, 4 + Double(max(0, text.count - 40)) / 15)
    }
}


/// Home when the Mac can't be reached and nothing from it is kept on the phone yet: what's wrong and what to do.
@MainActor
struct MacAsleep: View {
    @Environment(AppStore.self) private var store
    @State private var trying = false
    /// What the last Try again found.
    @State private var result: String?
    /// "MacBook Pro is asleep", or "Your Mac is asleep" when its name isn't known (sentence case, not "your Mac").
    static func headline(_ name: String?) -> String {
        guard let name = name?.trimmingCharacters(in: .whitespaces), !name.isEmpty else { return "Your \(Desktop.word) is asleep" }
        return "\(name) is asleep"
    }

    /// How long Try again waits for the Mac before saying it didn't answer.
    static let patience: TimeInterval = 8

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "moon.zzz").font(.system(size: 34)).foregroundStyle(Theme.ink3)
            Text(Self.headline(store.relay.mac?.name)).font(.headline)
            Text("Wake it and make sure Surfers is open there. Your chats show up here as soon as it answers.")
                .font(.callout)
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
            if let result {
                Text(result).font(.footnote).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
            }
            Button {
                trying = true
                result = nil
                store.connect()
                Task { @MainActor in
                    // Until the Mac answers or it is clear it won't: the spinner follows the real check.
                    let start = Date()
                    while store.reach != .live, Date().timeIntervalSince(start) < Self.patience {
                        try? await Task.sleep(for: .milliseconds(250))
                    }
                    trying = false
                    if store.reach != .live { result = "Still no answer from \(store.macName)." }
                }
            } label: {
                if trying { ProgressView().tint(Theme.onInk) } else { Text("Try again") }
            }
            .buttonStyle(InkButton())
            .padding(.top, 6)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 32)
        .padding(.top, 40)
    }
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
