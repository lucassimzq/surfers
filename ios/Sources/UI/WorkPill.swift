import SwiftUI

// One thing becomes the next, as on the Mac (DESIGN.md, Motion; app/src/ui/lift.ts and working.tsx): the message box
// becomes your bubble, and the line that says what an agent is doing becomes its reply. Everything has its real place
// from the first frame, so the chat is laid out once and never moves for it; only what is drawn is on its way.

// MARK: The message box becomes your bubble

/// The message that has just left the box, on its way to its bubble. One at a time: the next one takes over at once.
@MainActor @Observable
final class Lifts {
    struct Lift: Equatable {
        let id = UUID()
        let words: String
        /// The box on the screen as the message left it.
        let from: CGRect
        let at: TimeInterval
    }

    static let shared = Lifts()
    /// Where the words start in the box: after "+".
    static let words: CGFloat = 44
    /// By then it is within half a point of its place.
    static let seconds = 0.5
    private(set) var flying: Lift? { didSet { last = flying } }
    /// The same, for a look at it that must not draw again when it changes.
    @ObservationIgnored private var last: Lift?
    /// Where its bubble is on the screen, and the words as the bubble has them. Not watched: the picture looks at them
    /// on every frame anyway.
    @ObservationIgnored fileprivate var to: CGRect?
    @ObservationIgnored fileprivate var shown = AttributedString()
    /// The highest it has been: it never dips on its way up when a row over it goes in meanwhile.
    @ObservationIgnored private var high = CGFloat.infinity

    /// A message as tall as half the screen doesn't fly: it is simply there.
    static let tallest: CGFloat = 320

    fileprivate func land(_ frame: CGRect, _ words: AttributedString, _ lift: Lift) {
        guard last == lift else { return }
        if frame.height > Self.tallest { return flying = nil }
        shown = words
        to = frame
    }

    func leave(_ text: String, from box: CGRect) {
        to = nil
        high = .infinity
        shown = AttributedString(text)
        guard box.width > 0, !UIAccessibility.isReduceMotionEnabled else { return flying = nil }
        let lift = Lift(words: text.trimmingCharacters(in: .whitespacesAndNewlines), from: box, at: CACurrentMediaTime())
        flying = lift
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(Self.seconds))
            if flying == lift { flying = nil }
        }
    }

    /// Where the picture is now: its frame and what is left of the way. Nil when no bubble has come for it in time.
    fileprivate func place(_ lift: Lift) -> (frame: CGRect, left: CGFloat, bubble: CGSize)? {
        let gone = CACurrentMediaTime() - lift.at
        let from = lift.from
        guard let to else { return gone < 0.1 ? (from, 1, from.size) : nil }
        let left = CGFloat(Motion.left(gone))
        let size = CGSize(width: to.width + (from.width - to.width) * left, height: to.height + (from.height - to.height) * left)
        let right = to.maxX + (from.maxX - to.maxX) * left
        var middle = to.midY + (from.midY - to.midY) * left
        if left > 0.03 { middle = min(middle, high) }
        high = min(high, middle)
        return (CGRect(x: right - size.width, y: middle - size.height / 2, width: size.width, height: size.height), left, to.size)
    }

    /// The lift a bubble with these words belongs to. The Mac's own copy of a message takes the first one's place
    /// while it is still on its way.
    func lift(of text: String) -> Lift? {
        guard let last, CACurrentMediaTime() - last.at < Self.seconds else { return nil }
        return last.words == text.trimmingCharacters(in: .whitespacesAndNewlines) ? last : nil
    }
}

/// The ground of your bubble. A message you have just sent has its place in the chat at once, and is drawn there once
/// its picture (LiftPicture) has come.
struct BubbleGround: ViewModifier {
    /// Decided when it is first drawn: only that bubble watches the lift, so a long chat doesn't draw again for it.
    @State private var lift: Lifts.Lift?
    let shown: AttributedString

    @MainActor
    init(words: String, shown: AttributedString) {
        _lift = State(initialValue: Lifts.shared.lift(of: words))
        self.shown = shown
    }

    func body(content: Content) -> some View {
        content
            .background(Theme.ink, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
            .modifier(Away(lift: lift, shown: shown))
    }

    private struct Away: ViewModifier {
        let lift: Lifts.Lift?
        let shown: AttributedString

        func body(content: Content) -> some View {
            if let lift {
                content
                    .opacity(Lifts.shared.flying == lift ? 0 : 1)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { Lifts.shared.land($0, shown, lift) }
            } else {
                content
            }
        }
    }
}

/// The picture of a message on its way, over the message box and the chat. It starts as the box in the bubble's
/// colour, narrows from the left and ends as the bubble, to the pixel. It works from where the bubble is at each
/// moment, so it still lands when the chat makes room meanwhile. Put over the message box; it takes no touches.
struct LiftPicture: View {
    var body: some View {
        if let lift = Lifts.shared.flying {
            GeometryReader { g in
                let here = g.frame(in: .global).origin
                TimelineView(.animation) { _ in
                    if let (frame, left, bubble) = Lifts.shared.place(lift) {
                        RoundedRectangle(cornerRadius: Theme.Radius.bubble + 4 * left, style: .continuous)
                            .fill(Theme.ink)
                            .frame(width: frame.width, height: frame.height)
                            .overlay(alignment: .leading) {
                                Text(Lifts.shared.shown)
                                    .font(.callout)
                                    .foregroundStyle(Theme.onInk)
                                    .frame(width: max(0, bubble.width - 26), height: max(0, bubble.height - 14), alignment: .leading)
                                    .padding(.leading, 13 + (Lifts.words - 13) * left)
                            }
                            .position(x: frame.midX - here.x, y: frame.midY - here.y)
                    }
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

// MARK: What an agent is doing becomes its reply

/// What an agent is doing, in a bubble of its own: as tall as a one-line reply, where the reply will be, with
/// its mark (WorkMark). New words take the place of the old ones and the bubble goes to their width.
@MainActor
struct WorkPill: View {
    @Environment(\.accessibilityReduceMotion) private var calm
    let words: String
    /// Tells one line from the next. A line that only counts seconds stays the same one.
    var line: String? = nil
    /// Whose fur its mark wears.
    var cat = Avatars.appFace
    /// What the mark shows, when the words don't say it themselves.
    var job: Job? = nil
    @State private var there = false

    static let mark: CGFloat = 20
    /// A one-line reply's height (ReplyText.bubbleView).
    static var height: CGFloat { 16 + UIFont.preferredFont(forTextStyle: .callout).lineHeight }

    var body: some View {
        let height = Self.height
        HStack(spacing: 7) {
            WorkMark(job: job ?? Job(words: words), cat: cat, size: Self.mark)
            ZStack(alignment: .leading) {
                Text(words)
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .id(line ?? words)
                    // The old words are gone before the new ones show, so the two are never read over each other.
                    .transition(.asymmetric(insertion: .opacity.animation(.easeOut(duration: 0.2).delay(0.08)), removal: .opacity.animation(.easeOut(duration: 0.09))))
            }
        }
        // The mark sits as far from the side as from the top, so it is in the middle of the round end.
        .padding(.leading, (height - Self.mark) / 2)
        .padding(.trailing, 13)
        .frame(height: height)
        .background(Theme.crew)
        // Longer words come into view as it widens.
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { Pills.size = $0 }
        .animation(calm ? Motion.calm : Motion.flow, value: line ?? words)
        .scaleEffect(there || calm ? 1 : 0.7, anchor: .leading)
        .opacity(there ? 1 : 0)
        .onAppear {
            Pills.there += 1
            withAnimation(calm ? Motion.calm : .easeOut(duration: 0.16)) { there = true }
        }
        .onDisappear {
            Pills.there -= 1
            Pills.left = CACurrentMediaTime()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The last pill on screen, for the reply that takes its place.
@MainActor
enum Pills {
    static var size = CGSize.zero
    static var there = 0
    static var left: TimeInterval = 0

    /// The shape a reply that has just come grows out of: the pill's, or a small one of its own.
    static var place: CGSize {
        let near = there > 0 || CACurrentMediaTime() - left < 0.5
        return near && size.width > 0 ? size : CGSize(width: 60, height: WorkPill.height)
    }
}

/// Which replies came while you were looking at a chat. Those grow into it; everything else is simply there: what a
/// chat opened with, and what came while you were elsewhere. Not SwiftUI state, so nothing is drawn again for it.
@MainActor
final class Arrivals {
    /// The chat is really on screen.
    var front = true
    private var known: Set<String>?
    private var born: Set<String> = []
    private let opened = CACurrentMediaTime()

    /// Looks at the newest messages, on each drawing of the chat. `written`: one whose words were already on screen as
    /// they were written, so it takes their place and doesn't come in.
    func look(at rows: [Message], written: String? = nil) {
        if let written { known?.insert(written) }
        let newest = rows.suffix(12)
        defer { known = (known ?? []).union(newest.map(\.id)) }
        guard let known, front, CACurrentMediaTime() - opened > ChatWindow.settle, UIApplication.shared.applicationState == .active else { return }
        guard let last = newest.lastIndex(where: { known.contains($0.id) }) else { return }
        for m in newest.suffix(from: last).dropFirst() where m.role == "assistant" { born.insert(m.id) }
    }

    func grows(_ m: Message) -> Bool { born.contains(m.id) }
}

private struct ReplyingKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// The reply to this chat's running work is being written (LiveBubble).
    var replying: Bool {
        get { self[ReplyingKey.self] }
        set { self[ReplyingKey.self] = newValue }
    }
}

private struct GrowsKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// This reply has just come, in front of you (Arrivals).
    var grows: Bool {
        get { self[GrowsKey.self] }
        set { self[GrowsKey.self] = newValue }
    }
}

/// The first bubble of a reply that has just come: it starts as the pill and grows to its own shape, right and down.
struct GrowIn: ViewModifier {
    /// Decided when it is first drawn, so it plays once.
    @State private var on: Bool
    @State private var from: CGSize
    @State private var left: CGFloat = 1

    @MainActor
    init(on: Bool) {
        let on = on && !UIAccessibility.isReduceMotionEnabled
        _on = State(initialValue: on)
        _from = State(initialValue: on ? Pills.place : .zero)
    }

    func body(content: Content) -> some View {
        // Kept for as long as the reply is there: taking it off would make the whole reply again.
        if on {
            content
                .clipShape(Shape(left: left, from: from))
                .background { if left > 0 { Rest(left: left, from: from) } }
                .onAppear { withAnimation(Motion.flow) { left = 0 } }
        } else {
            content
        }
    }

    struct Shape: SwiftUI.Shape {
        var left: CGFloat
        let from: CGSize
        var animatableData: CGFloat {
            get { left }
            set { left = newValue }
        }

        func path(in r: CGRect) -> Path {
            // There: nothing is cut off, not the emoji on its corner either.
            guard left > 0.001 else { return Path(r.insetBy(dx: -400, dy: -400)) }
            let size = CGSize(width: r.width + (min(from.width, r.width) - r.width) * left, height: r.height + (min(from.height, r.height) - r.height) * left)
            return Path(roundedRect: CGRect(origin: r.origin, size: size), cornerRadius: Theme.Radius.bubble, style: .continuous)
        }
    }

    /// A reply narrower than the pill: what is left of the pill's ground closes in behind it.
    private struct Rest: View, Animatable {
        var left: CGFloat
        let from: CGSize
        var animatableData: CGFloat {
            get { left }
            set { left = newValue }
        }

        var body: some View {
            GeometryReader { g in
                if from.width > g.size.width {
                    RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous)
                        .fill(Theme.crew)
                        .frame(width: g.size.width + (from.width - g.size.width) * left, height: min(from.height, g.size.height))
                }
            }
        }
    }
}

/// The words of a reply that has just come, and what stands under its first bubble: a short fade, one after another.
struct FadeIn: ViewModifier {
    @State private var on: Bool
    let order: Int
    @State private var there = false

    @MainActor
    init(on: Bool, order: Int = 0) {
        _on = State(initialValue: on && !UIAccessibility.isReduceMotionEnabled)
        self.order = order
    }

    func body(content: Content) -> some View {
        content
            .opacity(on && !there ? 0 : 1)
            .onAppear {
                guard on, !there else { return }
                withAnimation(.easeOut(duration: 0.2).delay(0.06 * Double(min(order, 5)))) { there = true }
            }
    }
}

/// Your bubble's ground, or none in a feed, where your messages are plain text.
struct OwnGround: ViewModifier {
    let words: String
    let shown: AttributedString
    let feed: Bool

    func body(content: Content) -> some View {
        if feed { content } else { content.modifier(BubbleGround(words: words, shown: shown)) }
    }
}
