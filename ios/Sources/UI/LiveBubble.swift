import SwiftUI

// What a crew member is writing in the open chat, before its message is there (LiveReply). It is drawn by the same views
// as the message, so when the message takes its place nothing moves.

/// The reply being written: it grows out of the working line, and its words come in at an even pace.
@MainActor
struct LiveBubble: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let live = store.writing
        ReplyText(text: live.look.saved == nil ? LiveReply.tidy(live.shown) : live.shown, live: true)
            .environment(\.grows, true)
            // Read out once it is there: word by word, VoiceOver would start over all the time.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Writing a reply")
            .accessibilityAddTraits(.updatesFrequently)
            .transition(.asymmetric(insertion: .identity, removal: .opacity))
    }
}

/// Text that gets longer makes its room softly, line by line, instead of a line's height at a time.
struct GrowsDown: ViewModifier {
    let on: Bool
    @State private var height: CGFloat?

    /// `fromNothing`: it comes in at no height, like the second bubble of a reply being written.
    init(on: Bool, fromNothing: Bool = false) {
        self.on = on
        _height = State(initialValue: on && fromNothing ? 0 : nil)
    }

    func body(content: Content) -> some View {
        if on {
            content
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { now in
                    guard now != height else { return }
                    if height == nil || UIAccessibility.isReduceMotionEnabled { height = now } else { withAnimation(Motion.flow) { height = now } }
                }
                .frame(height: height, alignment: .top)
                .clipShape(Below())
        } else {
            content
        }
    }

    /// Cuts only at the bottom: a letter may lean out at the side.
    private struct Below: Shape {
        func path(in r: CGRect) -> Path { Path(CGRect(x: r.minX - 40, y: r.minY - 40, width: r.width + 80, height: r.height + 40)) }
    }
}

/// The page a crew member is making right now: its card at the end of the chat, with the page taking shape behind frost.
/// The finished card takes its place, and the frost lifts there (ArtifactThumb). As on the Mac (MakingCard).
@MainActor
struct MakingCard: View {
    let page: LiveReply.Making

    var body: some View {
        ArtifactFace(title: page.title.isEmpty ? "A new page" : page.title, line: "Being made") {
            MakingThumb(page: page)
        } mark: {
            Image(systemName: ArtifactWords.icon(.html))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Making \(page.title.isEmpty ? "a new page" : page.title)")
        .accessibilityAddTraits(.updatesFrequently)
        .transition(.asymmetric(insertion: .opacity, removal: .identity))
    }
}

/// The page so far, every couple of seconds as a new picture that fades over the last one.
@MainActor
private struct MakingThumb: View {
    let page: LiveReply.Making
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var calm
    @Environment(\.accessibilityReduceTransparency) private var solid
    @State private var html: String?
    @State private var picture: UIImage?
    /// The one before it, under it while it fades in.
    @State private var under: UIImage?
    @State private var count = 0

    static let every = 2.0

    var body: some View {
        ZStack(alignment: .topLeading) {
            // Under everything: only its pictures show, so a page that is read again never blinks.
            if let html {
                GeometryReader { g in
                    PageView(html: html, still: true, onSnapshot: take)
                        .id(scheme)
                        .frame(width: g.size.width * 2, height: g.size.height * 2)
                        .scaleEffect(0.5, anchor: .topLeading)
                }
                .allowsHitTesting(false)
            }
            Theme.bg
            if let under { PageTop(image: under) } else { WaitShapes(.page, tone: Theme.hover, paused: false).padding(16) }
            if let picture { PageTop(image: picture).id(count).transition(.asymmetric(insertion: .opacity, removal: .identity)) }
        }
        .modifier(Frosted(on: !solid, calm: calm))
        .task(id: page.id) { await follow() }
    }

    private func follow() async {
        guard let id = page.id else { return }
        Frost.shared.making = nil
        while !Task.isCancelled {
            guard let got = try? await store.api?.pageSoFar(id) else { return }
            if got.html != html, !got.html.isEmpty { html = got.html }
            if got.done { return }
            try? await Task.sleep(for: .seconds(Self.every))
        }
    }

    private func take(_ image: UIImage) {
        // A page that shows nothing yet stays its shapes.
        guard !image.isOneColour else { return }
        Frost.shared.making = image
        under = picture
        withAnimation(calm ? Motion.calm : .easeInOut(duration: 0.45)) {
            picture = image
            count += 1
        }
    }
}

/// A picture of a page, its top in a card.
struct PageTop: View {
    let image: UIImage
    var body: some View {
        Color.clear.overlay(alignment: .topLeading) { Image(uiImage: image).resizable().scaledToFill() }.clipped()
    }
}

/// Soft focus over a page that isn't there yet (Frost).
struct Frosted: ViewModifier {
    let on: Bool
    let calm: Bool

    func body(content: Content) -> some View {
        content
            .blur(radius: on ? Frost.blur : 0)
            // Past the card on every side, so the blur's own soft edge never shows.
            .scaleEffect(on && !calm ? 1.2 : 1)
            .background(Theme.bg)
            .clipped()
            .accessibilityHidden(true)
    }
}

extension UIImage {
    /// Nothing on it: every part has the same colour, give or take.
    var isOneColour: Bool {
        let n = 24
        var px = [UInt8](repeating: 0, count: n * n * 4)
        guard let cg = cgImage, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: &px, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: n, height: n))
        for c in 0..<4 {
            var low = UInt8.max, high = UInt8.min
            for i in stride(from: c, to: px.count, by: 4) { low = min(low, px[i]); high = max(high, px[i]) }
            if Int(high) - Int(low) > 8 { return false }
        }
        return true
    }
}
