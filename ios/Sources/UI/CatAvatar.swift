import SwiftUI

/// Native vector renderer for the 12 Surfers cat breeds (plus the Captain gray tabby), matching app/src/ui/cat-svg.tsx
/// in exact geometry: 86x86 viewBox centred on the drawn head (16.67..102.67, 20.71..106.71), fixed 3/4-right round mochi cat head, vertical pill eyes +
/// tiny nose, clean floating flat look (no background, border, or accessories), and organic staggered eye blink.
struct CatAvatarView: View {
    let id: String
    var accessory: String? = nil
    var size: CGFloat = 44
    var blink: Bool = true
    /// The computer it lives on is asleep: its eyes are closed, and open again when that wakes.
    var asleep: Bool = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var eyeScaleY: CGFloat = 1

    @Environment(\.colorScheme) private var look

    private var palette: CatPalette { CatPalette.forBreed(id, dark: look == .dark) }

    var body: some View {
        let pal = palette
        let s = size / 86.0

        // One drawing for the whole cat, eyes included. The eyes used to be separate shapes on top, and in the toolbar's
        // Liquid Glass (the chat header's name pill, iOS 27) the system recoloured those shapes on their own: white eyes
        // in dark mode, lost on white faces like Tuxedo's, and grey instead of Bombay's yellow in light mode
        // (Tests/CatShotsTests). CatFace animates the blink by redrawing.
        CatFace(id: id, palette: pal, dark: look == .dark, unit: s, eyeScaleY: eyeScaleY)
        .frame(width: size, height: size)
        .task(id: "\(id)-\(blink)-\(reduceMotion)-\(asleep)") {
            let open: CGFloat = asleep ? 0.11 : 1
            if eyeScaleY != open { withAnimation(reduceMotion ? nil : .easeInOut(duration: asleep ? 0.4 : 0.2)) { eyeScaleY = open } }
            guard !asleep else { return }
            guard blink, !reduceMotion else { return }
            let idx = Avatars.ids.firstIndex(of: id) ?? 0
            let initialDelay = Double((idx * 730 + 900) % 4100) / 1000.0
            let baseInterval = 4.4 + Double(idx % 5) * 0.45
            let doubleBlink = (idx % 3 == 1)
            try? await Task.sleep(for: .seconds(initialDelay))
            while !Task.isCancelled {
                withAnimation(.easeInOut(duration: 0.085)) { eyeScaleY = 0.11 }
                try? await Task.sleep(for: .milliseconds(95))
                if Task.isCancelled { break }
                withAnimation(.easeInOut(duration: 0.10)) { eyeScaleY = 1.0 }
                if doubleBlink {
                    try? await Task.sleep(for: .milliseconds(150))
                    if Task.isCancelled { break }
                    withAnimation(.easeInOut(duration: 0.085)) { eyeScaleY = 0.11 }
                    try? await Task.sleep(for: .milliseconds(95))
                    if Task.isCancelled { break }
                    withAnimation(.easeInOut(duration: 0.10)) { eyeScaleY = 1.0 }
                }
                try? await Task.sleep(for: .seconds(baseInterval))
            }
        }
        .accessibilityHidden(true)
    }
}

/// The cat as one Canvas: coat, markings, ears, nose and eyes. Animatable, so a blink redraws it frame by frame.
private struct CatFace: View, Animatable {
    let id: String
    let palette: CatPalette
    let dark: Bool
    let unit: CGFloat
    var eyeScaleY: CGFloat

    var animatableData: CGFloat {
        get { eyeScaleY }
        set { eyeScaleY = newValue }
    }

    var body: some View {
        let pal = palette
        let s = unit
        let eyeY = eyeScaleY
        Canvas(opaque: false, rendersAsynchronously: false) { ctx, _ in
            ctx.scaleBy(x: s, y: s)
            // Centred on the tilted head's drawn box (x 23.43–95.91, y 31.35–96.07), as the Mac's CAT_VIEWBOX.
            ctx.translateBy(x: -16.67, y: -20.71)

            // Shared gentle -3.2 deg tilt around (60, 66)
            ctx.translateBy(x: 60, y: 66)
            ctx.rotate(by: .degrees(-3.2))
            ctx.translateBy(x: -60, y: -66)

            // Clipped coat + breed markings
            let head = CatVector.headPath
            ctx.drawLayer { layer in
                layer.clip(to: head)
                layer.fill(Path(CGRect(x: 0, y: 0, width: 120, height: 120)), with: .color(pal.coat))
                CatVector.drawMarkings(id, dark: dark, in: &layer)
            }

            // Inner ears
            ctx.fill(CatVector.innerEarNear, with: .color(pal.ear))
            ctx.fill(CatVector.innerEarFar, with: .color(pal.ear))

            // Vertical pill eyes, as cat-svg.tsx: near x=54.2 w=7.2 h=13.8, far x=76.0 w=6.6 h=13.6, both from y=63.0.
            // A blink squashes each around 54% of its height (the Mac's transform-origin: 50% 54%).
            ctx.fill(CatVector.eye(x: 54.2, y: 63.0, w: 7.2, h: 13.8, scaleY: eyeY), with: .color(pal.eye))
            ctx.fill(CatVector.eye(x: 76.0, y: 63.0, w: 6.6, h: 13.6, scaleY: eyeY), with: .color(pal.eye))

            // Tiny nose
            ctx.fill(CatVector.nosePath, with: .color(pal.nose))
        }
    }
}

private struct CatPalette {
    let coat: Color
    let ear: Color
    let eye: Color
    let nose: Color

    /// Black fur in the dark look: lifted, or it is the same grey as the glass behind it in a top bar and only the eyes
    /// and ears show. Still the darkest cat of the twelve.
    static let blackInDark = Color(hex: 0x626673)

    static func forBreed(_ id: String, dark: Bool) -> CatPalette {
        switch id {
        case "calico":
            return CatPalette(coat: Color(hex: 0xFFFBF4), ear: Color(hex: 0xF3B7B2), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE899A1))
        case "maine-coon":
            return CatPalette(coat: Color(hex: 0xA37C58), ear: Color(hex: 0xEFE1CA), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x593B28))
        case "orange-tabby":
            return CatPalette(coat: Color(hex: 0xF39B4A), ear: Color(hex: 0xFCD8B0), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE0867E))
        case "siamese":
            return CatPalette(coat: Color(hex: 0xF6EDE0), ear: Color(hex: 0x8C7266), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x3C2D25))
        case "tuxedo":
            return CatPalette(coat: Color(hex: 0xFCFAF6), ear: Color(hex: 0xC99DA2), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE89CA4))
        case "bombay" where dark:
            return CatPalette(coat: blackInDark, ear: Color(hex: 0x8E8B99), eye: Color(hex: 0xF7CA57), nose: Color(hex: 0x35333B))
        case "bombay":
            return CatPalette(coat: Color(hex: 0x2E3037), ear: Color(hex: 0x585562), eye: Color(hex: 0xF7CA57), nose: Color(hex: 0x55505C))
        case "ragdoll":
            return CatPalette(coat: Color(hex: 0xFBF9F5), ear: Color(hex: 0xE9C3C7), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE8A2AA))
        case "silver-tabby":
            return CatPalette(coat: Color(hex: 0xCFD6DE), ear: Color(hex: 0xE8C4C8), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xD48A8F))
        case "bengal":
            return CatPalette(coat: Color(hex: 0xE3A94D), ear: Color(hex: 0xF5D8A8), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x7D482A))
        case "abyssinian":
            return CatPalette(coat: Color(hex: 0xCC724C), ear: Color(hex: 0xF2CEAC), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x733520))
        case "captain":
            return CatPalette(coat: Color(hex: 0x9A9FA8), ear: Color(hex: 0xDFB8C0), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x6F646B))
        case "snow-white":
            return CatPalette(coat: .white, ear: Color(hex: 0xF5B7C0), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xEC99A6))
        default:
            return CatPalette(coat: Color(hex: 0x8E9BB0), ear: Color(hex: 0xC7BAC3), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x4E586B))
        }
    }
}

private enum CatVector {
    static let headPath: Path = {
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
        return p
    }()

    static let innerEarNear: Path = {
        var p = Path()
        p.move(to: CGPoint(x: 34.6, y: 36.8))
        p.addCurve(to: CGPoint(x: 32.9, y: 43.0), control1: CGPoint(x: 33.2, y: 37.4), control2: CGPoint(x: 32.5, y: 39.6))
        p.addCurve(to: CGPoint(x: 36.6, y: 47.4), control1: CGPoint(x: 33.2, y: 45.6), control2: CGPoint(x: 34.4, y: 47.4))
        p.addCurve(to: CGPoint(x: 41.4, y: 43.7), control1: CGPoint(x: 39.0, y: 47.4), control2: CGPoint(x: 41.0, y: 45.6))
        p.addCurve(to: CGPoint(x: 34.6, y: 36.8), control1: CGPoint(x: 41.7, y: 41.8), control2: CGPoint(x: 38.0, y: 35.6))
        p.closeSubpath()
        return p
    }()

    static let innerEarFar: Path = {
        var p = Path()
        p.move(to: CGPoint(x: 83.2, y: 37.6))
        p.addCurve(to: CGPoint(x: 85.6, y: 42.9), control1: CGPoint(x: 84.6, y: 37.8), control2: CGPoint(x: 85.6, y: 39.8))
        p.addCurve(to: CGPoint(x: 82.6, y: 47.2), control1: CGPoint(x: 85.6, y: 45.5), control2: CGPoint(x: 84.5, y: 47.2))
        p.addCurve(to: CGPoint(x: 79.0, y: 44.0), control1: CGPoint(x: 80.8, y: 47.2), control2: CGPoint(x: 79.3, y: 45.7))
        p.addCurve(to: CGPoint(x: 83.2, y: 37.6), control1: CGPoint(x: 78.7, y: 42.3), control2: CGPoint(x: 81.0, y: 37.3))
        p.closeSubpath()
        return p
    }()

    static let nosePath: Path = {
        var p = Path()
        p.move(to: CGPoint(x: 66.2, y: 75.2))
        p.addCurve(to: CGPoint(x: 72.0, y: 75.2), control1: CGPoint(x: 66.2, y: 74.3), control2: CGPoint(x: 72.0, y: 74.3))
        p.addCurve(to: CGPoint(x: 69.1, y: 78.5), control1: CGPoint(x: 72.0, y: 76.5), control2: CGPoint(x: 70.1, y: 78.5))
        p.addCurve(to: CGPoint(x: 66.2, y: 75.2), control1: CGPoint(x: 68.1, y: 78.5), control2: CGPoint(x: 66.2, y: 76.5))
        p.closeSubpath()
        return p
    }()

    /// A vertical pill eye in viewBox units, squashed to `scaleY` of its height around 54% down (a blink).
    static func eye(x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat, scaleY: CGFloat) -> Path {
        let sh = h * scaleY
        let top = y + h * 0.54 * (1 - scaleY)
        return Path(roundedRect: CGRect(x: x, y: top, width: w, height: sh), cornerRadius: min(w, sh) / 2, style: .circular)
    }

    private static func ellipse(_ cx: CGFloat, _ cy: CGFloat, _ rx: CGFloat, _ ry: CGFloat) -> Path {
        Path(ellipseIn: CGRect(x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2))
    }

    private static func rotatedEllipse(_ cx: CGFloat, _ cy: CGFloat, _ rx: CGFloat, _ ry: CGFloat, deg: CGFloat) -> Path {
        let base = ellipse(cx, cy, rx, ry)
        let rad = deg * .pi / 180
        let t = CGAffineTransform(translationX: cx, y: cy)
            .rotated(by: rad)
            .translatedBy(x: -cx, y: -cy)
        return base.applying(t)
    }

    private static func drawTabbyStripes(in ctx: inout GraphicsContext, color: Color, yOff: CGFloat = 0) {
        let bar = Path(roundedRect: CGRect(x: 65.2, y: 40.5 + yOff, width: 4.0, height: 11.5), cornerRadius: 2.0)
        ctx.fill(bar, with: .color(color))
        var s1 = Path()
        s1.move(to: CGPoint(x: 56.8, y: 43.0 + yOff))
        s1.addQuadCurve(to: CGPoint(x: 59.6, y: 51.5 + yOff), control: CGPoint(x: 58.6, y: 48.2 + yOff))
        ctx.stroke(s1, with: .color(color), style: StrokeStyle(lineWidth: 3.5, lineCap: .round))
        var s2 = Path()
        s2.move(to: CGPoint(x: 77.8, y: 43.0 + yOff))
        s2.addQuadCurve(to: CGPoint(x: 75.0, y: 51.5 + yOff), control: CGPoint(x: 76.0, y: 48.2 + yOff))
        ctx.stroke(s2, with: .color(color), style: StrokeStyle(lineWidth: 3.5, lineCap: .round))
        var c1 = Path()
        c1.move(to: CGPoint(x: 20, y: 66))
        c1.addQuadCurve(to: CGPoint(x: 37.5, y: 68.5), control: CGPoint(x: 29, y: 66.5))
        c1.move(to: CGPoint(x: 21, y: 74.2))
        c1.addQuadCurve(to: CGPoint(x: 37.5, y: 75.2), control: CGPoint(x: 29.5, y: 74.6))
        ctx.stroke(c1, with: .color(color), style: StrokeStyle(lineWidth: 3.6, lineCap: .round))
    }

    private static func drawEarTips(in ctx: inout GraphicsContext, color: Color) {
        var l = Path()
        l.move(to: CGPoint(x: 20, y: 24)); l.addLine(to: CGPoint(x: 44, y: 24)); l.addLine(to: CGPoint(x: 40, y: 39))
        l.addCurve(to: CGPoint(x: 20, y: 41), control1: CGPoint(x: 34, y: 37.5), control2: CGPoint(x: 27, y: 39)); l.closeSubpath()
        ctx.fill(l, with: .color(color))
        var r = Path()
        r.move(to: CGPoint(x: 74, y: 24)); r.addLine(to: CGPoint(x: 98, y: 24)); r.addLine(to: CGPoint(x: 98, y: 41))
        r.addCurve(to: CGPoint(x: 78, y: 39), control1: CGPoint(x: 91, y: 39), control2: CGPoint(x: 84, y: 37.5)); r.closeSubpath()
        ctx.fill(r, with: .color(color))
    }

    static func drawMarkings(_ id: String, dark: Bool, in ctx: inout GraphicsContext) {
        switch id {
        case "british-shorthair":
            ctx.fill(ellipse(66, 82, 20, 12), with: .color(Color(hex: 0xA3AFC3).opacity(0.45)))

        case "calico":
            var left = Path()
            left.move(to: CGPoint(x: 16, y: 24))
            left.addLine(to: CGPoint(x: 58, y: 24))
            left.addCurve(to: CGPoint(x: 42, y: 56), control1: CGPoint(x: 56, y: 40), control2: CGPoint(x: 51, y: 50))
            left.addCurve(to: CGPoint(x: 16, y: 55), control1: CGPoint(x: 33, y: 61), control2: CGPoint(x: 24, y: 59))
            left.closeSubpath()
            ctx.fill(left, with: .color(Color(hex: 0xEB893D)))

            var right = Path()
            right.move(to: CGPoint(x: 70, y: 24))
            right.addLine(to: CGPoint(x: 104, y: 24))
            right.addLine(to: CGPoint(x: 104, y: 60))
            right.addCurve(to: CGPoint(x: 85, y: 48), control1: CGPoint(x: 96, y: 58), control2: CGPoint(x: 90, y: 54))
            right.addCurve(to: CGPoint(x: 70, y: 24), control1: CGPoint(x: 79, y: 42), control2: CGPoint(x: 74, y: 35))
            right.closeSubpath()
            ctx.fill(right, with: .color(Color(hex: 0x393432)))

            ctx.fill(ellipse(28, 79, 12, 10), with: .color(Color(hex: 0xEB893D)))
            ctx.fill(ellipse(93, 86, 8.5, 6.5), with: .color(Color(hex: 0x393432)))

        case "maine-coon":
            drawEarTips(in: &ctx, color: Color(hex: 0x543A26))
            drawTabbyStripes(in: &ctx, color: Color(hex: 0x593D27), yOff: 1.5)
            ctx.fill(ellipse(68, 84.5, 20.5, 12.5), with: .color(Color(hex: 0xF5EBD9)))

        case "orange-tabby":
            drawTabbyStripes(in: &ctx, color: Color(hex: 0xD46B21))
            ctx.fill(ellipse(68, 85, 20, 12.5), with: .color(Color(hex: 0xFFF0DA)))

        case "siamese":
            var e1 = Path()
            e1.move(to: CGPoint(x: 18, y: 24)); e1.addLine(to: CGPoint(x: 49, y: 24)); e1.addLine(to: CGPoint(x: 46, y: 46))
            e1.addCurve(to: CGPoint(x: 20, y: 55), control1: CGPoint(x: 37, y: 49), control2: CGPoint(x: 29, y: 52)); e1.closeSubpath()
            ctx.fill(e1, with: .color(Color(hex: 0x5A4438)))
            var e2 = Path()
            e2.move(to: CGPoint(x: 69, y: 24)); e2.addLine(to: CGPoint(x: 100, y: 24)); e2.addLine(to: CGPoint(x: 98, y: 55))
            e2.addCurve(to: CGPoint(x: 72, y: 46), control1: CGPoint(x: 89, y: 52), control2: CGPoint(x: 81, y: 49)); e2.closeSubpath()
            ctx.fill(e2, with: .color(Color(hex: 0x5A4438)))
            ctx.fill(ellipse(68.5, 75.5, 24.5, 14.5), with: .color(Color(hex: 0xB79E8D).opacity(0.5)))
            ctx.fill(ellipse(69.0, 76.2, 19, 11.5), with: .color(Color(hex: 0x8B6F5F)))

        case "tuxedo":
            var hood = Path()
            hood.move(to: CGPoint(x: 16, y: 24)); hood.addLine(to: CGPoint(x: 104, y: 24)); hood.addLine(to: CGPoint(x: 104, y: 62))
            hood.addCurve(to: CGPoint(x: 85, y: 52), control1: CGPoint(x: 96, y: 61), control2: CGPoint(x: 90, y: 56))
            hood.addCurve(to: CGPoint(x: 66.5, y: 56.5), control1: CGPoint(x: 78, y: 48), control2: CGPoint(x: 71, y: 51))
            hood.addCurve(to: CGPoint(x: 40, y: 57.5), control1: CGPoint(x: 58.5, y: 50), control2: CGPoint(x: 47.5, y: 50))
            hood.addCurve(to: CGPoint(x: 16, y: 72), control1: CGPoint(x: 33.5, y: 64), control2: CGPoint(x: 27, y: 71))
            hood.closeSubpath()
            ctx.fill(hood, with: .color(dark ? CatPalette.blackInDark : Color(hex: 0x32353C)))

        case "bombay":
            ctx.fill(ellipse(66, 82, 20.5, 11.5), with: .color(Color(hex: dark ? 0x787C8A : 0x3B3E48).opacity(0.58)))

        case "ragdoll":
            var l1 = Path()
            l1.move(to: CGPoint(x: 16, y: 24)); l1.addLine(to: CGPoint(x: 56, y: 24))
            l1.addCurve(to: CGPoint(x: 37, y: 58), control1: CGPoint(x: 52, y: 39), control2: CGPoint(x: 46, y: 49))
            l1.addCurve(to: CGPoint(x: 16, y: 68), control1: CGPoint(x: 29, y: 64), control2: CGPoint(x: 23, y: 67)); l1.closeSubpath()
            ctx.fill(l1, with: .color(Color(hex: 0xB5A399)))
            var l2 = Path()
            l2.move(to: CGPoint(x: 16, y: 24)); l2.addLine(to: CGPoint(x: 47, y: 24)); l2.addLine(to: CGPoint(x: 42, y: 45))
            l2.addCurve(to: CGPoint(x: 16, y: 51), control1: CGPoint(x: 33, y: 46), control2: CGPoint(x: 25, y: 48)); l2.closeSubpath()
            ctx.fill(l2, with: .color(Color(hex: 0x89776D)))
            var r1 = Path()
            r1.move(to: CGPoint(x: 70, y: 24)); r1.addLine(to: CGPoint(x: 104, y: 24)); r1.addLine(to: CGPoint(x: 104, y: 60))
            r1.addCurve(to: CGPoint(x: 85, y: 48), control1: CGPoint(x: 96, y: 58), control2: CGPoint(x: 90, y: 54))
            r1.addCurve(to: CGPoint(x: 70, y: 24), control1: CGPoint(x: 78, y: 42), control2: CGPoint(x: 73, y: 35)); r1.closeSubpath()
            ctx.fill(r1, with: .color(Color(hex: 0xB5A399)))
            var r2 = Path()
            r2.move(to: CGPoint(x: 74, y: 24)); r2.addLine(to: CGPoint(x: 104, y: 24)); r2.addLine(to: CGPoint(x: 104, y: 49))
            r2.addCurve(to: CGPoint(x: 80, y: 43), control1: CGPoint(x: 95, y: 46), control2: CGPoint(x: 88, y: 44)); r2.closeSubpath()
            ctx.fill(r2, with: .color(Color(hex: 0x89776D)))

        case "silver-tabby":
            drawTabbyStripes(in: &ctx, color: Color(hex: 0x5B6370))
            ctx.fill(ellipse(68, 85, 20, 12.5), with: .color(Color(hex: 0xF5F7FA)))

        case "bengal":
            let dark = Color(hex: 0x73461E)
            let mid = Color(hex: 0xC27C2E)
            ctx.fill(ellipse(66, 49.0, 4.8, 3.6), with: .color(dark))
            ctx.fill(ellipse(66, 49.0, 2.1, 1.5), with: .color(mid))
            ctx.fill(rotatedEllipse(52.5, 52.5, 3.6, 2.5, deg: -14), with: .color(dark))
            ctx.fill(rotatedEllipse(78.5, 52.5, 3.4, 2.4, deg: 14), with: .color(dark))
            ctx.fill(ellipse(32.5, 65.5, 4.8, 3.6), with: .color(dark))
            ctx.fill(ellipse(33.0, 65.5, 2.1, 1.5), with: .color(mid))
            ctx.fill(ellipse(31.5, 77.5, 4.0, 3.0), with: .color(dark))
            ctx.fill(ellipse(43.0, 84.5, 3.4, 2.3), with: .color(dark))
            ctx.fill(ellipse(68, 85.5, 19.5, 12.2), with: .color(Color(hex: 0xFDF4E4)))

        case "captain":
            drawTabbyStripes(in: &ctx, color: Color(hex: 0x4F545E))
            ctx.fill(ellipse(68, 85, 20, 12.5), with: .color(Color(hex: 0xE8EBF0)))

        case "abyssinian":
            drawEarTips(in: &ctx, color: Color(hex: 0x853B20))
            ctx.fill(ellipse(68, 82.5, 23.5, 15), with: .color(Color(hex: 0xE9BA91)))
            ctx.fill(ellipse(68.5, 89.5, 14.5, 8.5), with: .color(Color(hex: 0xF9EBD9)))

        default:
            break
        }
    }
}
