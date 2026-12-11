import SwiftUI
import UIKit

/// An SF Symbol whose drawing, not its padded box, sits exactly in the middle of its frame.
///
/// Image(systemName:) centres the symbol's box, and many symbols aren't drawn about the middle of it: arrows,
/// chevrons, the pin, the ellipsis circle and the play triangle all came out up to a point off in their round
/// buttons. CentredSymbol measures what SwiftUI really draws (InkCentre) and moves it by the difference.
/// Tests/IconCentreTests finds every CentredSymbol in Sources and checks its ink is centred at 3x.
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
        InkCentre("symbol|\(name)|\(size)|\(weight)") {
            Image(systemName: name).font(.system(size: size, weight: weight))
        }
    }
}

/// Moves a small glyph (a symbol, or a badge's number) so its drawn pixels sit exactly in the middle of the frame it
/// is placed in. The first time a key shows, the glyph is drawn once off screen at 3x in an even-sized square (the
/// app's icon frames are even too, so pixel rounding lands the same way), its ink box is found, and the offset from
/// the square's middle is kept for every later use. `key` must change whenever the glyph's look does.
struct InkCentre<Glyph: View>: View {
    let key: String
    @ViewBuilder let glyph: () -> Glyph
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.displayScale) private var scale

    init(_ key: String, @ViewBuilder glyph: @escaping () -> Glyph) {
        self.key = key
        self.glyph = glyph
    }

    var body: some View {
        let o = InkOffsets.offset(key: "\(key)|\(type)", scale: scale) { glyph().environment(\.dynamicTypeSize, type) }
        glyph().offset(x: o.width, y: o.height)
    }
}

/// The kept offsets, by key.
@MainActor enum InkOffsets {
    private static var kept: [String: CGSize] = [:]

    static func offset<V: View>(key: String, scale: CGFloat, _ glyph: () -> V) -> CGSize {
        let key = "\(key)|\(scale)"
        if let o = kept[key] { return o }
        let o = measure(glyph(), scale: max(1, scale))
        kept[key] = o
        return o
    }

    /// Draws the glyph in black in the middle of a 64pt square at the screen's scale and returns how far to move it,
    /// in whole screen pixels: SwiftUI puts the glyph on the pixel grid, so a fraction of a pixel would be rounded a
    /// second time and could leave it a pixel off; a whole-pixel move lands exactly, within half a pixel of centre.
    static func measure<V: View>(_ glyph: V, scale: CGFloat) -> CGSize {
        let side: CGFloat = 64
        let renderer = ImageRenderer(content: glyph.foregroundStyle(.black).frame(width: side, height: side).environment(\.displayScale, scale))
        renderer.scale = scale
        guard let cg = renderer.cgImage, let px = Ink.alpha(of: cg),
              let box = Ink.box(alpha: px, width: cg.width, height: cg.height) else { return .zero }
        return CGSize(width: ((CGFloat(cg.width) / 2 - box.midX)).rounded() / scale,
                      height: ((CGFloat(cg.height) / 2 - box.midY)).rounded() / scale)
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
