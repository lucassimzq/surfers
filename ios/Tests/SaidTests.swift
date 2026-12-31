import XCTest
@testable import Surfers

/// The words' way into the box, with the same cases as the Mac (app/test/fixtures/said.json).
final class SaidTests: XCTestCase {
    private struct Cases: Decodable {
        struct Spell: Decodable { let said: String, crew: [String]?, also: [String]?, `is`: String }
        struct Fit: Decodable { let before: String, said: String, after: String, names: [String]?, `is`: String }
        let spell: [Spell], fit: [Fit]
    }

    func testReadsLikeTheMac() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../app/test/fixtures/said.json")
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: file))
        XCTAssertGreaterThan(cases.spell.count + cases.fit.count, 15)
        for c in cases.spell { XCTAssertEqual(Said.spell(c.said, crew: c.crew ?? [], also: c.also ?? []), c.is, c.said) }
        for c in cases.fit { XCTAssertEqual(Said.fit(before: c.before, said: c.said, after: c.after, names: c.names ?? []), c.is, "\(c.before)|\(c.said)|\(c.after)") }
    }

    func testJoinsSettledAndLiveWords() {
        XCTAssertEqual(Said.join("Open it,", "then stop"), "Open it, then stop")
        XCTAssertEqual(Said.join("你好。", "再见"), "你好。再见")
        XCTAssertEqual(Said.join("", "then"), "then")
    }
}
