import SwiftUI
import XCTest
@testable import Surfers

/// Every icon on the phone sits exactly in the middle of its button or box, measured from pixels at 3x.
///
/// - Every `CentredSymbol("name", size: n, weight: .w)` in Sources (found by reading the source, so a new icon button
///   is checked without adding it here) is drawn in a frame, and its ink's middle must be the frame's middle.
/// - The real components: the message box's round buttons, a bar circle, the jump-to-latest arrow, the status icons
///   and the filled Resolved chip, the unread badge and every cat face.
///
/// "Centred" means within half a 3x pixel both ways, the same as RoundIconCentreTests and FileRowCentreTests.
/// TEST_RUNNER_SURFERS_SHOTS=<dir> also saves each render (icon-<name>.png) for a look.
@MainActor
final class IconCentreTests: XCTestCase {
    private let scale: CGFloat = 3
    private let tolerance = 0.5 // 3x pixels

    /// Renders a view at 3x over `ground` and returns its ink box (pixels whose colour is far from `ground`) and the
    /// image size. With a ground, faint pixels (under a third of the strongest) are dropped: they are a shape's
    /// antialiased edge against the ground, not the icon.
    private func ink<V: View>(_ view: V, name: String, ground: UIColor = .clear) throws -> (box: CGRect, size: CGSize) {
        let renderer = ImageRenderer(content: view.background(Color(uiColor: ground)).environment(\.colorScheme, .light).environment(\.displayScale, scale))
        renderer.scale = scale
        let image = try XCTUnwrap(renderer.uiImage, "\(name) didn't render")
        if let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty, let png = image.pngData() {
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("icon-\(name).png"))
        }
        let cg = try XCTUnwrap(image.cgImage)
        let w = cg.width, h = cg.height
        var rgba = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &rgba, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        var g: (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        ground.getRed(&g.0, green: &g.1, blue: &g.2, alpha: &g.3)
        // How far each pixel is from the ground, 0–255 (premultiplied, so a clear ground is all zeros).
        let a = Double(g.3)
        let want: [Double] = [Double(g.0) * a * 255, Double(g.1) * a * 255, Double(g.2) * a * 255, a * 255]
        var cover = [UInt8](repeating: 0, count: w * h)
        for i in 0..<(w * h) {
            var d = 0.0
            for c in 0..<4 {
                let v: Double = Double(rgba[i * 4 + c])
                d = max(d, abs(v - want[c]))
            }
            cover[i] = UInt8(min(255.0, d))
        }
        if g.3 > 0, let top = cover.max() {
            let floor = UInt8(Double(top) / 3)
            for i in 0..<cover.count where cover[i] < floor { cover[i] = 0 }
        }
        let box = try XCTUnwrap(Ink.box(alpha: cover, width: w, height: h), "\(name): no ink found")
        return (box, CGSize(width: w, height: h))
    }

    /// The ink's middle minus the image's middle, in 3x pixels.
    private func offset<V: View>(_ view: V, name: String, ground: UIColor = .clear) throws -> (dx: Double, dy: Double) {
        let r = try ink(view, name: name, ground: ground)
        return (Double(r.box.midX - r.size.width / 2).rounded(toPlaces: 2), Double(r.box.midY - r.size.height / 2).rounded(toPlaces: 2))
    }

    private func check(_ results: [(String, Double, Double)], label: String) {
        print(label + " " + results.map { "\($0.0): dx \($0.1) dy \($0.2)" }.joined(separator: " | "))
        for (name, dx, dy) in results {
            XCTAssertLessThanOrEqual(abs(dx), tolerance, "\(name) is \(dx) px (3x) off centre across")
            XCTAssertLessThanOrEqual(abs(dy), tolerance, "\(name) is \(dy) px (3x) off centre down")
        }
    }

    // MARK: Every CentredSymbol in the app

    struct Use: Hashable { let name: String; let size: CGFloat; let weight: Font.Weight; let source: String }

    /// Every literal `CentredSymbol("…", size: …, weight: …)` in Sources/.
    static func uses() throws -> [Use] {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Sources")
        let files = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)!.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        let pattern = try NSRegularExpression(pattern: #"CentredSymbol\(\s*"([^"]+)"\s*,\s*size:\s*([0-9.]+)(?:\s*,\s*weight:\s*\.(\w+))?"#)
        // A name chosen at run time: list each name it can be in a comment on the same line, `// symbols: a, b`.
        let dynamic = try NSRegularExpression(pattern: #"CentredSymbol\(\s*[^"\s][^,]*,\s*size:\s*([0-9.]+)(?:\s*,\s*weight:\s*\.(\w+))?.*//\s*symbols:\s*([\w., ]+)"#)
        var out: [Use] = []
        let weights: [String: Font.Weight] = ["regular": .regular, "medium": .medium, "semibold": .semibold, "bold": .bold, "light": .light, "heavy": .heavy]
        for f in files where f.lastPathComponent != "CentredSymbol.swift" {
            let text = try String(contentsOf: f, encoding: .utf8)
            let ns = text as NSString
            for m in pattern.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                let w = m.range(at: 3).location == NSNotFound ? "regular" : ns.substring(with: m.range(at: 3))
                out.append(Use(name: ns.substring(with: m.range(at: 1)), size: CGFloat(Double(ns.substring(with: m.range(at: 2)))!),
                               weight: weights[w] ?? .regular, source: f.lastPathComponent))
            }
            for m in dynamic.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                let w = m.range(at: 2).location == NSNotFound ? "regular" : ns.substring(with: m.range(at: 2))
                for n in ns.substring(with: m.range(at: 3)).split(separator: ",").map({ $0.trimmingCharacters(in: .whitespaces) }) where !n.isEmpty {
                    out.append(Use(name: n, size: CGFloat(Double(ns.substring(with: m.range(at: 1)))!), weight: weights[w] ?? .regular, source: f.lastPathComponent))
                }
            }
        }
        return Array(Set(out)).sorted { ($0.name, $0.size) < ($1.name, $1.size) }
    }

    func testEveryCentredSymbolInTheAppIsCentred() throws {
        let uses = try Self.uses()
        XCTAssertGreaterThan(uses.count, 10, "found the app's CentredSymbol uses")
        var results: [(String, Double, Double)] = []
        var plain: [String] = []
        for u in uses {
            XCTAssertNotNil(UIImage(systemName: u.name), "\(u.name) (\(u.source)) isn't a symbol iOS has")
            // The app's icon frames come in several sizes, and a symbol can round onto different pixels in each.
            var o = (dx: 0.0, dy: 0.0)
            for side in [44.0, 38, 30] where side >= u.size + 4 {
                let m = try offset(CentredSymbol(u.name, size: u.size, weight: u.weight).foregroundStyle(.black).frame(width: side, height: side),
                                   name: "\(u.name)-\(Int(u.size))-in-\(Int(side))")
                results.append(("\(u.name) \(u.size)pt in \(Int(side))pt (\(u.source))", m.dx, m.dy))
                if side == 44 { o = m }
                // The same where the symbol scale is the large one, as in a toolbar.
                let big = try offset(CentredSymbol(u.name, size: u.size, weight: u.weight).foregroundStyle(.black).frame(width: side, height: side).imageScale(.large),
                                     name: "\(u.name)-\(Int(u.size))-in-\(Int(side))-large")
                results.append(("\(u.name) \(u.size)pt in \(Int(side))pt at the large scale (\(u.source))", big.dx, big.dy))
            }
            // The same symbol as a plain Image, for the before/after numbers in the log (not checked).
            let p = try offset(Image(systemName: u.name).font(.system(size: u.size, weight: u.weight)).foregroundStyle(.black).frame(width: 44, height: 44),
                               name: "plain-\(u.name)-\(Int(u.size))")
            plain.append("\(u.name)|\(u.size)|\(p.dx)|\(p.dy)|\(o.dx)|\(o.dy)")
        }
        print("PLAIN " + plain.joined(separator: " ; "))
        check(results, label: "SYMBOLS")
    }

    /// The reason for CentredSymbol: plain Image(systemName:) leaves these off centre, so the measuring is real.
    func testPlainSymbolsAreOffWhichIsWhyCentredSymbolExists() throws {
        var worst = 0.0
        for name in ["arrow.down", "mappin", "play.fill", "ellipsis.circle", "chevron.left", "pip.enter"] {
            let o = try offset(Image(systemName: name).font(.system(size: 17, weight: .semibold)).foregroundStyle(.black).frame(width: 44, height: 44), name: "plain-\(name)")
            worst = max(worst, abs(o.dx), abs(o.dy))
        }
        XCTAssertGreaterThan(worst, tolerance, "at least one plain symbol is measurably off centre")
    }

    // MARK: Components

    func testRoundButtonsBarCirclesAndJumpArrowAreCentred() throws {
        var results: [(String, Double, Double)] = []
        // Ink only (the face's fill is the ground): icon in white on black.
        for name in ["stop.fill", "arrow.up", "plus", "xmark", "mic"] {
            let o = try offset(RoundIcon(systemName: name, fill: .black, tint: .white).frame(width: RoundIcon.face, height: RoundIcon.face).clipped(),
                               name: "round-\(name)", ground: .black)
            results.append(("RoundIcon \(name)", o.dx, o.dy))
        }
        for (name, size, weight) in [("xmark", 17.0, Font.Weight.semibold), ("pip.enter", 17, .semibold), ("ellipsis", 17, .semibold), ("arrow.down", 15, .semibold)] {
            let o = try offset(CentredSymbol(name, size: size, weight: weight).foregroundStyle(.white).frame(width: 38, height: 38).background(.black),
                               name: "bar-\(name)", ground: .black)
            results.append(("bar \(name)", o.dx, o.dy))
        }
        check(results, label: "BUTTONS")
    }

    func testStatusIconsChipsAndBadgesAreCentred() throws {
        var results: [(String, Double, Double)] = []
        // Working turns, so only its full ring is there to measure; every other mark is drawn about its middle.
        for mark in TaskMark.allCases where mark != .working {
            let o = try offset(StatusIcon(mark: mark), name: "status-\(mark.rawValue)")
            results.append(("StatusIcon \(mark.rawValue)", o.dx, o.dy))
        }
        // The filled Resolved chip: the check on its pale green capsule, drawn over the colour that capsule makes on white.
        var c: (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        UIColor(Theme.add).resolvedColor(with: UITraitCollection(userInterfaceStyle: .light)).getRed(&c.0, green: &c.1, blue: &c.2, alpha: &c.3)
        let pale = UIColor(red: 0.84 + 0.16 * c.0, green: 0.84 + 0.16 * c.1, blue: 0.84 + 0.16 * c.2, alpha: 1)
        let chip = try offset(StatusChip(status: "done", filled: true).background(Color.white), name: "chip-done", ground: pale)
        results.append(("StatusChip done", chip.dx, chip.dy))
        // A count on its soft circle, over the colour that circle makes on white.
        var i: (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        UIColor(Theme.ink).resolvedColor(with: UITraitCollection(userInterfaceStyle: .light)).getRed(&i.0, green: &i.1, blue: &i.2, alpha: &i.3)
        let soft = UIColor(red: 0.89 + 0.11 * i.0, green: 0.89 + 0.11 * i.1, blue: 0.89 + 0.11 * i.2, alpha: 1)
        for n in [1, 7, 12, 120] {
            let o = try offset(UnreadBadge(count: n).background(Color.white), name: "badge-\(n)", ground: soft)
            results.append(("UnreadBadge \(n)", o.dx, o.dy))
        }
        check(results, label: "MARKS")
    }

    func testEveryCatFaceIsCentredInItsCircle() throws {
        var results: [(String, Double, Double)] = []
        for id in Avatars.ids + ["captain"] {
            let o = try offset(CatAvatarView(id: id, size: 44, blink: false), name: "cat-\(id)")
            results.append(("cat \(id)", o.dx, o.dy))
        }
        check(results, label: "CATS")
    }
}

private extension Double {
    func rounded(toPlaces n: Int) -> Double { let p = pow(10, Double(n)); return (self * p).rounded() / p }
}
