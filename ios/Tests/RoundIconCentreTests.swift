import SwiftUI
import XCTest
@testable import Surfers

/// Every icon in the message box's round buttons (+, Send, Stop) sits exactly in the middle of its circle.
/// Renders each button at 3x and finds the icon's own pixels: its bounding box must be centred on the circle
/// exactly, both ways (the old SF Symbol up arrow was half a pixel left). TEST_RUNNER_SURFERS_SHOTS=<dir> also saves the renders for a look.
@MainActor
final class RoundIconCentreTests: XCTestCase {
    private struct Ink { var minX = Int.max, maxX = -1, minY = Int.max, maxY = -1; let w: Int, h: Int }

    private func ink(of systemName: String, name: String) throws -> Ink {
        let renderer = ImageRenderer(content: RoundIcon(systemName: systemName, fill: .black, tint: .white))
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.uiImage?.cgImage, "\(systemName) didn't render")
        if let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], let png = UIImage(cgImage: image).pngData() {
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("roundicon-\(name).png"))
        }
        let w = image.width, h = image.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        var box = Ink(w: w, h: h)
        // The icon is white on a black circle: count pixels at least half way to white, inside the circle.
        let r = RoundIcon.face * 3 / 2 - 3
        for y in 0..<h { for x in 0..<w {
            let dx = Double(x) + 0.5 - Double(w) / 2, dy = Double(y) + 0.5 - Double(h) / 2
            guard dx * dx + dy * dy < r * r else { continue }
            let i = (y * w + x) * 4
            guard px[i] > 128, px[i + 3] > 200 else { continue }
            box.minX = min(box.minX, x); box.maxX = max(box.maxX, x)
            box.minY = min(box.minY, y); box.maxY = max(box.maxY, y)
        }}
        return box
    }

    func testEveryMessageBoxIconIsCentredInItsCircle() throws {
        var report: [String] = []
        for (symbol, name) in [("stop.fill", "stop"), ("arrow.up", "send"), ("plus", "plus")] {
            let b = try ink(of: symbol, name: name)
            XCTAssertGreaterThanOrEqual(b.maxX, 0, "\(name): no icon pixels found")
            // Offsets of the icon's bounding-box centre from the button's centre, in 3x pixels.
            let dx = Double(b.minX + b.maxX + 1) / 2 - Double(b.w) / 2
            let dy = Double(b.minY + b.maxY + 1) / 2 - Double(b.h) / 2
            report.append("\(name): \(b.w)x\(b.h) ink x \(b.minX)–\(b.maxX) y \(b.minY)–\(b.maxY) → dx \(dx) dy \(dy)")
            XCTAssertEqual(dx, 0, "\(name) is \(dx) px off centre across")
            XCTAssertEqual(dy, 0, "\(name) is \(dy) px off centre down")
        }
        print("ROUNDICON " + report.joined(separator: " | "))
    }

    /// The whole message box in a real window, busy (Stop) and with a draft (Send), light and dark, for screenshots.
    func testMessageBoxShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.dark, .light] {
            for busy in [true, false] {
                let store = AppStore()
                store.drafts["shot"] = busy ? nil : "Centre it"
                let w = UIWindow(windowScene: scene)
                w.frame = CGRect(x: 0, y: 0, width: 393, height: 140)
                w.overrideUserInterfaceStyle = style
                let box = Composer(placeholder: "Message Surfers Dev", draftKey: "shot", projectId: "p", busy: busy,
                                   onStop: busy ? { true } : nil, send: { _, _ in true })
                w.rootViewController = UIHostingController(rootView: VStack { Spacer(); box }.screenBackground().environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(1))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                let name = "box-\(style == .dark ? "dark" : "light")-\(busy ? "stop" : "send").png"
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
                w.isHidden = true
                store.drafts["shot"] = nil
            }
        }
    }
}
