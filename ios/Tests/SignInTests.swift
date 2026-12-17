import XCTest
@testable import Surfers

/// An AI's sign-in that expired: the phone's card follows the same steps as the Mac's (SignIn.swift).
@MainActor
final class SignInTests: XCTestCase {
    private func agent(_ json: String) throws -> AgentInfo {
        let base = #"{"id":"claude","installed":true,"plan":true,"key":false,"line":"","tone":"","models":[],"modelsFrom":"none","#
        return try JSONDecoder().decode(AgentInfo.self, from: Data((base + json + "}").utf8))
    }

    func testFollowsTheSignInFromExpiredToBackIn() throws {
        XCTAssertEqual(SignIn.stage(nil), .expired, "an older Mac (or not loaded yet) reads as expired")
        XCTAssertEqual(SignIn.stage(try agent(#""ready":false,"expired":"plan""#)), .expired)
        XCTAssertEqual(SignIn.stage(try agent(#""ready":true,"expired":"plan""#)), .expired, "its program still says signed in, but turns failed")
        XCTAssertEqual(SignIn.stage(try agent(#""ready":false,"expired":"plan","waiting":"sign-in""#)), .signing)
        XCTAssertEqual(SignIn.stage(try agent(#""ready":true"#)), .back)
    }

    func testSaysItPlainlyWithTheRightButton() throws {
        let gone = try agent(#""ready":false,"expired":"plan""#)
        XCTAssertEqual(SignIn.title("claude", gone), "Your Claude sign-in expired")
        XCTAssertEqual(SignIn.button("claude", gone), "Sign in on \(Desktop.word)")
        XCTAssertEqual(SignIn.title("claude", try agent(#""ready":true"#)), "You're signed in to Claude again")
        XCTAssertEqual(SignIn.detail("claude", try agent(#""ready":true"#), task: true), "Continue the task from where it stopped?")
        let back = try agent(#""ready":true,"account":{"email":"sam@example.com","org":"Example Studio","plan":"Team plan"}"#)
        XCTAssertEqual(SignIn.detail("claude", back, task: false), "As sam@example.com · Example Studio · Team plan. Send your message again?")
        // A refused key is changed on the Mac: no Sign in button.
        let key = try agent(#""ready":true,"expired":"key""#)
        XCTAssertNil(SignIn.button("claude", key))
        XCTAssertNil(SignIn.button("gemini", nil))
        XCTAssertTrue(SignIn.title("claude", key).contains("didn't accept your API key"))
    }

    func testOlderMacsLeaveTheNewFieldsOut() throws {
        XCTAssertNil(try agent(#""ready":true"#).expired)
        XCTAssertNil(try agent(#""ready":true"#).account)
        let q = try JSONDecoder().decode(Question.self, from: Data(#"{"id":"q","kind":"error","text":"Your Claude sign-in expired.","options":["Continue"],"signIn":"claude"}"#.utf8))
        XCTAssertEqual(q.signIn, "claude")
        let b = try JSONDecoder().decode(AgentBlock.self, from: Data(#"{"agent":"codex","why":"signin"}"#.utf8))
        XCTAssertEqual(b.why, "signin")
    }
}
