import SwiftUI
import UIKit

/// An SF Symbol whose drawing, not its padded box, sits exactly in the middle of its frame.
///
/// Image(systemName:) centres the symbol's box, and many symbols aren't drawn about the middle of it: arrows,
/// chevrons, the pin, the ellipsis circle and the play triangle all came out up to a point off in their round
/// buttons. CentredSymbol measures what SwiftUI really draws (InkCentre) and moves it by the difference.
/// Tests/IconCentreTests finds every CentredSymbol in Sources and checks its ink is centred at 3x.
///
/// The symbol scale is pinned: a toolbar hands its items the large one, so the symbol drew bigger than the box it was
/// measured in and spilled out of it, right and down (every ⋯ sat 3pt off in its glass circle). A size here is the size
/// drawn, wherever it is. Tests/ButtonCentreTests measures the icons in a real top bar.
struct CentredSymbol: View {
    let name: String
    var size: CGFloat
    var weight: Font.Weight = .regular

    init(_ name: String, size: CGFloat, weight: Font.Weight = .regular) {
        self.name = name
        self.size = size
        self.weight = weight
    }

    var body: some View {
        InkCentre("symbol|\(name)|\(size)|\(weight)", evenBox: true) {
            Image(systemName: name).font(.system(size: size, weight: weight)).imageScale(.medium)
        }
    }
}

/// The ⋯ of a "More" button, the same on every screen: plain dots, since the button around it is already a circle.
/// Drawn, not the SF Symbol: its dots landed between pixels in a toolbar, almost a pixel low. One Canvas, because iOS 27
/// recolours separate shapes in a toolbar.
struct MoreIcon: View {
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Canvas { ctx, box in
            // Named and typed one by one: as one expression, GitHub's Xcode gave up working out its types.
            let left: CGFloat = box.width / 2 - 2
            let top: CGFloat = box.height / 2 - 2
            let steps: [CGFloat] = [-7, 0, 7]
            for step in steps {
                let dot = CGRect(x: left + step, y: top, width: 4, height: 4)
                ctx.fill(Path(ellipseIn: dot), with: .color(Theme.ink))
            }
        }
        .frame(width: 20, height: 20)
        .opacity(enabled ? 1 : 0.4)
        .accessibilityHidden(true)
    }
}

/// Moves a small glyph (a symbol, or a badge's number) so its drawn pixels sit exactly in the middle of the frame it
/// is placed in. The first time a key shows, the glyph is drawn once off screen at the screen's scale, its ink box is
/// found, and the move to the middle is kept for every later use. `key` must change whenever the glyph's look does.
///
/// evenBox pins the glyph to the top left of its own box, rounded up to an even number of points. Centring a symbol
/// an odd number of pixels wide (the eye is 79 at 3x) leaves it on a half pixel, and SwiftUI breaks that tie by where
/// the frame sits on screen, so the same symbol landed a pixel apart in a 38pt and a 44pt frame. Pinned to the top left
/// of an even box, inside the app's even icon frames (44, 38, 36, 30, 28, 24, 20), it always starts on a whole pixel
/// and the measured move does the centring.
struct InkCentre<Glyph: View>: View {
    let key: String
    var evenBox = false
    @ViewBuilder let glyph: () -> Glyph
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.displayScale) private var scale

    init(_ key: String, evenBox: Bool = false, @ViewBuilder glyph: @escaping () -> Glyph) {
        self.key = key
        self.evenBox = evenBox
        self.glyph = glyph
    }

    var body: some View {
        let fit = InkOffsets.fit(key: "\(key)|\(type)", scale: scale, evenBox: evenBox) { glyph().environment(\.dynamicTypeSize, type) }
        if let box = fit.box {
            glyph().frame(width: box.width, height: box.height, alignment: .topLeading).offset(x: fit.move.width, y: fit.move.height)
        } else {
            glyph().offset(x: fit.move.width, y: fit.move.height)
        }
    }
}

/// The kept offsets, by key.
@MainActor enum InkOffsets {
    struct Fit { var move: CGSize; var box: CGSize? }
    private static var kept: [String: Fit] = [:]

    static func fit<V: View>(key: String, scale: CGFloat, evenBox: Bool, _ glyph: () -> V) -> Fit {
        let key = "\(key)|\(scale)|\(evenBox)"
        if let f = kept[key] { return f }
        let scale = max(1, scale)
        var f = Fit(move: .zero, box: nil)
        if evenBox {
            let r = ImageRenderer(content: glyph().environment(\.displayScale, scale))
            r.scale = scale
            if let cg = r.cgImage {
                let even = { (v: CGFloat) in (v / 2).rounded(.up) * 2 }
                let box = CGSize(width: even(CGFloat(cg.width) / scale), height: even(CGFloat(cg.height) / scale))
                f.box = box
                f.move = measure(glyph().frame(width: box.width, height: box.height, alignment: .topLeading), scale: scale)
            }
        } else {
            f.move = measure(glyph(), scale: scale)
        }
        kept[key] = f
        return f
    }

    /// Draws the glyph in black in the middle of a 64pt square at the screen's scale and returns how far to move it,
    /// in whole screen pixels: SwiftUI puts the glyph on the pixel grid, so a fraction of a pixel would be rounded a
    /// second time. The glyph is drawn again with the move applied and corrected until it lands within half a pixel
    /// (wide symbols like the trackpad hand snap unevenly, so one measurement isn't always enough).
    static func measure<V: View>(_ glyph: V, scale: CGFloat) -> CGSize {
        var move = CGSize.zero
        for _ in 0..<4 {
            guard let miss = miss(glyph.offset(x: move.width, y: move.height), scale: scale) else { return move }
            if abs(miss.width) <= 0.5, abs(miss.height) <= 0.5 { break }
            move.width -= miss.width.rounded() / scale
            move.height -= miss.height.rounded() / scale
        }
        return move
    }

    /// How far the glyph's ink sits from the middle of a 64pt square, in screen pixels.
    private static func miss<V: View>(_ glyph: V, scale: CGFloat) -> CGSize? {
        let side: CGFloat = 64
        let renderer = ImageRenderer(content: glyph.foregroundStyle(.black).frame(width: side, height: side).environment(\.displayScale, scale))
        renderer.scale = scale
        guard let cg = renderer.cgImage, let px = Ink.alpha(of: cg),
              let box = Ink.box(alpha: px, width: cg.width, height: cg.height) else { return nil }
        return CGSize(width: box.midX - CGFloat(cg.width) / 2, height: box.midY - CGFloat(cg.height) / 2)
    }
}

/// Finding drawn pixels to a fraction of a pixel: an edge column (or row) counts only as far as its ink covers it, so
/// antialiasing doesn't move the box a whole pixel. Shared with Tests/IconCentreTests.
enum Ink {
    /// Each pixel's coverage, 0–255.
    static func alpha(of cg: CGImage) -> [UInt8]? {
        let w = cg.width, h = cg.height
        var px = [UInt8](repeating: 0, count: w * h)
        guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue) else { return nil }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        return px
    }

    /// The fractional ink box of a coverage map, in its pixels (top-left origin).
    static func box(alpha px: [UInt8], width w: Int, height h: Int) -> CGRect? {
        var cols = [Double](repeating: 0, count: w), rows = [Double](repeating: 0, count: h)
        for y in 0..<h { for x in 0..<w {
            let v = Double(px[y * w + x]) / 255
            if v > cols[x] { cols[x] = v }
            if v > rows[y] { rows[y] = v }
        }}
        guard let (l, r) = span(cols), let (t, b) = span(rows) else { return nil }
        return CGRect(x: l, y: t, width: r - l, height: b - t)
    }

    static func span(_ v: [Double]) -> (Double, Double)? {
        let solid = v.max() ?? 0
        guard solid > 0.1 else { return nil }
        let n = v.map { min(1, $0 / solid) }
        guard let a = n.firstIndex(where: { $0 > 0.06 }), let z = n.lastIndex(where: { $0 > 0.06 }) else { return nil }
        return (Double(a) + 1 - n[a], Double(z) + n[z])
    }
}
