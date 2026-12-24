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

    static func draw(_ mark: TaskMark, in ctx: GraphicsContext, turn: Double = 0) {
        let ink = GraphicsContext.Shading.color(colour(mark))
        func stroke(_ path: Path, _ width: CGFloat, _ shading: GraphicsContext.Shading) {
            ctx.stroke(path, with: shading, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
        }
        switch mark {
        case .ready, .idle:
            ctx.fill(dots(Array(0..<8), radius: mark == .ready ? 1.05 : 0.95), with: ink)
        case .needs, .waiting:
            let r: CGFloat = mark == .needs ? 1.05 : 0.95
            stroke(arc(0.5), r * 2, ink)
            ctx.fill(dots([3, 4, 5], radius: r), with: ink)
        case .failed:
            stroke(disc(7), 2.1, ink)
            stroke(line([CGPoint(x: 9, y: 5.4), CGPoint(x: 9, y: 9.3)]), 1.7, ink)
            ctx.fill(disc(1, at: CGPoint(x: 9, y: 12.45)), with: ink)
        case .working:
            stroke(disc(7), 1.8, .color(colour(mark).opacity(0.28)))
            stroke(arc(0.25, turn: turn), 1.8, ink)
        case .resolved:
            ctx.fill(disc(7.8), with: ink)
            stroke(line([CGPoint(x: 5.9, y: 9.15), CGPoint(x: 8.05, y: 11.3), CGPoint(x: 12.1, y: 6.7)]), 1.7, .color(Theme.bg))
        }
    }
}

struct MarkView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let mark: TaskMark
    let size: CGFloat

    var body: some View {
        Group {
            if mark == .working, !reduceMotion {
                TimelineView(.animation(minimumInterval: 1 / 30)) { context in
                    art(turn: (context.date.timeIntervalSinceReferenceDate / 1.6).truncatingRemainder(dividingBy: 1))
                }
            } else {
                art(turn: 0)
            }
        }
        .frame(width: size, height: size)
    }

    private func art(turn: Double) -> some View {
        Canvas { ctx, box in
            var ctx = ctx
            ctx.scaleBy(x: box.width / MarkArt.grid, y: box.height / MarkArt.grid)
            MarkArt.draw(mark, in: ctx, turn: turn)
        }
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
