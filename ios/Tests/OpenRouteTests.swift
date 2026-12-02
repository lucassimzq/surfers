import SwiftUI
import XCTest
@testable import Surfers

/// A project's Board sheet opens a task through Home's openRoute. Pushed screens must get the real one, not the
/// do-nothing default, or tapping a task in the sheet does nothing.
@MainActor
final class OpenRouteTests: XCTestCase {
    final class Log { var routes: [Route] = [] }

    /// Reads openRoute from inside a pushed screen and calls it once.
    private struct Probe: View {
        @Environment(\.openRoute) private var openRoute
        var body: some View { Color.clear.onAppear { openRoute(.task("t_probe")) } }
    }

    /// The same shape as HomeView: a TabView inside the stack, destinations declared on it, openRoute from Home.
    private struct Host: View {
        let log: Log
        let inside: Bool
        @State var path: [Route] = [.project("p_a")]
        var body: some View {
            let open: (Route) -> Void = { log.routes.append($0) }
            let stack = NavigationStack(path: $path) {
                let tabs = TabView { Text("Chats").tabItem { Text("Chats") } }
                    .navigationDestination(for: Route.self) { _ in Probe() }
                if inside { tabs.environment(\.openRoute, open) } else { tabs }
            }
            if inside { stack } else { stack.environment(\.openRoute, open) }
        }
    }

    private func pushed(inside: Bool) async throws -> [Route] {
        let log = Log()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene, "the test host has a scene")
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Host(log: log, inside: inside))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .seconds(1))
        return log.routes
    }

    func testHomeSetsOpenRouteSoPushedScreensGetIt() async throws {
        let outside = try await pushed(inside: false)
        XCTAssertEqual(outside, [.task("t_probe")], "set on the NavigationStack, a pushed project can open a task")
    }
}

/// A task switched from its title pill swaps the top of the path (P22): what's open in its bot follows.
final class SwitchedTaskRouteTests: XCTestCase {
    func testSwappingTheTopTaskIsRemembered() {
        let old: [Route] = [.project("p1"), .task("t1")]
        let new: [Route] = [.project("p1"), .task("t2")]
        let map = OpenMemory.update(["p1": .task("t1")], old: old, new: new)
        XCTAssertEqual(map["p1"], .task("t2"))
        XCTAssertNil(OpenMemory.reopen(map, old: old, new: new), "a swap isn't opening the bot again")
    }
}
