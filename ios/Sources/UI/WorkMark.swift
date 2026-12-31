import SwiftUI

/// What an agent is doing, as a small flat shape in its cat's fur beside the words of the work pill (Model/JobLook.swift,
/// and the Mac's work-mark.tsx). Every shape is the same few pieces: an outline of 84 points, two strokes of 12, and two
/// markings cut off at the outline. So any of them flows into any other, and can turn round halfway.
@MainActor
struct WorkMark: View {
    let job: Job
    let cat: String
    var size: CGFloat = 20

    /// A shape stays at least this long, so a run of quick steps doesn't flicker through them.
    static let hold = 0.9
    /// By then a change is over.
    static let settled = 0.6

    @Environment(\.accessibilityReduceMotion) private var calm
    @Environment(\.colorScheme) private var look
    @State private var flow: WorkFlow
    @State private var shown: Job
    @State private var changing = false

    init(job: Job, cat: String, size: CGFloat = 20) {
        self.job = job
        self.cat = cat
        self.size = size
        _shown = State(initialValue: job)
        _flow = State(initialValue: WorkFlow(job, at: Date().timeIntervalSinceReferenceDate))
    }

    var body: some View {
        let quiet = calm || shown.still
        TimelineView(.animation(minimumInterval: changing ? nil : 1 / 30, paused: quiet && !changing)) { context in
            let now = context.date.timeIntervalSinceReferenceDate
            Canvas { ctx, box in
                ctx.scaleBy(x: box.width / 24, y: box.height / 24)
                Self.draw(flow.points(at: now, calm: calm), rock: calm ? 0 : flow.rock(at: now), job: flow.job, fur: Fur.of(cat), dark: look == .dark, in: ctx)
            }
            // The magnifier's handle and the light look's edge reach a little past the square.
            .padding(-2)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .task(id: job) {
            guard job != shown else { return }
            let now = Date().timeIntervalSinceReferenceDate
            let wait = flow.since + Self.hold - now
            if wait > 0 {
                try? await Task.sleep(for: .seconds(wait))
                if Task.isCancelled { return }
            }
            flow = flow.turned(into: job, at: Date().timeIntervalSinceReferenceDate, calm: calm)
            shown = job
            guard !calm else { return }
            changing = true
        }
        .task(id: flow.since) {
            guard changing else { return }
            try? await Task.sleep(for: .seconds(Self.settled))
            if !Task.isCancelled { changing = false }
        }
    }

    /// The canvas is 2 points larger than the square on each side, so the drawing starts that far in.
    static func draw(_ p: WorkPoints, rock: Double, job: Job, fur: Fur, dark: Bool, in base: GraphicsContext) {
        var ctx = base
        let inset = 24.0 / 12
        ctx.translateBy(x: 12, y: 12)
        ctx.scaleBy(x: 24 / (24 + 2 * inset * 1.2), y: 24 / (24 + 2 * inset * 1.2))
        ctx.rotate(by: .degrees(rock))
        ctx.translateBy(x: -12, y: -12)
        func color(_ t: Fur.Tint) -> Color { Color(hex: UInt32(dark ? t.dark : t.light)) }
        let round = StrokeStyle(lineWidth: 2.16, lineCap: .round, lineJoin: .round)
        let outline = WorkPoints.path(p.outline, closed: true)
        if !dark { ctx.stroke(outline, with: .color(Theme.ink.opacity(0.22)), style: round) }
        ctx.fill(outline, with: .color(color(fur.coat)))
        ctx.drawLayer { inside in
            inside.clip(to: outline)
            if let near = fur.near {
                var at = inside
                at.translateBy(x: p.fur[0], y: p.fur[1])
                at.scaleBy(x: p.fur[2], y: p.fur[2])
                switch fur.how {
                case .patch: at.fill(Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2)), with: .color(color(near)))
                case .stripes: at.stroke(WorkPoints.stripes, with: .color(color(near)), style: StrokeStyle(lineWidth: 0.34, lineCap: .round))
                case .spots: at.fill(WorkPoints.spots, with: .color(color(near)))
                case .hood: at.fill(WorkPoints.hood, with: .color(color(near)))
                }
            }
            if let far = fur.far {
                inside.fill(Path(ellipseIn: CGRect(x: p.fur[3] - p.fur[5], y: p.fur[4] - p.fur[5], width: 2 * p.fur[5], height: 2 * p.fur[5])), with: .color(color(far)))
            }
        }
        let ink = Color(hex: UInt32(fur.ink))
        ctx.stroke(WorkPoints.path(p.a, closed: false), with: .color(job == .look ? color(fur.handle) : ink), style: round)
        if p.cursor > 0 { ctx.stroke(WorkPoints.path(p.b, closed: false), with: .color(ink.opacity(p.cursor)), style: round) }
    }
}

/// The points of one shape, or of the way between two.
struct WorkPoints: Equatable {
    var outline: [Double]
    var a: [Double]
    var b: [Double]
    var fur: [Double]
    /// How much of the second stroke shows: the terminal's cursor blinks.
    var cursor = 1.0

    static let round = 84
    static let stroke = 12

    static let of: [Job: WorkPoints] = Dictionary(uniqueKeysWithValues: Job.allCases.map { job in
        let s = job.shape
        return (job, WorkPoints(outline: edge(s.outline), a: along(s.a, stroke), b: along(s.b, stroke), fur: s.fur))
    })

    static let stripes = drawn(Fur.stripes, closed: false)
    static let spots = drawn(Fur.spots, closed: true)
    static let hood = drawn(Fur.hood, closed: true)

    static func path(_ p: [Double], closed: Bool) -> Path {
        var path = Path()
        for i in stride(from: 0, to: p.count, by: 2) {
            let at = CGPoint(x: p[i], y: p[i + 1])
            if i == 0 { path.move(to: at) } else { path.addLine(to: at) }
        }
        if closed { path.closeSubpath() }
        return path
    }

    private static func drawn(_ d: String, closed: Bool) -> Path {
        var path = Path()
        for line in ShapeWords.lines(d) {
            path.addLines(line)
            if closed { path.closeSubpath() }
        }
        return path
    }

    private static func along(_ d: String, _ n: Int) -> [Double] {
        spread(ShapeWords.lines(d).first ?? [], n, closed: false).flatMap { [Double($0.x), Double($0.y)] }
    }

    /// The logo's own head (LogoMark.swift, app/src/shared/logo.ts).
    private static let head = "M59 39.5C64.8 39.5 69.2 40.2 72.6 41.3C76.6 34.8 81.2 31.8 84.8 32.8C88.2 33.8 89.8 37.5 90 42.6C90.2 46 90.1 48.8 89.8 51C94.6 57.8 96.6 66.2 95.3 75.2C93.2 87.6 80.2 96 60 96C39 96 25.4 87.6 23.6 74.6C22.3 65.2 24.6 56.8 29.2 50.2C28.4 44.6 28.8 37.2 32 32.8C35.2 28.8 40.4 31.2 46.2 40.5C49.8 39.8 54.2 39.5 59 39.5"

    /// An outline, from its top middle and clockwise, so nothing twists on the way from one to the next.
    private static func edge(_ d: String) -> [Double] {
        let isHead = d.hasSuffix("head")
        var line = ShapeWords.lines(isHead ? head : d).first ?? []
        if isHead {
            let low = d == "low head"
            let tilt = -3.2 * Double.pi / 180
            line = line.map { q in
                let x = Double(q.x) - 60
                let y = Double(q.y) - 66
                let px = 60 + x * cos(tilt) - y * sin(tilt)
                let py = 66 + x * sin(tilt) + y * cos(tilt)
                let down = (py - JobShape.head.y) * JobShape.head.scale * (low ? JobShape.low.flat : 1)
                return CGPoint(x: 12 + (px - JobShape.head.x) * JobShape.head.scale, y: 12 + down + (low ? JobShape.low.down : 0))
            }
        }
        var p = spread(line, round * 4, closed: true)
        var turn = 0.0
        for i in p.indices {
            let q = p[(i + 1) % p.count]
            turn += Double(p[i].x * q.y - q.x * p[i].y)
        }
        if turn < 0 { p.reverse() }
        let middle = p.reduce(0.0) { $0 + Double($1.x) } / Double(p.count)
        let start = p.indices.min { off(p[$0], middle) < off(p[$1], middle) } ?? 0
        let ordered = Array(p[start...] + p[..<start])
        return stride(from: 0, to: ordered.count, by: 4).flatMap { [Double(ordered[$0].x), Double(ordered[$0].y)] }
    }

    private static func off(_ q: CGPoint, _ middle: Double) -> Double { abs(Double(q.x) - middle) + (q.y > 12 ? 99 : 0) }

    /// Points as far from each other along the line.
    private static func spread(_ line: [CGPoint], _ n: Int, closed: Bool) -> [CGPoint] {
        guard let first = line.first else { return Array(repeating: .zero, count: n) }
        var ends = [0.0]
        for i in 1..<max(line.count, 1) where line.count > 1 {
            ends.append(ends[i - 1] + Double(hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y)))
        }
        let long = ends[ends.count - 1]
        guard long > 0 else { return Array(repeating: first, count: n) }
        var i = 1
        return (0..<n).map { k in
            let want = long * Double(k) / Double(closed ? n : n - 1)
            while i < line.count - 1, ends[i] < want { i += 1 }
            let part = ends[i] > ends[i - 1] ? CGFloat((want - ends[i - 1]) / (ends[i] - ends[i - 1])) : 0
            return CGPoint(x: line[i - 1].x + (line[i].x - line[i - 1].x) * part, y: line[i - 1].y + (line[i].y - line[i - 1].y) * part)
        }
    }
}

/// Reads the shapes as they are written for the Mac: M, L, H, V, C and A, all absolute, as lines of close points.
enum ShapeWords {
    static func lines(_ d: String) -> [[CGPoint]] {
        var out: [[CGPoint]] = []
        var at = CGPoint.zero
        let scan = Scanner(string: d)
        scan.charactersToBeSkipped = CharacterSet(charactersIn: " ,")
        var what: Character = "M"
        func number() -> Double { scan.scanDouble() ?? 0 }
        while !scan.isAtEnd {
            if let c = scan.scanCharacter(), c.isLetter { what = c } else { return out }
            switch what {
            case "M":
                at = CGPoint(x: number(), y: number())
                out.append([at])
                continue
            case "L": add(CGPoint(x: number(), y: number()))
            case "H": add(CGPoint(x: number(), y: Double(at.y)))
            case "V": add(CGPoint(x: Double(at.x), y: number()))
            case "C":
                let from = at
                let c1 = CGPoint(x: number(), y: number())
                let c2 = CGPoint(x: number(), y: number())
                let to = CGPoint(x: number(), y: number())
                for i in 1...24 {
                    let t = CGFloat(i) / 24
                    let u = 1 - t
                    let k0: CGFloat = u * u * u
                    let k1: CGFloat = 3 * u * u * t
                    let k2: CGFloat = 3 * u * t * t
                    let k3: CGFloat = t * t * t
                    let x: CGFloat = k0 * from.x + k1 * c1.x + k2 * c2.x + k3 * to.x
                    let y: CGFloat = k0 * from.y + k1 * c1.y + k2 * c2.y + k3 * to.y
                    add(CGPoint(x: x, y: y))
                }
            case "A":
                let rx = number()
                let ry = number()
                _ = number()
                let large = number() != 0
                let sweep = number() != 0
                for p in arc(from: at, to: CGPoint(x: number(), y: number()), rx: rx, ry: ry, large: large, sweep: sweep) { add(p) }
            default: return out
            }
        }
        return out

        func add(_ p: CGPoint) {
            out[out.count - 1].append(p)
            at = p
        }
    }

    /// An SVG arc without a turn of its own, from its two ends (SVG 1.1, F.6.5).
    private static func arc(from: CGPoint, to: CGPoint, rx: Double, ry: Double, large: Bool, sweep: Bool) -> [CGPoint] {
        let hx = Double(from.x - to.x) / 2
        let hy = Double(from.y - to.y) / 2
        let over = max(1, sqrt(hx * hx / (rx * rx) + hy * hy / (ry * ry)))
        let a = rx * over
        let b = ry * over
        let under = a * a * hy * hy + b * b * hx * hx
        let rest = max(0, a * a * b * b - under)
        let k = (large == sweep ? -1.0 : 1.0) * sqrt(under > 0 ? rest / under : 0)
        let mx = k * a * hy / b
        let my = -k * b * hx / a
        let cx = mx + Double(from.x + to.x) / 2
        let cy = my + Double(from.y + to.y) / 2
        let start = atan2((hy - my) / b, (hx - mx) / a)
        var by = atan2((-hy - my) / b, (-hx - mx) / a) - start
        if sweep, by <= 0 { by += 2 * .pi }
        if !sweep, by >= 0 { by -= 2 * .pi }
        return (1...24).map { i in
            let t = start + by * Double(i) / 24
            return i == 24 ? to : CGPoint(x: cx + a * cos(t), y: cy + b * sin(t))
        }
    }
}

/// The way from one shape to the next: where every point was and how fast it went when the change came, on a spring with
/// no bounce. A value, so what is drawn depends only on the time.
struct WorkFlow: Equatable {
    let job: Job
    /// When this shape's change started.
    let since: TimeInterval
    private let from: WorkPoints
    private let speed: WorkPoints
    /// How much it still rocked, and since when it does.
    private let rocked: Double
    private let born: TimeInterval

    init(_ job: Job, at now: TimeInterval) {
        self.job = job
        since = now - 10
        let there = WorkPoints.of[job]!
        from = there
        speed = Self.none(there)
        rocked = job.still ? 0 : 1
        born = now
    }

    private init(job: Job, since: TimeInterval, from: WorkPoints, speed: WorkPoints, rocked: Double, born: TimeInterval) {
        self.job = job
        self.since = since
        self.from = from
        self.speed = speed
        self.rocked = rocked
        self.born = born
    }

    private static func none(_ p: WorkPoints) -> WorkPoints {
        WorkPoints(outline: p.outline.map { _ in 0 }, a: p.a.map { _ in 0 }, b: p.b.map { _ in 0 }, fur: p.fur.map { _ in 0 })
    }

    func turned(into next: Job, at now: TimeInterval, calm: Bool) -> WorkFlow {
        if calm { return WorkFlow(next, at: now) }
        let here = points(at: now, calm: false)
        let before = points(at: now - 0.004, calm: false)
        func pace(_ a: [Double], _ b: [Double]) -> [Double] { zip(a, b).map { ($0 - $1) / 0.004 } }
        let speed = now - since < WorkMark.settled
            ? WorkPoints(outline: pace(here.outline, before.outline), a: pace(here.a, before.a), b: pace(here.b, before.b), fur: pace(here.fur, before.fur))
            : Self.none(here)
        return WorkFlow(job: next, since: now, from: here, speed: speed, rocked: swing(at: now), born: born)
    }

    private func swing(at now: TimeInterval) -> Double {
        let part = min(1, max(0, (now - since) / 0.3))
        return rocked + ((job.still ? 0 : 1) - rocked) * part
    }

    /// It rocks a little while it works, once round in 1.8 seconds.
    func rock(at now: TimeInterval) -> Double { -4 * sin((now - born) / 1.8 * 2 * .pi) * swing(at: now) }

    func points(at now: TimeInterval, calm: Bool) -> WorkPoints {
        let goal = WorkPoints.of[job]!
        let t = max(0, now - since)
        if t < WorkMark.settled, !calm { return way(to: goal, t) }
        return calm ? goal : Self.busy(goal, job, t - WorkMark.settled)
    }

    private func way(to goal: WorkPoints, _ t: Double) -> WorkPoints {
        func go(_ g: [Double], _ f: [Double], _ v: [Double], _ w: (Int) -> Double) -> [Double] {
            g.indices.map { i in
                let k = w(i)
                let off = f[i] - g[i]
                return g[i] + (off + (v[i] + k * off) * t) * exp(-k * t)
            }
        }
        // The strokes are there first, and the outline's points not all at once: it flows rather than scales.
        let n = Double(goal.outline.count)
        return WorkPoints(
            outline: go(goal.outline, from.outline, speed.outline) { 15 + 1.8 * sin(Double($0) / n * 2 * .pi + 0.6) },
            a: go(goal.a, from.a, speed.a) { _ in 18 },
            b: go(goal.b, from.b, speed.b) { _ in 18 },
            fur: go(goal.fur, from.fur, speed.fur) { _ in 14 },
            cursor: from.cursor + (1 - from.cursor) * min(1, t / 0.15)
        )
    }

    private static func ease(_ x: Double) -> Double {
        let c = min(1, max(0, x))
        return c * c * (3 - 2 * c)
    }

    /// What goes on in a shape while it works, from its rest and back to it: the eyes look about, the lines are written,
    /// the cursor blinks.
    private static func busy(_ p: WorkPoints, _ job: Job, _ t: Double) -> WorkPoints {
        var p = p
        switch job {
        case .think:
            let u = t.truncatingRemainder(dividingBy: 5.2)
            let right = ease((u - 0.7) / 0.3) - ease((u - 2.2) / 0.3)
            let left = ease((u - 2.9) / 0.3) - ease((u - 4.4) / 0.3)
            let x = right * 1.5 - left * 1.7
            let y = -(right + left) * 1.25
            for i in stride(from: 0, to: p.a.count, by: 2) {
                p.a[i] += x
                p.a[i + 1] += y
                p.b[i] += x
                p.b[i + 1] += y
            }
        case .make:
            func write(_ line: [Double], _ late: Double) -> [Double] {
                let u = max(0, t - late).truncatingRemainder(dividingBy: 1.8) / 1.8
                let part = 1 - 0.96 * (ease((u - 0.2) / 0.15) - ease((u - 0.35) / 0.55))
                return line.indices.map { $0 % 2 == 0 ? line[0] + (line[$0] - line[0]) * part : line[$0] }
            }
            p.a = write(p.a, 0)
            p.b = write(p.b, 0.25)
        case .run:
            p.cursor = t.truncatingRemainder(dividingBy: 1.2) < 0.6 ? 1 : 0.15
        case .look, .read, .ask, .rest: break
        }
        return p
    }
}

private struct WorkCatKey: EnvironmentKey { static let defaultValue = Avatars.appFace }
private struct WorkAsksKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// The cat whose chat this is: what it is doing is drawn in its fur.
    var workCat: String {
        get { self[WorkCatKey.self] }
        set { self[WorkCatKey.self] = newValue }
    }

    /// The task waits for your answer.
    var workAsks: Bool {
        get { self[WorkAsksKey.self] }
        set { self[WorkAsksKey.self] = newValue }
    }
}
