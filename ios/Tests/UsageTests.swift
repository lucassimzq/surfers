import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// Plan usage on the phone: in Settings behind your face on Home and in each chat's ⋯ menu, never in the message box.
@MainActor
final class UsageTests: XCTestCase {
    private let now = Date()
    private var soon: Double { now.timeIntervalSince1970 * 1000 + 2 * 3_600_000 }
    private var past: Double { now.timeIntervalSince1970 * 1000 - 60_000 }

    private func snap(_ usage: String) throws -> Snapshot {
        try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[],"usage":\#(usage)}"#.utf8))
    }

    func testReadsGroupLimitsAndModelWindows() throws {
        let s = try snap(#"{"antigravity":{"models":[{"name":"Gemini","pct":40,"window":"session","resetsAt":\#(soon)},{"name":"Claude & GPT","pct":90}],"limits":[{"name":"Claude & GPT models","until":\#(soon)},{"name":"Old","until":\#(past)}]}}"#)
        let u = try XCTUnwrap(s.usage["antigravity"])
        XCTAssertEqual(u.models?.map(\.title), ["This session, Gemini", "This week, Claude & GPT"])
        XCTAssertEqual(u.activeLimits(now).map(\.name), ["Claude & GPT models"])
        // A group limit only warns; the AI itself isn't limited.
        XCTAssertEqual(u.state(now), .ok)
        // No session or week: the Settings row shows the fullest model limits.
        XCTAssertEqual(u.summary(now).map(\.name), ["Claude & GPT", "Gemini"])
        XCTAssertEqual(u.headline(now), 90)
    }

    func testOddLimitsDontDropTheRest() throws {
        let s = try snap(#"{"claude":{"session":{"pct":42},"limits":"surprise"}}"#)
        let u = try XCTUnwrap(s.usage["claude"])
        XCTAssertNil(u.limits)
        XCTAssertEqual(u.session?.pct, 42)
    }

    func testMenuWords() throws {
        let s = try snap(#"{"claude":{"session":{"pct":42,"resetsAt":\#(soon)},"week":{"pct":67}},"codex":{"week":{"pct":20},"limitedUntil":\#(soon)},"grok":{}}"#)
        XCTAssertEqual(UsageWords.menu(try XCTUnwrap(s.usage["claude"]), now: now), "Plan usage · 67%")
        XCTAssertEqual(UsageWords.menu(try XCTUnwrap(s.usage["codex"]), now: now), "Plan usage · limit reached")
        // A window that has reset counts as unused.
        let reset = try snap(#"{"claude":{"session":{"pct":95,"resetsAt":\#(past)},"week":{"pct":30}}}"#)
        XCTAssertEqual(UsageWords.menu(try XCTUnwrap(reset.usage["claude"]), now: now), "Plan usage · 30%")
        XCTAssertEqual(try XCTUnwrap(s.usage["claude"]).summary(now).map(\.name), ["Session", "Week"])
        // An AI with nothing reported gets no row and no menu item.
        XCTAssertFalse(try XCTUnwrap(s.usage["grok"]).hasNumbers)
    }

    func testSettingsOrder() throws {
        let s = try snap(#"{"gemini":{"week":{"pct":1}},"codex":{"week":{"pct":2}},"claude":{"week":{"pct":3}},"grok":{}}"#)
        // Connected AIs first, in the Mac's order, then the rest by name. Empty ones are left out.
        XCTAssertEqual(s.usageAgents(ready: ["claude", "codex"]), ["claude", "codex", "gemini"])
        XCTAssertEqual(try snap("{}").usageAgents(ready: ["claude"]), [])
    }

    // MARK: Views in a real window

    private func shot(_ w: UIWindow, _ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }

    private func window<V: View>(_ view: V) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.overrideUserInterfaceStyle = .dark
        w.rootViewController = UIHostingController(rootView: view)
        w.makeKeyAndVisible()
        return w
    }

    private var sample: String {
        #"{"claude":{"session":{"pct":42,"resetsAt":\#(soon)},"week":{"pct":67,"resetsAt":\#(soon + 86_400_000 * 3)},"models":[{"name":"Opus","pct":81,"resetsAt":\#(soon + 86_400_000 * 3)}],"checkedAt":\#(past)},"codex":{"session":{"pct":8},"week":{"pct":23}}}"#
    }

    func testSettingsRowWords() throws {
        let s = try snap(sample)
        XCTAssertEqual(UsageWords.row("claude", try XCTUnwrap(s.usage["claude"]), now: now), "Claude plan, Session 42 percent, Week 67 percent")
        let out = try snap(#"{"codex":{"week":{"pct":100},"limitedUntil":\#(soon)}}"#)
        XCTAssertTrue(UsageWords.row("codex", try XCTUnwrap(out.usage["codex"]), now: now).hasPrefix("ChatGPT plan, limit reached, back at "))
    }

    /// Settings and the sheet draw in a real window with plan numbers, and Settings stays as before without them.
    func testSettingsAndSheetDraw() async throws {
        let store = AppStore()
        store.preview(try snap(sample))
        let rows = try window(UsageGroupRows(agents: ["claude", "codex"]).environment(store))
        try await Task.sleep(for: .seconds(0.5))
        let rowSize = rows.rootViewController!.view.sizeThatFits(CGSize(width: 390, height: 2000))
        XCTAssertGreaterThan(rowSize.height, 100, "two rows with bars")
        rows.isHidden = true

        let settings = try window(SettingsSheet().environment(store))
        try await Task.sleep(for: .seconds(1.5))
        shot(settings, "usage-settings")
        settings.isHidden = true

        let sheet = try window(UsageSheet(agent: "claude").environment(store).screenBackground())
        try await Task.sleep(for: .seconds(1))
        shot(sheet, "usage-sheet")
        sheet.isHidden = true
    }
}
