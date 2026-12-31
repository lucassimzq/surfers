import SwiftUI
import XCTest
@testable import Surfers

/// The frost something just made comes in behind: once, and never on what was there before.
@MainActor
final class FrostTests: XCTestCase {
    func testOnlyWhatIsNewWaitsAndOnlyOnce() {
        let frost = Frost()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let ms = now.timeIntervalSince1970 * 1000
        XCTAssertTrue(frost.waits("a", at: ms - 2000, now: now))
        // The Mac's clock a little ahead of the phone's.
        XCTAssertTrue(frost.waits("a", at: ms + 3000, now: now))
        XCTAssertFalse(frost.waits("b", at: ms - 60_000, now: now), "made while you were away")
        frost.lifted("a")
        XCTAssertFalse(frost.waits("a", at: ms - 2000, now: now), "scrolled back to")
    }

    /// Drawn for real: a picture made just now starts blurred and ends as sharp as one that was there all along.
    func testItLiftsOffAPicture() async throws {
        let stripes = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 200)).image { c in
            for x in stride(from: 0, to: 400, by: 40) {
                (x % 80 == 0 ? UIColor.black : .white).setFill()
                c.fill(CGRect(x: x, y: 0, width: 40, height: 200))
            }
        }
        let new = try card("frost-new-" + UUID().uuidString, at: Date().timeIntervalSince1970 * 1000, stripes)
        let old = try card("frost-old", at: 1000, stripes)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 360, height: 640)
        window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) { new; old }.environment(AppStore()))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(150))
        let early = contrast(window)
        try await Task.sleep(for: .milliseconds(2500))
        let late = contrast(window)
        XCTAssertGreaterThan(early.old, 0.8, "one from before is sharp at once")
        XCTAssertLessThan(early.new, early.old, "a new one starts behind frost")
        XCTAssertEqual(late.new, late.old, accuracy: 0.05, "and clears")
    }

    private func card(_ id: String, at: Double, _ image: UIImage) throws -> some View {
        let json = #"{"id":"\#(id)","projectId":"p","role":"artifact","text":"Tides","at":\#(at),"attachments":[{"id":"\#(id)-f","name":"tides.png","size":10,"mime":"image/png"}]}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        let file = try XCTUnwrap(m.attachments?.first)
        ThumbCache.shared.put(file.id, .image(image))
        return ArtifactThumb(message: m, file: file, kind: .image).frame(width: 360, height: ArtifactThumb.height)
    }

    /// How far apart the lightest and darkest points are along the middle of each card, 0 to 1.
    private func contrast(_ window: UIWindow) -> (new: Double, old: Double) {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        // Eight bits a colour, which is how it is read below.
        format.preferredRange = .standard
        let shot = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
        guard let cg = shot.cgImage, let data = cg.dataProvider?.data, let p = CFDataGetBytePtr(data) else { return (0, 0) }
        let middle = window.bounds.height / 2
        func row(_ y: CGFloat) -> Double {
            let values: [Double] = (80..<280).map { x in Double(p[Int(y) * cg.bytesPerRow + x * cg.bitsPerPixel / 8 + 1]) / 255 }
            return (values.max() ?? 0) - (values.min() ?? 0)
        }
        return (row(middle - ArtifactThumb.height / 2), row(middle + ArtifactThumb.height / 2))
    }
}
