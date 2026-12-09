import SwiftUI
import XCTest
@testable import Surfers

/// Shots of all 12 crew cats where the phone draws them: plain (Home rows), in the chat header's glass name pill and in a
/// real toolbar, light and dark, to check by eye that every cat keeps its eyes. Only with TEST_RUNNER_SURFERS_SHOTS=<folder>;
/// each shot leaves a <name>.ready file there for a few seconds so a script can take the simulator's own screenshot
/// (glass only shows in that one, not in drawHierarchy).
@MainActor
final class CatShotsTests: XCTestCase {
    func testCatShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.dark, .light] {
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: CatShotsGrid())
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(2))
            let file = "cats-\(style == .dark ? "dark" : "light")"
            let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
            try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file + ".png"))
            let ready = URL(fileURLWithPath: dir).appendingPathComponent(file + ".ready")
            try? Data().write(to: ready)
            try await Task.sleep(for: .seconds(5))
            try? FileManager.default.removeItem(at: ready)
            w.isHidden = true
        }
    }
}

private struct CatShotsGrid: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Avatars.all) { face in
                        HStack(spacing: 10) {
                            AvatarView(id: face.id, size: 44, blink: false)
                            NamePill(title: face.name, status: nil, lead: { AvatarView(id: face.id, size: 28) }, action: {})
                            Spacer(minLength: 0)
                        }
                    }
                }
                .padding(.horizontal, 16)
            }
            .screenBackground()
            .toolbar {
                ToolbarItem(placement: .principal) {
                    NamePill(title: "Good deals", status: nil, dot: true, lead: { AvatarView(id: "tuxedo", size: 28) }, action: {})
                }
                .ownBackground()
                // Every breed inside real toolbar glass too: iOS 27 recolours separate shapes in there.
                ToolbarItem(placement: .bottomBar) {
                    HStack(spacing: 2) {
                        ForEach(Avatars.all) { AvatarView(id: $0.id, size: 28) }
                    }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}
