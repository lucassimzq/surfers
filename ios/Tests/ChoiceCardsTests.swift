import SwiftUI
import XCTest
@testable import Surfers

/// A reply with several choice cards: a tap on one card holds that pick (tap it again to clear it) and sends nothing,
/// so the other cards keep taking taps; Send sends every pick in one message, as on the Mac.
/// TEST_RUNNER_SURFERS_SHOTS=<dir> also saves the cards in a real window with no pick, one pick and both, light and dark.
@MainActor
final class ChoiceCardsTests: XCTestCase {
    static let two = """
    Two things to settle before I build.

    > [!CHOOSE] 1 · Open task?
    > - C1 · Sidebar rail + avatar on Back: The task's row gets a rail, and Back shows the crew's face. (recommended)
    > - C2 · C1 plus a sheet line: A 2px line down the left edge of the task sheet.

    > [!CHOOSE] 2 · Crew reply bubbles?
    > - D · Cool tint: A faint blue-grey fill on the warm sheet. (recommended)
    > - E · White bubble on a deeper sheet: The chat steps down and bubbles turn white.
    > - F · Messages style: A pure white sheet with grey bubbles.
    """

    func testATapHoldsChangesAndClearsAPick() {
        var picks: [Int: String] = [:]
        picks = ReplyFormat.pick(picks, card: 0, "C1 · Sidebar rail + avatar on Back")
        XCTAssertEqual(picks, [0: "C1 · Sidebar rail + avatar on Back"], "one card's pick leaves the other open")
        picks = ReplyFormat.pick(picks, card: 1, "E · White bubble on a deeper sheet")
        picks = ReplyFormat.pick(picks, card: 1, "D · Cool tint")
        XCTAssertEqual(picks[1], "D · Cool tint", "the newest pick on a card counts")
        picks = ReplyFormat.pick(picks, card: 1, "D · Cool tint")
        XCTAssertNil(picks[1], "tapping a held pick clears it")
    }

    func testSendMakesOneMessageForEveryCard() {
        let cards = ReplyFormat.bubbles(ReplyFormat.blocks(Self.two)).cards
        XCTAssertEqual(cards.count, 2)
        XCTAssertEqual(ReplyFormat.picksText(cards.map(\.question), [0: cards[0].choices[0].text, 1: cards[1].choices[0].text]),
                       "1 · Open task? → C1 · Sidebar rail + avatar on Back\n2 · Crew reply bubbles? → D · Cool tint")
    }

    /// The cards in a real window, light and dark: no pick, one, and both.
    func testShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let states: [(String, [Int: String])] = [
            ("none", [:]),
            ("one", [0: "C1 · Sidebar rail + avatar on Back"]),
            ("both", [0: "C1 · Sidebar rail + avatar on Back", 1: "D · Cool tint"]),
        ]
        for style in [UIUserInterfaceStyle.light, .dark] {
            for (name, picks) in states {
                let w = UIWindow(windowScene: scene)
                w.frame = CGRect(x: 0, y: 0, width: 393, height: 820)
                w.overrideUserInterfaceStyle = style
                let view = ScrollView { ReplyText(text: Self.two, onPick: { _ in }, picks: picks).padding(.horizontal, 16).padding(.top, 20) }
                    .screenBackground()
                    .environment(AppStore())
                w.rootViewController = UIHostingController(rootView: view)
                w.makeKeyAndVisible()
                try await Task.sleep(for: .milliseconds(800))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("choices-\(name)-\(style == .dark ? "dark" : "light").png"))
                w.isHidden = true
            }
        }
    }
}
