import SwiftUI

/// The sidebar (SideDeck slides the chat off it): one plain list of who you talk to, and you, Search and + at the
/// bottom, within the thumb's reach. In Classic a row is a big face, a name and the chat's last words, and most chats
/// stand behind one line; in Compact every chat is a face and a name on one line, in sections (SideStyle, picked in
/// Settings). A row carries the yellow mark or a number only while something waits there. The open chat is highlighted,
/// and the highlight slides to the chat you pick.
@MainActor
struct SideView: View {
    @Environment(AppStore.self) private var store
    @Environment(Accounts.self) private var accounts: Accounts?
    @Environment(\.accessibilityReduceMotion) private var calm
    let side: Side
    /// The chat on screen.
    let open: String?
    let pick: (SideRow) -> Void
    let openTask: (AgentTask) -> Void
    let openBoard: (String) -> Void
    let search: () -> Void
    let make: (HomeView.Making) -> Void
    let settings: () -> Void
    let signOut: () -> Void

    @AppStorage("surfers.sideFolded") private var foldedRaw = ""
    @AppStorage(SideStyle.key) private var style = SideStyle.classic
    /// Classic: the chats and the Apps it leaves out, while you have them out.
    @State private var restOut = false
    @State private var appsOut = false
    /// The list as it was when the sidebar closed: behind the chat it rests, so nothing there costs anything.
    @State private var kept = SideKept()
    @State private var seen: Set<String> = []
    @Namespace private var space

    var body: some View {
        let _ = Redraws.note("SideView")
        // An empty one isn't kept: the first list is built as soon as there is one, not under the first swipe.
        let items = side.showing || (kept.items ?? []).isEmpty || kept.style != style ? kept.keep(listed, style) : kept.items ?? []
        let ids = items.map(\.id)
        VStack(spacing: 0) {
            // Over the list, not in it: it opens on the chat you are in, which can be far down.
            if side.showing { SideCatchUp(side: side, open: open) }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(items) { row($0) }
                        if store.loaded, items.isEmpty {
                            Text("Your crew shows up here.")
                                .font(.subheadline)
                                .foregroundStyle(Theme.ink3)
                                .padding(.horizontal, SideLook.side)
                                .padding(.top, 12)
                        }
                    }
                    .padding(.vertical, 8)
                    .noScrollToTop()
                    .animation(side.settled ? Motion.move(calm) : nil, value: ids)
                    .animation(Motion.move(calm), value: open)
                }
                .scrollIndicators(.hidden)
                .surfRefresh { await store.refresh() }
                .scrollDisabled(!side.open)
                // Opened on a chat further down: it comes into view, without a slide of its own.
                .onChange(of: side.showing) { _, on in
                    if on, let open, !seen.contains(open), ids.contains(open) { proxy.scrollTo(open, anchor: .center) }
                    // Out of sight, Classic puts away what you had brought out: it always opens on the short list.
                    if !on { (restOut, appsOut) = (false, false) }
                }
                .mask { SideFade() }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    VStack(spacing: 10) {
                        if let below = below(items) {
                            Button { withAnimation(Motion.move(calm)) { proxy.scrollTo(below.id, anchor: .center) } } label: {
                                HStack(spacing: 6) {
                                    NeedsDot()
                                    Text(below.name).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                                    CentredSymbol("arrow.down", size: 11, weight: .bold).foregroundStyle(Theme.ink3)
                                }
                                .padding(.horizontal, 12)
                                .frame(height: 32)
                                .modifier(SideGlass(shape: Capsule()))
                                .contentShape(Rectangle().inset(by: -6))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(below.name) needs you, further down")
                            .transition(calm ? .opacity : .scale(scale: 0.8, anchor: .bottom).combined(with: .opacity))
                        }
                        if store.reach != .down, let card = store.live.updateCard {
                            UpdateCardView(card: card).padding(.horizontal, SideLook.foot(style))
                        }
                        foot
                    }
                    .animation(Motion.move(calm), value: below(items)?.id)
                    .padding(.top, 8)
                    .padding(.bottom, 4)
                }
            }
        }
        .ignoresSafeArea(.keyboard)
        .environment(\.sideShowing, side.showing)
    }

    private var listed: [SideList.Item] {
        guard store.loaded else { return [] }
        let apps = Apps.all(in: store.index.appMessages)
        guard style == .compact else {
            return SideList.classic(rows: store.sideRows, apps: apps, waits: { store.needs($0) || store.unread($0) > 0 }, open: open, restOut: restOut, appsOut: appsOut)
        }
        return SideList.items(rows: store.sideRows, apps: apps, tasks: { store.index.project($0).ownTasks },
                              needs: { store.needs($0) }, open: open, folded: SideList.folded(foldedRaw))
    }

    @ViewBuilder private func row(_ item: SideList.Item) -> some View {
        switch item {
        case .head(let section, let folded, let needs):
            SideHead(section: section, folded: folded, needs: needs) {
                var now = SideList.folded(foldedRaw)
                if now.contains(section) { now.remove(section) } else { now.insert(section) }
                foldedRaw = SideList.raw(now)
            }
        case .chat(let row):
            SideChat(row: row, on: row.id == open, style: style, space: space, openBoard: openBoard) { pick(row) }
                .modifier(OnShow(id: item.id, seen: $seen))
        case .big(let row):
            SideBig(row: row, on: row.id == open, space: space, openBoard: openBoard) { pick(row) }
                .modifier(OnShow(id: item.id, seen: $seen))
        case .gap:
            Color.clear.frame(height: SideLook.section).accessibilityHidden(true)
        case .rest(let count, let out):
            SideMore(words: out ? "Fewer" : "\(count) more", said: out ? "Show fewer chats" : count == 1 ? "1 more chat" : "\(count) more chats") { restOut.toggle() }
        case .apps(let count, let out):
            SideMore(words: out ? "Hide Apps" : count == 1 ? "1 App" : "\(count) Apps", said: out ? "Hide Apps" : count == 1 ? "1 App" : "\(count) Apps") { appsOut.toggle() }
        case .task(let id, let title, let mark):
            SideTask(id: id, title: title, mark: mark) { if let t = store.task(id) { openTask(t) } }
                .modifier(OnShow(id: item.id, seen: $seen))
        case .more(let project, let count):
            Button { openBoard(project) } label: {
                Text(count == 1 ? "All tasks" : "All \(count) tasks")
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink3)
                    .frame(maxWidth: .infinity, minHeight: SideLook.head, alignment: .leading)
                    .padding(.leading, SideLook.side - SideLook.inset + SideLook.face + SideLook.gap)
            }
            .buttonStyle(RowPress(radius: SideLook.radius))
            .padding(.horizontal, SideLook.inset)
        case .app(let app):
            Button {
                store.artifactSmall = false
                store.openArtifact = app.message
            } label: {
                HStack(spacing: style == .classic ? SideLook.bigGap : SideLook.gap) {
                    AppIcon(title: app.title, icon: app.icon, size: SideLook.face - 4).frame(width: SideLook.column(style))
                    Text(app.title).font(.body.weight(.medium)).foregroundStyle(Theme.ink).nameLines()
                    Spacer(minLength: 0)
                }
                .frame(minHeight: SideLook.row)
                .padding(.horizontal, SideLook.side - SideLook.inset)
                .contentShape(Rectangle())
            }
            .buttonStyle(RowPress(radius: SideLook.radius))
            .padding(.horizontal, SideLook.inset)
            .accessibilityLabel("\(app.title), App")
        }
    }

    /// The first chat that needs you below what is in view, said by a small pill over the foot.
    private func below(_ items: [SideList.Item]) -> (id: String, name: String)? {
        guard side.open, #available(iOS 18, *), let last = items.lastIndex(where: { seen.contains($0.id) }) else { return nil }
        for item in items[(last + 1)...] {
            if let row = item.row, store.needs(row) { return (item.id, row.name) }
        }
        return nil
    }

    private var foot: some View {
        HStack(spacing: 8) {
            youMenu
            Button(action: search) {
                HStack(spacing: 8) {
                    CentredSymbol("magnifyingglass", size: 16, weight: .semibold)
                    // With two accounts it says which one this is. The sidebar's only sign of it, so never cut short:
                    // a point smaller when that is all it takes, and a longer name stands alone beside the glass.
                    ViewThatFits(in: .horizontal) {
                        Text(SearchSheet.prompt(in: accounts?.said(store.place.id))).font(.body)
                        Text(SearchSheet.prompt(in: accounts?.said(store.place.id))).font(.callout)
                        Text(accounts?.said(store.place.id) ?? SearchSheet.prompt(in: nil)).font(.body)
                    }
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .foregroundStyle(Theme.ink2)
                .padding(.leading, 14)
                .padding(.trailing, 8)
                .frame(height: SideLook.circle)
                .modifier(SideGlass(shape: Capsule()))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(SearchSheet.prompt(in: accounts?.said(store.place.id)))
            newMenu
        }
        .chromeTextCap()
        .padding(.horizontal, SideLook.foot(style))
    }

    /// You, with the computer's state as a dot. The menu picks the account (once there are two) and which computer to talk
    /// to, and opens Settings.
    private var youMenu: some View {
        let macs = store.relay.macs
        let current = store.relay.mac?.id
        return Menu {
            if let accounts, accounts.list.count > 1 {
                Section("Account") {
                    ForEach(accounts.list) { a in
                        Button { accounts.go(to: a.id, fromSide: true) } label: {
                            Text(accounts.name(a.id))
                            if let line = accounts.line(a.id) { Text(line) }
                            if a.id == accounts.front.place.id { Image(systemName: "checkmark") }
                        }
                    }
                }
            }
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
                if let accounts {
                    Button("Add account", systemImage: "person.crop.circle.badge.plus") { accounts.add() }
                }
                Button("Settings", systemImage: "gearshape", action: settings)
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", action: signOut)
            }
        } label: {
            YouFace(reach: store.reach, needs: accounts?.needsYou(otherThan: store.place.id) == true)
        }
        .accessibilityLabel("You, \(accounts?.said(store.place.id).map { $0 + ", " } ?? "")\(store.relay.mac?.name ?? Desktop.title) \(YouFace.spoken(store.reach))\(accounts?.needsYou(otherThan: store.place.id) == true ? ", your other account needs you" : "")")
    }

    /// Always opens: out of reach, or with nobody to group yet, its rows say why they wait. Greyed out with no word, it
    /// looked broken.
    private var newMenu: some View {
        Menu {
            if store.reach == .live {
                newRows(live: true)
            } else {
                Section(HomeWords.needsDesktop(store.macName, connecting: store.reach == .connecting)) { newRows(live: false) }
            }
        } label: {
            CentredSymbol("plus", size: 20, weight: .semibold)
                .foregroundStyle(Theme.ink)
                .frame(width: SideLook.circle, height: SideLook.circle)
                .modifier(SideGlass(shape: Circle()))
                .contentShape(Circle())
        }
        .accessibilityLabel("New")
    }

    @ViewBuilder private func newRows(live: Bool) -> some View {
        Button("New crew member", systemImage: "face.smiling") { make(.bot) }
            .disabled(!live)
        Button { make(.group) } label: {
            Label("New group", systemImage: "person.3")
            if live, store.index.crew.isEmpty { Text(HomeWords.groupNeedsCrew) }
        }
        .disabled(!live || store.index.crew.isEmpty)
    }
}

/// What the sidebar showed last, kept while it rests.
@MainActor
private final class SideKept {
    private(set) var items: [SideList.Item]?
    private(set) var style: SideStyle?
    func keep(_ new: [SideList.Item], _ style: SideStyle) -> [SideList.Item] {
        items = new
        self.style = style
        return new
    }
}

extension EnvironmentValues {
    /// Faces in the sidebar blink only while it is in sight.
    @Entry var sideShowing = false
}

/// A section's heading, small and quiet, in line with the faces. All but Pinned fold; folded, it carries the yellow
/// mark of what is inside.
private struct SideHead: View {
    @Environment(\.accessibilityReduceMotion) private var calm
    let section: SideList.Section
    let folded: Bool
    let needs: Bool
    let tap: () -> Void

    var body: some View {
        if section.folds {
            Button(action: tap) { words }
                .buttonStyle(.plain)
                .accessibilityLabel(section.word + (needs ? ", needs you" : ""))
                .accessibilityValue(folded ? "Folded" : "Open")
                .accessibilityAddTraits(.isHeader)
        } else {
            words
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(section.word)
                .accessibilityAddTraits(.isHeader)
        }
    }

    private var words: some View {
        HStack(spacing: 5) {
            Text(section.word).font(.footnote.weight(.semibold))
            if section.folds {
                CentredSymbol("chevron.down", size: 9, weight: .bold)
                    .rotationEffect(.degrees(folded ? -90 : 0))
                    .animation(Motion.move(calm), value: folded)
            }
            Spacer(minLength: 0)
            if needs { NeedsDot().frame(minWidth: 18) }
        }
        .foregroundStyle(Theme.ink3)
        .padding(.horizontal, SideLook.side)
        .padding(.top, 14)
        .frame(maxWidth: .infinity, minHeight: SideLook.head, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// One chat: a crew member, a project or a group, on one line.
@MainActor
private struct SideChat: View {
    @Environment(AppStore.self) private var store
    let row: SideRow
    let on: Bool
    /// In Classic it is one of the rest: its small face has its middle under the big ones.
    let style: SideStyle
    let space: Namespace.ID
    let openBoard: (String) -> Void
    let tap: () -> Void

    var body: some View {
        let _ = Redraws.note("SideChat")
        let news = store.news(row, on: on, listed: style == .compact)
        SideRowButton(row: row, on: on, news: news, radius: SideLook.radius, height: SideLook.row, space: space, openBoard: openBoard, tap: tap) {
            HStack(spacing: style == .classic ? SideLook.bigGap : SideLook.gap) {
                SideFace(row: row, on: on, size: SideLook.face).frame(width: SideLook.column(style))
                SideName(row: row, bold: news.shows)
                Spacer(minLength: 0)
                SideMark(news: news)
            }
        }
    }
}

/// Classic's row: a big face, the name, and what the chat said last (or asks you) on one soft line under it.
@MainActor
private struct SideBig: View {
    @Environment(AppStore.self) private var store
    let row: SideRow
    let on: Bool
    let space: Namespace.ID
    let openBoard: (String) -> Void
    let tap: () -> Void

    var body: some View {
        let _ = Redraws.note("SideBig")
        let news = store.news(row, on: on, listed: false)
        let says = store.says(row)
        SideRowButton(row: row, on: on, news: news, says: says, radius: SideLook.bigRadius, height: SideLook.bigRow, space: space, openBoard: openBoard, tap: tap) {
            HStack(spacing: SideLook.bigGap) {
                SideFace(row: row, on: on, size: SideLook.bigFace)
                VStack(alignment: .leading, spacing: 2) {
                    SideName(row: row, bold: news.shows)
                    if !says.isEmpty { SideWords(words: says).foregroundStyle(news.shows ? Theme.ink2 : Theme.ink3) }
                }
                Spacer(minLength: 0)
                SideMark(news: news)
            }
        }
        .padding(.vertical, SideLook.apart / 2)
    }
}

/// What a row of either size is and does: a tap opens the chat, a hold has its menu, and VoiceOver reads it as one.
@MainActor
private struct SideRowButton<Content: View>: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var calm
    let row: SideRow
    let on: Bool
    let news: SideNews
    var says = ""
    let radius: CGFloat
    let height: CGFloat
    let space: Namespace.ID
    let openBoard: (String) -> Void
    let tap: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        Button(action: tap) {
            content
                .animation(Motion.pop(calm), value: news.needs)
                .animation(Motion.pop(calm), value: news.new > 0)
                .frame(minHeight: height)
                .padding(.horizontal, SideLook.side - SideLook.inset)
                .contentShape(Rectangle())
        }
        .buttonStyle(RowPress(radius: radius))
        .background {
            if on {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(Theme.sideOn)
                    .matchedGeometryEffect(id: "open", in: space)
            }
        }
        .padding(.horizontal, SideLook.inset)
        .contextMenu { menu }
        // On the button itself, never .accessibilityElement(children: .ignore): that hides the button's own action, so
        // VoiceOver's double tap fell back to a touch in the row's middle.
        .accessibilityLabel(spoken)
        .accessibilityValue(says)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var spoken: String {
        var words = [row.name]
        if case .group = row { words.append("group") }
        if news.needs { words.append("needs you") }
        if news.new > 0 { words.append("\(news.new) new") }
        if store.busy(row) { words.append("running") }
        if row.muted { words.append("notifications muted") }
        return words.joined(separator: ", ")
    }

    @ViewBuilder private var menu: some View {
        let pinned = row.pinnedAt != nil
        Button(pinned ? "Unpin" : "Pin to top", systemImage: pinned ? "pin.slash" : "pin") { store.setPinned(row, !pinned) }
        if news.new > 0 {
            Button("Mark as read", systemImage: "envelope.open") {
                switch row {
                case .bot(let p): store.markRead(project: p)
                case .group(let g): store.markRead(group: g)
                }
            }
        }
        if case .bot(let p) = row {
            if !store.index.project(p.id).ownStatuses.isEmpty, !store.index.project(p.id).plain {
                Button("Board", systemImage: "rectangle.stack") { openBoard(p.id) }
            }
            Button(row.muted ? "Turn notifications on" : "Mute notifications", systemImage: row.muted ? "bell" : "bell.slash") { store.setMuted(p, !row.muted) }
        }
    }
}

/// A chat's face, with the green dot while it works.
@MainActor
private struct SideFace: View {
    @Environment(AppStore.self) private var store
    @Environment(\.sideShowing) private var showing
    let row: SideRow
    let on: Bool
    let size: CGFloat

    var body: some View {
        face.overlay(alignment: .bottomTrailing) { if store.busy(row) { RunningDot(size: size, ring: on ? Theme.sideOn : Theme.side) } }
    }

    @ViewBuilder private var face: some View {
        switch row {
        case .bot(let p): AvatarView(id: p.avatarId, accessory: p.avatarAccessoryId, size: size, blink: showing)
        case .group(let g): GroupFace(group: g, size: size, ground: on ? Theme.side : Theme.sideOn)
        }
    }
}

private struct SideName: View {
    let row: SideRow
    let bold: Bool

    var body: some View {
        HStack(spacing: SideLook.gap) {
            Text(row.name)
                .font(bold ? .body.weight(.semibold) : .body.weight(.medium))
                .foregroundStyle(Theme.ink)
                .nameLines()
            if row.muted {
                Image(systemName: "bell.slash.fill")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Theme.ink3)
            }
        }
    }
}

/// One mark, never two: what needs you comes first. Both have their middles on one line down the list.
private struct SideMark: View {
    @Environment(\.accessibilityReduceMotion) private var calm
    let news: SideNews

    var body: some View {
        Group {
            if news.needs { NeedsDot().frame(minWidth: 18) } else if news.new > 0 { UnreadBadge(count: news.new) }
        }
        .transition(calm ? .opacity : .scale(scale: 0.4).combined(with: .opacity))
    }
}

/// One line that fades out where the row ends, instead of being cut off with "…".
private struct SideWords: View {
    let words: String

    var body: some View {
        ViewThatFits(in: .horizontal) {
            line
            line.frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                .mask {
                    HStack(spacing: 0) {
                        Color.black
                        LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 40)
                    }
                }
        }
    }

    /// Never more than a row can show: a long reply would be laid out whole, for nothing.
    private var line: some View { Text(words.prefix(160)).font(.subheadline).lineLimit(1).fixedSize() }
}

/// Classic's quiet line for what it leaves out. A tap brings it out right there.
private struct SideMore: View {
    let words: String
    let said: String
    let tap: () -> Void

    var body: some View {
        Button(action: tap) {
            Text(words)
                .font(.body)
                .foregroundStyle(Theme.ink3)
                .frame(maxWidth: .infinity, minHeight: SideLook.row, alignment: .leading)
                .padding(.leading, SideLook.names(.classic) - SideLook.inset)
                .contentShape(Rectangle())
        }
        .buttonStyle(RowPress(radius: SideLook.radius))
        .padding(.horizontal, SideLook.inset)
        .accessibilityLabel(said)
    }
}

/// A task under its project: its mark under the project's face, its title under the name.
@MainActor
private struct SideTask: View {
    @Environment(AppStore.self) private var store
    let id: String
    let title: String
    let mark: TaskMark
    let tap: () -> Void

    var body: some View {
        let new = store.index.task(id).new
        let mine = mark == .needs || mark == .failed || mark == .ready
        Button(action: tap) {
            HStack(spacing: SideLook.gap) {
                StatusIcon(mark: mark, size: SideLook.mark).frame(width: SideLook.face)
                Text(title)
                    .font(new > 0 ? .callout.weight(.semibold) : .callout)
                    .foregroundStyle(mine || new > 0 ? Theme.ink : Theme.ink2)
                    .nameLines()
                Spacer(minLength: 0)
                if new > 0 { UnreadBadge(count: new) }
            }
            .frame(minHeight: SideLook.taskRow)
            .padding(.horizontal, SideLook.side - SideLook.inset)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPress(radius: SideLook.radius))
        .padding(.horizontal, SideLook.inset)
        .accessibilityLabel("\(title), \(mark.word)\(new > 0 ? ", \(new) new" : "")")
    }
}

private extension SideRow {
    var muted: Bool { if case .bot(let p) = self { p.muted == true } else { false } }
}

private extension AppStore {
    /// What a chat's row says. `listed`: the project's tasks stand under it (Compact), so it says only what is its own
    /// chat's, or what no line under it shows. The open one never counts what you are reading.
    func news(_ row: SideRow, on: Bool, listed: Bool) -> SideNews {
        guard case .bot(let p) = row, !index.project(p.id).plain else { return SideNews(needs: needs(row), new: unread(row)) }
        let slice = index.project(p.id)
        return SideNews(needs: listed ? slice.row.needs : slice.needs, new: on ? slice.leadUnread : listed ? slice.row.new : slice.totalUnread)
    }
}

/// Which rows are in view, for the pill that says who needs you further down. Only iOS 18 and later can tell.
private struct OnShow: ViewModifier {
    let id: String
    @Binding var seen: Set<String>

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.onScrollVisibilityChange(threshold: 0.6) { on in
                if on { seen.insert(id) } else { seen.remove(id) }
            }
            .onDisappear { seen.remove(id) }
        } else {
            content
        }
    }
}

/// The list fades out under the status bar and above the foot.
private struct SideFade: View {
    var body: some View {
        VStack(spacing: 0) {
            LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 14)
            Color.black
            LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 14)
        }
    }
}

/// The foot's buttons: plain glass (the interactive kind can take the touch before the button does), and one tone up
/// from the ground before iOS 26.
struct SideGlass<S: Shape>: ViewModifier {
    let shape: S

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.glassEffect(.regular, in: shape)
        } else {
            content.background(Theme.sideOn, in: shape)
        }
    }
}
