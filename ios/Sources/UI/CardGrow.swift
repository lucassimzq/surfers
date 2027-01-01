import SwiftUI

/// Where the artifact cards on screen are, asked only when one opens or closes: a scrolling chat reports nothing.
@MainActor
enum CardSpots {
    private static var views: [String: NSHashTable<UIView>] = [:]

    static func add(_ view: UIView, _ id: String) {
        let all = views[id] ?? .weakObjects()
        all.add(view)
        views[id] = all
    }

    static func remove(_ view: UIView, _ id: String) {
        views[id]?.remove(view)
        if views[id]?.allObjects.isEmpty == true { views[id] = nil }
    }

    /// Where something is in its window, however small or near the edge: a button in the bar.
    static func place(_ id: String) -> CGRect? {
        for view in views[id]?.allObjects ?? [] where view.window != nil && view.bounds.width > 0 { return view.convert(view.bounds, to: nil) }
        return nil
    }

    /// The card in the window's own coordinates, when it can be seen.
    static func rect(_ id: String) -> CGRect? {
        for view in views[id]?.allObjects ?? [] {
            guard let window = view.window else { continue }
            let r = view.convert(view.bounds, to: nil)
            if r.width > 40, r.maxY > 100, r.minY < window.bounds.height - 60, r.maxX > 20, r.minX < window.bounds.width - 20 { return r }
        }
        return nil
    }
}

/// Behind an artifact's card: says where it is when asked.
struct CardSpot: UIViewRepresentable {
    let id: String

    final class Spot: UIView {
        var id = "" {
            didSet {
                guard id != oldValue else { return }
                CardSpots.remove(self, oldValue)
                if window != nil { CardSpots.add(self, id) }
            }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { CardSpots.add(self, id) } else { CardSpots.remove(self, id) }
        }
    }

    func makeUIView(context: Context) -> Spot {
        let v = Spot()
        v.isUserInteractionEnabled = false
        v.id = id
        return v
    }

    func updateUIView(_ v: Spot, context: Context) { v.id = id }
}

/// An artifact's card grows into its page, and the page goes back into the card (the Mac's grow.ts). `t` is how far it
/// is from being the page: 1 on the card, 0 at rest. Only the picture moves, so the page is laid out once, at its full
/// size, and closing it halfway turns it round where it is.
struct FromCard: ViewModifier, Animatable {
    var t: Double
    let id: String
    /// Picture in picture has no card to go to, and with Reduce Motion nothing travels: both fade.
    let small: Bool
    let calm: Bool

    var animatableData: Double {
        get { t }
        set { t = newValue }
    }

    func body(content: Content) -> some View {
        GeometryReader { g in
            let safe = g.safeAreaInsets
            let me = g.frame(in: .global)
            let screen = CGSize(width: g.size.width + safe.leading + safe.trailing, height: g.size.height + safe.top + safe.bottom)
            let card = t > 0 && !small && !calm ? CardSpots.rect(id) : nil
            let look = Look(t: t, card: card, page: me, screen: screen, top: safe.top, calm: calm)
            content
                .frame(width: g.size.width, height: g.size.height)
                .padding(safe)
                .background { if !small { Theme.bg } }
                .offset(y: -look.cut)
                .frame(width: screen.width, height: look.height, alignment: .top)
                .clipShape(RoundedRectangle(cornerRadius: look.corner, style: .continuous))
                .scaleEffect(look.scale, anchor: look.anchor)
                .opacity(look.opacity)
                .offset(x: look.x - safe.leading, y: look.y - safe.top)
        }
    }

    /// The picture at one moment.
    struct Look: Equatable {
        var scale = 1.0
        var anchor = UnitPoint.center
        /// How much of the top (the ground under the status bar) is cut away, and how tall what shows is.
        var cut = 0.0
        var height: Double
        var corner = 0.0
        var x = 0.0
        var y = 0.0
        var opacity = 1.0

        init(t: Double, card: CGRect?, page: CGRect, screen: CGSize, top: Double, calm: Bool) {
            height = screen.height
            guard t > 0 else { return }
            guard let card, screen.width > 0 else {
                scale = calm ? 1 : 1 - 0.04 * t
                opacity = 1 - t
                return
            }
            let s = card.width / screen.width
            scale = 1 + (s - 1) * t
            anchor = .topLeading
            cut = top * t
            height = screen.height + (card.height / s - screen.height) * t
            corner = Theme.Radius.card / s * t
            // From the screen's corner to the card's.
            let left = page.minX - (screen.width - page.width) / 2
            x = (card.minX - left) * t
            y = (card.minY - (page.minY - top)) * t
            // The card shows through only while the page is nearly on it.
            opacity = min(1, (1 - t) / 0.3)
        }
    }
}
