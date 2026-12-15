import SwiftUI
import XCTest
@testable import Surfers

/// Home's rows inside its List, in a real window: a tap still opens the chat (they are plain buttons now, not
/// navigation links), and the Pinned and Latest headings read as headings, in order. What the swipes offer is
/// HomeSwipe, checked in OrderTests; how they look is in HomePinsShotsTests' screenshots.
@MainActor
final class HomeRowsTests: XCTestCase {
    private var window: UIWindow?

    override func tearDown() async throws {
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

    private func show() async throws -> UIWindow {
        try XCTSkipUnless(Self.spoken(true), "this iOS has no automation switch for accessibility")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let store = AppStore()
        store.preview(BigChat.snapshot(HomePinsShotsTests.state()))
        store.setReachForTests(.live)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.rootViewController = UIHostingController(rootView: HomeView().environment(store))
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

    func testTappingARowOpensItsChat() async throws {
        let w = try await show()
        let stack = try XCTUnwrap(nav(w.rootViewController))
        XCTAssertEqual(stack.viewControllers.count, 1)
        XCTAssertTrue(try row("Trip Planner", in: w).accessibilityActivate())
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(stack.viewControllers.count, 2, "the crew member's chat is pushed")
    }

    func testHeadingsAreHeadingsAndPinnedRowsComeFirst() async throws {
        let w = try await show()
        let all = elements(w)
        for words in ["Pinned", "Latest"] {
            XCTAssertTrue(all.contains { $0.accessibilityLabel == words && $0.accessibilityTraits.contains(.header) }, words)
        }
        // Read top to bottom: Pinned, its three chats in pin order, Latest, then the rest.
        let said = all.compactMap(\.accessibilityLabel)
        func at(_ start: String) throws -> Int { try XCTUnwrap(said.firstIndex { $0.hasPrefix(start) }, start) }
        let order = try ["Pinned", "Dev", "Budget", "Launch", "Latest", "Running, Movie", "Trip Planner"].map(at)
        XCTAssertEqual(order, order.sorted())
        // A pinned row says nothing about its pin: the heading does.
        XCTAssertFalse(said.contains { $0.hasPrefix("Dev,") && $0.contains("Pinned") })
    }
}
