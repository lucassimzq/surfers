import SwiftUI
import XCTest
@testable import Surfers

/// Screenshots of a bot's own chat in the friend-like look (CrewChat), for a look and pixel checks. Runs only with
/// TEST_RUNNER_SURFERS_SHOTS=<dir> and TEST_RUNNER_SURFERS_CREW=<dir of snapshot JSON files>; each file is a
/// Snapshot with one bot, drawn as its chat in dark and light.
@MainActor
final class CrewChatShotsTests: XCTestCase {
    func testCrewChatShots() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["SURFERS_SHOTS"], !dir.isEmpty, let fixtures = env["SURFERS_CREW"], !fixtures.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let files = try FileManager.default.contentsOfDirectory(atPath: fixtures).filter { $0.hasSuffix(".json") }.sorted()
        for file in files {
            let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: URL(fileURLWithPath: fixtures).appendingPathComponent(file)))
            let id = try XCTUnwrap(snap.projects.first?.id)
            for style in [UIUserInterfaceStyle.dark, .light] {
                let store = AppStore()
                store.preview(snap)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: id) }.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2.5))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                let name = file.replacingOccurrences(of: ".json", with: "") + "-" + (style == .dark ? "dark" : "light") + ".png"
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
                w.isHidden = true
            }
        }
    }
}
