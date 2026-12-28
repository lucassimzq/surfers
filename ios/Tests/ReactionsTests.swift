import SwiftUI
import XCTest
@testable import Surfers

/// Emoji on messages (Reactions): an agent's sits on your bubble and is a row nowhere; yours sits on its reply.
/// Pictures: TEST_RUNNER_SURFERS_SHOTS=<dir>.
final class ReactionsTests: XCTestCase {
    private func decode(_ raw: [[String: Any]]) throws -> [Message] {
        try JSONDecoder().decode([Message].self, from: JSONSerialization.data(withJSONObject: raw))
    }

    private func said(_ id: String, _ role: String, _ text: String, _ more: [String: Any] = [:]) -> [String: Any] {
        ["id": id, "projectId": "p", "role": role, "text": text, "at": 1000.0].merging(more) { _, x in x }
    }

    func testAnEmojiIsNoRowAndNoReply() throws {
        let msgs = try decode([said("u", "user", "Thanks!"), said("e", "assistant", "👍", ["react": ["to": "u"]])])
        XCTAssertTrue(msgs[1].isProgressNote, "not unread, not a reply, not found")
        let look = ChatLook.make(msgs, busy: false)
        XCTAssertEqual(look.rows.map(\.id), ["u"])
        XCTAssertNil(look.lastReply)
        XCTAssertTrue(look.notes.isEmpty, "nor a note of the turn")
        XCTAssertEqual(look.shows["u"]?.map(\.emoji), ["👍"])
        XCTAssertNil(look.shows["u"]?.first?.line)
    }

    func testAnOddShapeNeverLosesTheMessage() throws {
        let msgs = try decode([said("a", "assistant", "Hi", ["react": "👍", "yours": 3]), said("b", "assistant", "Hey", ["yours": "🎉"])])
        XCTAssertNil(msgs[0].react)
        XCTAssertFalse(msgs[0].isProgressNote)
        XCTAssertEqual(msgs[1].yours, "🎉")
    }

    func testTheLineOfAPromisedReply() throws {
        func line(_ later: [String: Any], then: [[String: Any]] = []) throws -> Reactions.Line? {
            let msgs = try decode([said("u", "user", "CI?"), said("e", "assistant", "👀", ["react": ["to": "u", "later": later]])] + then)
            return Reactions.shown(msgs)["u"]?.first?.line
        }
        XCTAssertEqual(try line(["what": "checks", "line": "Replies when CI on #178 finishes"])?.words, "Replies when CI on #178 finishes")
        XCTAssertEqual(try line(["what": "schedule", "line": "x", "when": Date().timeIntervalSince1970 * 1000 + 60_000])?.words.hasPrefix("Replies at "), true)
        XCTAssertNil(try line(["line": "x", "came": "r"], then: [said("r", "assistant", "It passed.")]), "right under it")
        XCTAssertEqual(try line(["line": "x", "came": "r"], then: [said("u2", "user", "ok"), said("r", "assistant", "It passed.")]), .came("r"))
        XCTAssertEqual(try line(["line": "x", "over": "lost"]), .lost)
        XCTAssertNil(try line(["line": "x", "over": "closed"]))
    }

    /// Every emoji offered sits exactly in the middle of its badge (measured at 3x).
    @MainActor
    func testEmojiAreCentredInTheirBadge() throws {
        for e in Reactions.offered + ["👍🏻", "✅", "🫡"] {
            let art = EmojiArt.image(e, size: 13)
            let cg = try XCTUnwrap(art.cgImage)
            XCTAssertEqual(cg.width % 2, 0, e)
            XCTAssertEqual(cg.height % 2, 0, e)
            XCTAssertLessThanOrEqual(max(art.size.width, art.size.height), 17, "\(e) fits its 22pt circle")
            XCTAssertGreaterThanOrEqual(max(art.size.width, art.size.height), 11, e)
            let off = try offCentre(e)
            XCTAssertLessThanOrEqual(abs(off.width), 0.5, "\(e) across, in 3x pixels")
            XCTAssertLessThanOrEqual(abs(off.height), 0.5, "\(e) down, in 3x pixels")
        }
    }

    /// How far the emoji's drawn pixels sit from the middle of the whole badge, in 3x pixels.
    @MainActor
    private func offCentre(_ emoji: String) throws -> CGSize {
        let renderer = ImageRenderer(content: EmojiBadge(emoji: emoji, label: "", at: 0))
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.uiImage?.cgImage)
        let w = image.width, h = image.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        // The plain fill, near the top of the circle: whatever differs from it inside the circle is the emoji.
        let fill = (4 * w + w / 2) * 4
        var l = w, r = -1, t = h, b = -1
        for y in 0..<h { for x in 0..<w {
            let dx = Double(x) + 0.5 - Double(w) / 2, dy = Double(y) + 0.5 - Double(h) / 2
            guard dx * dx + dy * dy < 30 * 30 else { continue }
            let i = (y * w + x) * 4
            let far = (0..<3).map { abs(Int(px[i + $0]) - Int(px[fill + $0])) }.max() ?? 0
            guard far > 16 else { continue }
            l = min(l, x); r = max(r, x); t = min(t, y); b = max(b, y)
        }}
        XCTAssertGreaterThan(r, l, "\(emoji) drew nothing")
        return CGSize(width: Double(l + r + 1) / 2 - Double(w) / 2, height: Double(t + b + 1) / 2 - Double(h) / 2)
    }

    /// The badge takes no room: a bubble is the same size with and without it.
    @MainActor
    func testABadgeShiftsNothing() {
        let shown = [Reactions.Shown(id: "e", emoji: "👍", at: 0)]
        func size(_ v: some View) -> CGSize { UIHostingController(rootView: v).view.intrinsicContentSize }
        let bare = Text("Thanks!").padding(13)
        XCTAssertEqual(size(bare), size(bare.reactions(shown) { _ in "" }))
        XCTAssertEqual(size(bare), size(bare.yourReaction("🎉")))
    }

    @MainActor
    func testReactionShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let now = Date().timeIntervalSince1970 * 1000
        func at(_ min: Double) -> [String: Any] { ["at": now - min * 60_000] }
        let state: [String: Any] = [
            "projects": [["id": "p", "name": "KL", "face": "cat", "folders": [], "agent": "claude", "leadBusy": false, "lastActivity": 1.0, "lastLine": ""]],
            "tasks": [], "prs": [], "notes": [],
            "messages": [
                said("a1", "assistant", "The booking page is live. Friday at 7pm has a table for four.", at(20).merging(["yours": "🎉"]) { _, x in x }),
                said("u1", "user", "Thanks!", at(18)),
                said("e1", "assistant", "👍", at(18).merging(["react": ["to": "u1"]]) { _, x in x }),
                said("u2", "user", "I’ll be out until three, so take your time with the rest of it", at(10)),
                said("e2", "assistant", "🙏", at(10).merging(["react": ["to": "u2"]]) { _, x in x }),
                said("u3", "user", "Update the CI status to me", at(4)),
                said("e3", "assistant", "👀", at(4).merging(["react": ["to": "u3", "later": ["what": "checks", "id": "x", "line": "Replies when CI on #178 finishes"]]]) { _, x in x }),
            ],
        ]
        let snap = try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: state))
        for style in [UIUserInterfaceStyle.dark, .light] {
            let store = AppStore()
            store.preview(snap)
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: "p") }.environment(store))
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(2))
            let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
            try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("iphone-reactions-\(style == .dark ? "dark" : "light").png"))
            w.isHidden = true
        }
    }
}
