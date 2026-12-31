import SwiftUI

// Opening the app (owner's pick 2027-01-01). iOS shows the logo on the chat's ground while the app starts
// (UILaunchScreen). The app's first picture is exactly that; then the ground clears off your last chat while the logo
// goes to the top and turns into the cat you were talking to. The mark for what is new comes after it. Once a launch,
// about half a second, and it never holds up a tap. With Reduce Motion it fades.

@MainActor @Observable
final class Opening {
    static let shared = Opening()
    /// The cat at the top of the chat (CardSpot's id).
    static let spot = "opening-cat"
    static let logo: CGFloat = 72
    /// The chat gets this long to be there before the logo leaves anyway.
    static let patience: Duration = .milliseconds(600)

    /// The logo is on the screen or on its way: the header's cat and the mark beside the lines wait for it.
    private(set) var on = false
    /// The logo is nearly there: the cat takes over.
    private(set) var lands = false

    @ObservationIgnored private var begun = false

    /// Once a launch: the app's root view can be made more than once.
    func begin() {
        guard !begun else { return }
        begun = true
        on = true
    }

    func land() { lands = true }
    func end() {
        on = false
        lands = true
    }

    /// Whether the cat in the header can be seen.
    var cat: Bool { !on || lands }
}

/// The first picture, over everything. RootView has it from the start, so there is no frame without it.
@MainActor
struct OpeningLayer: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var calm
    /// There is a chat to come: signed in, past the first screens.
    let home: Bool
    let done: () -> Void
    @State private var t = 0.0
    @State private var to: CGRect?

    var body: some View {
        GeometryReader { g in
            let safe = g.safeAreaInsets
            let screen = CGSize(width: g.size.width + safe.leading + safe.trailing, height: g.size.height + safe.top + safe.bottom)
            ZStack(alignment: .topLeading) {
                Theme.bg.opacity(1 - min(1, t * 1.5))
                LogoMark(size: Opening.logo)
                    .modifier(LogoWay(t: t, from: CGPoint(x: screen.width / 2, y: screen.height / 2), to: calm ? nil : to))
            }
            .frame(width: screen.width, height: screen.height)
            .offset(x: -safe.leading, y: -safe.top)
        }
        .ignoresSafeArea(.keyboard)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .task { await run() }
    }

    private func run() async {
        let start = ContinuousClock.now
        while home, CardSpots.place(Opening.spot) == nil, ContinuousClock.now - start < Opening.patience {
            // No state kept and none here yet: its shapes are what comes, so the logo doesn't wait for a chat.
            if !store.loaded, ContinuousClock.now - start > .milliseconds(250) { break }
            try? await Task.sleep(for: .milliseconds(30))
        }
        // One more frame, so the chat under it has drawn before the ground clears.
        try? await Task.sleep(for: .milliseconds(50))
        to = CardSpots.place(Opening.spot)
        if to == nil || calm { Opening.shared.end() } else {
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(200))
                withAnimation(.easeOut(duration: 0.18)) { Opening.shared.land() }
            }
        }
        withAnimation(calm ? .easeOut(duration: 0.15) : Motion.card, completionCriteria: .logicallyComplete) { t = 1 } completion: {
            Opening.shared.end()
            done()
        }
    }
}

/// From the middle of the screen to the cat's place, getting as small as it, and gone as the cat takes over. With no cat
/// to go to it fades where it is.
struct LogoWay: ViewModifier, Animatable {
    var t: Double
    let from: CGPoint
    let to: CGRect?

    var animatableData: Double {
        get { t }
        set { t = newValue }
    }

    func body(content: Content) -> some View {
        let end = to.map { CGPoint(x: $0.midX, y: $0.midY) } ?? from
        let small = to.map { $0.width / Opening.logo } ?? 0.92
        content
            .scaleEffect(1 + (small - 1) * t)
            .opacity(to == nil ? 1 - min(1, t * 1.5) : 1 - min(1, max(0, (t - 0.72) / 0.25)))
            .position(x: from.x + (end.x - from.x) * t, y: from.y + (end.y - from.y) * t)
    }
}

/// On the cat at the top of a chat: where the logo goes, and nothing to see there until it does.
struct OpeningCat: ViewModifier {
    func body(content: Content) -> some View {
        content
            .opacity(Opening.shared.cat ? 1 : 0)
            .background { CardSpot(id: Opening.spot) }
    }
}
