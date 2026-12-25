import SwiftUI
import XCTest
@testable import Surfers

/// The message box over a real chat with the keyboard up: one line, wrapped, long, busy, with a file, light and dark.
/// Only with TEST_RUNNER_SURFERS_SHOTS=<folder>. Each shot leaves a <name>.ready file for a moment, so a script can
/// take the simulator's own screenshot (drawHierarchy leaves out the keyboard). "typing" types and deletes letter by
/// letter across the wrap point and sends, for a screen recording.
@MainActor
final class ComposerShotsTests: XCTestCase {
    static let long = "Can you check why the sign-in page takes so long to open on my phone, then fix it and show me before and after numbers so I can tell"

    private func box(_ v: UIView) -> PasteTextView? { (v as? PasteTextView) ?? v.subviews.lazy.compactMap(box).first }

    func testComposerShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        func ready(_ name: String, _ seconds: Double = 3) async throws {
            let file = URL(fileURLWithPath: dir).appendingPathComponent(name + ".ready")
            try Data().write(to: file)
            try await Task.sleep(for: .seconds(seconds))
            try? FileManager.default.removeItem(at: file)
        }
        for style in [UIUserInterfaceStyle.dark, .light] {
            let look = style == .dark ? "dark" : "light"
            for busy in [false, true] {
                let store = AppStore()
                store.drafts[BigChat.chat] = nil
                store.preview(BigChat.snapshot(BigChat.state(messages: 60, busy: busy)))
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
                w.makeKeyAndVisible()
                _ = await Wait.until { self.box(w) != nil }
                try await Task.sleep(for: .seconds(1.5))
                let v = try XCTUnwrap(box(w))
                v.becomeFirstResponder()
                try await Task.sleep(for: .seconds(1.5))
                if busy {
                    try await ready("busy-empty-\(look)")
                    v.insertText(Self.long)
                    try await Task.sleep(for: .seconds(1))
                    try await ready("busy-long-\(look)")
                } else {
                    v.insertText("Can you check why")
                    try await Task.sleep(for: .seconds(1))
                    try await ready("one-\(look)")
                    v.insertText(String(Self.long.dropFirst("Can you check why".count)))
                    try await Task.sleep(for: .seconds(1))
                    try await ready("long-\(look)")
                    let red = UIGraphicsImageRenderer(size: CGSize(width: 60, height: 60)).pngData { UIColor.systemTeal.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 60, height: 60)) }
                    store.draftFiles[BigChat.chat] = [PendingFile(name: "Photo.png", size: red.count, mime: "image/png", preview: UIImage(data: red), state: .ready(Attachment(id: "f_1", name: "Photo.png", size: red.count, mime: "image/png")))]
                    try await Task.sleep(for: .seconds(1))
                    try await ready("file-\(look)")
                    store.draftFiles[BigChat.chat] = nil
                    v.insertText(". " + Self.long + ". " + Self.long)
                    try await Task.sleep(for: .seconds(1))
                    try await ready("max-\(look)")
                    if style == .dark {
                        store.drafts[BigChat.chat] = nil
                        try await Task.sleep(for: .seconds(1))
                        let film = URL(fileURLWithPath: dir).appendingPathComponent("film.ready")
                        try Data().write(to: film)
                        try await Task.sleep(for: .seconds(2))
                        for c in Self.long.prefix(80) { v.insertText(String(c)); try await Task.sleep(for: .milliseconds(90)) }
                        try await Task.sleep(for: .milliseconds(600))
                        for _ in 0..<60 { v.deleteBackward(); try await Task.sleep(for: .milliseconds(90)) }
                        try await Task.sleep(for: .milliseconds(600))
                        v.insertText(Self.long)
                        try await Task.sleep(for: .seconds(1))
                        store.drafts[BigChat.chat] = nil
                        try await Task.sleep(for: .seconds(1))
                        try? FileManager.default.removeItem(at: film)
                    }
                }
                if busy, style == .dark {
                    // The script changes the simulator's text size while this is there.
                    let big = URL(fileURLWithPath: dir).appendingPathComponent("big.size")
                    try Data().write(to: big)
                    try await Task.sleep(for: .seconds(4))
                    try await ready("big-long")
                    store.drafts[BigChat.chat] = "Hi"
                    try await Task.sleep(for: .seconds(1))
                    try await ready("big-one")
                    try? FileManager.default.removeItem(at: big)
                    try await Task.sleep(for: .seconds(4))
                    // On its side.
                    store.drafts[BigChat.chat] = Self.long + ". " + Self.long + ". " + Self.long
                    v.resignFirstResponder()
                    let side = UIWindow(windowScene: scene)
                    side.frame = CGRect(x: 0, y: 0, width: 912, height: 420)
                    side.overrideUserInterfaceStyle = style
                    side.traitOverrides.verticalSizeClass = .compact
                    side.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
                    side.makeKeyAndVisible()
                    try await Task.sleep(for: .seconds(2))
                    let image = UIGraphicsImageRenderer(bounds: side.bounds).image { _ in side.drawHierarchy(in: side.bounds, afterScreenUpdates: true) }
                    try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("side.png"))
                    side.isHidden = true
                }
                v.resignFirstResponder()
                store.drafts[BigChat.chat] = nil
                w.isHidden = true
            }
        }
    }
}
