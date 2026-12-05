import SwiftUI

/// Native vector renderer for the 12 Surfers natural ink & fur cats (plus Captain), matching app/src/ui/cat-svg.tsx
/// in exact geometry: 86x86 tight viewBox (16..102, 17..103), fixed 3/4-right round mochi cat head, crisp blinking
/// vertical pill eyes, calm neutral fur tones, no pink ears, no colored noses, and no accessories.
struct CatAvatarView: View {
    let id: String
    var accessory: String? = nil
    var size: CGFloat = 44
    var blink: Bool = true

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var eyeScaleY: CGFloat = 1

    var body: some View {
        let pal = CoatPalette.forBreed(id)
        let coat = pal.coat(colorScheme)
        let s = size / 86.0

        ZStack {
            Canvas(opaque: false, rendersAsynchronously: false) { ctx, _ in
                ctx.scaleBy(x: s, y: s)
                ctx.translateBy(x: -16, y: -17)

                // Shared gentle -3.2 deg tilt around (60, 66)
                ctx.translateBy(x: 60, y: 66)
                ctx.rotate(by: .degrees(-3.2))
                ctx.translateBy(x: -60, y: -66)

                let head = CatVector.headPath
                ctx.drawLayer { layer in
                    layer.clip(to: head)
                    layer.fill(Path(CGRect(x: 0, y: 0, width: 120, height: 120)), with: .color(coat))
                    CatVector.drawMarkings(id, in: &layer)
                }
            }

            // Animated vertical pill eyes (lightweight layer so blinking never redraws the canvas)
            CatEyesOverlay(eyeColor: pal.eye, scaleY: eyeScaleY, unit: s)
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
            // Left (near) vertical pill eye: x=53.8, y=62.5, w=7.8, h=14.4
            Capsule()
                .fill(eyeColor)
                .frame(width: 7.8 * unit, height: 14.4 * unit)
                .scaleEffect(x: 1, y: scaleY, anchor: UnitPoint(x: 0.5, y: 0.54))
                .offset(x: (53.8 - 16) * unit, y: (62.5 - 17) * unit)

            // Right (far) vertical pill eye: x=75.6, y=62.5, w=7.2, h=14.2
            Capsule()
                .fill(eyeColor)
                .frame(width: 7.2 * unit, height: 14.2 * unit)
                .scaleEffect(x: 1, y: scaleY, anchor: UnitPoint(x: 0.5, y: 0.54))
                .offset(x: (75.6 - 16) * unit, y: (62.5 - 17) * unit)
        }
        .frame(width: 86 * unit, height: 86 * unit)
        .rotationEffect(.degrees(-3.2), anchor: UnitPoint(x: 44.0 / 86.0, y: 49.0 / 86.0))
    }
}

private struct CoatPalette {
    let dark: UInt32
    let light: UInt32
    let eye: Color

    init(_ hex: UInt32, light: UInt32? = nil, eye: UInt32 = 0x141518) {
        self.dark = hex
        self.light = light ?? hex
        self.eye = Color(hex: eye)
    }

    func coat(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? dark : light)
    }

    static func forBreed(_ id: String) -> CoatPalette {
        switch id {
        case "calico":       return CoatPalette(0xEAE4DC)
        case "maine-coon":   return CoatPalette(0x5E534B, eye: 0xF3EFEA)
        case "orange-tabby": return CoatPalette(0xC7AE91)
        case "siamese":      return CoatPalette(0xE6DED2)
        case "tuxedo":       return CoatPalette(0xEAE6DF)
        case "bombay":       return CoatPalette(0x2C2E36, light: 0x22242A, eye: 0xF3F3F5)
        case "ragdoll":      return CoatPalette(0xD5CBBF)
        case "silver-tabby": return CoatPalette(0xC4C8D0)
        case "bengal":       return CoatPalette(0xC2AA8A)
        case "abyssinian":   return CoatPalette(0xA67C65)
        case "snow-white":   return CoatPalette(0xF0EDE7, light: 0xDCD9D2)
        case "captain":      return CoatPalette(0x8E94A0)
        default:             return CoatPalette(0x7E8694)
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

    private static func drawForeheadStripes(in ctx: inout GraphicsContext, color: Color) {
        let bar = Path(roundedRect: CGRect(x: 65.2, y: 41.5, width: 3.8, height: 10.5), cornerRadius: 1.9)
        ctx.fill(bar, with: .color(color))
        var s1 = Path()
        s1.move(to: CGPoint(x: 56.8, y: 44.0))
        s1.addQuadCurve(to: CGPoint(x: 59.6, y: 51.8), control: CGPoint(x: 58.6, y: 48.8))
        ctx.stroke(s1, with: .color(color), style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
        var s2 = Path()
        s2.move(to: CGPoint(x: 77.8, y: 44.0))
        s2.addQuadCurve(to: CGPoint(x: 75.0, y: 51.8), control: CGPoint(x: 76.0, y: 48.8))
        ctx.stroke(s2, with: .color(color), style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
    }

    static func drawMarkings(_ id: String, in ctx: inout GraphicsContext) {
        switch id {
        case "british-shorthair":
            ctx.fill(ellipse(66, 83, 20, 11), with: .color(Color(hex: 0x959DAC).opacity(0.45)))

        case "calico":
            var left = Path()
            left.move(to: CGPoint(x: 16, y: 24)); left.addLine(to: CGPoint(x: 58, y: 24))
            left.addCurve(to: CGPoint(x: 42, y: 56), control1: CGPoint(x: 56, y: 40), control2: CGPoint(x: 51, y: 50))
            left.addCurve(to: CGPoint(x: 16, y: 55), control1: CGPoint(x: 33, y: 61), control2: CGPoint(x: 24, y: 59))
            left.closeSubpath()
            ctx.fill(left, with: .color(Color(hex: 0xC47D59)))

            var right = Path()
            right.move(to: CGPoint(x: 70, y: 24)); right.addLine(to: CGPoint(x: 104, y: 24)); right.addLine(to: CGPoint(x: 104, y: 60))
            right.addCurve(to: CGPoint(x: 85, y: 48), control1: CGPoint(x: 96, y: 58), control2: CGPoint(x: 90, y: 54))
            right.addCurve(to: CGPoint(x: 70, y: 24), control1: CGPoint(x: 79, y: 42), control2: CGPoint(x: 74, y: 35))
            right.closeSubpath()
            ctx.fill(right, with: .color(Color(hex: 0x323338)))

        case "maine-coon":
            ctx.fill(ellipse(68, 84, 19, 11), with: .color(Color(hex: 0x7D7066).opacity(0.48)))

        case "orange-tabby":
            drawForeheadStripes(in: &ctx, color: Color(hex: 0x8C6E4F))

        case "siamese":
            var e1 = Path()
            e1.move(to: CGPoint(x: 18, y: 24)); e1.addLine(to: CGPoint(x: 49, y: 24)); e1.addLine(to: CGPoint(x: 46, y: 46))
            e1.addCurve(to: CGPoint(x: 20, y: 55), control1: CGPoint(x: 37, y: 49), control2: CGPoint(x: 29, y: 52)); e1.closeSubpath()
            ctx.fill(e1, with: .color(Color(hex: 0x4D423B)))
            var e2 = Path()
            e2.move(to: CGPoint(x: 69, y: 24)); e2.addLine(to: CGPoint(x: 100, y: 24)); e2.addLine(to: CGPoint(x: 98, y: 55))
            e2.addCurve(to: CGPoint(x: 72, y: 46), control1: CGPoint(x: 89, y: 52), control2: CGPoint(x: 81, y: 49)); e2.closeSubpath()
            ctx.fill(e2, with: .color(Color(hex: 0x4D423B)))
            ctx.fill(ellipse(69.0, 76.0, 18, 10.5), with: .color(Color(hex: 0x6E5F56).opacity(0.65)))

        case "tuxedo":
            var hood = Path()
            hood.move(to: CGPoint(x: 16, y: 24)); hood.addLine(to: CGPoint(x: 104, y: 24)); hood.addLine(to: CGPoint(x: 104, y: 60))
            hood.addCurve(to: CGPoint(x: 85, y: 51), control1: CGPoint(x: 96, y: 59), control2: CGPoint(x: 90, y: 55))
            hood.addCurve(to: CGPoint(x: 66.5, y: 55.5), control1: CGPoint(x: 78, y: 47), control2: CGPoint(x: 71, y: 50))
            hood.addCurve(to: CGPoint(x: 40, y: 56.5), control1: CGPoint(x: 58.5, y: 49), control2: CGPoint(x: 47.5, y: 49))
            hood.addCurve(to: CGPoint(x: 16, y: 70), control1: CGPoint(x: 33.5, y: 63), control2: CGPoint(x: 27, y: 69))
            hood.closeSubpath()
            ctx.fill(hood, with: .color(Color(hex: 0x2A2C33)))

        case "bombay":
            ctx.fill(ellipse(66, 83, 19, 10), with: .color(Color(hex: 0x3A3D47).opacity(0.5)))

        case "ragdoll":
            let drape = Color(hex: 0x9B8E82).opacity(0.72)
            var l1 = Path()
            l1.move(to: CGPoint(x: 16, y: 24)); l1.addLine(to: CGPoint(x: 54, y: 24))
            l1.addCurve(to: CGPoint(x: 35, y: 56), control1: CGPoint(x: 50, y: 38), control2: CGPoint(x: 44, y: 48))
            l1.addCurve(to: CGPoint(x: 16, y: 66), control1: CGPoint(x: 28, y: 62), control2: CGPoint(x: 22, y: 65)); l1.closeSubpath()
            ctx.fill(l1, with: .color(drape))
            var r1 = Path()
            r1.move(to: CGPoint(x: 72, y: 24)); r1.addLine(to: CGPoint(x: 104, y: 24)); r1.addLine(to: CGPoint(x: 104, y: 58))
            r1.addCurve(to: CGPoint(x: 85, y: 46), control1: CGPoint(x: 96, y: 56), control2: CGPoint(x: 90, y: 52))
            r1.addCurve(to: CGPoint(x: 72, y: 24), control1: CGPoint(x: 78, y: 40), control2: CGPoint(x: 74, y: 34)); r1.closeSubpath()
            ctx.fill(r1, with: .color(drape))

        case "silver-tabby", "captain":
            drawForeheadStripes(in: &ctx, color: Color(hex: 0x5A606B))

        case "bengal":
            let spot = Color(hex: 0x755E44)
            ctx.fill(ellipse(66, 48.5, 4.2, 3.0), with: .color(spot))
            ctx.fill(rotatedEllipse(52.5, 52.0, 3.2, 2.2, deg: -14), with: .color(spot))
            ctx.fill(rotatedEllipse(78.5, 52.0, 3.0, 2.1, deg: 14), with: .color(spot))
            ctx.fill(ellipse(33.0, 65.5, 4.0, 2.8), with: .color(spot))

        case "abyssinian":
            let tip = Color(hex: 0x664838)
            var l = Path()
            l.move(to: CGPoint(x: 20, y: 24)); l.addLine(to: CGPoint(x: 44, y: 24)); l.addLine(to: CGPoint(x: 40, y: 38))
            l.addCurve(to: CGPoint(x: 20, y: 40), control1: CGPoint(x: 34, y: 37), control2: CGPoint(x: 27, y: 38)); l.closeSubpath()
            ctx.fill(l, with: .color(tip))
            var r = Path()
            r.move(to: CGPoint(x: 74, y: 24)); r.addLine(to: CGPoint(x: 98, y: 24)); r.addLine(to: CGPoint(x: 98, y: 40))
            r.addCurve(to: CGPoint(x: 78, y: 38), control1: CGPoint(x: 91, y: 38), control2: CGPoint(x: 84, y: 37)); r.closeSubpath()
            ctx.fill(r, with: .color(tip))

        default:
            break
        }
    }
}
