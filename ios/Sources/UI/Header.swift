import SwiftUI
import UIKit

/// The pill in the middle of a chat's header, as on the Mac: back on the left, this in the middle, ⋯ on the right.
/// In a task it holds the task's name and status icon; in a lead or bot chat, the avatar and name. A long name
/// ends in "…" inside the pill, which never grows past the room between the two sides (HeaderPill.maxWidth).
///
/// When something elsewhere starts to need you, it says so for a moment, and a tap goes there (Side.arrival).
struct NamePill<Lead: View>: View {
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(Side.self) private var side: Side?
    @Environment(\.accessibilityReduceMotion) private var calm
    let title: String
    /// What VoiceOver reads for the name. Given here, not put on the pill from outside: there it would also cover the
    /// words for who needs you.
    var spoken: String?
    var hint = ""
    var status: String?
    /// The task's own mark, over its plain status: an old or a stopped one looks like it (TaskSections).
    var mark: TaskMark?
    /// A quiet blue dot when the project has new memory notes waiting inside the pill.
    var dot = false
    /// The back button beside it is wider than usual (it shows a count): the pill gives up that room.
    var crowded = false
    /// The chat it names, with the sidebar's button beside it: that one shows what waits elsewhere, and is wider then.
    /// Asked here, not by the chat's screen: that would draw it all again for a reply in another chat.
    var chat: String?
    @ViewBuilder var lead: Lead
    /// Nil: a title only, not a button (the thread's pill was a button that did nothing, P25).
    let action: (() -> Void)?

    var body: some View {
        let arrival = side?.arrival
        Group {
            if let arrival {
                Button { go(arrival) } label: { shape { news(arrival) } }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(arrival.name) needs you")
                    .accessibilityHint("Opens it")
                    .transition(calm ? .opacity : .scale(scale: 0.92).combined(with: .opacity))
            } else if let action {
                Button(action: action) { pill }
                    .buttonStyle(.plain)
                    .accessibilityLabel(spoken ?? title)
                    .accessibilityHint(hint)
                    .transition(.opacity)
            } else {
                pill
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(spoken ?? title)
                    .accessibilityAddTraits(.isHeader)
                    .transition(.opacity)
            }
        }
        .animation(Motion.move(calm), value: arrival)
    }

    private var beside: Bool {
        guard let chat, let store else { return false }
        return store.newsElsewhere(than: chat).shows
    }

    private func go(_ arrival: Arrival) {
        side?.arrival = nil
        if let t = store?.task(arrival.id) { side?.openTask(t) }
    }

    private func news(_ arrival: Arrival) -> some View {
        HStack(spacing: 7) {
            NeedsDot()
            Text("\(arrival.name) needs you")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(.horizontal, 14)
    }

    private var pill: some View { shape { named } }

    private var named: some View {
        HStack(spacing: 7) {
            lead
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
                .truncationMode(.tail)
            if let mark { StatusIcon(mark: mark) } else if let status { StatusIcon(status: status) }
            if dot {
                Circle()
                    .fill(Theme.work)
                    .frame(width: 6, height: 6)
                    .accessibilityHidden(true)
            }
            // It opens something (the board, or settings and memory): the chevron says so.
            if action != nil {
                Image(systemName: "chevron.down")
                    // A fixed small size: in a bar, a symbol's text style is scaled up by the system.
                    .font(.system(size: 9, weight: .bold))
                    .imageScale(.small)
                    .foregroundStyle(Theme.ink3)
                    .accessibilityHidden(true)
            }
        }
        .padding(.leading, Lead.self == EmptyView.self ? 14 : 6)
        .padding(.trailing, 12)
    }

    private func shape<Words: View>(@ViewBuilder _ words: () -> Words) -> some View {
        words()
        // As tall as the back and ⋯ buttons beside it.
        .frame(height: Theme.hit)
        .pillGlass()
        .contentShape(Capsule())
        // As wide as the name up to the limit: asked for its ideal width, the frame clamps it, and the
        // name gets that much room and ends in "…".
        .frame(maxWidth: HeaderPill.maxWidth(screen: Self.screenWidth, badge: crowded || beside))
        .fixedSize(horizontal: true, vertical: false)
        .chromeTextCap()
    }

    /// The phone's width. The toolbar offers its middle item all the room it likes, so the pill sets its own limit.
    @MainActor static var screenWidth: Double {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return Double(scene?.screen.bounds.width ?? 393)
    }
}

private extension View {
    /// Liquid Glass on iOS 26 and later, matching the back and ⋯ toolbar buttons. Earlier iOS keeps the raised fill.
    @ViewBuilder func pillGlass() -> some View {
        if #available(iOS 26, *) {
            // Plain glass: the interactive kind can take the touch before the button does.
            glassEffect(.regular, in: Capsule())
        } else {
            background(Theme.raised, in: Capsule())
        }
    }
}

extension NamePill where Lead == EmptyView {
    init(title: String, spoken: String? = nil, hint: String = "", status: String?, mark: TaskMark? = nil, crowded: Bool = false, action: (() -> Void)? = nil) {
        self.title = title
        self.spoken = spoken
        self.hint = hint
        self.status = status
        self.mark = mark
        self.crowded = crowded
        self.lead = EmptyView()
        self.action = action
    }
}

extension ToolbarContent {
    /// Our pill draws its own glass (or raised fill on older iOS); on iOS 26 the toolbar would put a second glass capsule behind it too, a pill in a pill.
    @ToolbarContentBuilder func ownBackground() -> some ToolbarContent {
        if #available(iOS 26, *) {
            sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
    }
}

/// A project's board as a sheet: opened from "All N tasks" in the sidebar, Board in a chat's ⋯, or the name pill in a
/// task. Rich BoardCard rows grouped needs you first, then working, then ready;
/// Resolved folded into one row. In a task, the one you're in is shaded and says "Here".
@MainActor
struct TaskSheet: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    /// The task on screen, when opened from one.
    var current: String?
    /// Show the Lead/Bot chat row at the bottom. False when opened from that chat's own Board.
    var showLead = true
    /// A task id, or nil for the lead chat.
    let pick: (String?) -> Void
    let close: () -> Void
    @State private var showResolved = false
    @State private var allResolved = false
    @State private var resolvedPulse = 0
    @Environment(\.accessibilityReduceMotion) private var calm
    @Namespace private var places

    var body: some View {
        let project = store.project(projectId)
        let tasks = store.index.project(projectId).ownTasks
        let groups = TaskSheetLook.groups(tasks)
        let resolved = TaskSheetLook.resolved(tasks)
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if groups.isEmpty && resolved.isEmpty, let project {
                        BoardEmpty(project: project, askInChat: close)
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
                                    RollingText(g.ids.count).font(.subheadline).foregroundStyle(Theme.ink3)
                                }
                                // The number goes where its word goes, also while it changes.
                                .geometryGroup()
                                .accessibilityElement(children: .combine)
                                .accessibilityAddTraits(.isHeader)
                                .padding(.horizontal, 4)
                                ForEach(g.ids, id: \.self) { id in card(id) }
                            }
                        }
                        let finished = TaskSections.finished(TaskSections.split(tasks)[.idle] ?? []) { store.prs(of: $0.id) }
                        if !finished.isEmpty { FinishedRow(tasks: finished) }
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
                                    ForEach(cut ? Array(resolved.prefix(BoardLook.resolvedLimit)) : resolved, id: \.self) { id in card(id) }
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
                    if showLead, let project {
                        Button { pick(nil) } label: {
                            HStack(spacing: 10) {
                                ProjectAvatar(project: project, size: 28)
                                Text("Chat")
                                    .font(.callout.weight(.semibold))
                                    .foregroundStyle(Theme.ink)
                                Spacer(minLength: 0)
                                let unread = store.index.project(project.id).leadUnread
                                if unread > 0 { UnreadBadge(count: unread) }
                                Image(systemName: "chevron.right")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(Theme.ink3)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(CardPress(radius: 14))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
                // A task that changes its state goes to its new group and the others make room.
                .animation(calm ? Motion.calm : Motion.flow, value: groups.map { [$0.kind.raw] + $0.ids } + [resolved])
            }
            .screenBackground()
            .navigationTitle(project.map { "\($0.name) · Board" } ?? "Board")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: close) } }
        }
        .tint(Theme.ink)
        .notices()
        .sensoryFeedback(.success, trigger: resolvedPulse)
        .onAppear {
            // The task you're in may be resolved; then its group starts open, so "Here" is in view.
            if let current, resolved.contains(current) { showResolved = true }
        }
    }

    @ViewBuilder private func card(_ id: String) -> some View {
        if let t = store.task(id) {
            let here = t.id == current
            Button { here ? close() : pick(t.id) } label: {
                BoardCard(
                    task: t,
                    here: here,
                    onResolve: !here && QuickResolve.allowed(t) ? { resolve(t) } : nil
                )
            }
            .buttonStyle(CardPress(radius: 14))
            .matchedGeometryEffect(id: t.id, in: places, properties: .position, anchor: .topLeading)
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

/// "Resolve N finished…": work that is over and nobody has written in for two weeks. Asks first, and never touches one
/// that waits for you.
@MainActor
struct FinishedRow: View {
    @Environment(AppStore.self) private var store
    let tasks: [AgentTask]
    @State private var asking = false

    var body: some View {
        Button("Resolve \(tasks.count) finished…") { asking = true }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Theme.ink2)
            .frame(minHeight: Theme.hit)
            .padding(.horizontal, 4)
            .confirmationDialog(tasks.count == 1 ? "Resolve 1 finished task?" : "Resolve \(tasks.count) finished tasks?", isPresented: $asking, titleVisibility: .visible) {
                Button("Resolve") {
                    let all = tasks
                    Task { for t in all { await store.resolve(task: t) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("They move to Resolved, and writing to one opens it again. Anything still waiting for you stays.")
            }
    }
}

/// The counts on a project's row in Search: needs you, working, ready, each with its status icon.
/// A 44pt tap target (beyond its drawn edge) that opens the project's task sheet. Nothing shows when nothing is open.
struct StatusCounts: View {
    let counts: [TaskSheetLook.Count]
    let open: () -> Void

    var body: some View {
        if !counts.isEmpty {
            Button(action: open) {
                HStack(spacing: 8) {
                    ForEach(counts, id: \.kind) { c in StatusCount(count: c).font(.footnote) }
                }
                .foregroundStyle(Theme.ink)
                .padding(.horizontal, 8)
                .frame(minHeight: 24)
                .background(Theme.raised, in: Capsule())
                // Never squeezed by a long name beside it: the name ends in … instead.
                .fixedSize()
                // 44pt to the finger without making the row taller.
                .contentShape(Rectangle().inset(by: -10))
            }
            .buttonStyle(CardPress(radius: 12))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(TaskSheetLook.spoken(counts))
            .accessibilityHint("Shows the crew member's tasks")
        }
    }
}
