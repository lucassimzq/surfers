import SwiftUI
import XCTest
@testable import Surfers

/// The sidebar in a real window: the app opens in the chat you were in last, a tap on a name goes to that chat and
/// closes the sidebar, and the headings read as headings, in order. How it looks is in SideShotsTests' screenshots.
@MainActor
final class SideViewTests: XCTestCase {
    private var window: UIWindow?
    private var store = AppStore()

    override func setUp() async throws { UserDefaults.standard.removeObject(forKey: SideStyle.key) }

    override func tearDown() async throws {
        UserDefaults.standard.removeObject(forKey: SideStyle.key)
        window?.isHidden = true
        window = nil
        Self.spoken(false)
    }

    /// SwiftUI only builds what VoiceOver reads once something asks for it. This is the switch UI tests flip, on for
    /// these tests only: left on, every later screen keeps that tree up to date and the redraw counts in
    /// NotificationOpenTests go up.
    @discardableResult
    private static func spoken(_ on: Bool) -> Bool {
        guard let lib = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW), let sym = dlsym(lib, "_AXSSetAutomationEnabled") else { return false }
        typealias Set = @convention(c) (Int32) -> Void
        unsafeBitCast(sym, to: Set.self)(on ? 1 : 0)
        return true
    }

    private func show(_ side: Side) async throws -> UIWindow {
        try XCTSkipUnless(Self.spoken(true), "this iOS has no automation switch for accessibility")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        store = AppStore()
        store.preview(BigChat.snapshot(SideShotsTests.crew()))
        store.setReachForTests(.live)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.rootViewController = UIHostingController(rootView: HomeView(side: side).environment(store))
        w.makeKeyAndVisible()
        window = w
        try await Task.sleep(for: .seconds(1.5))
        return w
    }

    /// Every accessibility element under `root`, depth first.
    private func elements(_ root: NSObject, depth: Int = 0) -> [NSObject] {
        guard depth < 40 else { return [] }
        var out: [NSObject] = [root]
        var kids: [Any] = root.accessibilityElements ?? []
        // SwiftUI's hosting views answer the container calls instead of keeping a list.
        let n = root.accessibilityElementCount()
        if kids.isEmpty, n > 0, n != NSNotFound { kids = (0..<n).compactMap { root.accessibilityElement(at: $0) } }
        if kids.isEmpty { kids = (root as? UIView)?.subviews ?? [] }
        for k in kids { if let o = k as? NSObject { out += elements(o, depth: depth + 1) } }
        return out
    }

    private func row(_ name: String, in w: UIWindow) throws -> NSObject {
        try XCTUnwrap(elements(w).first { ($0.accessibilityLabel ?? "").hasPrefix(name) && $0.accessibilityTraits.contains(.button) }, "no row for \(name)")
    }

    private func nav(_ vc: UIViewController?) -> UINavigationController? {
        guard let vc else { return nil }
        if let n = vc as? UINavigationController { return n }
        for c in vc.children { if let n = nav(c) { return n } }
        return nil
    }

    func testANameOpensItsChatInPlace() async throws {
        let side = Side(recent: ["p_budget"], open: true)
        let w = try await show(side)
        let stack = try XCTUnwrap(nav(w.rootViewController))
        XCTAssertEqual(stack.viewControllers.count, 1)
        XCTAssertEqual(stack.topViewController?.navigationItem.title, "Budget", "where you were last")
        XCTAssertTrue(try row("Trip Planner", in: w).accessibilityActivate())
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(stack.viewControllers.count, 1, "nothing to go back to: the chat changes in place")
        XCTAssertEqual(stack.topViewController?.navigationItem.title, "Trip Planner")
        XCTAssertFalse(side.open)
        XCTAssertFalse(side.showing, "the list rests behind the chat")
        XCTAssertEqual(side.recent.prefix(2), ["p_trip", "p_budget"])
    }

    func testTheButtonOpensIt() async throws {
        let side = Side(recent: ["p_budget"])
        let w = try await show(side)
        _ = try row("Chats", in: w)
        XCTAssertEqual(try row("Catch up", in: w).accessibilityValue, "1 new", "what waits in the other chats has its own button")
        XCTAssertFalse(elements(w).contains { ($0.accessibilityLabel ?? "").hasPrefix("Trip Planner") }, "behind the chat, the list isn't read out")
        side.open = true
        try await Task.sleep(for: .seconds(1))
        XCTAssertTrue(side.showing)
        _ = try row("Close the sidebar", in: w)
        _ = try row("Trip Planner", in: w)
    }

    /// Something elsewhere starts to need you: the name at the top says whose it is for a moment, and a tap goes there.
    /// What was waiting before is only on the button, and what is in the chat you are in says nothing.
    func testTheNameSaysWhoStartsToNeedYou() async throws {
        let side = Side(recent: ["p_budget"])
        let w = try await show(side)
        XCTAssertNil(side.arrival, "nothing new yet")
        func asks(_ id: String, _ project: String) {
            var state = SideShotsTests.crew()
            let now = Date().timeIntervalSince1970 * 1000
            var tasks = state["tasks"] as! [[String: Any]]
            tasks.append(["id": id, "projectId": project, "title": "Book the hotel", "brief": "x", "model": "", "effort": "medium", "status": "needs", "busy": false, "line": "",
                          "createdAt": now, "updatedAt": now, "seenAt": now, "question": ["id": "q_" + id, "kind": "question", "text": "Sat or Sun?", "options": ["Sat", "Sun"]]])
            state["tasks"] = tasks
            store.preview(BigChat.snapshot(state))
        }
        asks("t_here", "p_budget")
        try await Task.sleep(for: .seconds(0.4))
        XCTAssertNil(side.arrival, "you are looking at it")
        asks("t_there", "p_trip")
        let said = await Wait.until(3) { side.arrival != nil }
        XCTAssertTrue(said)
        XCTAssertEqual(side.arrival, Arrival(id: "t_there", name: "Trip Planner"))
        try await Task.sleep(for: .seconds(0.5))
        XCTAssertTrue(try row("Trip Planner needs you", in: w).accessibilityActivate())
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertNil(side.arrival)
        XCTAssertEqual(side.recent.first, "p_trip")
        XCTAssertFalse(elements(w).contains { ($0.accessibilityLabel ?? "").hasPrefix("Trip Planner needs you") })
    }

    /// Classic, what everyone starts with: no headings, the pins and the latest chats with their last words, and the
    /// rest one tap away. Closed, the sidebar puts them back.
    func testClassicKeepsTheRestOneTapAway() async throws {
        let side = Side(recent: ["p_budget"], open: true)
        let w = try await show(side)
        var said = elements(w).compactMap(\.accessibilityLabel)
        func at(_ start: String) throws -> Int { try XCTUnwrap(said.firstIndex { $0.hasPrefix(start) }, start) }
        // The pins, the three latest, then the line for the other seven.
        var order = try ["Dev", "Budget", "Launch, group", "Movie, running", "Trip Planner", "Recipes, notifications muted", "7 more chats"].map(at)
        XCTAssertEqual(order, order.sorted())
        XCTAssertFalse(said.contains("Pinned") || said.contains("Crews"), "no headings")
        XCTAssertFalse(said.contains("Garden"))
        XCTAssertEqual(try row("Trip Planner", in: w).accessibilityValue, "Flights to Tokyo are 15% lower this week")
        XCTAssertTrue(try row("7 more chats", in: w).accessibilityActivate())
        try await Task.sleep(for: .seconds(1))
        said = elements(w).compactMap(\.accessibilityLabel)
        order = try ["Recipes", "Show fewer chats", "Reading", "Deals"].map(at)
        XCTAssertEqual(order, order.sorted())
        side.open = false
        try await Task.sleep(for: .seconds(1.5))
        side.open = true
        try await Task.sleep(for: .seconds(1))
        XCTAssertNoThrow(try row("7 more chats", in: w), "it opens on the short list")
    }

    func testHeadingsAreHeadingsAndPinnedRowsComeFirst() async throws {
        UserDefaults.standard.set(SideStyle.compact.rawValue, forKey: SideStyle.key)
        let w = try await show(Side(recent: ["p_budget"], open: true))
        let all = elements(w)
        for words in ["Pinned", "Crews"] {
            XCTAssertTrue(all.contains { $0.accessibilityLabel == words && $0.accessibilityTraits.contains(.header) }, words)
        }
        // Read top to bottom: Pinned, its three chats in pin order, then the rest, latest first.
        let said = all.compactMap(\.accessibilityLabel)
        func at(_ start: String) throws -> Int { try XCTUnwrap(said.firstIndex { $0.hasPrefix(start) }, start) }
        let order = try ["Pinned", "Dev", "Budget", "Launch, group", "Crews", "Movie, running", "Trip Planner"].map(at)
        XCTAssertEqual(order, order.sorted())
        XCTAssertTrue(all.contains { $0.accessibilityLabel == "Budget" && $0.accessibilityTraits.contains(.selected) }, "the open chat")
    }
}
