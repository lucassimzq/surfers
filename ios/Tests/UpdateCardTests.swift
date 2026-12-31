import SwiftUI
import XCTest
@testable import Surfers

/// The Mac's update card on Home: read as sent, kept up to date by small changes, and never in the way when it's odd.
@MainActor
final class UpdateCardTests: XCTestCase {
    private func snap(_ json: String) throws -> Snapshot { try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8)) }
    private func delta(_ json: String) throws -> StateDeltaResponse { try JSONDecoder().decode(StateDeltaResponse.self, from: Data(json.utf8)) }

    func testReads() throws {
        let s = try snap(#"{"projects":[],"updateCard":{"kind":"offer","icon":"claude","title":"Claude Code 2.1.358","note":"Fixes","act":"Update","later":true,"short":"Update"}}"#)
        let c = try XCTUnwrap(s.updateCard)
        XCTAssertEqual(c.headline(on: "Mac"), "Claude Code 2.1.358 on your Mac")
        XCTAssertEqual(c.act, "Update")
        XCTAssertEqual(c.later, true)
        XCTAssertFalse(c.spins)
        XCTAssertNil(try snap(#"{"projects":[]}"#).updateCard)
        XCTAssertNil(try snap(#"{"projects":[],"updateCard":"odd"}"#).updateCard, "one that doesn't read never breaks the state")
    }

    /// Where a restart would stop work, the card asks, with a second answer beside the main one.
    func testAsksBeforeARestartThatStopsWork() throws {
        let c = try XCTUnwrap(try snap(#"{"projects":[],"updateCard":{"kind":"ask","icon":"surfers","title":"2 jobs are working","act":"When done","alt":"Restart anyway","short":"Restart?"}}"#).updateCard)
        XCTAssertEqual(c.headline(on: "PC"), "2 jobs are working on your PC")
        XCTAssertEqual(c.alt, "Restart anyway")
        XCTAssertFalse(c.spins)
    }

    func testChanges() throws {
        var s = try snap(#"{"projects":[]}"#)
        s = s.applying(try delta(#"{"full":false,"cursor":"a:1","updateCard":{"kind":"updating","icon":"claude","title":"Updating Claude Code…","short":"Updating…"}}"#))
        XCTAssertEqual(s.updateCard?.headline(on: "Mac"), "Updating Claude Code…")
        XCTAssertEqual(s.updateCard?.spins, true)
        s = s.applying(try delta(#"{"full":false,"cursor":"a:2","sideOrder":["p"]}"#))
        XCTAssertNotNil(s.updateCard, "not mentioned: unchanged")
        s = s.applying(try delta(#"{"full":false,"cursor":"a:3","updateCard":null}"#))
        XCTAssertNil(s.updateCard)
    }

    /// Shots of each kind of card on Home. Only with TEST_RUNNER_SURFERS_SHOTS=<folder> (see SideShotsTests).
    func testUpdateCardShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let cards: [(String, [String: Any])] = [
            ("one", ["kind": "offer", "icon": "claude", "title": "Claude Code 2.1.358", "note": "Faster start and fixes for long sessions.", "act": "Update", "later": true, "short": "Update"]),
            ("many", ["kind": "offer", "title": "2 updates", "act": "Update all", "later": true, "short": "Update 2", "items": [
                ["id": "claude", "name": "Claude Code", "version": "2.1.358", "notes": "Faster start and fixes for long sessions."],
                ["id": "surfers", "name": "Surfers", "version": "0.3.0", "notes": "Updates are easy to notice."]]]),
            ("ask", ["kind": "ask", "icon": "surfers", "title": "2 jobs are working", "sub": "Restarting now stops them partway. They pick up again after, but a command still running is lost.", "act": "When done", "alt": "Restart anyway", "short": "Restart?"]),
            ("updating", ["kind": "updating", "icon": "claude", "title": "Updating Claude Code…", "sub": "Usually under a minute. You can keep working.", "short": "Updating…"]),
            ("failed", ["kind": "failed", "title": "Couldn’t update Claude Code", "note": "The download stopped. You’re still on 2.1.355.", "tone": "bad", "act": "Try again", "close": "Close", "short": "Try again"]),
            ("need", ["kind": "offer", "title": "Claude Code needs an update", "note": "This version stopped working. Waiting work carries on by itself after the update.", "tone": "need", "act": "Update", "agent": "claude", "short": "Update needed"]),
        ]
        for style in [UIUserInterfaceStyle.dark, .light] {
            for (name, card) in cards {
                var state = SideShotsTests.crew()
                state["updateCard"] = card
                let store = AppStore()
                store.preview(BigChat.snapshot(state))
                store.setReachForTests(.live)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: HomeView().environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(1.5))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("update-\(name)-\(style == .dark ? "dark" : "light").png"))
                w.isHidden = true
            }
        }
    }
}
