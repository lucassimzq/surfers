import SwiftUI
import UIKit

/// The sidebar's state, shared by the screens in front of it: whether it is open, the chats you were in last, and how
/// to go to one. One object for as long as the app is open, so handing it down never draws a chat again.
@MainActor
@Observable
final class Side {
    var open = false
    /// Open, or on its way: the list under the chat is live only then, and rests (no redraws, no blinking) behind it.
    var showing = false
    var recent: [String]
    /// What just came to need you, said by the name at the top for a moment (Arrival).
    var arrival: Arrival?
    /// Where the switch goes. Set by HomeView; `asLeft` opens the thread or task you had open there too.
    @ObservationIgnored var go: (SideRow, _ asLeft: Bool) -> Void = { _, _ in }
    @ObservationIgnored var openTask: (AgentTask) -> Void = { _ in }
    /// Any other screen: a thread, a computer. Set by HomeView too.
    @ObservationIgnored var openRoute: (Route) -> Void = { _ in }
    /// Catching up, over everything, while it is open (CatchUpLayer).
    var catching: CatchUp.Run?
    /// What it grew out of: the mark beside the two lines, or its row in the sidebar.
    @ObservationIgnored var catchingFrom = CatchUpSpot.button
    /// The chat on screen was removed: go to another.
    @ObservationIgnored var gone: (String) -> Void = { _ in }
    /// Open and at rest: only then do rows glide. What moved while it was closed is just where it is now.
    var settled = false

    /// Where the chats you were in are kept: each account has its own (AccountPlace).
    @ObservationIgnored private let place: AccountPlace

    init(recent: [String]? = nil, open: Bool = false, place: AccountPlace = .first) {
        self.place = place
        self.recent = recent ?? RecentChats.load(place.defaults)
        self.open = open
    }

    /// Goes through what is new, all but the chat you are in: you are looking at that one.
    func catchUp(_ items: [CatchUp.Item], than chat: String?, from spot: String = CatchUpSpot.button) {
        let new = items.filter { $0.chat != chat }
        guard !new.isEmpty, catching == nil else { return }
        Keyboard.close()
        catchingFrom = spot
        catching = CatchUp.Run(new, opened: TaskSections.ms(), left: items.filter { $0.chat == chat })
        open = false
    }

    func visited(_ id: String) {
        let next = RecentChats.add(id, to: recent)
        guard next != recent else { return }
        recent = next
        RecentChats.save(next, place.defaults)
    }
}

/// Something that started to need you while you were elsewhere.
struct Arrival: Equatable, Identifiable {
    let id: String
    let name: String
    /// How long the name at the top says it.
    static let shown: Duration = .milliseconds(3200)
}

/// Where the chat really is, frame by frame, so a finger can catch it halfway.
private final class DeckPlace: @unchecked Sendable {
    var x: CGFloat = 0
}

/// The chat over the sidebar. The chat slides right to show the list and stays in sight beside it, a little dimmed;
/// a tap on it, or a swipe back, closes the list. A swipe right anywhere on a chat opens it.
@MainActor
struct SideDeck<List: View, Main: View>: View {
    let side: Side
    /// False while a pushed screen (a task, a thread) is on top: there the same swipe goes back.
    let swipes: Bool
    let list: List
    let main: Main

    @Environment(\.accessibilityReduceMotion) private var calm
    @State private var x: CGFloat = 0
    @State private var place = DeckPlace()
    @State private var screen: CGFloat = NamePill<EmptyView>.screenWidth
    /// Where the chat was when the finger landed; nil when none is on it.
    @State private var grabbed: CGFloat?
    /// With Reduce Motion nothing slides: the chat fades in at its new place.
    @State private var fade = 1.0

    init(side: Side, swipes: Bool, @ViewBuilder list: () -> List, @ViewBuilder main: () -> Main) {
        self.side = side
        self.swipes = swipes
        self.list = list()
        self.main = main()
    }

    var body: some View {
        let width = SideLook.width(screen)
        ZStack(alignment: .topLeading) {
            Theme.side.ignoresSafeArea()
            list
                .frame(width: width)
                .modifier(SlideList(x: x, width: width))
                .accessibilityHidden(!side.open)
                .allowsHitTesting(side.open)
            main
                .allowsHitTesting(!side.open)
                .accessibilityHidden(side.open)
                .modifier(SlideChat(x: x, width: width, place: place, close: { side.open = false }, closes: side.open))
                .opacity(fade)
        }
        .onAppear { if side.open { side.showing = true; side.settled = true; at(width) } }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { screen = $0 }
        .modifier(DeckSwipe(open: side.open, swipes: swipes || side.open, began: began, moved: { move($0, width) }, ended: { letGo($0, width) }))
        .onChange(of: side.open) { _, open in settle(open, width, speed: 0) }
        .onChange(of: screen) { if grabbed == nil { x = side.open ? SideLook.width(screen) : 0 } }
        .accessibilityAction(.escape) { side.open = false }
    }

    private func began() {
        Keyboard.close()
        side.showing = true
        grabbed = place.x
        at(place.x)
    }

    private func move(_ dx: CGFloat, _ width: CGFloat) {
        guard let from = grabbed else { return }
        at(SideSwipe.place(from + dx, width: width))
    }

    private func letGo(_ speed: CGFloat, _ width: CGFloat) {
        guard grabbed != nil else { return }
        grabbed = nil
        let open = SideSwipe.opens(x: place.x, speed: speed, width: width)
        if open != side.open {
            pending = speed
            side.open = open
        } else {
            settle(open, width, speed: speed)
        }
    }

    /// The finger's speed, for the change of `open` it causes.
    @State private var pending: CGFloat = 0

    /// Exactly there, at once: under the finger.
    private func at(_ to: CGFloat) {
        var now = Transaction()
        now.disablesAnimations = true
        withTransaction(now) { x = to }
        place.x = to
    }

    private func settle(_ open: Bool, _ width: CGFloat, speed: CGFloat) {
        let speed = pending != 0 ? pending : speed
        pending = 0
        if open { side.showing = true; Keyboard.close() }
        let to: CGFloat = open ? width : 0
        let left = to - place.x
        guard !calm else {
            at(to)
            fade = 0
            withAnimation(Motion.calm) { fade = 1 } completion: { rested() }
            return
        }
        // The spring takes over at the finger's speed, as a share of what is left to go.
        let start = abs(left) > 1 ? max(-12, min(12, speed / left)) : 0
        withAnimation(.interpolatingSpring(Motion.open, initialVelocity: start)) { x = to } completion: { rested() }
    }

    private func rested() {
        guard grabbed == nil else { return }
        side.settled = side.open
        if !side.open { side.showing = false }
    }
}

/// The chat as it slides: rounded like the phone's own screen while it is off its edge, dimmed, with a soft shadow.
private struct SlideChat: ViewModifier, Animatable {
    var x: CGFloat
    let width: CGFloat
    let place: DeckPlace
    let close: () -> Void
    let closes: Bool
    @Environment(\.colorScheme) private var scheme

    var animatableData: CGFloat {
        get { x }
        set {
            x = newValue
            place.x = newValue
        }
    }

    func body(content: Content) -> some View {
        let p = max(0, min(1, x / width))
        // Most of the corner in the first third of the way: at rest the screen's own corner is the only one.
        let radius = 44 * min(1, p * 3)
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .overlay {
                // Steps back without a black veil: towards the sidebar's ground in light, and in dark, where the two
                // are the same black, one tone up from it so its edge shows.
                (scheme == .dark ? Theme.raised : Theme.side).opacity(0.5 * p)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }
            .mask { shape.ignoresSafeArea() }
            .background { shape.fill(Theme.bg).shadow(color: .black.opacity(0.1 * p), radius: 20, x: -4).ignoresSafeArea() }
            .overlay {
                if closes {
                    Color.clear
                        .contentShape(Rectangle())
                        .ignoresSafeArea()
                        .onTapGesture(perform: close)
                        .accessibilityElement()
                        .accessibilityLabel("Close the sidebar")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityAction { close() }
                }
            }
            .offset(x: x)
    }
}

/// The list comes in a little slower than the chat leaves.
private struct SlideList: ViewModifier, Animatable {
    var x: CGFloat
    let width: CGFloat

    var animatableData: CGFloat {
        get { x }
        set { x = newValue }
    }

    func body(content: Content) -> some View {
        content.offset(x: -28 * (1 - min(1, x / width)))
    }
}

/// The swipe, on the whole screen. UIKit's own pan, because a SwiftUI drag over a scroll view can keep it
/// from scrolling. iOS 17 has no way to put one here, so there it is a strip along the left edge.
private struct DeckSwipe: ViewModifier {
    let open: Bool
    let swipes: Bool
    let began: () -> Void
    let moved: (CGFloat) -> Void
    let ended: (CGFloat) -> Void
    /// iOS 17: a finger is on the strip. It goes back by itself when the drag is taken away, which onEnded doesn't say.
    @GestureState private var dragging = false

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.gesture(SidePan(open: open, swipes: swipes, began: began, moved: moved, ended: ended))
        } else {
            content.overlay(alignment: .leading) {
                Color.clear
                    .frame(width: swipes && !open ? 20 : 0)
                    .contentShape(Rectangle())
                    .ignoresSafeArea()
                    .gesture(DragGesture(minimumDistance: 9, coordinateSpace: .global)
                        .updating($dragging) { _, on, _ in on = true }
                        .onChanged { moved($0.translation.width) }
                        .onEnded { ended($0.velocity.width) })
                    .onChange(of: dragging) { if dragging { began() } else { ended(0) } }
                    .accessibilityHidden(true)
            }
        }
    }
}

@available(iOS 18, *)
struct SidePan: UIGestureRecognizerRepresentable {
    let open: Bool
    let swipes: Bool
    let began: () -> Void
    let moved: (CGFloat) -> Void
    let ended: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Judge { Judge() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.name = "surfers.side"
        pan.delegate = context.coordinator
        context.coordinator.open = open
        context.coordinator.swipes = swipes
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
        context.coordinator.open = open
        context.coordinator.swipes = swipes
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        switch pan.state {
        case .began:
            began()
            // From where the finger is now, so the chat doesn't jump the few points it took to tell.
            pan.setTranslation(.zero, in: pan.view)
        case .changed: moved(pan.translation(in: pan.view).x)
        case .ended: ended(pan.velocity(in: pan.view).x)
        case .cancelled, .failed: ended(0)
        default: break
        }
    }

    /// Says whether a drag is this swipe's: sideways, the right way, and not something of its own that scrolls sideways.
    @MainActor
    final class Judge: NSObject, UIGestureRecognizerDelegate {
        var open = false
        var swipes = true

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard swipes, let pan = g as? UIPanGestureRecognizer, let view = pan.view else { return false }
            let moved = pan.translation(in: view), speed = pan.velocity(in: view)
            let d = abs(moved.x) + abs(moved.y) > 1 ? moved : speed
            guard SideSwipe.begins(dx: d.x, dy: d.y, open: open) else { return false }
            guard !open else { return true }
            let now = pan.location(in: view)
            let start = CGPoint(x: now.x - moved.x, y: now.y - moved.y)
            return start.x <= SideSwipe.edge || !Self.scrollsSideways(at: start, in: view)
        }

        /// A chat's own scrolling waits the few points it takes to see that a drag is sideways.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            swipes && other is UIPanGestureRecognizer && other.view is UIScrollView
        }

        /// A table, a wide block of code, a row of chips: it keeps the finger.
        static func scrollsSideways(at point: CGPoint, in view: UIView) -> Bool {
            var cur = view.hitTest(point, with: nil)
            while let v = cur, v !== view {
                if let s = v as? UIScrollView, s.isScrollEnabled, s.contentSize.width > s.bounds.width + 1 { return true }
                if v is UISlider || v is UISwitch { return true }
                cur = v.superview
            }
            return false
        }
    }
}
