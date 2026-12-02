import SwiftUI

/// Native vector renderer for the 12 Surfers cats (plus the Captain gray tabby), matching app/src/ui/cat-svg.tsx in exact geometry:
/// 86x86 tight viewBox (16..102, 17..103), fixed 3/4-right round mochi cat head, vertical pill eyes + tiny nose,
/// clean floating flat look (no background or border), organic staggered eye blink, and mix-and-match surfer accessories.
struct CatAvatarView: View {
    let id: String
    var accessory: String? = nil
    var size: CGFloat = 44
    var blink: Bool = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var eyeScaleY: CGFloat = 1

    private var resolvedAccessory: String {
        if let accessory, Avatars.isAccessory(accessory) { return accessory }
        return Avatars.defaultAccessory(for: id)
    }

    private var palette: CatPalette { CatPalette.forBreed(id) }

    var body: some View {
        let acc = resolvedAccessory
        let pal = palette
        let s = size / 86.0

        ZStack {
            Canvas(opaque: false, rendersAsynchronously: false) { ctx, _ in
                ctx.scaleBy(x: s, y: s)
                ctx.translateBy(x: -16, y: -17)

                // Shared gentle -3.2 deg tilt around (60, 66)
                ctx.translateBy(x: 60, y: 66)
                ctx.rotate(by: .degrees(-3.2))
                ctx.translateBy(x: -60, y: -66)

                // Behind accessory (mini surfboard)
                if acc == "surfboard" {
                    CatVector.drawSurfboard(&ctx)
                }

                // Clipped coat + breed markings + clipped accessory straps
                let head = CatVector.headPath
                ctx.drawLayer { layer in
                    layer.clip(to: head)
                    layer.fill(Path(CGRect(x: 0, y: 0, width: 120, height: 120)), with: .color(pal.coat))
                    CatVector.drawMarkings(id, in: &layer)
                    CatVector.drawClippedAccessory(acc, in: &layer)
                }

                // Inner ears
                ctx.fill(CatVector.innerEarNear, with: .color(pal.ear))
                ctx.fill(CatVector.innerEarFar, with: .color(pal.ear))

                // Tiny nose
                ctx.fill(CatVector.nosePath, with: .color(pal.nose))
            }

            // Animated vertical pill eyes (lightweight layer so blinking never redraws the canvas)
            CatEyesOverlay(eyeColor: pal.eye, scaleY: eyeScaleY, unit: s)

            // Front accessories (+ ear pop-through for bucket hat) rendered above the eyes
            if acc != "none" && acc != "surfboard" {
                Canvas(opaque: false, rendersAsynchronously: false) { ctx, _ in
                    ctx.scaleBy(x: s, y: s)
                    ctx.translateBy(x: -16, y: -17)
                    ctx.translateBy(x: 60, y: 66)
                    ctx.rotate(by: .degrees(-3.2))
                    ctx.translateBy(x: -60, y: -66)

                    CatVector.drawFrontAccessory(acc, in: &ctx)
                    if acc == "bucket-hat" {
                        ctx.fill(CatVector.earNearOuter, with: .color(pal.earOuterNear))
                        ctx.fill(CatVector.earFarOuter, with: .color(pal.earOuterFar))
                        ctx.fill(CatVector.innerEarNear, with: .color(pal.ear))
                        ctx.fill(CatVector.innerEarFar, with: .color(pal.ear))
                    }
                }
            }
        }
        .frame(width: size, height: size)
        .task(id: "\(id)-\(blink)-\(reduceMotion)") {
            eyeScaleY = 1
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

private struct CatEyesOverlay: View {
    let eyeColor: Color
    let scaleY: CGFloat
    let unit: CGFloat

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.clear
            // Left (near) vertical pill eye: x=54.2, y=63.0, w=7.2, h=13.8 (in 16..102, 17..103 space)
            Capsule()
                .fill(eyeColor)
                .frame(width: 7.2 * unit, height: 13.8 * unit)
                .scaleEffect(x: 1, y: scaleY, anchor: UnitPoint(x: 0.5, y: 0.54))
                .offset(x: (54.2 - 16) * unit, y: (63.0 - 17) * unit)

            // Right (far) vertical pill eye: x=76.0, y=63.0, w=6.6, h=13.6
            Capsule()
                .fill(eyeColor)
                .frame(width: 6.6 * unit, height: 13.6 * unit)
                .scaleEffect(x: 1, y: scaleY, anchor: UnitPoint(x: 0.5, y: 0.54))
                .offset(x: (76.0 - 16) * unit, y: (63.0 - 17) * unit)
        }
        .frame(width: 86 * unit, height: 86 * unit)
        // Match the head group's -3.2 deg tilt around (60, 66) -> normalized anchor ((60-16)/86, (66-17)/86)
        .rotationEffect(.degrees(-3.2), anchor: UnitPoint(x: 44.0 / 86.0, y: 49.0 / 86.0))
    }
}

private struct CatPalette {
    let coat: Color
    let ear: Color
    let earOuterNear: Color
    let earOuterFar: Color
    let eye: Color
    let nose: Color

    static func forBreed(_ id: String) -> CatPalette {
        switch id {
        case "calico":
            return CatPalette(coat: Color(hex: 0xFFFBF4), ear: Color(hex: 0xF3B7B2), earOuterNear: Color(hex: 0xEB893D), earOuterFar: Color(hex: 0x393432), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE899A1))
        case "maine-coon":
            return CatPalette(coat: Color(hex: 0xA37C58), ear: Color(hex: 0xEFE1CA), earOuterNear: Color(hex: 0x543A26), earOuterFar: Color(hex: 0x543A26), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x593B28))
        case "orange-tabby":
            return CatPalette(coat: Color(hex: 0xF39B4A), ear: Color(hex: 0xFCD8B0), earOuterNear: Color(hex: 0xF39B4A), earOuterFar: Color(hex: 0xF39B4A), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE0867E))
        case "siamese":
            return CatPalette(coat: Color(hex: 0xF6EDE0), ear: Color(hex: 0x8C7266), earOuterNear: Color(hex: 0x5A4438), earOuterFar: Color(hex: 0x5A4438), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x3C2D25))
        case "tuxedo":
            return CatPalette(coat: Color(hex: 0xFCFAF6), ear: Color(hex: 0xC99DA2), earOuterNear: Color(hex: 0x32353C), earOuterFar: Color(hex: 0x32353C), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE89CA4))
        case "bombay":
            return CatPalette(coat: Color(hex: 0x2E3037), ear: Color(hex: 0x585562), earOuterNear: Color(hex: 0x2E3037), earOuterFar: Color(hex: 0x2E3037), eye: Color(hex: 0xF7CA57), nose: Color(hex: 0x55505C))
        case "ragdoll":
            return CatPalette(coat: Color(hex: 0xFBF9F5), ear: Color(hex: 0xE9C3C7), earOuterNear: Color(hex: 0x89776D), earOuterFar: Color(hex: 0x89776D), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xE8A2AA))
        case "silver-tabby":
            return CatPalette(coat: Color(hex: 0xCFD6DE), ear: Color(hex: 0xE8C4C8), earOuterNear: Color(hex: 0xCFD6DE), earOuterFar: Color(hex: 0xCFD6DE), eye: Color(hex: 0x231E1B), nose: Color(hex: 0xD48A8F))
        case "bengal":
            return CatPalette(coat: Color(hex: 0xE3A94D), ear: Color(hex: 0xF5D8A8), earOuterNear: Color(hex: 0xE3A94D), earOuterFar: Color(hex: 0xE3A94D), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x7D482A))
        case "abyssinian":
            return CatPalette(coat: Color(hex: 0xCC724C), ear: Color(hex: 0xF2CEAC), earOuterNear: Color(hex: 0x853B20), earOuterFar: Color(hex: 0x853B20), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x733520))
        case "snow-white":
            return CatPalette(coat: .white, ear: Color(hex: 0xF5B7C0), earOuterNear: .white, earOuterFar: .white, eye: Color(hex: 0x231E1B), nose: Color(hex: 0xEC99A6))
        case "captain":
            return CatPalette(coat: Color(hex: 0x9A9FA8), ear: Color(hex: 0xDFB8C0), earOuterNear: Color(hex: 0x9A9FA8), earOuterFar: Color(hex: 0x9A9FA8), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x6F646B))
        default:
            return CatPalette(coat: Color(hex: 0x8E9BB0), ear: Color(hex: 0xC7BAC3), earOuterNear: Color(hex: 0x8E9BB0), earOuterFar: Color(hex: 0x8E9BB0), eye: Color(hex: 0x231E1B), nose: Color(hex: 0x4E586B))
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

    static let earNearOuter: Path = {
        var p = Path()
        p.move(to: CGPoint(x: 29.2, y: 50.2))
        p.addCurve(to: CGPoint(x: 32.0, y: 32.8), control1: CGPoint(x: 28.4, y: 44.6), control2: CGPoint(x: 28.8, y: 37.2))
        p.addCurve(to: CGPoint(x: 46.2, y: 40.5), control1: CGPoint(x: 35.2, y: 28.8), control2: CGPoint(x: 40.4, y: 31.2))
        p.addCurve(to: CGPoint(x: 29.2, y: 50.2), control1: CGPoint(x: 40.8, y: 43.2), control2: CGPoint(x: 34.8, y: 46.6))
        p.closeSubpath()
        return p
    }()

    static let earFarOuter: Path = {
        var p = Path()
        p.move(to: CGPoint(x: 72.6, y: 41.3))
        p.addCurve(to: CGPoint(x: 84.8, y: 32.8), control1: CGPoint(x: 76.6, y: 34.8), control2: CGPoint(x: 81.2, y: 31.8))
        p.addCurve(to: CGPoint(x: 90.0, y: 42.6), control1: CGPoint(x: 88.2, y: 33.8), control2: CGPoint(x: 89.8, y: 37.5))
        p.addCurve(to: CGPoint(x: 89.8, y: 51.0), control1: CGPoint(x: 90.2, y: 46.0), control2: CGPoint(x: 90.1, y: 48.8))
        p.addCurve(to: CGPoint(x: 72.6, y: 41.3), control1: CGPoint(x: 84.2, y: 47.4), control2: CGPoint(x: 78.2, y: 44.0))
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

    static func drawMarkings(_ id: String, in ctx: inout GraphicsContext) {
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
            ctx.fill(hood, with: .color(Color(hex: 0x32353C)))

        case "bombay":
            ctx.fill(ellipse(66, 82, 20.5, 11.5), with: .color(Color(hex: 0x3B3E48).opacity(0.58)))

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

        case "abyssinian":
            drawEarTips(in: &ctx, color: Color(hex: 0x853B20))
            ctx.fill(ellipse(68, 82.5, 23.5, 15), with: .color(Color(hex: 0xE9BA91)))
            ctx.fill(ellipse(68.5, 89.5, 14.5, 8.5), with: .color(Color(hex: 0xF9EBD9)))

        case "captain":
            drawTabbyStripes(in: &ctx, color: Color(hex: 0x4F545E))
            ctx.fill(ellipse(68, 85, 20, 12.5), with: .color(Color(hex: 0xE8EBF0)))

        default:
            break
        }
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

    static func drawSurfboard(_ ctx: inout GraphicsContext) {
        ctx.drawLayer { layer in
            layer.translateBy(x: 26, y: 64)
            layer.rotate(by: .degrees(-17))
            var board = Path()
            board.move(to: CGPoint(x: 0, y: -29))
            board.addCurve(to: CGPoint(x: 7.6, y: 18), control1: CGPoint(x: 8.8, y: -18), control2: CGPoint(x: 10.2, y: 2))
            board.addCurve(to: CGPoint(x: 0, y: 26.5), control1: CGPoint(x: 6.2, y: 23.5), control2: CGPoint(x: 3.2, y: 26.5))
            board.addCurve(to: CGPoint(x: -7.6, y: 18), control1: CGPoint(x: -3.2, y: 26.5), control2: CGPoint(x: -6.2, y: 23.5))
            board.addCurve(to: CGPoint(x: 0, y: -29), control1: CGPoint(x: -10.2, y: 2), control2: CGPoint(x: -8.8, y: -18))
            board.closeSubpath()
            layer.fill(board, with: .color(Color(hex: 0xFFF6E6)))
            layer.stroke(board, with: .color(Color(hex: 0x231E1B).opacity(0.12)), lineWidth: 1.2)

            var stripe = Path()
            stripe.move(to: CGPoint(x: 0, y: -28))
            stripe.addCurve(to: CGPoint(x: 2.2, y: 26), control1: CGPoint(x: 2.6, y: -17), control2: CGPoint(x: 3.0, y: 4))
            stripe.addLine(to: CGPoint(x: -2.2, y: 26))
            stripe.addCurve(to: CGPoint(x: 0, y: -28), control1: CGPoint(x: -3.0, y: 4), control2: CGPoint(x: -2.6, y: -17))
            stripe.closeSubpath()
            layer.fill(stripe, with: .color(Color(hex: 0xEF6C47)))

            var pinL = Path()
            pinL.move(to: CGPoint(x: -5.0, y: -14))
            pinL.addCurve(to: CGPoint(x: -4.6, y: 22), control1: CGPoint(x: -6.2, y: -2), control2: CGPoint(x: -6.0, y: 11))
            var pinR = Path()
            pinR.move(to: CGPoint(x: 5.0, y: -14))
            pinR.addCurve(to: CGPoint(x: 4.6, y: 22), control1: CGPoint(x: 6.2, y: -2), control2: CGPoint(x: 6.0, y: 11))
            let teal = Color(hex: 0x3DA59B)
            layer.stroke(pinL, with: .color(teal), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
            layer.stroke(pinR, with: .color(teal), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
        }
    }

    static func drawClippedAccessory(_ id: String, in ctx: inout GraphicsContext) {
        switch id {
        case "sunglasses":
            var a1 = Path(); a1.move(to: CGPoint(x: 46, y: 49)); a1.addLine(to: CGPoint(x: 26, y: 53))
            var a2 = Path(); a2.move(to: CGPoint(x: 81, y: 49)); a2.addLine(to: CGPoint(x: 94, y: 51.5))
            ctx.stroke(a1, with: .color(Color(hex: 0x226E66)), style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
            ctx.stroke(a2, with: .color(Color(hex: 0x226E66)), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))

        case "goggles":
            var s1 = Path(); s1.move(to: CGPoint(x: 22, y: 55.5)); s1.addQuadCurve(to: CGPoint(x: 44, y: 49), control: CGPoint(x: 32, y: 50.5))
            var s2 = Path(); s2.move(to: CGPoint(x: 81, y: 49)); s2.addQuadCurve(to: CGPoint(x: 96, y: 54), control: CGPoint(x: 89, y: 50.5))
            ctx.stroke(s1, with: .color(Color(hex: 0x2B7D78)), style: StrokeStyle(lineWidth: 3.6, lineCap: .round))
            ctx.stroke(s2, with: .color(Color(hex: 0x2B7D78)), style: StrokeStyle(lineWidth: 3.6, lineCap: .round))

        case "bandana":
            var band = Path()
            band.move(to: CGPoint(x: 22, y: 55.0))
            band.addCurve(to: CGPoint(x: 96, y: 54.0), control1: CGPoint(x: 40, y: 46.8), control2: CGPoint(x: 76, y: 46.8))
            band.addLine(to: CGPoint(x: 96, y: 47.5))
            band.addCurve(to: CGPoint(x: 22, y: 48.8), control1: CGPoint(x: 76, y: 40.5), control2: CGPoint(x: 40, y: 40.5))
            band.closeSubpath()
            ctx.fill(band, with: .color(Color(hex: 0xE85D4A)))
            var stitch = Path()
            stitch.move(to: CGPoint(x: 23, y: 51.8))
            stitch.addCurve(to: CGPoint(x: 95, y: 50.8), control1: CGPoint(x: 40.5, y: 44.2), control2: CGPoint(x: 75.5, y: 44.2))
            ctx.stroke(stitch, with: .color(Color(hex: 0xFFF4EA).opacity(0.85)), style: StrokeStyle(lineWidth: 1.7, lineCap: .round, dash: [5, 4]))

        default:
            break
        }
    }

    static func drawFrontAccessory(_ id: String, in ctx: inout GraphicsContext) {
        switch id {
        case "backwards-cap":
            var brim = Path()
            brim.move(to: CGPoint(x: 44, y: 40.5))
            brim.addCurve(to: CGPoint(x: 26.8, y: 44.6), control1: CGPoint(x: 36, y: 40.2), control2: CGPoint(x: 29, y: 41.8))
            brim.addCurve(to: CGPoint(x: 36.8, y: 46.2), control1: CGPoint(x: 26.4, y: 46.2), control2: CGPoint(x: 30, y: 47.4))
            brim.addCurve(to: CGPoint(x: 47.5, y: 42.2), control1: CGPoint(x: 41, y: 45.4), control2: CGPoint(x: 44.5, y: 43.8))
            brim.closeSubpath()
            ctx.fill(brim, with: .color(Color(hex: 0xD45B24)))

            var dome = Path()
            dome.move(to: CGPoint(x: 43, y: 41.2))
            dome.addCurve(to: CGPoint(x: 63.5, y: 23.8), control1: CGPoint(x: 44.2, y: 28.0), control2: CGPoint(x: 53.5, y: 23.4))
            dome.addCurve(to: CGPoint(x: 78.8, y: 40.6), control1: CGPoint(x: 72.5, y: 24.2), control2: CGPoint(x: 77.8, y: 30.6))
            dome.addCurve(to: CGPoint(x: 43, y: 41.2), control1: CGPoint(x: 68.2, y: 37.8), control2: CGPoint(x: 52.8, y: 38.0))
            dome.closeSubpath()
            ctx.fill(dome, with: .color(Color(hex: 0xEB743B)))
            ctx.fill(ellipse(61.5, 23.2, 2.8, 2.8), with: .color(Color(hex: 0xD45B24)))

            var cut = Path()
            cut.move(to: CGPoint(x: 51.0, y: 39.4))
            cut.addCurve(to: CGPoint(x: 62.2, y: 34.0), control1: CGPoint(x: 52.0, y: 33.4), control2: CGPoint(x: 57.5, y: 32.6))
            cut.addCurve(to: CGPoint(x: 66.0, y: 38.8), control1: CGPoint(x: 65.0, y: 34.9), control2: CGPoint(x: 66.0, y: 37.4))
            cut.closeSubpath()
            ctx.fill(cut, with: .color(Color(hex: 0xFBF3E4)))
            ctx.fill(Path(roundedRect: CGRect(x: 52.6, y: 35.6, width: 11.6, height: 2.7), cornerRadius: 1.35), with: .color(Color(hex: 0x463E3A)))

        case "hibiscus":
            var leaf = Path()
            leaf.move(to: CGPoint(x: 25.5, y: 49.5))
            leaf.addCurve(to: CGPoint(x: 22.8, y: 56.6), control1: CGPoint(x: 20.5, y: 49.5), control2: CGPoint(x: 19.0, y: 53.8))
            leaf.addCurve(to: CGPoint(x: 29.0, y: 50.6), control1: CGPoint(x: 25.8, y: 56.0), control2: CGPoint(x: 28.2, y: 53.5))
            leaf.closeSubpath()
            ctx.fill(leaf, with: .color(Color(hex: 0x52A36E)))

            let petals: [(CGFloat, CGFloat, CGFloat, UInt32)] = [
                (0, -5.8, 0, 0xF26457),
                (5.5, -1.8, 72, 0xEE594C),
                (3.4, 4.7, 144, 0xF26457),
                (-3.4, 4.7, 216, 0xE95346),
                (-5.5, -1.8, 288, 0xF26457),
            ]
            ctx.drawLayer { layer in
                layer.translateBy(x: 32.5, y: 44.5)
                for (px, py, deg, hex) in petals {
                    layer.fill(rotatedEllipse(px, py, 4.4, 5.8, deg: deg), with: .color(Color(hex: hex)))
                }
                layer.fill(ellipse(0, 0, 3.3, 3.3), with: .color(Color(hex: 0xFFD15C)))
                layer.fill(ellipse(-0.9, -0.7, 0.95, 0.95), with: .color(Color(hex: 0xFFF3C4)))
            }

        case "beanie":
            ctx.fill(ellipse(60.0, 21.5, 4.0, 4.0), with: .color(Color(hex: 0xF0B954)))
            var dome = Path()
            dome.move(to: CGPoint(x: 44.0, y: 40.2))
            dome.addCurve(to: CGPoint(x: 60.5, y: 23.0), control1: CGPoint(x: 45.0, y: 28.0), control2: CGPoint(x: 52.2, y: 22.8))
            dome.addCurve(to: CGPoint(x: 76.0, y: 40.2), control1: CGPoint(x: 69.2, y: 23.3), control2: CGPoint(x: 75.0, y: 29.0))
            dome.closeSubpath()
            ctx.fill(dome, with: .color(Color(hex: 0xE3A23B)))

            let rib = Color(hex: 0xCC8928)
            var r1 = Path(); r1.move(to: CGPoint(x: 52.8, y: 25.2)); r1.addCurve(to: CGPoint(x: 51.6, y: 38.8), control1: CGPoint(x: 52.0, y: 30.0), control2: CGPoint(x: 51.6, y: 34.5))
            var r2 = Path(); r2.move(to: CGPoint(x: 60.4, y: 24.0)); r2.addLine(to: CGPoint(x: 60.4, y: 38.5))
            var r3 = Path(); r3.move(to: CGPoint(x: 68.0, y: 25.6)); r3.addCurve(to: CGPoint(x: 69.2, y: 38.8), control1: CGPoint(x: 68.8, y: 30.0), control2: CGPoint(x: 69.2, y: 34.5))
            for r in [r1, r2, r3] { ctx.stroke(r, with: .color(rib), style: StrokeStyle(lineWidth: 1.8, lineCap: .round)) }

            var cuff = Path()
            cuff.move(to: CGPoint(x: 41.8, y: 40.2))
            cuff.addCurve(to: CGPoint(x: 78.2, y: 40.5), control1: CGPoint(x: 50.5, y: 36.2), control2: CGPoint(x: 69.0, y: 36.2))
            cuff.addCurve(to: CGPoint(x: 75.0, y: 45.2), control1: CGPoint(x: 79.4, y: 42.8), control2: CGPoint(x: 77.8, y: 45.4))
            cuff.addCurve(to: CGPoint(x: 44.2, y: 45.0), control1: CGPoint(x: 66.5, y: 42.2), control2: CGPoint(x: 51.8, y: 42.2))
            cuff.addCurve(to: CGPoint(x: 41.8, y: 40.2), control1: CGPoint(x: 41.4, y: 45.2), control2: CGPoint(x: 40.5, y: 42.6))
            cuff.closeSubpath()
            ctx.fill(cuff, with: .color(rib))

        case "sunglasses":
            var bridge = Path()
            bridge.move(to: CGPoint(x: 61.2, y: 48.6))
            bridge.addQuadCurve(to: CGPoint(x: 66.2, y: 48.6), control: CGPoint(x: 63.6, y: 46.6))
            let frame = Color(hex: 0x226E66)
            let lens = Color(hex: 0x5EC6BA)
            ctx.stroke(bridge, with: .color(frame), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))

            let l1 = ellipse(53.4, 49.0, 7.8, 7.8)
            ctx.fill(l1, with: .color(lens))
            ctx.stroke(l1, with: .color(frame), lineWidth: 2.6)
            var g1 = Path(); g1.move(to: CGPoint(x: 49.6, y: 46.2)); g1.addLine(to: CGPoint(x: 54.0, y: 43.8))
            ctx.stroke(g1, with: .color(.white.opacity(0.78)), style: StrokeStyle(lineWidth: 2.0, lineCap: .round))

            let l2 = ellipse(73.6, 49.0, 7.2, 7.6)
            ctx.fill(l2, with: .color(lens))
            ctx.stroke(l2, with: .color(frame), lineWidth: 2.6)
            var g2 = Path(); g2.move(to: CGPoint(x: 70.2, y: 46.2)); g2.addLine(to: CGPoint(x: 74.0, y: 44.0))
            ctx.stroke(g2, with: .color(.white.opacity(0.78)), style: StrokeStyle(lineWidth: 2.0, lineCap: .round))

        case "straw-hat":
            ctx.drawLayer { layer in
                layer.translateBy(x: 59, y: 39); layer.rotate(by: .degrees(-6)); layer.translateBy(x: -59, y: -39)
                layer.fill(ellipse(59.5, 39.5, 25.5, 6.8), with: .color(Color(hex: 0xE3BA65)))
                var crown = Path()
                crown.move(to: CGPoint(x: 45.0, y: 38.6))
                crown.addCurve(to: CGPoint(x: 61.5, y: 23.8), control1: CGPoint(x: 46.2, y: 26.8), control2: CGPoint(x: 53.5, y: 23.4))
                crown.addCurve(to: CGPoint(x: 74.8, y: 38.2), control1: CGPoint(x: 69.2, y: 24.2), control2: CGPoint(x: 74.0, y: 29.4))
                crown.closeSubpath()
                layer.fill(crown, with: .color(Color(hex: 0xF4D896)))
                var rib = Path()
                rib.move(to: CGPoint(x: 45.2, y: 35.8))
                rib.addQuadCurve(to: CGPoint(x: 74.6, y: 35.8), control: CGPoint(x: 59.8, y: 33.4))
                rib.addLine(to: CGPoint(x: 74.9, y: 39.0))
                rib.addQuadCurve(to: CGPoint(x: 44.9, y: 39.0), control: CGPoint(x: 59.8, y: 36.8))
                rib.closeSubpath()
                layer.fill(rib, with: .color(Color(hex: 0x2D4A6B)))
                var tail = Path()
                tail.move(to: CGPoint(x: 45.8, y: 38.0)); tail.addLine(to: CGPoint(x: 38.2, y: 42.4))
                tail.addLine(to: CGPoint(x: 41.0, y: 44.4)); tail.addLine(to: CGPoint(x: 46.8, y: 39.6)); tail.closeSubpath()
                layer.fill(tail, with: .color(Color(hex: 0x2D4A6B)))
            }

        case "bucket-hat":
            ctx.drawLayer { layer in
                layer.translateBy(x: 59, y: 41); layer.rotate(by: .degrees(-3)); layer.translateBy(x: -59, y: -41)
                var crown = Path()
                crown.move(to: CGPoint(x: 41.5, y: 41.0)); crown.addLine(to: CGPoint(x: 45.2, y: 26.8))
                crown.addCurve(to: CGPoint(x: 73.8, y: 27.0), control1: CGPoint(x: 52.5, y: 24.0), control2: CGPoint(x: 66.5, y: 24.0))
                crown.addLine(to: CGPoint(x: 77.2, y: 41.0)); crown.closeSubpath()
                layer.fill(crown, with: .color(Color(hex: 0x5D96C4)))

                var stripe = Path()
                stripe.move(to: CGPoint(x: 42.4, y: 36.4))
                stripe.addQuadCurve(to: CGPoint(x: 76.2, y: 36.6), control: CGPoint(x: 59.4, y: 33.8))
                stripe.addLine(to: CGPoint(x: 77.1, y: 40.0))
                stripe.addQuadCurve(to: CGPoint(x: 41.5, y: 40.0), control: CGPoint(x: 59.4, y: 37.4))
                stripe.closeSubpath()
                layer.fill(stripe, with: .color(Color(hex: 0xF7FAFC)))

                var brim = Path()
                brim.move(to: CGPoint(x: 30.5, y: 46.2))
                brim.addCurve(to: CGPoint(x: 87.5, y: 46.4), control1: CGPoint(x: 39.5, y: 38.6), control2: CGPoint(x: 78.5, y: 38.6))
                brim.addCurve(to: CGPoint(x: 80.2, y: 48.2), control1: CGPoint(x: 88.5, y: 48.8), control2: CGPoint(x: 84.5, y: 49.8))
                brim.addCurve(to: CGPoint(x: 38.2, y: 48.2), control1: CGPoint(x: 70.0, y: 44.2), control2: CGPoint(x: 48.5, y: 44.2))
                brim.addCurve(to: CGPoint(x: 30.5, y: 46.2), control1: CGPoint(x: 33.8, y: 49.8), control2: CGPoint(x: 29.5, y: 48.6))
                brim.closeSubpath()
                layer.fill(brim, with: .color(Color(hex: 0x4B83B0)))
            }

        case "goggles":
            var outer = Path()
            outer.move(to: CGPoint(x: 45.5, y: 42.4))
            outer.addCurve(to: CGPoint(x: 80.8, y: 42.8), control1: CGPoint(x: 52.0, y: 40.6), control2: CGPoint(x: 74.5, y: 40.6))
            outer.addCurve(to: CGPoint(x: 82.0, y: 52.8), control1: CGPoint(x: 84.0, y: 44.0), control2: CGPoint(x: 84.6, y: 49.4))
            outer.addCurve(to: CGPoint(x: 66.8, y: 52.6), control1: CGPoint(x: 78.8, y: 55.6), control2: CGPoint(x: 71.8, y: 55.2))
            outer.addCurve(to: CGPoint(x: 59.8, y: 52.6), control1: CGPoint(x: 64.5, y: 51.4), control2: CGPoint(x: 62.2, y: 51.4))
            outer.addCurve(to: CGPoint(x: 44.2, y: 52.8), control1: CGPoint(x: 54.8, y: 55.2), control2: CGPoint(x: 47.6, y: 55.6))
            outer.addCurve(to: CGPoint(x: 45.5, y: 42.4), control1: CGPoint(x: 41.5, y: 49.4), control2: CGPoint(x: 42.2, y: 44.0))
            outer.closeSubpath()
            ctx.fill(outer, with: .color(Color(hex: 0x47C1B8)))

            var glass = Path()
            glass.move(to: CGPoint(x: 47.8, y: 44.5))
            glass.addCurve(to: CGPoint(x: 78.6, y: 44.8), control1: CGPoint(x: 53.0, y: 43.2), control2: CGPoint(x: 73.2, y: 43.2))
            glass.addCurve(to: CGPoint(x: 79.2, y: 51.2), control1: CGPoint(x: 81.0, y: 45.5), control2: CGPoint(x: 81.2, y: 49.0))
            glass.addCurve(to: CGPoint(x: 66.8, y: 50.3), control1: CGPoint(x: 76.8, y: 53.0), control2: CGPoint(x: 71.4, y: 52.6))
            glass.addCurve(to: CGPoint(x: 59.8, y: 50.3), control1: CGPoint(x: 64.5, y: 49.1), control2: CGPoint(x: 62.2, y: 49.1))
            glass.addCurve(to: CGPoint(x: 47.2, y: 51.2), control1: CGPoint(x: 55.2, y: 52.6), control2: CGPoint(x: 49.8, y: 53.0))
            glass.addCurve(to: CGPoint(x: 47.8, y: 44.5), control1: CGPoint(x: 45.2, y: 49.0), control2: CGPoint(x: 45.4, y: 45.5))
            glass.closeSubpath()
            ctx.fill(glass, with: .color(Color(hex: 0xD9F8F5)))

            var gleam = Path(); gleam.move(to: CGPoint(x: 50.5, y: 48.6)); gleam.addLine(to: CGPoint(x: 56.0, y: 45.2))
            ctx.stroke(gleam, with: .color(.white.opacity(0.88)), style: StrokeStyle(lineWidth: 2.2, lineCap: .round))

        case "seashell":
            ctx.drawLayer { layer in
                layer.translateBy(x: 33.5, y: 45.5); layer.rotate(by: .degrees(-18))
                var shell = Path()
                shell.move(to: CGPoint(x: 0, y: 4.6))
                shell.addCurve(to: CGPoint(x: -6.6, y: -6.2), control1: CGPoint(x: -6.2, y: 3.8), control2: CGPoint(x: -8.8, y: -2.6))
                shell.addCurve(to: CGPoint(x: 0, y: -8.4), control1: CGPoint(x: -4.4, y: -8.4), control2: CGPoint(x: -2.2, y: -7.0))
                shell.addCurve(to: CGPoint(x: 6.6, y: -6.2), control1: CGPoint(x: 2.2, y: -7.0), control2: CGPoint(x: 4.4, y: -8.4))
                shell.addCurve(to: CGPoint(x: 0, y: 4.6), control1: CGPoint(x: 8.8, y: -2.6), control2: CGPoint(x: 6.2, y: 3.8))
                shell.closeSubpath()
                layer.fill(shell, with: .color(Color(hex: 0xF5A48C)))
                var lines = Path()
                lines.move(to: CGPoint(x: 0, y: 3.6)); lines.addLine(to: CGPoint(x: -3.5, y: -5.2))
                lines.move(to: CGPoint(x: 0, y: 3.6)); lines.addLine(to: CGPoint(x: 0, y: -6.6))
                lines.move(to: CGPoint(x: 0, y: 3.6)); lines.addLine(to: CGPoint(x: 3.5, y: -5.2))
                layer.stroke(lines, with: .color(Color(hex: 0xDF8368)), style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
                layer.fill(ellipse(0, 4.4, 2.3, 2.3), with: .color(Color(hex: 0xFFFDF8)))
            }

        case "bandana":
            ctx.fill(ellipse(27.2, 52.6, 3.4, 3.4), with: .color(Color(hex: 0xD14937)))
            var t1 = Path()
            t1.move(to: CGPoint(x: 25.8, y: 53.6)); t1.addLine(to: CGPoint(x: 19.2, y: 58.8))
            t1.addLine(to: CGPoint(x: 22.4, y: 61.4)); t1.addLine(to: CGPoint(x: 27.6, y: 55.2)); t1.closeSubpath()
            ctx.fill(t1, with: .color(Color(hex: 0xE85D4A)))
            var t2 = Path()
            t2.move(to: CGPoint(x: 25.2, y: 51.5)); t2.addLine(to: CGPoint(x: 18.4, y: 50.6))
            t2.addLine(to: CGPoint(x: 19.5, y: 54.2)); t2.addLine(to: CGPoint(x: 26.2, y: 53.6)); t2.closeSubpath()
            ctx.fill(t2, with: .color(Color(hex: 0xD14937)))

        case "sailor-cap":
            ctx.drawLayer { layer in
                layer.translateBy(x: 60, y: 37); layer.rotate(by: .degrees(-5)); layer.translateBy(x: -60, y: -37)
                var crown = Path()
                crown.move(to: CGPoint(x: 43.0, y: 37.5))
                crown.addCurve(to: CGPoint(x: 61.8, y: 23.6), control1: CGPoint(x: 44.0, y: 26.2), control2: CGPoint(x: 53.0, y: 23.2))
                crown.addCurve(to: CGPoint(x: 77.0, y: 37.5), control1: CGPoint(x: 70.6, y: 24.0), control2: CGPoint(x: 76.2, y: 28.2))
                crown.closeSubpath()
                layer.fill(crown, with: .color(Color(hex: 0xFFFDF7)))
                var band = Path()
                band.move(to: CGPoint(x: 43.4, y: 36.8))
                band.addQuadCurve(to: CGPoint(x: 77.0, y: 37.0), control: CGPoint(x: 60.0, y: 34.0))
                band.addLine(to: CGPoint(x: 77.0, y: 41.2))
                band.addQuadCurve(to: CGPoint(x: 43.4, y: 41.2), control: CGPoint(x: 60.0, y: 38.2))
                band.closeSubpath()
                layer.fill(band, with: .color(Color(hex: 0x284263)))
                var brim = Path()
                brim.move(to: CGPoint(x: 57.0, y: 39.4))
                brim.addCurve(to: CGPoint(x: 83.8, y: 42.4), control1: CGPoint(x: 66.5, y: 38.4), control2: CGPoint(x: 77.8, y: 39.4))
                brim.addCurve(to: CGPoint(x: 71.5, y: 44.2), control1: CGPoint(x: 83.8, y: 44.4), control2: CGPoint(x: 79.0, y: 45.2))
                brim.addCurve(to: CGPoint(x: 57.0, y: 39.4), control1: CGPoint(x: 65.2, y: 43.2), control2: CGPoint(x: 59.2, y: 41.8))
                brim.closeSubpath()
                layer.fill(brim, with: .color(Color(hex: 0x1D314B)))
                layer.fill(ellipse(61.5, 30.6, 2.4, 2.4), with: .color(Color(hex: 0xF2C14E)))
            }

        case "lei":
            var l1 = Path()
            l1.move(to: CGPoint(x: 34.5, y: 90.0))
            l1.addCurve(to: CGPoint(x: 38.2, y: 95.2), control1: CGPoint(x: 31.5, y: 93.2), control2: CGPoint(x: 34.0, y: 96.8))
            l1.closeSubpath()
            ctx.fill(l1, with: .color(Color(hex: 0x52A36E)))
            var l2 = Path()
            l2.move(to: CGPoint(x: 85.5, y: 90.0))
            l2.addCurve(to: CGPoint(x: 81.8, y: 95.2), control1: CGPoint(x: 88.5, y: 93.2), control2: CGPoint(x: 86.0, y: 96.8))
            l2.closeSubpath()
            ctx.fill(l2, with: .color(Color(hex: 0x52A36E)))
            let blossoms: [(CGFloat, CGFloat, CGFloat, UInt32, UInt32)] = [
                (40.5, 92.2, 4.5, 0xF47B6A, 0xFFE699),
                (50.0, 95.4, 4.7, 0xFBD266, 0xFFFFFF),
                (60.0, 96.5, 4.8, 0x65C2AF, 0xFFF8DC),
                (70.0, 95.4, 4.7, 0xF6A4B8, 0xFFE699),
                (79.5, 92.2, 4.5, 0xF47B6A, 0xFFE699),
            ]
            for (x, y, r, outerHex, innerHex) in blossoms {
                ctx.fill(ellipse(x, y, r, r), with: .color(Color(hex: outerHex)))
                ctx.fill(ellipse(x, y, r * 0.36, r * 0.36), with: .color(Color(hex: innerHex)))
            }

        default:
            break
        }
    }
}
