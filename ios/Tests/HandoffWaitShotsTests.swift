import SwiftUI
import XCTest
@testable import Surfers

/// Screenshots of a task whose request waits for its bot's AI (HandoffWaitCard), and of that bot's chat with its limit
/// card. Runs only with TEST_RUNNER_SURFERS_SHOTS=<dir> and TEST_RUNNER_SURFERS_HANDOFF=<dir> holding state.json and
/// agents.json, as app/test/handoff-wait-e2e.mjs writes them with DUMP=<dir>.
@MainActor
final class HandoffWaitShotsTests: XCTestCase {
    func testHandoffWaitShots() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["SURFERS_SHOTS"], !dir.isEmpty, let from = env["SURFERS_HANDOFF"], !from.isEmpty else { return }
        let read = { (name: String) in try Data(contentsOf: URL(fileURLWithPath: from).appendingPathComponent(name)) }
        let snap = try JSONDecoder().decode(Snapshot.self, from: read("state.json"))
        let agents = try JSONDecoder().decode(AgentsView.self, from: read("agents.json"))
        let task = try XCTUnwrap(snap.tasks.first)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let screens: [(String, AnyView)] = [("iphone-task", AnyView(TaskView(id: task.id))), ("iphone-lead", AnyView(ProjectView(id: task.projectId)))]
        for (name, view) in screens {
            for style in [UIUserInterfaceStyle.dark, .light] {
                let store = AppStore()
                store.preview(snap, agents: agents)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { view }.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2.5))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(style == .dark ? "dark" : "light").png"))
                w.isHidden = true
            }
        }
    }
}
