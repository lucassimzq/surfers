import SwiftUI

/// The lines and dots the status marks are drawn with, on an 18 grid: eight places on one circle, each a dot or part of
/// a line. On their own, so the work on the Lock Screen (the widget extension) draws the same marks as the app
/// (TaskMarks.swift).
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
}
