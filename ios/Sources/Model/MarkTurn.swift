import Foundation

/// How one status mark turns into the next: one circle all the way, with the same parts at the same moments as the
/// Mac's (wayOf in app/src/ui/mark-motion.ts; keep them in step). The turning line slows down into Needs you's half, or
/// closes into a ring that breaks into Ready's dots; the check's disc grows out of the middle. MarkArt draws it.
struct MarkTurn: Equatable {
    /// The whole change, however many parts it has.
    static let seconds = 0.48

    struct Line: Equatable {
        /// How much of the circle it covers, 0 to 1, and where it starts, in turns from the top.
        let from: Double, to: Double
        let start: Double, end: Double
        /// It breaks into dots or gives way to the disc.
        let fades: Bool
        let seconds: Double
    }

    struct Dot: Equatable {
        let place: Int
        let delay: Double
    }

    let from: TaskMark
    let to: TaskMark
    let line: Line?
    let dotsIn: [Dot]
    let dotsOut: [Int]
    /// When the disc starts to grow.
    let disc: Double?

    /// `angle`: how far the turning line had come, 0 to 1 of the way round.
    init(from: TaskMark, to: TaskMark, angle: Double = 0) {
        self.from = from
        self.to = to
        let (had, gets) = (Self.part(from), Self.part(to))
        let a = had > 0 ? angle : 0
        let (old, new) = (Self.dots(from), Self.dots(to))
        if Self.sameShape(from, to) {
            line = nil
        } else if gets > 0 {
            // It always ends at the top. Forward, unless it has only just left: then its two ends part instead of a full turn.
            let end: Double = to == .working || a <= 0.25 ? 0 : 1
            line = Line(from: had, to: gets, start: to == .working ? 0 : a, end: end, fades: false, seconds: 0.42)
        } else if had > 0 {
            line = Line(from: had, to: 1, start: a, end: a + 0.25, fades: true, seconds: 0.26)
        } else {
            line = nil
        }
        // The dots appear in the order the line's front passes them.
        let front = a + had
        dotsIn = new.filter { !old.contains($0) }.map { place in
            guard gets == 0 else { return Dot(place: place, delay: 0.14 + Double(new.firstIndex(of: place) ?? 0) * 0.04) }
            let behind = (Double(place) / 8 + 0.25 - front).truncatingRemainder(dividingBy: 1)
            return Dot(place: place, delay: 0.04 + (behind < -1e-9 ? behind + 1 : max(behind, 0)) * 0.18)
        }
        dotsOut = old.filter { !new.contains($0) }
        disc = to == .resolved ? (had > 0 ? 0.1 : 0.02) : nil
    }

    /// Marks with the same drawing in another colour: only the colour changes.
    static func sameShape(_ a: TaskMark, _ b: TaskMark) -> Bool { part(a) == part(b) && dots(a) == dots(b) && (a == .resolved) == (b == .resolved) }

    /// How much of the circle a mark's line covers, clockwise from the top.
    static func part(_ mark: TaskMark) -> Double {
        switch mark {
        case .needs, .waiting: return 0.5
        case .failed: return 1
        case .working: return 0.25
        case .ready, .idle, .resolved: return 0
        }
    }

    /// The dots a mark has, by place: 0 is at three o'clock, then clockwise.
    static func dots(_ mark: TaskMark) -> [Int] {
        switch mark {
        case .needs, .waiting: return [3, 4, 5]
        case .ready, .idle: return Array(0..<8)
        case .failed, .working, .resolved: return []
        }
    }
}
