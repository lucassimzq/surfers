import SwiftUI

/// Top left of a chat: two lines, as people know a menu (owner's pick 2026-12-27). A tap opens the sidebar; holding it
/// shows the chats you were in last, to jump straight to one. What waits in the other chats is beside the lines, inside
/// the same glass, as Back has it in a task. (Not on the button's rim: the bar cuts off what goes past its glass.)
@MainActor
struct SideButton: View {
    @Environment(AppStore.self) private var store
    @Environment(Side.self) private var side: Side?
    /// The chat it sits on: its own news isn't on the button, you are looking at it.
    let chat: String?

    /// On screen for a moment already: what comes now pops in. What was waiting when you got here is simply there.
    @State private var here = false

    var body: some View {
        // It stays while the name at the top says who it is (Arrival): two things changing at once read as a jump.
        // Opening the app, the mark comes last: after the chat, and after the logo has landed on its cat.
        let news = Opening.shared.on ? SideNews() : store.newsElsewhere(than: chat)
        HStack(spacing: 0) {
            Menu {
                RecentRows(open: chat)
            } label: {
                SideLines().frame(width: box, height: box)
                    .contentShape(Rectangle().inset(by: -12))
            } primaryAction: {
                Keyboard.close()
                side?.open = true
            }
            .accessibilityLabel("Chats")
            .accessibilityHint("Opens the sidebar. Hold for your last chats.")
            if news.shows {
                // One mark, never two: what needs you comes first. It is a button of its own, in the same glass: it goes
                // through what is new, one thing at a time (CatchUpLayer).
                Button { side?.catchUp(store.index.catchUp, than: chat) } label: {
                    Group {
                        if news.needs { NeedsDot().frame(minWidth: 18) } else { UnreadBadge(count: news.new) }
                    }
                    .modifier(PopIn(plays: here))
                    // Its half of the glass takes the tap, up to the lines.
                    .padding(.leading, 8)
                    .contentShape(Rectangle().inset(by: -12).offset(x: 12))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Catch up")
                .accessibilityValue(news.spoken)
            }
        }
        // The glass keeps 10pt around what is in it and is never narrower than 44: with these the lines are 13pt from
        // its edge with a mark or without, and the mark is as far from the other end as from the top. (An iPhone Duo's
        // bar is 48 tall: there they are 2pt off that.)
        .padding(.leading, news.shows ? wide : 0)
        .padding(.trailing, news.shows ? wide + 1 : 0)
        .chromeTextCap()
        // The bar gives the glass its new size at once, so the lines don't slide after it: only the mark grows in.
        .animation(nil, value: news)
        .background { CardSpot(id: CatchUpSpot.button) }
        .onAppear { Task { @MainActor in here = true } }
        .tint(Theme.ink)
    }

    /// In a toolbar the glass fits its circle to an icon-sized item.
    private var box: CGFloat { if #available(iOS 26, *) { 20 } else { Theme.hit } }
    private var wide: CGFloat { if #available(iOS 26, *) { 2 } else { 0 } }
}

/// Grows in where it is, once, as it comes. `plays`: false for what was there before you were.
struct PopIn: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var calm
    let plays: Bool
    @State private var small = false

    func body(content: Content) -> some View {
        content
            .scaleEffect(small && !calm ? 0.4 : 1)
            .opacity(small ? 0 : 1)
            .onAppear {
                guard plays else { return }
                small = true
                withAnimation(Motion.pop(calm)) { small = false }
            }
    }
}

/// The two lines, in one Canvas: iOS 27's toolbar glass recolours separate shapes inside an item.
struct SideLines: View {
    static let line = CGSize(width: 18, height: 2)
    /// Between the middles of the two lines.
    static let apart: CGFloat = 8

    var body: some View {
        Canvas { ctx, size in
            for y in [-Self.apart / 2, Self.apart / 2] {
                let r = CGRect(x: (size.width - Self.line.width) / 2, y: size.height / 2 + y - Self.line.height / 2, width: Self.line.width, height: Self.line.height)
                ctx.fill(Path(roundedRect: r, cornerRadius: Self.line.height / 2), with: .color(Theme.ink))
            }
        }
        .accessibilityHidden(true)
    }
}

/// The chats you were in last, each with its face, and what waits in it as a second line. In the menu of the sidebar's
/// button, and of Back in a task or a thread.
@MainActor
struct RecentRows: View {
    @Environment(AppStore.self) private var store
    @Environment(Side.self) private var side: Side?
    @Environment(\.colorScheme) private var scheme
    let open: String?

    var body: some View {
        ForEach(RecentChats.menu(side?.recent ?? [], rows: store.sideRows, open: open)) { row in
            Button { side?.go(row, true) } label: {
                Label { Text(row.name) } icon: { MenuFace.image(row, store: store, dark: scheme == .dark) }
                if let says = says(row) { Text(says) }
            }
        }
    }

    private func says(_ row: SideRow) -> String? {
        if store.needs(row) { return "Needs you" }
        let new = store.unread(row)
        return new > 0 ? "\(new) new" : nil
    }
}

/// A chat's face as a picture, the only thing a system menu shows beside its words.
@MainActor
enum MenuFace {
    private static var made: [String: UIImage] = [:]

    static func image(_ row: SideRow, store: AppStore, dark: Bool) -> Image {
        let key = "\(row.id)|\(face(row, store))|\(dark)"
        if let ready = made[key] { return Image(uiImage: ready) }
        let picture = Group {
            switch row {
            case .bot(let p): AvatarView(id: p.avatarId, accessory: p.avatarAccessoryId, size: 26, blink: false)
            case .group(let g): GroupFace(group: g, size: 26).environment(store)
            }
        }
        .environment(\.colorScheme, dark ? .dark : .light)
        let renderer = ImageRenderer(content: picture)
        renderer.scale = 3
        guard let ui = renderer.uiImage?.withRenderingMode(.alwaysOriginal) else { return Image(systemName: "bubble.left") }
        made[key] = ui
        return Image(uiImage: ui)
    }

    private static func face(_ row: SideRow, _ store: AppStore) -> String {
        switch row {
        case .bot(let p): return p.avatarId
        case .group(let g): return store.members(g).prefix(4).map(\.avatarId).joined(separator: "+")
        }
    }
}

extension AppStore {
    /// Whether something in this chat waits for you, and how much is new in it.
    func needs(_ row: SideRow) -> Bool {
        switch row {
        case .bot(let p): return index.project(p.id).needs
        case .group(let g): return index.group(g.id).needs
        }
    }

    func unread(_ row: SideRow) -> Int {
        switch row {
        case .bot(let p): return index.project(p.id).totalUnread
        case .group(let g): return index.group(g.id).unread
        }
    }

    func busy(_ row: SideRow) -> Bool {
        // With the computer out of reach nothing is known to be running.
        guard reach != .down else { return false }
        switch row {
        case .bot(let p): return index.project(p.id).busy
        case .group(let g): return index.group(g.id).working
        }
    }

    /// What stands under its name in the sidebar's Classic look.
    func says(_ row: SideRow) -> String {
        switch row {
        case .bot(let p):
            let slice = index.project(p.id)
            return SideList.words(blocked: slice.blocked.map(Words.blocked), asks: slice.asks, last: p.lastLine, about: p.job)
        case .group(let g):
            return SideList.words(blocked: nil, asks: index.group(g.id).asks, last: g.lastLine, about: g.about)
        }
    }

    /// What waits outside the chat you are in, for the sidebar's button: how many things, as Catch up goes through them.
    func newsElsewhere(than chat: String?) -> SideNews {
        CatchUp.news(index.catchUp, than: chat)
    }
}
