import SwiftUI

/// The wait inside something you pressed: a ring that turns, then closes, then ticks, all in the same 18 points, so a
/// button never changes places with a spinner (owner's pick 2027-01-01). One Canvas, drawn only while it moves. With
/// Reduce Motion the ring stands still and the tick fades in.
struct WaitMark: View {
    var done = false
    var size: CGFloat = 18
    @Environment(\.accessibilityReduceMotion) private var calm
    /// When it was done, seen by this view: what was done before it came is simply ticked.
    @State private var doneAt: Double?
    @State private var bornAt = Date().timeIntervalSinceReferenceDate
    @State private var rests = false
    /// Screenshot tests draw it as a still, whole ring, so its middle can be measured in the shot.
    @MainActor static var still = false

    /// How long one turn takes, and closing the ring and drawing the tick.
    static let turn = 0.95
    static let close = 0.3
    static let tick = 0.26
    /// How much of the ring shows while it turns.
    static let part = 0.28

    var body: some View {
        TimelineView(.animation(paused: calm || Self.still || (done && (doneAt == nil || rests)))) { context in
            let now = context.date.timeIntervalSinceReferenceDate
            Canvas { ctx, box in
                ctx.scaleBy(x: box.width / 18, y: box.height / 18)
                let look = Self.still && !done ? (from: 0, long: 1, tick: 0) : Self.look(now: now, born: bornAt, done: done ? doneAt ?? -.infinity : nil, calm: calm)
                let line = StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round)
                var ring = Path()
                ring.addArc(center: CGPoint(x: 9, y: 9), radius: 7, startAngle: .degrees(look.from * 360 - 90), endAngle: .degrees((look.from + look.long) * 360 - 90), clockwise: false)
                ctx.stroke(ring, with: .foreground, style: line)
                guard look.tick > 0 else { return }
                var tick = Path()
                tick.move(to: CGPoint(x: 5.8, y: 9.2))
                tick.addLine(to: CGPoint(x: 8, y: 11.4))
                tick.addLine(to: CGPoint(x: 12.2, y: 6.7))
                ctx.stroke(tick.trimmedPath(from: 0, to: look.tick), with: .foreground, style: line)
            }
        }
        .frame(width: size, height: size)
        .onChange(of: done) { _, now in
            rests = false
            doneAt = now ? Date().timeIntervalSinceReferenceDate : nil
        }
        .task(id: doneAt) {
            guard doneAt != nil else { return }
            try? await Task.sleep(for: .seconds(Self.close + Self.tick + 0.1))
            if !Task.isCancelled { rests = true }
        }
        .accessibilityHidden(true)
    }

    /// The picture at one moment: where the ring starts and how much of it there is, and how much of the tick.
    static func look(now: Double, born: Double, done: Double?, calm: Bool) -> (from: Double, long: Double, tick: Double) {
        func from(_ t: Double) -> Double { calm ? 0 : (max(0, t - born) / turn).truncatingRemainder(dividingBy: 1) }
        guard let done else { return (from(now), part, 0) }
        let t = now - done
        guard t < close + tick, !calm else { return (0, 1, 1) }
        let p = min(1, max(0, t / close))
        let eased = 1 - (1 - p) * (1 - p)
        let drawn = min(1, max(0, (t - close * 0.7) / tick))
        return (from(done), part + (1 - part) * eased, drawn)
    }
}
