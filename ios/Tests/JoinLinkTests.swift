import XCTest
@testable import Surfers

/// The QR code in the Mac's Setup opens surfers://join?c=<code>: only that link joins, and only with a code that looks right.
final class JoinLinkTests: XCTestCase {
    /// 32 base64url characters, the length the relay makes.
    private let code = "Ab3_-xYz09Ab3_-xYz09Ab3_-xYz09Q_"

    private func read(_ s: String) -> String? { URL(string: s).flatMap(JoinLink.code(from:)) }

    func testReadsTheAppLink() {
        XCTAssertEqual(code.count, 32)
        XCTAssertEqual(read("surfers://join?c=\(code)"), code)
        XCTAssertEqual(read("SURFERS://JOIN?c=\(code)"), code)
        XCTAssertEqual(read("surfers://join?x=1&c=\(code)"), code)
        XCTAssertEqual(read("surfers://join#c=\(code)"), code)
    }

    func testReadsTheRelayPage() {
        XCTAssertEqual(read("https://relay.example.com/join#c=\(code)"), code)
        XCTAssertEqual(read("https://relay.example.com/join?c=\(code)"), code)
        XCTAssertEqual(read("http://localhost:8787/join#c=\(code)"), code)
        XCTAssertNil(read("https://relay.example.com/other#c=\(code)"))
    }

    /// Sign-in callbacks come back on the same scheme and must be left alone.
    func testLeavesOtherLinksAlone() {
        XCTAssertNil(read("surfers://signin?c=\(code)"))
        XCTAssertNil(read("surfers://auth/done?flow=abc"))
        XCTAssertNil(read("surfers://join"))
        XCTAssertNil(read("surfers://join?code=\(code)"))
        XCTAssertNil(read("mailto:someone@example.com"))
    }

    func testChecksTheCode() {
        XCTAssertNil(read("surfers://join?c="))
        XCTAssertNil(read("surfers://join?c=short"))
        XCTAssertNil(read("surfers://join?c=" + String(repeating: "a", count: 19)))
        XCTAssertEqual(read("surfers://join?c=" + String(repeating: "a", count: 20)), String(repeating: "a", count: 20))
        XCTAssertEqual(read("surfers://join?c=" + String(repeating: "a", count: 64)), String(repeating: "a", count: 64))
        XCTAssertNil(read("surfers://join?c=" + String(repeating: "a", count: 65)))
        // Base64 with + and / is not base64url; neither are spaces or letters outside ASCII.
        XCTAssertNil(read("surfers://join?c=Ab3+xYz09Ab3/xYz09Ab3_xYz09Ab3_xY"))
        XCTAssertNil(read("surfers://join?c=Ab3%20xYz09Ab3_xYz09Ab3_xYz09Ab3_x"))
        XCTAssertNil(read("surfers://join?c=%C3%A9b3_xYz09Ab3_xYz09Ab3_xYz09Ab3"))
    }

    func testValid() {
        XCTAssertTrue(JoinLink.valid(code))
        XCTAssertFalse(JoinLink.valid(""))
        XCTAssertFalse(JoinLink.valid(String(repeating: "=", count: 32)))
    }
}
