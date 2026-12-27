import SwiftUI

/// Top left of a chat: two lines, as people know a menu (owner's pick 2026-12-27). A tap opens the sidebar; holding it
/// shows the chats you were in last, to jump straight to one. What waits in the other chats is beside the lines, inside
/// the same glass, as Back has it in a task. (Not on the button's rim: the bar cuts off what goes past its glass.)
@MainActor
struct SideButton: View {
    @Environment(AppStore.self) private var store
    @Environment(Side.self) private var side: Side?
    @Environment(\.accessibilityReduceMotion) private var calm
    /// The chat it sits on: its own news isn't on the button, you are looking at it.
    let chat: String?

    var body: some View {
        let news = Self.news(store, side, chat)
        Menu {
            RecentRows(open: chat)
        } label: {
            HStack(spacing: 8) {
                SideLines().frame(width: box, height: box)
                // One mark, never two: what needs you comes first.
                Group {
                    if news.needs { NeedsDot() } else if news.new > 0 { UnreadBadge(count: news.new) }
                }
                .transition(calm ? .opacity : .scale(scale: 0.4).combined(with: .opacity))
            }
            .padding(.trailing, news.shows ? 1 : 0)
            .chromeTextCap()
            .animation(Motion.pop(calm), value: news)
        } primaryAction: {
            Keyboard.close()
            side?.open = true
        }
        .tint(Theme.ink)
        .accessibilityLabel("Chats")
        .accessibilityValue(news.spoken)
        .accessibilityHint("Opens the sidebar. Hold for your last chats.")
    }

    /// The name at the top says it first; the button has it once that is over.
    static func news(_ store: AppStore, _ side: Side?, _ chat: String?) -> SideNews {
        side?.arrival == nil ? store.newsElsewhere(than: chat) : SideNews()
    }

    /// In a toolbar the glass fits its circle to an icon-sized item.
    private var box: CGFloat { if #available(iOS 26, *) { 20 } else { Theme.hit } }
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

    /// What waits outside the chat you are in, for the sidebar's button.
    func newsElsewhere(than chat: String?) -> SideNews {
        index.waiting.reduce(into: SideNews()) { sum, one in
            guard one.key != chat else { return }
            if one.value.needs { sum.needs = true }
            sum.new += one.value.new
        }
    }
}
