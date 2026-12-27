import SwiftUI

/// The marks' drawings, on an 18 grid around its middle, the same as the Mac's MARKS in ui.tsx (owner's pick
/// 2026-12-24): eight places on one circle, each a dot or part of a line. One Canvas each, because iOS 27 recolours
/// separate shapes in a toolbar.
enum MarkArt {
    static let grid: CGFloat = 18

    /// The dots at these places on the circle, clockwise from the right.
    static func dots(_ places: [Int], radius: CGFloat) -> Path {
        var path = Path()
        for place in places {
            let angle: Double = Double(place) * .pi / 4
            let x: CGFloat = 9 + 7 * CGFloat(cos(angle))
            let y: CGFloat = 9 + 7 * CGFloat(sin(angle))
            path.addEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
        }
        return path
    }

    /// Part of the circle, clockwise from the top; `turn` is where it starts, 0 to 1 of the way round.
    static func arc(_ part: Double, turn: Double = 0) -> Path {
        Path { p in
            let start = Angle.degrees(-90 + turn * 360)
            p.addArc(center: CGPoint(x: 9, y: 9), radius: 7, startAngle: start, endAngle: start + .degrees(part * 360), clockwise: false)
        }
    }

    static func disc(_ radius: CGFloat, at centre: CGPoint = CGPoint(x: 9, y: 9)) -> Path {
        Path(ellipseIn: CGRect(x: centre.x - radius, y: centre.y - radius, width: radius * 2, height: radius * 2))
    }

    static func line(_ points: [CGPoint]) -> Path {
        Path { $0.addLines(points) }
    }

    static func colour(_ mark: TaskMark) -> Color {
        switch mark {
        case .needs: return Theme.need
        case .failed: return Theme.del
        case .ready: return Theme.ink
        case .working: return Theme.work
        case .idle, .waiting, .resolved: return Theme.ink4
        }
    }

    static func dotRadius(_ mark: TaskMark) -> CGFloat { mark == .idle || mark == .waiting ? 0.95 : 1.05 }

    static func lineWidth(_ mark: TaskMark) -> CGFloat {
        switch mark {
        case .needs, .waiting, .ready, .idle: return dotRadius(mark) * 2
        case .failed: return 2.1
        case .working, .resolved: return 1.8
        }
    }

    private static func stroke(_ path: Path, _ width: CGFloat, _ colour: Color, in ctx: GraphicsContext) {
        ctx.stroke(path, with: .color(colour), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    private static let check = line([CGPoint(x: 5.9, y: 9.15), CGPoint(x: 8.05, y: 11.3), CGPoint(x: 12.1, y: 6.7)])

    private static func bang(_ colour: Color, in ctx: GraphicsContext) {
        stroke(line([CGPoint(x: 9, y: 5.4), CGPoint(x: 9, y: 9.3)]), 1.7, colour, in: ctx)
        ctx.fill(disc(1, at: CGPoint(x: 9, y: 12.45)), with: .color(colour))
    }

    /// A mark at rest. `ink` and `dot`: its colour and the size of its dots, while it changes only those.
    static func draw(_ mark: TaskMark, in ctx: GraphicsContext, turn: Double = 0, ink: Color? = nil, dot: CGFloat? = nil) {
        let ink = ink ?? colour(mark)
        switch mark {
        case .ready, .idle, .needs, .waiting:
            let r = dot ?? dotRadius(mark)
            if MarkTurn.part(mark) > 0 { stroke(arc(MarkTurn.part(mark)), r * 2, ink, in: ctx) }
            ctx.fill(dots(MarkTurn.dots(mark), radius: r), with: .color(ink))
        case .failed:
            stroke(disc(7), lineWidth(mark), ink, in: ctx)
            bang(ink, in: ctx)
        case .working:
            stroke(disc(7), lineWidth(mark), ink.opacity(0.28), in: ctx)
            stroke(arc(0.25, turn: turn), lineWidth(mark), ink, in: ctx)
        case .resolved:
            ctx.fill(disc(7.8), with: .color(ink))
            stroke(check, 1.7, Theme.bg, in: ctx)
        }
    }

    // MARK: One mark turning into the next

    /// The Mac's --e-out, --e-io, --e-spring and --e-in.
    private static let out = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.2, y: 0.8), endControlPoint: UnitPoint(x: 0.2, y: 1))
    private static let inOut = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.65, y: 0), endControlPoint: UnitPoint(x: 0.35, y: 1))
    private static let spring = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.22, y: 1.2), endControlPoint: UnitPoint(x: 0.36, y: 1))
    private static let leave = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.4, y: 0), endControlPoint: UnitPoint(x: 1, y: 1))

    static func blend(_ a: Color, _ b: Color, _ part: Double, in env: EnvironmentValues) -> Color {
        if part >= 1 { return b }
        let (x, y, p) = (a.resolve(in: env), b.resolve(in: env), Float(max(0, part)))
        func mix(_ m: Float, _ n: Float) -> Double { Double(m + (n - m) * p) }
        return Color(.sRGB, red: mix(x.red, y.red), green: mix(x.green, y.green), blue: mix(x.blue, y.blue), opacity: mix(x.opacity, y.opacity))
    }

    /// One mark on its way to the next, `t` seconds after it left. It starts as the old drawing and ends as the new one,
    /// to the pixel. `spin`: how far a line that starts to turn has come.
    static func draw(_ turn: MarkTurn, at t: Double, spin: Double = 0, in ctx: GraphicsContext) {
        /// How far a part has come that starts after `delay` and takes `length`.
        func part(_ delay: Double, _ length: Double, _ curve: UnitCurve = .linear) -> Double {
            curve.value(at: min(1, max(0, (t - delay) / length)))
        }
        let ink = blend(colour(turn.from), colour(turn.to), part(0, 0.18, inOut), in: ctx.environment)
        // Idle's dots are a little smaller than Ready's.
        let dot = dotRadius(turn.from) + (dotRadius(turn.to) - dotRadius(turn.from)) * part(0, 0.18, inOut)
        guard !MarkTurn.sameShape(turn.from, turn.to) else { return draw(turn.to, in: ctx, turn: spin, ink: ink, dot: dot) }

        // What is only in the old drawing leaves.
        if turn.from == .working || turn.to == .working {
            let track = turn.to == .working ? part(0, 0.18) : 1 - part(0, 0.18)
            if track > 0 { stroke(disc(7), lineWidth(.working), ink.opacity(0.28 * track), in: ctx) }
        }
        if turn.from == .resolved {
            let size = 1 - part(0, 0.18, leave)
            if size > 0 { ctx.fill(disc(7.8 * size), with: .color(ink)) }
            let tick = 1 - part(0, 0.12)
            if tick > 0 { stroke(check, 1.7, Theme.bg.opacity(tick), in: ctx) }
        }
        if turn.from == .failed, t < 0.12 { bang(ink.opacity(1 - part(0, 0.12)), in: ctx) }
        let small = 1 - part(0, 0.18, leave)
        if small > 0 { ctx.fill(dots(turn.dotsOut, radius: dotRadius(turn.from) * small), with: .color(ink)) }

        // The disc and its check.
        if let start = turn.disc {
            let size = part(start, 0.26, spring)
            if size > 0 { ctx.fill(disc(7.8 * size), with: .color(ink)) }
            let drawn = part(start + 0.13, 0.22, out)
            if drawn > 0 { stroke(check.trimmedPath(from: 0, to: drawn), 1.7, Theme.bg, in: ctx) }
        }
        // Dots both have stay put; the others pop up where the line has passed. Those that are there are one path, as at rest.
        let coming = turn.dotsIn.filter { t < $0.delay + 0.22 }
        let there = MarkTurn.dots(turn.to).filter { place in !coming.contains { $0.place == place } }
        if !there.isEmpty { ctx.fill(dots(there, radius: dot), with: .color(ink)) }
        for new in coming {
            let size = part(new.delay, 0.22, spring)
            if size > 0 { ctx.fill(dots([new.place], radius: dotRadius(turn.to) * size), with: .color(ink)) }
        }
        if turn.to == .failed, t > 0.22 { bang(ink.opacity(part(0.22, 0.12)), in: ctx) }

        // The one line every line comes from or goes to.
        if let line = turn.line {
            let p = part(0, line.seconds, out)
            let long = line.from + (line.to - line.from) * p
            let start = turn.to == .working ? spin : line.start + (line.end - line.start) * p
            let shows = line.fades ? 1 - min(1, max(0, (t / line.seconds - 0.4) / 0.6)) : 1
            let width = lineWidth(turn.from) + (lineWidth(line.fades ? turn.from : turn.to) - lineWidth(turn.from)) * p
            if shows > 0, long > 0 { stroke(long > 0.999 ? disc(7) : arc(long, turn: start), width, ink.opacity(shows), in: ctx) }
        }
    }
}

/// One mark. When it changes while you look at it, it turns into the new one (MarkTurn); with Reduce Motion the new one
/// fades in. One Canvas all the way, that only draws again while something in it moves.
struct MarkView: View {
    private struct Change: Equatable {
        let turn: MarkTurn
        let at: Double
        let calm: Bool
        var seconds: Double { calm ? 0.1 : MarkTurn.seconds }
    }

    @Environment(\.accessibilityReduceMotion) private var calm
    let mark: TaskMark
    let size: CGFloat
    /// What is drawn. It follows `mark` when the change starts, so the new drawing never shows a frame early.
    @State private var shown: TaskMark
    @State private var change: Change?
    /// When the working line last started from the top.
    @State private var spunAt = 0.0

    init(mark: TaskMark, size: CGFloat) {
        self.mark = mark
        self.size = size
        _shown = State(initialValue: mark)
    }

    var body: some View {
        let spins = shown == .working && !calm
        TimelineView(.animation(minimumInterval: change == nil ? 1 / 30 : nil, paused: change == nil && !spins)) { context in
            let now = context.date.timeIntervalSinceReferenceDate
            Canvas { ctx, box in
                var ctx = ctx
                ctx.scaleBy(x: box.width / MarkArt.grid, y: box.height / MarkArt.grid)
                draw(in: ctx, spin: spins ? Self.spin(now - spunAt) : 0, now: now)
            }
        }
        .frame(width: size, height: size)
        .onChange(of: mark) { _, new in turn(into: new) }
        // A row that comes back, scrolled to or listed again, may still hold the mark it had when it left.
        .onAppear {
            shown = mark
            change = nil
        }
        .task(id: change) {
            guard let change else { return }
            try? await Task.sleep(for: .seconds(change.seconds))
            if !Task.isCancelled { self.change = nil }
        }
    }

    /// Once round in 1.6 seconds.
    private static func spin(_ seconds: Double) -> Double { (max(0, seconds) / 1.6).truncatingRemainder(dividingBy: 1) }

    private func draw(in ctx: GraphicsContext, spin: Double, now: Double) {
        guard let change else { return MarkArt.draw(shown, in: ctx, turn: spin) }
        let t = max(0, now - change.at)
        guard change.calm else { return MarkArt.draw(change.turn, at: t, spin: spin, in: ctx) }
        let part = min(1, t / change.seconds)
        for (mark, opacity) in [(change.turn.from, 1 - part), (change.turn.to, part)] where opacity > 0 {
            var layer = ctx
            layer.opacity = opacity
            MarkArt.draw(mark, in: layer)
        }
    }

    private func turn(into new: TaskMark) {
        let old = shown
        shown = new
        // What changed while you were away is simply there.
        guard old != new, UIApplication.shared.applicationState == .active else { return change = nil }
        let now = Date().timeIntervalSinceReferenceDate
        change = Change(turn: MarkTurn(from: old, to: new, angle: old == .working && !calm ? Self.spin(now - spunAt) : 0), at: now, calm: calm)
        spunAt = now
    }
}

/// Something here needs you: the same mark as on the task itself.
struct NeedsDot: View {
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1

    var body: some View {
        MarkView(mark: .needs, size: 16 * scale)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Needs you")
    }
}

/// A task's status as one small circle, the same everywhere and the same as on the Mac. Give it the task when there is
/// one, so an old or a stopped one looks like it; a plain status otherwise. Its word is its accessibility label.
struct StatusIcon: View {
    let mark: TaskMark?
    let word: String
    var size: CGFloat = 18
    /// Grows with the text size.
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1

    init(task: AgentTask, size: CGFloat = 18) {
        let mark = TaskSections.mark(task)
        self.mark = mark
        word = mark.word
        self.size = size
    }

    init(status: String, size: CGFloat = 18) {
        mark = TaskMark(status: status)
        word = Words.status(status)
        self.size = size
    }

    init(mark: TaskMark, size: CGFloat = 18) {
        self.mark = mark
        word = mark.word
        self.size = size
    }

    var body: some View {
        Group {
            if let mark {
                MarkView(mark: mark, size: size * scale)
            } else {
                // A word a newer Mac might send.
                Circle().strokeBorder(Theme.ink3, lineWidth: 1.5).frame(width: size * scale / 2, height: size * scale / 2).frame(width: size * scale, height: size * scale)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(word)
    }
}
