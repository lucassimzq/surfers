import SwiftUI

// Opening the app (owner's pick 2027-01-01). iOS shows the logo on the chat's ground while the app starts
// (UILaunchScreen). The app's first picture is exactly that; then the ground clears off your last chat while the logo
// goes to the top, turning into the cat you were talking to on its way. The mark for what is new comes after it. Once a
// launch, about half a second, and it never holds up a tap. With Reduce Motion it fades.

@MainActor @Observable
final class Opening {
    static let shared = Opening()
    /// The cat at the top of the chat (CardSpot's id).
    static let spot = "opening-cat"
    static let logo: CGFloat = 72
    /// The chat gets this long to be there before the logo leaves anyway.
    static let patience: Duration = .milliseconds(600)

    /// How long the way takes to the last half point (Motion.card's spring): then the header's own cat takes over.
    static let way: Duration = .milliseconds(650)

    /// The logo is on the screen or on its way: the header's cat and the mark beside the lines wait for it.
    private(set) var on = false

    /// The header's cat, for the logo to turn into.
    @ObservationIgnored var face: AnyView?
    @ObservationIgnored private var begun = false

    /// Once a launch: the app's root view can be made more than once.
    func begin() {
        guard !begun else { return }
        begun = true
        on = true
    }

    func end() {
        on = false
        face = nil
    }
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
    @State private var face: AnyView?

    var body: some View {
        GeometryReader { g in
            let safe = g.safeAreaInsets
            let screen = CGSize(width: g.size.width + safe.leading + safe.trailing, height: g.size.height + safe.top + safe.bottom)
            ZStack(alignment: .topLeading) {
                Theme.bg.opacity(1 - min(1, t * 1.5))
                LogoWay(t: t, from: CGPoint(x: screen.width / 2, y: screen.height / 2), to: to, face: face)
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
        if !calm { (to, face) = (CardSpots.place(Opening.spot), Opening.shared.face) }
        // Nothing to become: the header's cat is there from the start, and the logo goes with the ground.
        if to == nil { Opening.shared.end() }
        withAnimation(calm ? .easeOut(duration: 0.15) : Motion.card) { t = 1 }
        try? await Task.sleep(for: Opening.way)
        Opening.shared.end()
        done()
    }
}

/// One thing all the way: the logo in the middle of the screen, the cat at its place in the header, and in between the
/// one turning into the other. With no cat to go to, the logo fades where it is.
struct LogoWay: View, Animatable {
    var t: Double
    let from: CGPoint
    let to: CGRect?
    let face: AnyView?

    nonisolated var animatableData: Double {
        get { t }
        set { t = newValue }
    }

    /// How much of it is the cat by now: all of it well before it lands.
    nonisolated static func cat(_ t: Double) -> Double { min(1, max(0, (t - 0.25) / 0.45)) }

    var body: some View {
        if let to, let face {
            let size = Opening.logo + (to.width - Opening.logo) * t
            let cat = Self.cat(t)
            ZStack {
                LogoMark(size: Opening.logo).scaleEffect(size / Opening.logo).opacity(1 - cat)
                face.frame(width: to.width, height: to.height).scaleEffect(size / to.width).opacity(cat)
            }
            .position(x: from.x + (to.midX - from.x) * t, y: from.y + (to.midY - from.y) * t)
        } else {
            LogoMark(size: Opening.logo).scaleEffect(1 - 0.08 * t).opacity(1 - min(1, t * 1.5)).position(from)
        }
    }
}

/// The cat at the top of a chat: where the logo goes, and nothing to see there until it has.
@MainActor
struct OpeningCat<Face: View>: View {
    let face: Face

    var body: some View {
        face
            .opacity(Opening.shared.on ? 0 : 1)
            .background { CardSpot(id: Opening.spot) }
            .onAppear { if Opening.shared.on { Opening.shared.face = AnyView(face) } }
    }
}
