import XCTest
@testable import Surfers

/// The task's card while a request it passed on waits for its bot's AI, the same cases as the Mac's
/// app/test/handoff-wait.test.ts.
final class HandoffWaitTests: XCTestCase {
    private let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 11, hour: 14))!
    private var at: Double { (now.timeIntervalSince1970 + 100 * 60) * 1000 }

    func testOffersTheTasksOwnAIFirstAndNeverOneThatIsOut() {
        XCTAssertEqual(HandoffWait.alts(blocked: "claude", ready: ["claude", "gemini", "codex"], usage: [:], prefer: "codex", now: now), ["codex", "gemini"])
        var limited = PlanUsage()
        limited.limitedUntil = at
        XCTAssertEqual(HandoffWait.alts(blocked: "claude", ready: ["claude", "gemini", "codex"], usage: ["gemini": limited], prefer: nil, now: now), ["codex"])
        XCTAssertEqual(HandoffWait.alts(blocked: "claude", ready: ["claude"], usage: [:], prefer: "claude", now: now), [])
    }

    func testSaysUntilWhenAndWhatTheTapDoes() {
        let c = HandoffWait.copy(lead: "Surfers Dev", block: AgentBlock(agent: "claude", why: "limit", resetAt: at), alt: "codex", now: now)
        XCTAssertEqual(c.title, "Surfers Dev is waiting on Claude")
        XCTAssertEqual(c.body, "Claude hit its usage limit. Your request is saved and goes to Surfers Dev by itself at \(HandoffWait.resetWords(at, now: now)), or run Surfers Dev on ChatGPT now.")
        XCTAssertEqual(HandoffWait.copy(lead: "Surfers Dev", block: AgentBlock(agent: "claude", why: "limit"), alt: nil, now: now).body, "Claude hit its usage limit. Your request is saved and goes to Surfers Dev by itself once Claude can take it.")
        XCTAssertEqual(HandoffWait.copy(lead: "Surfers Dev", block: AgentBlock(agent: "claude", why: "signin"), alt: "codex", now: now).title, "Surfers Dev's Claude sign-in expired")
        XCTAssertTrue(HandoffWait.resetWords(at + 24 * 3600_000, now: now).hasSuffix(" on Saturday"))
    }

    func testDecodesTheWaitAndTheRequests() throws {
        let json = """
        {"id":"m1","projectId":"p1","taskId":"t1","role":"system","text":"Passed to Surfers Dev: Fix it","at":1,
         "handoff":{"kind":"passed","wait":{"agent":"claude","why":"limit","resetAt":\(at)}}}
        """
        let m = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        XCTAssertEqual(m.handoff?.kind, "passed")
        XCTAssertEqual(m.handoff?.wait?.why, "limit")
        let block = try JSONDecoder().decode(AgentBlock.self, from: Data(#"{"agent":"claude","why":"limit","requests":[{"taskId":"t1","title":"Install"}]}"#.utf8))
        XCTAssertEqual(block.requests, [BlockRequest(taskId: "t1", title: "Install")])
        // An older Mac's shape still reads.
        XCTAssertNil(try JSONDecoder().decode(AgentBlock.self, from: Data(#"{"agent":"claude","why":"off"}"#.utf8)).requests)
    }
}
