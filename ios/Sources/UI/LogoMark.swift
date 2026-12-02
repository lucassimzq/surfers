import SwiftUI

/// The Surfers logo: the app cat's head as one solid shape with its two pill eyes cut out, no hat and no colour.
/// Same geometry as the Mac's app/src/shared/logo.ts (84-unit square at 17.5, 22 around the head, tilted -3.2° about 60, 66).
struct LogoShape: Shape {
    /// Bolder eyes so they still read at small sizes.
    var small = false

    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: 59.0, y: 39.5))
        p.addCurve(to: CGPoint(x: 72.6, y: 41.3), control1: CGPoint(x: 64.8, y: 39.5), control2: CGPoint(x: 69.2, y: 40.2))
        p.addCurve(to: CGPoint(x: 84.8, y: 32.8), control1: CGPoint(x: 76.6, y: 34.8), control2: CGPoint(x: 81.2, y: 31.8))
        p.addCurve(to: CGPoint(x: 90.0, y: 42.6), control1: CGPoint(x: 88.2, y: 33.8), control2: CGPoint(x: 89.8, y: 37.5))
        p.addCurve(to: CGPoint(x: 89.8, y: 51.0), control1: CGPoint(x: 90.2, y: 46.0), control2: CGPoint(x: 90.1, y: 48.8))
        p.addCurve(to: CGPoint(x: 95.3, y: 75.2), control1: CGPoint(x: 94.6, y: 57.8), control2: CGPoint(x: 96.6, y: 66.2))
        p.addCurve(to: CGPoint(x: 60.0, y: 96.0), control1: CGPoint(x: 93.2, y: 87.6), control2: CGPoint(x: 80.2, y: 96.0))
        p.addCurve(to: CGPoint(x: 23.6, y: 74.6), control1: CGPoint(x: 39.0, y: 96.0), control2: CGPoint(x: 25.4, y: 87.6))
        p.addCurve(to: CGPoint(x: 29.2, y: 50.2), control1: CGPoint(x: 22.3, y: 65.2), control2: CGPoint(x: 24.6, y: 56.8))
        p.addCurve(to: CGPoint(x: 32.0, y: 32.8), control1: CGPoint(x: 28.4, y: 44.6), control2: CGPoint(x: 28.8, y: 37.2))
        p.addCurve(to: CGPoint(x: 46.2, y: 40.5), control1: CGPoint(x: 35.2, y: 28.8), control2: CGPoint(x: 40.4, y: 31.2))
        p.addCurve(to: CGPoint(x: 59.0, y: 39.5), control1: CGPoint(x: 49.8, y: 39.8), control2: CGPoint(x: 54.2, y: 39.5))
        p.closeSubpath()
        for e in [CGRect(x: 54.2, y: 63.0, width: 7.2, height: 13.8), CGRect(x: 76.0, y: 63.0, width: 6.6, height: 13.6)] {
            let r = small ? e.insetBy(dx: -e.width * 0.175, dy: -e.height * 0.09) : e
            p.addRoundedRect(in: r, cornerSize: CGSize(width: r.width / 2, height: r.width / 2))
        }
        let s = min(rect.width, rect.height) / 84
        let t = CGAffineTransform(translationX: 60, y: 66).rotated(by: -3.2 * .pi / 180).translatedBy(x: -60, y: -66)
            .concatenating(CGAffineTransform(translationX: -17.5, y: -22))
            .concatenating(CGAffineTransform(scaleX: s, y: s))
            .concatenating(CGAffineTransform(translationX: rect.minX + (rect.width - 84 * s) / 2, y: rect.minY + (rect.height - 84 * s) / 2))
        return p.applying(t)
    }
}

/// The logo in ink: black in light mode, white in dark, with whatever is behind it showing through the eyes.
struct LogoMark: View {
    var size: CGFloat = 36
    var body: some View {
        LogoShape(small: size <= 32)
            .fill(Theme.ink, style: FillStyle(eoFill: true))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}
