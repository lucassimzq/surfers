import SwiftUI
import XCTest
@testable import Surfers

/// Writing to an agent while it works (MidTurn): who reads mid-work, the line under a message that waits, and what runs
/// over the message box. Pictures: TEST_RUNNER_SURFERS_SHOTS=<dir>.
final class MidTurnTests: XCTestCase {
    func testWaitLineSaysWhyAfterAMoment() {
        XCTAssertNil(MidTurn.waitLine("sent", at: 0, agent: "claude", now: 2000), "most are read sooner")
        XCTAssertEqual(MidTurn.waitLine("sent", at: 0, agent: nil, now: 4000), "Claude reads this after its current step")
        XCTAssertEqual(MidTurn.waitLine("sent", at: 0, agent: "antigravity", now: 4000), "Antigravity reads this once its command steps aside, about 10s")
        XCTAssertEqual(MidTurn.waitLine("held", at: 0, agent: "codex", now: 4000), "ChatGPT reads this when it finishes what it’s doing")
        XCTAssertNil(MidTurn.waitLine("read", at: 0, agent: "claude", now: 9000), "it may be answering")
        XCTAssertEqual(MidTurn.waitLine("read", at: 0, agent: "claude", now: 16000), "Claude has read this, no answer yet")
        XCTAssertNil(MidTurn.waitLine(nil, at: 0, agent: "claude", now: 9000), "an older Mac says nothing")
    }

    func testTheTraySaysWhyItWaits() {
        XCTAssertEqual(MidTurn.trayTitle(2, agent: "grok"), "After this")
        XCTAssertEqual(MidTurn.trayTitle(1, agent: "gemini"), "Gemini reads this after its turn")
        XCTAssertEqual(MidTurn.trayTitle(2, agent: "gemini"), "Gemini reads these after its turn")
    }

    private func snapshot() throws -> Snapshot {
        let now = Date().timeIntervalSince1970 * 1000
        let state: [String: Any] = [
            "projects": [["id": "p", "name": "KL", "face": "cat", "folders": [], "agent": "claude", "leadBusy": true, "lastActivity": 1.0, "lastLine": ""]],
            "tasks": [],
            "messages": [
                ["id": "m1", "projectId": "p", "role": "user", "text": "Run the full check", "at": now - 150_000],
                ["id": "m2", "projectId": "p", "role": "assistant", "text": "It's running now.", "at": now - 140_000],
                ["id": "m3", "projectId": "p", "role": "user", "text": "Also call the button Continue", "at": now - 9000, "midTurn": "sent"],
            ],
            "prs": [], "notes": [],
            "jobs": [["id": "j", "projectId": "p", "taskId": "", "label": "Full check", "command": "make check", "status": "running", "startedAt": now - 136_000, "moved": true]],
            "queued": [["id": "q", "projectId": "p", "text": "Then open a pull request", "kind": "next", "createdAt": now]],
        ]
        return try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: state))
    }

    @MainActor
    func testAChatShowsOnlyItsOwnRunningJobs() throws {
        let store = AppStore()
        store.preview(try snapshot())
        let p = try XCTUnwrap(store.projects.first)
        XCTAssertEqual(store.runningJobs(inChatOf: p).map(\.id), ["j"])
        XCTAssertEqual(store.live.jobs.first?.quietMs(now: 9e15), 0, "its output comes at the end, so it is never quiet")
    }

    @MainActor
    func testMidTurnShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.dark, .light] {
            for typed in [false, true] {
                let store = AppStore()
                store.preview(try snapshot())
                store.drafts["p:p"] = typed ? "Is dark mode ok?" : nil
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: "p") }.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("iphone-mid-turn-\(typed ? "typed" : "idle")-\(style == .dark ? "dark" : "light").png"))
                w.isHidden = true
                store.drafts["p:p"] = nil
            }
        }
    }
}
