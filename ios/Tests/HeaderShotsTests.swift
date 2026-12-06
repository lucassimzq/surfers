import SwiftUI
import XCTest
@testable import Surfers

/// Shots of the top bar over a chat, a task and Home, light and dark, to check by eye that no band sits behind it and
/// the content blurs and fades out toward the top. Only with TEST_RUNNER_SURFERS_SHOTS=<folder>; each shot also
/// leaves a <name>.ready file there for a few seconds, so a script can take the simulator's own screenshot then
/// (drawHierarchy doesn't show the status bar).
@MainActor
final class HeaderShotsTests: XCTestCase {
    /// The whole screen, so the simulator's own screenshot shows the window with its status bar.
    private static func window(_ scene: UIWindowScene) -> CGRect { scene.screen.bounds }

    func testHeaderShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let snap = BigChat.snapshot(BigChat.state(messages: 80))
        let task = snap.tasks.first?.id
        for style in [UIUserInterfaceStyle.dark, .light] {
            var screens: [(String, AnyView)] = [
                ("chat", AnyView(NavigationStack { ProjectView(id: BigChat.bot) })),
                ("home", AnyView(HomeView())),
            ]
            if let task { screens.append(("task", AnyView(NavigationStack { TaskView(id: task) }))) }
            for (name, view) in screens {
                let store = AppStore()
                store.preview(snap)
                let w = UIWindow(windowScene: scene)
                w.frame = Self.window(scene)
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: view.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2))
                let file = "header-\(name)-\(style == .dark ? "dark" : "light")"
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file + ".png"))
                let ready = URL(fileURLWithPath: dir).appendingPathComponent(file + ".ready")
                try? Data().write(to: ready)
                try await Task.sleep(for: .seconds(4))
                try? FileManager.default.removeItem(at: ready)
                w.isHidden = true
            }
        }
    }
}
