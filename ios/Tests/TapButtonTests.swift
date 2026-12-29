import SwiftUI
import XCTest
@testable import Surfers

/// Offers you tap (TapButton.swift): two seconds with Undo, then sent once, with the key the Mac also uses.
@MainActor
final class TapButtonTests: XCTestCase {
    override func tearDown() async throws { MacAPI.fake = nil }

    func testTheKeysAreTheMacsKeys() {
        // The same as tapKey in app/src/shared/next-steps.ts: a key that differs lets one offer go twice.
        XCTAssertEqual(TapKey.step("t1", last: "m9", "Merge PR #147"), "next:t1:m9:Merge PR #147")
        XCTAssertEqual(TapKey.step("t1", last: nil, "Run the tests"), "next:t1::Run the tests")
        XCTAssertEqual(TapKey.idea("m1", "Go on"), "next:m1:Go on")
        XCTAssertEqual(TapKey.pick("m1"), "pick:m1")
        XCTAssertEqual(TapKey.pr("pr1", "merge", last: "m9"), "pr:pr1:merge:m9")
        XCTAssertEqual(TapKey.resume("m1"), "continue:m1")
    }

    func testOneWaitsAtATimeInAChat() {
        var hold = TapHold()
        let now = Date()
        XCTAssertTrue(hold.begin("t:a", "Merge", now: now))
        XCTAssertFalse(hold.begin("t:a", "Merge"), "pressing it again does nothing")
        XCTAssertEqual(hold.at("t:a", "Merge"), now)
        XCTAssertTrue(hold.begin("t:a", "Test"), "another one takes its place")
        XCTAssertNil(hold.at("t:a", "Merge"))
        XCTAssertFalse(hold.end("t:a", at: now), "the first one's two seconds don't send the second")
        XCTAssertTrue(hold.end("t:a"))
        XCTAssertNil(hold.at("t:a", "Test"))
    }

    func testOnlyThePressedOneOfTwoAlikeFills() {
        var hold = TapHold()
        let now = Date(), a = UUID(), b = UUID()
        _ = hold.begin("t:a", "Merge", now: now)
        hold.claim("t:a", "Merge", by: a)
        hold.claim("t:a", "Merge", by: b)
        XCTAssertFalse(hold.begin("t:a", "Merge"), "the other copy can't send it again")
        XCTAssertEqual(hold.at("t:a", "Merge", by: a), now)
        XCTAssertNil(hold.at("t:a", "Merge", by: b))
        hold.release("t:a", by: b)
        XCTAssertFalse(hold.free("t:a", "Merge"), "only its own button lets go of it")
        hold.release("t:a", by: a)
        hold.claim("t:a", "Merge", by: b)
        XCTAssertEqual(hold.at("t:a", "Merge", by: b), now, "it keeps the time already waited")
        hold.end("t:a")
        XCTAssertNil(hold.at("t:a", "Merge", by: b), "Undo")
    }

    func testAStepSentTwiceByTheMacShowsOnce() {
        let fix = NextStep(label: "Fix the conflicts on PR #190", recommended: true)
        let other = NextStep(label: "Fix the conflicts on PR #191")
        XCTAssertEqual(NextStep.live([fix, NextStep(label: "fix the  conflicts on PR #190"), other], prs: []), [fix, other])
        XCTAssertEqual(CrewChat.plainSteps([fix, fix]), [fix])
    }

    func testFivePressesGoOnceAndUndoAndSwitchingSendNothing() async {
        let store = AppStore()
        var went: [String] = []
        func tap(_ label: String) { store.tap(Tap(chat: "pr:a", key: "k:" + label, label: label) { went.append($0); return true }) }
        for _ in 0..<5 { tap("Merge") }
        XCTAssertTrue(went.isEmpty, "it waits first")
        await Wait.until(6) { !went.isEmpty }
        for _ in 0..<3 { tap("Merge") }
        store.undoTap("pr:a")
        XCTAssertEqual(went, ["k:Merge"])
        await Wait.until(6) { store.picking(in: "pr:a") == nil }

        tap("A"); store.undoTap("pr:a")
        XCTAssertNil(store.tapAt("pr:a", "A"))
        tap("A"); tap("B")
        await Wait.until(6) { went.count > 1 }
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(went, ["k:Merge", "k:B"])
    }

    func testAnOutOfDateOfferIsDroppedAndLeavingTheAppSendsAtOnce() async {
        let store = AppStore()
        var went = 0
        store.tap(Tap(chat: "pr:a", key: "k", label: "Merge", stale: { true }) { _ in went += 1; return true })
        store.flushTaps()
        XCTAssertEqual(went, 0)
        XCTAssertNotNil(store.notice)
        store.tap(Tap(chat: "pr:a", key: "k", label: "Merge") { _ in went += 1; return true })
        store.flushTaps()
        await Wait.until(1) { went == 1 }
        XCTAssertEqual(went, 1)
    }

    /// Pictures of the pressed states, with TEST_RUNNER_SURFERS_SHOTS=<dir> and TEST_RUNNER_SURFERS_CREW=<a state saved as JSON>.
    func testShots() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["SURFERS_SHOTS"], !dir.isEmpty, let file = env["SURFERS_CREW"], !file.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: URL(fileURLWithPath: file)))
        let bot = try XCTUnwrap(snap.projects.first), task = try XCTUnwrap(snap.tasks.first)
        let idea = snap.messages.last { $0.next != nil }?.next?.first?.label ?? ""
        for style in [UIUserInterfaceStyle.light, .dark] {
            for (name, chat, label) in [("crew", "p:" + bot.id, idea), ("task", "t:" + task.id, task.nextSteps?.first?.label ?? "")] {
                let store = AppStore()
                store.preview(snap)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                let screen = name == "crew" ? AnyView(ProjectView(id: bot.id)) : AnyView(TaskView(id: task.id))
                w.rootViewController = UIHostingController(rootView: NavigationStack { screen }.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2))
                store.tap(Tap(chat: chat, key: "k", label: label) { _ in try? await Task.sleep(for: .seconds(3)); return true })
                try await Task.sleep(for: .seconds(0.9))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-held-\(style == .dark ? "dark" : "light").png"))
                w.isHidden = true
            }
        }
    }
}
