import SwiftUI
import XCTest
@testable import Surfers

/// Pull request links in replies: which links are one, their colour, the card's rules, and holding one.
@MainActor
final class PrLinkTests: XCTestCase {
    private func ref(_ s: String) -> PrRef? { URL(string: s).flatMap(PrRef.init) }
    private let nine = "https://github.com/me/app/pull/9"

    private func snapshot(_ extra: String) throws -> Snapshot {
        try JSONDecoder().decode(Snapshot.self, from: Data("{\"projects\":[],\"tasks\":[],\"messages\":[],\"notes\":[]\(extra)}".utf8))
    }

    private func card(_ state: String) throws -> PrCard {
        try JSONDecoder().decode(PrCard.self, from: Data("{\"title\":\"fix(filter): a typed value may hold letters of any script\",\"state\":\"\(state)\",\"author\":\"lucassimzq\",\"createdAt\":1000,\"added\":34,\"removed\":3,\"files\":3}".utf8))
    }

    func testWhichLinksArePullRequests() {
        XCTAssertEqual(ref("https://github.com/Me/App/pull/9/files?w=1#diff")?.key, "github:me/app#9")
        XCTAssertEqual(ref("https://bitbucket.org/team/api/pull-requests/3")?.key, "bitbucket:team/api#3")
        for other in ["https://github.com/me/app/issues/9", "https://github.com/me/app/pull/new", "https://github.com.evil.dev/me/app/pull/9", "https://gitlab.com/g/w/-/merge_requests/1"] {
            XCTAssertNil(ref(other), other)
        }
    }

    func testCardHoldsFiveMinutesAndMergedForGood() throws {
        let open = try card("open"), merged = try card("merged")
        XCTAssertTrue(open.fresh(ageMs: PrCard.keepMs - 1, tracked: nil))
        XCTAssertFalse(open.fresh(ageMs: PrCard.keepMs, tracked: nil))
        XCTAssertFalse(open.fresh(ageMs: 0, tracked: .merged))
        XCTAssertTrue(merged.fresh(ageMs: PrCard.keepMs * 1000, tracked: .open))
        // Typed on its own line: older Xcodes can't work out a list that mixes whole numbers and Doubles.
        let days: [Double] = [0, 12.0 / 1440.0, 0.125, 1.3, 3, 40, 70, 400]
        let ages: [String] = days.map { (d: Double) -> String in PrCard.age(0, now: d * 86_400_000) }
        XCTAssertEqual(ages, ["just now", "12 min ago", "3 h ago", "yesterday", "3 days ago", "last month", "2 months ago", "last year"])
    }

    func testColourStartsGreenAndMergedIsFinal() throws {
        let store = AppStore(), r = try XCTUnwrap(ref(nine))
        XCTAssertEqual(store.linkState(r), .open)
        store.prCards.put(try card("closed"), for: r)
        XCTAssertEqual(store.linkState(r), .closed)
        let tracked = #","prs":[{"id":"pr_1","taskId":"t","folderName":"app","number":9,"url":"https://github.com/me/app/pull/9","state":"open"\#(",\"draft\":true")}]"#
        store.preview(try snapshot(tracked))
        XCTAssertEqual(store.linkState(r), .draft)
        store.preview(try snapshot(tracked + #","settings":{"mergedPrs":["github:me/app#9"]}"#))
        XCTAssertEqual(store.linkState(r), .merged)
    }

    /// The icons and the card drawn for real, light and dark; pictures land in SURFERS_SHOTS when it is set.
    func testLinksAndCardDraw() async throws {
        let store = AppStore()
        store.prCards.put(try card("merged"), for: try XCTUnwrap(ref("https://github.com/me/app/pull/8")))
        let text = "[#9](\(nine)) is open and follows [#8](https://github.com/me/app/pull/8).\n\n- [#7](https://github.com/me/app/pull/7) in a list"
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            let root = VStack(alignment: .leading, spacing: 24) {
                ReplyText(text: text, at: 1)
                PrCardView(url: URL(string: "https://github.com/me/app/pull/8")!)
                PrCardView(url: URL(string: nine)!)
            }.padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading).background(Theme.bg)
            w.rootViewController = UIHostingController(rootView: root.environment(store))
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(1))
            XCTAssertEqual(store.prCards.errors["github:me/app#9"], "unreachable", "with no Mac the card says so")
            if let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty {
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("pr-links-\(style == .dark ? "dark" : "light").png"))
            }
            w.isHidden = true
        }
    }

}
