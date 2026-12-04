import XCTest
@testable import Surfers

/// Leftovers from the final check of the iPhone list (ios-3).
@MainActor
final class LeftoverTests: XCTestCase {
    private func fixture() throws -> Data {
        let url = try XCTUnwrap(Bundle(for: LeftoverTests.self).url(forResource: "forms-state", withExtension: "json"))
        return try Data(contentsOf: url)
    }

    override func tearDown() async throws {
        MacAPI.fake = nil
    }

    // P06: on a cold start the first fetch waits for the kept state's cursor, so even a relay that answers before the
    // kept state is read asks only for what changed.
    func testTheFirstFetchWaitsForTheKeptCursor() async throws {
        let data = try fixture()
        let mac = FakeMac(try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any]))
        mac.deltaDelay = 0
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        let store = AppStore()
        store.setReachForTests(.live)
        store.kept.save(data, mac: AppStore.fakeMac, cursor: "ep:7", force: true)
        store.kept.settle()
        store.startFromKept(mac: AppStore.fakeMac)
        await store.refresh()
        XCTAssertEqual(mac.deltaPaths.count, 1)
        XCTAssertTrue(mac.deltaPaths.first?.contains("since=ep%3A7") == true, "asked \(mac.deltaPaths.first ?? "nothing"): everything again")
        store.kept.remove()
    }

    // P06: with nothing kept the first fetch goes at once.
    func testWithNothingKeptTheFirstFetchGoesAtOnce() async throws {
        let mac = FakeMac(try XCTUnwrap(JSONSerialization.jsonObject(with: try fixture()) as? [String: Any]))
        mac.deltaDelay = 0
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        let store = AppStore()
        store.kept.remove()
        store.setReachForTests(.live)
        store.startFromKept(mac: AppStore.fakeMac)
        let start = Date()
        await store.refresh()
        XCTAssertLessThan(Date().timeIntervalSince(start), 1, "it didn't wait for a kept state that isn't there")
        XCTAssertEqual(mac.deltaPaths, ["/api/state/delta"])
    }

    // Wording: what the app says calls them crew members, never bots (code, API and ids keep "bot"). Scans every
    // string literal in Sources, interpolations taken out, so a new "bot" in the UI fails here.
    func testNoUserFacingStringSaysBot() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Sources")
        let literal = try NSRegularExpression(pattern: #""((?:\\.|[^"\\])*)""#)
        let interpolation = try NSRegularExpression(pattern: #"\\\((?:[^()]|\([^()]*\))*\)"#)
        let bot = try NSRegularExpression(pattern: #"\b[Bb]ots?\b"#)
        var found: [String] = []
        var files = 0
        let walker = try XCTUnwrap(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        for case let url as URL in walker where url.pathExtension == "swift" {
            files += 1
            let lines = try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n")
            for (n, line) in lines.enumerated() where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                let ns = line as NSString
                for m in literal.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
                    let raw = ns.substring(with: m.range(at: 1))
                    let text = interpolation.stringByReplacingMatches(in: raw, range: NSRange(location: 0, length: (raw as NSString).length), withTemplate: "")
                    // An id or API value ("kind": "bot") is code, not words.
                    if text == "bot" || text == "bots" { continue }
                    if bot.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil {
                        found.append("\(url.lastPathComponent):\(n + 1): \(text)")
                    }
                }
            }
        }
        XCTAssertGreaterThan(files, 50, "read the app's sources")
        XCTAssertEqual(found, [], "say crew member, not bot")
    }

    // Small leftovers: the asleep headline in sentence case; a step's screenshot kept by its task's version.
    func testAsleepHeadlineAndShotKeys() {
        XCTAssertEqual(MacAsleep.headline(nil), "Your \(Desktop.word) is asleep")
        XCTAssertEqual(MacAsleep.headline(" "), "Your \(Desktop.word) is asleep")
        XCTAssertEqual(MacAsleep.headline("Studio"), "Studio is asleep")
        XCTAssertNil(FileCache.key(shot: "t1", path: "shots/a.png", version: nil), "no version: not kept")
        XCTAssertEqual(FileCache.key(shot: "t1", path: "shots/a.png", version: 5), FileCache.key(shot: "t1", path: "shots/a.png", version: 5))
        XCTAssertNotEqual(FileCache.key(shot: "t1", path: "shots/a.png", version: 5), FileCache.key(shot: "t1", path: "shots/a.png", version: 6))
    }

    // A step's screenshot is fetched once, then opened from the phone's file cache.
    func testAStepScreenshotDownloadsOnce() async throws {
        let mac = FakeMac(["projects": []])
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        let store = AppStore()
        let api = try XCTUnwrap(store.api)
        let path = "shots/\(UUID().uuidString).png"
        _ = try await api.shot(task: "t_shot", path: path, version: 42)
        _ = try await api.shot(task: "t_shot", path: path, version: 42)
        XCTAssertEqual(mac.called("GET", "").count, 1, "the second came from the cache")
        FileCache.shared.removeAll()
    }
}

