import SwiftUI
import XCTest
@testable import Surfers

/// Your face at the top left of Home sits exactly in the middle of its glass circle. Renders the cat alone (no dot)
/// at 3x and finds its own pixels: their bounding box must be centred on the face's box both ways, within half a pixel.
@MainActor
final class YouFaceTests: XCTestCase {
    func testFaceIsCentredInItsCircle() throws {
        let renderer = ImageRenderer(content: YouFace.Drawing(reach: .live, dot: false))
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.uiImage?.cgImage, "the face didn't render")
        let w = image.width, h = image.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        var minX = Int.max, maxX = -1, minY = Int.max, maxY = -1
        for y in 0..<h { for x in 0..<w where px[(y * w + x) * 4 + 3] > 128 {
            minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
        }}
        XCTAssertGreaterThanOrEqual(maxX, 0, "no face pixels")
        let dx = Double(minX + maxX + 1) / 2 - Double(w) / 2
        let dy = Double(minY + maxY + 1) / 2 - Double(h) / 2
        print("YOUFACE \(w)x\(h) ink x \(minX)–\(maxX) y \(minY)–\(maxY) → dx \(dx) dy \(dy)")
        XCTAssertLessThanOrEqual(abs(dx), 0.5, "the face is \(dx) px off centre across")
        XCTAssertLessThanOrEqual(abs(dy), 0.5, "the face is \(dy) px off centre down")
    }

    /// The avatar menu's pick holds while that computer is on the account; otherwise a connected one, else the one seen last.
    func testPickedComputerWinsWhileItIsThere() {
        func mac(_ id: String, seen: Double) -> RelayDevice {
            RelayDevice(id: id, name: id, kind: "mac", publicKey: "", createdAt: 0, lastSeenAt: seen, push: nil)
        }
        let macs = [mac("a", seen: 10), mac("b", seen: 30), mac("c", seen: 20)]
        XCTAssertEqual(RelayLink.choose(macs, picked: nil, online: []).map(\.id), "b", "seen last")
        XCTAssertEqual(RelayLink.choose(macs, picked: nil, online: ["c"]).map(\.id), "c", "connected first")
        XCTAssertEqual(RelayLink.choose(macs, picked: "a", online: ["c"]).map(\.id), "a", "the pick, even asleep")
        XCTAssertEqual(RelayLink.choose(macs, picked: "gone", online: ["c"]).map(\.id), "c", "a removed pick falls back")
        XCTAssertNil(RelayLink.choose([], picked: "a", online: []))
    }
}
