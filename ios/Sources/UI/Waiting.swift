import SwiftUI

// One way of waiting (owner's pick 2027-01-01, "Catch up, moving"). What is on its way already stands there as its own
// shape: grey bars where the words will be, and one soft light passing over all of them together. Then the words come in
// their place. In something you pressed, the button itself holds the wait (WaitMark, WaitLabel). A wait shorter than a
// third of a second shows nothing at all.

enum Waiting {
    /// Shorter than this, a wait would only flicker.
    static let patience: Duration = .milliseconds(330)
    /// How long the light takes from one side to the other, with a breath between two.
    static let pass = 1.9
    /// Screenshot tests draw the light where it is easiest to compare: nowhere.
    nonisolated(unsafe) static var still = false

    /// Where the light is, from 0 (not in yet) to 1 (gone). Every shape on the screen has the same.
    static func light(at t: Double) -> Double {
        let p = t.truncatingRemainder(dividingBy: pass) / pass
        // It crosses in the first three quarters, slow at both ends.
        let x = min(1, p / 0.75)
        return x * x * (3 - 2 * x)
    }
}

/// The shapes of something on its way.
struct WaitShapes: View {
    enum Kind: Equatable {
        /// Bubbles, standing at the bottom like a chat's own.
        case chat
        /// A page or a document: a title, then paragraphs.
        case page
        /// A few lines of words.
        case lines(Int)
        /// Changed files: a mark, a name, and its numbers at the right.
        case files(Int)
        /// Code, or the changes in one file.
        case code
        /// Rows with a picture, a name and a line under it.
        case rows(Int)
    }

    struct Bar: Equatable {
        let rect: CGRect
        let radius: CGFloat

        init(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ radius: CGFloat? = nil) {
            rect = CGRect(x: x, y: y, width: w, height: h)
            self.radius = radius ?? h / 2
        }
    }

    let kind: Kind
    var tone: Color = Theme.crew
    /// Out of sight: drawn still.
    var paused = false
    @Environment(\.accessibilityReduceMotion) private var calm
    @Environment(\.colorScheme) private var scheme

    init(_ kind: Kind, tone: Color = Theme.crew, paused: Bool = false) {
        self.kind = kind
        self.tone = tone
        self.paused = paused
    }

    var body: some View {
        let still = calm || paused || Waiting.still
        TimelineView(.animation(minimumInterval: 1.0 / 60, paused: still)) { context in
            let light = still ? nil : Optional(Waiting.light(at: context.date.timeIntervalSinceReferenceDate))
            Canvas { ctx, box in
                var shape = Path()
                for bar in Self.bars(kind, in: box) { shape.addPath(Path(roundedRect: bar.rect, cornerRadius: bar.radius, style: .continuous)) }
                ctx.fill(shape, with: .color(tone))
                guard let light else { return }
                // One light for all of them: it goes over the box, and only the shapes catch it.
                let wide = max(160, box.width * 0.55)
                let x = -wide + (box.width + wide) * light
                ctx.clip(to: shape)
                let glow = Color.white.opacity(scheme == .dark ? 0.06 : 0.6)
                ctx.fill(Path(CGRect(x: x, y: 0, width: wide, height: box.height)),
                         with: .linearGradient(Gradient(colors: [glow.opacity(0), glow, glow.opacity(0)]), startPoint: CGPoint(x: x, y: 0), endPoint: CGPoint(x: x + wide, y: 0)))
            }
        }
        .frame(height: Self.height(kind))
        .frame(maxWidth: .infinity, maxHeight: Self.height(kind) == nil ? .infinity : nil)
        .accessibilityElement()
        .accessibilityLabel("Loading")
    }

    /// Its own height, or nil: it fills the place it is given.
    static func height(_ kind: Kind) -> CGFloat? {
        switch kind {
        case .chat, .page, .code: return nil
        case .lines(let n): return CGFloat(n) * 24 - 10
        case .files(let n): return CGFloat(n) * 36 + 20
        case .rows(let n): return CGFloat(n) * 60 - 12
        }
    }

    /// How long each line is, as a share of the width: like words, never a grid.
    private static let long: [CGFloat] = [1, 0.93, 0.97, 0.58, 0.95, 1, 0.71]
    private static let names: [CGFloat] = [0.52, 0.38, 0.6, 0.44, 0.34, 0.56]

    static func bars(_ kind: Kind, in box: CGSize) -> [Bar] {
        let w = box.width
        guard w > 0 else { return [] }
        switch kind {
        case .chat:
            // From the bottom up, as many as there is room for: a reply, what you asked, and so on.
            let turns: [(mine: Bool, wide: CGFloat, tall: CGFloat)] = [(false, 0.78, 92), (true, 0.52, 40), (false, 0.62, 66), (true, 0.4, 40), (false, 0.8, 118), (true, 0.58, 40)]
            var out: [Bar] = []
            var y = box.height
            for (i, turn) in turns.enumerated() {
                y -= turn.tall
                guard y > 0 else { break }
                let wide = w * turn.wide
                out.append(Bar(turn.mine ? w - wide : 0, y, wide, turn.tall, 18))
                y -= i % 2 == 0 ? 16 : 28
            }
            return out
        case .page:
            var out = [Bar(0, 0, w * 0.62, 24, 8)]
            var y: CGFloat = 48
            var i = 0
            while y < box.height - 14, i < 40 {
                // A new part every seven lines, with its own heading.
                if i > 0, i % 7 == 0 {
                    y += 20
                    out.append(Bar(0, y, w * 0.36, 18, 6))
                    y += 34
                }
                out.append(Bar(0, y, w * long[i % 7], 12))
                y += i % 7 == 3 ? 38 : 25
                i += 1
            }
            return out.filter { $0.rect.maxY <= box.height }
        case .lines(let n):
            return (0..<n).map { i in Bar(0, CGFloat(i) * 24 + 1, w * (i == n - 1 && n > 1 ? 0.55 : long[i % 7]), 12) }
        case .files(let n):
            return (0..<n).flatMap { i -> [Bar] in
                // The rows' own pitch (FileRow), under the line that sums them up.
                let y = 20 + CGFloat(i) * 36
                return [Bar(0, y + 10, 16, 16, 5), Bar(24, y + 12, (w - 90) * (0.35 + names[i % 6]), 12), Bar(w - 44, y + 12, 44, 12)]
            } + [Bar(0, 1, w * 0.34, 11)]
        case .code:
            let steps: [CGFloat] = [0, 0, 1, 2, 2, 1, 1, 2, 3, 2, 1, 0, 0, 1, 1, 0]
            return (0..<Int(max(0, box.height / 22))).prefix(28).map { i in
                let x = steps[i % 16] * 18
                return Bar(x, CGFloat(i) * 22 + 5, (w - x) * (0.24 + names[(i * 5 + 1) % 6]), 10)
            }
        case .rows(let n):
            return (0..<n).flatMap { i -> [Bar] in
                let y = CGFloat(i) * 60
                return [Bar(0, y, 48, 48, 24), Bar(62, y + 7, (w - 62) * names[i % 6], 14), Bar(62, y + 30, (w - 62) * min(0.92, names[(i + 2) % 6] + 0.28), 11)]
            }
        }
    }
}

/// Shows nothing for the first third of a second, then comes in softly.
struct Late: ViewModifier {
    @State private var on = false

    func body(content: Content) -> some View {
        content
            .opacity(on ? 1 : 0)
            .task {
                try? await Task.sleep(for: Waiting.patience)
                if !Task.isCancelled { withAnimation(.easeOut(duration: 0.2)) { on = true } }
            }
    }
}

/// The shapes over something that fills in under them. It keeps itself out of the way: nothing for a short wait, and the
/// words come through as it fades.
struct WaitCover: View {
    let waiting: Bool
    let kind: WaitShapes.Kind
    @State private var on = false

    var body: some View {
        ZStack {
            if on { WaitShapes(kind).transition(.opacity) }
        }
        .allowsHitTesting(false)
        .task(id: waiting) {
            guard waiting else {
                if on { withAnimation(.easeOut(duration: 0.2)) { on = false } }
                return
            }
            try? await Task.sleep(for: Waiting.patience)
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.2)) { on = true } }
        }
    }
}

/// The words of a button that is at work: they stay where they are read, and a ring turns beside them.
struct WaitLabel: View {
    let words: String
    let on: Bool
    var done = false
    @Environment(\.accessibilityReduceMotion) private var calm

    init(_ words: String, on: Bool, done: Bool = false) {
        self.words = words
        self.on = on
        self.done = done
    }

    var body: some View {
        HStack(spacing: 8) {
            Text(words)
            if on || done { WaitMark(done: done, size: 16).transition(calm ? .opacity : .scale(scale: 0.4).combined(with: .opacity)) }
        }
        .animation(calm ? Motion.calm : Motion.flow, value: on || done)
        .accessibilityElement(children: .combine)
        .accessibilityValue(done ? "Done" : on ? "Working on it" : "")
    }
}

/// It didn't load: why, and the way to try again, on the same button that then holds the wait.
struct WaitFailed: View {
    let why: String
    let retry: () async -> Void
    @State private var trying = false

    var body: some View {
        VStack(spacing: 12) {
            Text(why).font(.footnote).foregroundStyle(Theme.ink2).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            Button {
                trying = true
                Task { @MainActor in
                    await retry()
                    trying = false
                }
            } label: { WaitLabel("Try again", on: trying) }
                .buttonStyle(InkButton(quiet: true))
                .disabled(trying)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 20)
    }
}

extension View {
    /// Not shown for a wait that is over in a moment.
    func late() -> some View { modifier(Late()) }
}
