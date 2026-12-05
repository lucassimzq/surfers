import SwiftUI

/// Native vector renderer for the 12 Surfers single-color brilliant cats (plus Captain), matching app/src/ui/cat-svg.tsx
/// in exact geometry: 86x86 tight viewBox (16..102, 17..103), fixed 3/4-right round mochi cat head, crisp blinking
/// vertical pill eyes, clean floating flat look (no background or border), and optional single-tone surfer accessories.
struct CatAvatarView: View {
    let id: String
    var accessory: String? = nil
    var size: CGFloat = 44
    var blink: Bool = true

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var eyeScaleY: CGFloat = 1

    private var resolvedAccessory: String {
        if let accessory, Avatars.isAccessory(accessory) { return accessory }
        return Avatars.defaultAccessory(for: id)
    }

    var body: some View {
        let acc = resolvedAccessory
        let tone = Avatars.tone(for: id)
        let fill = tone.fill(colorScheme)
        let shade = tone.shade(colorScheme)
        let eye = tone.eye(colorScheme)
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
                    CatVector.drawSurfboard(&ctx, shade: shade)
                }

                // Clipped single-color head + clipped accessory straps
                let head = CatVector.headPath
                ctx.drawLayer { layer in
                    layer.clip(to: head)
                    layer.fill(Path(CGRect(x: 0, y: 0, width: 120, height: 120)), with: .color(fill))
                    CatVector.drawClippedAccessory(acc, shade: shade, in: &layer)
                }
            }

            // Animated vertical pill eyes (lightweight layer so blinking never redraws the canvas)
            CatEyesOverlay(eyeColor: eye, scaleY: eyeScaleY, unit: s)

            // Front accessories (+ ear pop-through for bucket hat) rendered above the eyes
            if acc != "none" && acc != "surfboard" {
                Canvas(opaque: false, rendersAsynchronously: false) { ctx, _ in
                    ctx.scaleBy(x: s, y: s)
                    ctx.translateBy(x: -16, y: -17)
                    ctx.translateBy(x: 60, y: 66)
                    ctx.rotate(by: .degrees(-3.2))
                    ctx.translateBy(x: -60, y: -66)

                    CatVector.drawFrontAccessory(acc, shade: shade, in: &ctx)
                    if acc == "bucket-hat" {
                        ctx.fill(CatVector.earNearOuter, with: .color(fill))
                        ctx.fill(CatVector.earFarOuter, with: .color(fill))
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
            // Left (near) vertical pill eye: x=53.4, y=62.0, w=8.4, h=15.2 (in 16..102, 17..103 space)
            Capsule()
                .fill(eyeColor)
                .frame(width: 8.4 * unit, height: 15.2 * unit)
                .scaleEffect(x: 1, y: scaleY, anchor: UnitPoint(x: 0.5, y: 0.54))
                .offset(x: (53.4 - 16) * unit, y: (62.0 - 17) * unit)

            // Right (far) vertical pill eye: x=75.2, y=62.0, w=7.8, h=15.0
            Capsule()
                .fill(eyeColor)
                .frame(width: 7.8 * unit, height: 15.0 * unit)
                .scaleEffect(x: 1, y: scaleY, anchor: UnitPoint(x: 0.5, y: 0.54))
                .offset(x: (75.2 - 16) * unit, y: (62.0 - 17) * unit)
        }
        .frame(width: 86 * unit, height: 86 * unit)
        // Match the head group's -3.2 deg tilt around (60, 66) -> normalized anchor ((60-16)/86, (66-17)/86)
        .rotationEffect(.degrees(-3.2), anchor: UnitPoint(x: 44.0 / 86.0, y: 49.0 / 86.0))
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

    static func drawSurfboard(_ ctx: inout GraphicsContext, shade: Color) {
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
            layer.fill(board, with: .color(shade))
        }
    }

    static func drawClippedAccessory(_ id: String, shade: Color, in ctx: inout GraphicsContext) {
        switch id {
        case "sunglasses":
            var a1 = Path(); a1.move(to: CGPoint(x: 46, y: 49)); a1.addLine(to: CGPoint(x: 26, y: 53))
            var a2 = Path(); a2.move(to: CGPoint(x: 81, y: 49)); a2.addLine(to: CGPoint(x: 94, y: 51.5))
            ctx.stroke(a1, with: .color(shade), style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
            ctx.stroke(a2, with: .color(shade), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))

        case "goggles":
            var s1 = Path(); s1.move(to: CGPoint(x: 22, y: 55.5)); s1.addQuadCurve(to: CGPoint(x: 44, y: 49), control: CGPoint(x: 32, y: 50.5))
            var s2 = Path(); s2.move(to: CGPoint(x: 81, y: 49)); s2.addQuadCurve(to: CGPoint(x: 96, y: 54), control: CGPoint(x: 89, y: 50.5))
            ctx.stroke(s1, with: .color(shade), style: StrokeStyle(lineWidth: 3.6, lineCap: .round))
            ctx.stroke(s2, with: .color(shade), style: StrokeStyle(lineWidth: 3.6, lineCap: .round))

        case "bandana":
            var band = Path()
            band.move(to: CGPoint(x: 22, y: 55.0))
            band.addCurve(to: CGPoint(x: 96, y: 54.0), control1: CGPoint(x: 40, y: 46.8), control2: CGPoint(x: 76, y: 46.8))
            band.addLine(to: CGPoint(x: 96, y: 47.5))
            band.addCurve(to: CGPoint(x: 22, y: 48.8), control1: CGPoint(x: 76, y: 40.5), control2: CGPoint(x: 40, y: 40.5))
            band.closeSubpath()
            ctx.fill(band, with: .color(shade))

        default:
            break
        }
    }

    static func drawFrontAccessory(_ id: String, shade: Color, in ctx: inout GraphicsContext) {
        switch id {
        case "backwards-cap":
            var brim = Path()
            brim.move(to: CGPoint(x: 44, y: 40.5))
            brim.addCurve(to: CGPoint(x: 26.8, y: 44.6), control1: CGPoint(x: 36, y: 40.2), control2: CGPoint(x: 29, y: 41.8))
            brim.addCurve(to: CGPoint(x: 36.8, y: 46.2), control1: CGPoint(x: 26.4, y: 46.2), control2: CGPoint(x: 30, y: 47.4))
            brim.addCurve(to: CGPoint(x: 47.5, y: 42.2), control1: CGPoint(x: 41, y: 45.4), control2: CGPoint(x: 44.5, y: 43.8))
            brim.closeSubpath()
            ctx.fill(brim, with: .color(shade))

            var dome = Path()
            dome.move(to: CGPoint(x: 43, y: 41.2))
            dome.addCurve(to: CGPoint(x: 63.5, y: 23.8), control1: CGPoint(x: 44.2, y: 28.0), control2: CGPoint(x: 53.5, y: 23.4))
            dome.addCurve(to: CGPoint(x: 78.8, y: 40.6), control1: CGPoint(x: 72.5, y: 24.2), control2: CGPoint(x: 77.8, y: 30.6))
            dome.addCurve(to: CGPoint(x: 43, y: 41.2), control1: CGPoint(x: 68.2, y: 37.8), control2: CGPoint(x: 52.8, y: 38.0))
            dome.closeSubpath()
            ctx.fill(dome, with: .color(shade))
            ctx.fill(ellipse(61.5, 23.2, 2.6, 2.6), with: .color(shade))

        case "hibiscus":
            let petals: [(CGFloat, CGFloat, CGFloat)] = [
                (0, -5.2, 0),
                (5.0, -1.6, 72),
                (3.1, 4.2, 144),
                (-3.1, 4.2, 216),
                (-5.0, -1.6, 288),
            ]
            ctx.drawLayer { layer in
                layer.translateBy(x: 32.5, y: 44.5)
                for (px, py, deg) in petals {
                    layer.fill(rotatedEllipse(px, py, 4.0, 5.2, deg: deg), with: .color(shade))
                }
            }

        case "beanie":
            ctx.fill(ellipse(60.0, 21.5, 3.8, 3.8), with: .color(shade))
            var dome = Path()
            dome.move(to: CGPoint(x: 44.0, y: 40.2))
            dome.addCurve(to: CGPoint(x: 60.5, y: 23.0), control1: CGPoint(x: 45.0, y: 28.0), control2: CGPoint(x: 52.2, y: 22.8))
            dome.addCurve(to: CGPoint(x: 76.0, y: 40.2), control1: CGPoint(x: 69.2, y: 23.3), control2: CGPoint(x: 75.0, y: 29.0))
            dome.closeSubpath()
            ctx.fill(dome, with: .color(shade))

            var cuff = Path()
            cuff.move(to: CGPoint(x: 41.8, y: 40.2))
            cuff.addCurve(to: CGPoint(x: 78.2, y: 40.5), control1: CGPoint(x: 50.5, y: 36.2), control2: CGPoint(x: 69.0, y: 36.2))
            cuff.addCurve(to: CGPoint(x: 75.0, y: 45.2), control1: CGPoint(x: 79.4, y: 42.8), control2: CGPoint(x: 77.8, y: 45.4))
            cuff.addCurve(to: CGPoint(x: 44.2, y: 45.0), control1: CGPoint(x: 66.5, y: 42.2), control2: CGPoint(x: 51.8, y: 42.2))
            cuff.addCurve(to: CGPoint(x: 41.8, y: 40.2), control1: CGPoint(x: 41.4, y: 45.2), control2: CGPoint(x: 40.5, y: 42.6))
            cuff.closeSubpath()
            ctx.fill(cuff, with: .color(shade))

        case "sunglasses":
            var bridge = Path()
            bridge.move(to: CGPoint(x: 61.2, y: 48.6))
            bridge.addQuadCurve(to: CGPoint(x: 66.2, y: 48.6), control: CGPoint(x: 63.6, y: 46.6))
            ctx.stroke(bridge, with: .color(shade), style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
            ctx.fill(ellipse(53.4, 49.0, 7.4, 7.4), with: .color(shade))
            ctx.fill(ellipse(73.6, 49.0, 6.8, 7.2), with: .color(shade))

        case "straw-hat":
            ctx.drawLayer { layer in
                layer.translateBy(x: 59, y: 39); layer.rotate(by: .degrees(-6)); layer.translateBy(x: -59, y: -39)
                layer.fill(ellipse(59.5, 39.5, 25.0, 6.4), with: .color(shade))
                var crown = Path()
                crown.move(to: CGPoint(x: 45.0, y: 38.6))
                crown.addCurve(to: CGPoint(x: 61.5, y: 23.8), control1: CGPoint(x: 46.2, y: 26.8), control2: CGPoint(x: 53.5, y: 23.4))
                crown.addCurve(to: CGPoint(x: 74.8, y: 38.2), control1: CGPoint(x: 69.2, y: 24.2), control2: CGPoint(x: 74.0, y: 29.4))
                crown.closeSubpath()
                layer.fill(crown, with: .color(shade))
            }

        case "bucket-hat":
            ctx.drawLayer { layer in
                layer.translateBy(x: 59, y: 41); layer.rotate(by: .degrees(-3)); layer.translateBy(x: -59, y: -41)
                var crown = Path()
                crown.move(to: CGPoint(x: 41.5, y: 41.0)); crown.addLine(to: CGPoint(x: 45.2, y: 26.8))
                crown.addCurve(to: CGPoint(x: 73.8, y: 27.0), control1: CGPoint(x: 52.5, y: 24.0), control2: CGPoint(x: 66.5, y: 24.0))
                crown.addLine(to: CGPoint(x: 77.2, y: 41.0)); crown.closeSubpath()
                layer.fill(crown, with: .color(shade))

                var brim = Path()
                brim.move(to: CGPoint(x: 30.5, y: 46.2))
                brim.addCurve(to: CGPoint(x: 87.5, y: 46.4), control1: CGPoint(x: 39.5, y: 38.6), control2: CGPoint(x: 78.5, y: 38.6))
                brim.addCurve(to: CGPoint(x: 80.2, y: 48.2), control1: CGPoint(x: 88.5, y: 48.8), control2: CGPoint(x: 84.5, y: 49.8))
                brim.addCurve(to: CGPoint(x: 38.2, y: 48.2), control1: CGPoint(x: 70.0, y: 44.2), control2: CGPoint(x: 48.5, y: 44.2))
                brim.addCurve(to: CGPoint(x: 30.5, y: 46.2), control1: CGPoint(x: 33.8, y: 49.8), control2: CGPoint(x: 29.5, y: 48.6))
                brim.closeSubpath()
                layer.fill(brim, with: .color(shade))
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
            ctx.fill(outer, with: .color(shade))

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
                layer.fill(shell, with: .color(shade))
            }

        case "bandana":
            ctx.fill(ellipse(27.2, 52.6, 3.2, 3.2), with: .color(shade))
            var t1 = Path()
            t1.move(to: CGPoint(x: 25.8, y: 53.6)); t1.addLine(to: CGPoint(x: 19.6, y: 58.6))
            t1.addLine(to: CGPoint(x: 22.6, y: 61.0)); t1.addLine(to: CGPoint(x: 27.6, y: 55.2)); t1.closeSubpath()
            ctx.fill(t1, with: .color(shade))

        case "sailor-cap":
            ctx.drawLayer { layer in
                layer.translateBy(x: 60, y: 37); layer.rotate(by: .degrees(-5)); layer.translateBy(x: -60, y: -37)
                var crown = Path()
                crown.move(to: CGPoint(x: 43.0, y: 37.5))
                crown.addCurve(to: CGPoint(x: 61.8, y: 23.6), control1: CGPoint(x: 44.0, y: 26.2), control2: CGPoint(x: 53.0, y: 23.2))
                crown.addCurve(to: CGPoint(x: 77.0, y: 37.5), control1: CGPoint(x: 70.6, y: 24.0), control2: CGPoint(x: 76.2, y: 28.2))
                crown.closeSubpath()
                layer.fill(crown, with: .color(shade))
                var brim = Path()
                brim.move(to: CGPoint(x: 57.0, y: 39.4))
                brim.addCurve(to: CGPoint(x: 83.8, y: 42.4), control1: CGPoint(x: 66.5, y: 38.4), control2: CGPoint(x: 77.8, y: 39.4))
                brim.addCurve(to: CGPoint(x: 71.5, y: 44.2), control1: CGPoint(x: 83.8, y: 44.4), control2: CGPoint(x: 79.0, y: 45.2))
                brim.addCurve(to: CGPoint(x: 57.0, y: 39.4), control1: CGPoint(x: 65.2, y: 43.2), control2: CGPoint(x: 59.2, y: 41.8))
                brim.closeSubpath()
                layer.fill(brim, with: .color(shade))
            }

        case "lei":
            let beads: [(CGFloat, CGFloat, CGFloat)] = [
                (42, 92.5, 4.0),
                (51, 95.4, 4.2),
                (60, 96.5, 4.3),
                (69, 95.4, 4.2),
                (78, 92.5, 4.0),
            ]
            for (cx, cy, r) in beads {
                ctx.fill(ellipse(cx, cy, r, r), with: .color(shade))
            }

        default:
            break
        }
    }
}
