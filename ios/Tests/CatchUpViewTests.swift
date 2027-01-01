import SwiftUI
import XCTest
@testable import Surfers

/// Catch up in a real window, against a stand-in Mac: it opens on what waits for you, VoiceOver finds its parts, an
/// answer goes to the Mac and brings the next one, and after the last it closes itself.
@MainActor
final class CatchUpViewTests: XCTestCase {
    private var window: UIWindow?
    private var store = AppStore()

    override func tearDown() async throws {
        window?.isHidden = true
        window = nil
        spoken(false)
    }

    @discardableResult
    private func spoken(_ on: Bool) -> Bool {
        guard let lib = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW), let sym = dlsym(lib, "_AXSSetAutomationEnabled") else { return false }
        typealias Set = @convention(c) (Int32) -> Void
        unsafeBitCast(sym, to: Set.self)(on ? 1 : 0)
        return true
    }

    private func elements(_ root: NSObject, depth: Int = 0) -> [NSObject] {
        guard depth < 40 else { return [] }
        var kids: [Any] = root.accessibilityElements ?? []
        let n = root.accessibilityElementCount()
        if kids.isEmpty, n > 0, n != NSNotFound { kids = (0..<n).compactMap { root.accessibilityElement(at: $0) } }
        if kids.isEmpty { kids = (root as? UIView)?.subviews ?? [] }
        return [root] + kids.compactMap { $0 as? NSObject }.flatMap { elements($0, depth: depth + 1) }
    }

    private func button(_ label: String, _ w: UIWindow) -> NSObject? {
        elements(w).first { $0.accessibilityLabel == label && $0.accessibilityTraits.contains(.button) }
    }

    private func until(_ what: String, _ ms: Int = 5_000, _ yes: () -> Bool) async throws {
        for _ in 0..<(ms / 50) {
            if yes() { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTFail("never: \(what)")
    }

    func testAnAnswerBringsTheNextOneAndTheEndClosesIt() async throws {
        try XCTSkipUnless(spoken(true), "this iOS has no automation switch for accessibility")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let mac = FakeMac(SideShotsTests.state())
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        defer { MacAPI.fake = nil }
        store = AppStore()
        store.setReachForTests(.live)
        await store.refresh()
        let side = Side(recent: ["p_movie"], open: false)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.rootViewController = UIHostingController(rootView: HomeView(side: side).environment(store))
        w.makeKeyAndVisible()
        window = w
        try await until("the button") { self.button("Catch up", w) != nil }
        XCTAssertTrue(try XCTUnwrap(button("Catch up", w)).accessibilityActivate())
        try await until("open") { self.button("Next", w) != nil }

        let run = try XCTUnwrap(side.catching)
        XCTAssertEqual(run.items.first?.kind, .asks)
        XCTAssertEqual(run.items, store.index.catchUp.filter { $0.chat != "p_movie" })
        // One thing, with all its parts in it.
        for part in ["Close", "Next", "Messages too"] { XCTAssertNotNil(button(part, w), part) }

        XCTAssertTrue(try XCTUnwrap(button("Messages too", w)).accessibilityActivate())
        try await until("sent") { !mac.called("POST", "/api/tasks/t_search/answer").isEmpty }
        try await until("the next one") { self.button("Epson", w) != nil && self.button("Messages too", w) == nil }

        // To the end, and it is gone by itself.
        for _ in 0..<run.items.count { _ = button("Next", w)?.accessibilityActivate() ?? button("Finish", w)?.accessibilityActivate(); try await Task.sleep(for: .milliseconds(700)) }
        try await until("closed") { side.catching == nil }
        XCTAssertNil(button("Close", w))
    }

    /// The last one is answered and asks the next thing: it comes back from the end by itself.
    func testItComesBackFromTheEndForAnotherQuestion() async throws {
        try XCTSkipUnless(spoken(true), "this iOS has no automation switch for accessibility")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        var state = SideShotsTests.state()
        state["tasks"] = (state["tasks"] as? [[String: Any]])?.filter { $0["id"] as? String == "t_search" }
        let mac = FakeMac(state)
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        defer { MacAPI.fake = nil }
        store = AppStore()
        store.setReachForTests(.live)
        await store.refresh()
        let side = Side(recent: ["p_movie"], open: false)
        side.catchUp(store.index.catchUp.filter { $0.chat == "p_surfers" }, than: nil)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.rootViewController = UIHostingController(rootView: HomeView(side: side).environment(store))
        w.makeKeyAndVisible()
        window = w
        func ask(_ id: String, _ options: [String]?) {
            mac.change { s in
                var tasks = s["tasks"] as? [[String: Any]] ?? []
                tasks[0]["status"] = options == nil ? "working" : "needs"
                tasks[0]["question"] = options.map { ["id": id, "kind": "question", "text": "And this?", "options": $0] }
                s["tasks"] = tasks
            }
        }
        try await until("the question") { self.button("Messages too", w) != nil }
        XCTAssertTrue(try XCTUnwrap(button("Messages too", w)).accessibilityActivate())
        try await until("sent") { !mac.called("POST", "/api/tasks/t_search/answer").isEmpty }
        ask("", nil)
        await store.refresh()
        try await until("the end") { self.button("Finish", w) == nil && self.button("Next", w) == nil }
        ask("q_9", ["Yes please", "Never"])
        await store.refresh()
        try await until("the next question") { self.button("Yes please", w) != nil }
        try await Task.sleep(for: .seconds(2))
        XCTAssertNotNil(side.catching, "it doesn't close with a question in front")
        XCTAssertNotNil(button("Yes please", w))
    }

    /// The way in: it starts exactly on the button's glass and ends as the sheet, round until it meets the bottom.
    func testItGrowsOutOfTheButton() {
        let sheet = CGRect(x: 0, y: 56, width: 420, height: 856), from = CGRect(x: 32, y: 80, width: 48, height: 20)
        let start = CatchUpShape.at(t: 1, from: from, sheet: sheet, corner: 38), half = CatchUpShape.at(t: 0.5, from: from, sheet: sheet, corner: 38), end = CatchUpShape.at(t: 0, from: from, sheet: sheet, corner: 38)
        XCTAssertEqual(start.rect, CGRect(x: 20, y: 68, width: 72, height: 44))
        XCTAssertEqual(start.top, 22)
        XCTAssertEqual(start.bottom, 22, accuracy: 0.01)
        XCTAssertGreaterThan(half.bottom, 20)
        XCTAssertEqual(end.rect, sheet)
        XCTAssertEqual(end.bottom, 0)
        // With no button to come from it rises.
        XCTAssertEqual(CatchUpShape.at(t: 0.5, from: nil, sheet: sheet, corner: 38).rect.minY, 56 + 428)
    }
}
