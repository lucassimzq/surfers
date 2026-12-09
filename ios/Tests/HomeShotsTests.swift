import SwiftUI
import XCTest
@testable import Surfers

/// Shots of Home (your face top left, Search at the bottom), Search's Tasks and the board, light and dark. Only with
/// TEST_RUNNER_SURFERS_SHOTS=<folder>; each shot leaves a <name>.ready file there for a few seconds, so a script can
/// take the simulator's own screenshot (drawHierarchy doesn't show the status bar or the toolbar's glass).
@MainActor
final class HomeShotsTests: XCTestCase {
    func testHomeShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let snap = BigChat.snapshot(BigChat.state(messages: 20))
        for style in [UIUserInterfaceStyle.dark, .light] {
            let screens: [(String, AppStore.Reach, AnyView)] = [
                ("home", .live, AnyView(HomeView())),
                ("home-down", .down, AnyView(HomeView())),
                ("search-tasks", .live, AnyView(NavigationStack {
                    SearchResults(query: "", scope: .constant(.tasks)) { _, _ in }
                        .screenBackground()
                        .modifier(HomeSearch(query: .constant(""), searching: .constant(true)))
                })),
                ("board", .live, AnyView(NavigationStack {
                    GlobalBoardView(filter: .constant(nil)) { _ in }.screenBackground().topFade()
                })),
            ]
            for (name, reach, view) in screens {
                let store = AppStore()
                store.preview(snap)
                store.setReachForTests(reach)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: view.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2))
                let file = "\(name)-\(style == .dark ? "dark" : "light")"
                let ready = URL(fileURLWithPath: dir).appendingPathComponent(file + ".ready")
                try? Data().write(to: ready)
                try await Task.sleep(for: .seconds(4))
                try? FileManager.default.removeItem(at: ready)
                w.isHidden = true
            }
        }
    }
}
