import XCTest
@testable import Surfers

/// The four statuses (the stored "done" reads Resolved), the board's one line per card, and where artifact cards sit.
final class TaskLooksTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private var nowMs: Double { now.timeIntervalSince1970 * 1000 }

    private func task(_ status: String, line: String = "", extra: String = "", created: Double? = nil, updated: Double? = nil) throws -> AgentTask {
        let c = created ?? nowMs - 5 * 60_000
        let u = updated ?? nowMs - 60_000
        let json = #"{"id":"t","projectId":"p","title":"T","brief":"b","model":"m","effort":"medium","busy":false,"#
            + #""line":"\#(line)","createdAt":\#(c),"updatedAt":\#(u),"status":"\#(status)""# + extra + "}"
        return try JSONDecoder().decode(AgentTask.self, from: Data(json.utf8))
    }

    private func pr(_ state: String, number: Int? = 111, checks: String? = "pass", mergeable: String? = nil) throws -> PullRequest {
        var json = #"{"id":"r","taskId":"t","folderName":"app","url":"u","state":"\#(state)""#
        if let number { json += #","number":\#(number)"# }
        if let checks { json += #","checks":"\#(checks)""# }
        if let mergeable { json += #","mergeable":"\#(mergeable)""# }
        return try JSONDecoder().decode(PullRequest.self, from: Data((json + "}").utf8))
    }

    private func message(_ id: String, _ role: String, _ text: String = "") -> Message {
        try! JSONDecoder().decode(Message.self, from: Data(#"{"id":"\#(id)","projectId":"p","role":"\#(role)","text":"\#(text)","at":1}"#.utf8))
    }

    // MARK: Status

    func testStatusWordsWithDoneReadingResolved() {
        XCTAssertEqual(["working", "needs", "ready", "done"].map(Words.status), ["Working", "Needs you", "Ready", "Resolved"])
        XCTAssertEqual(Words.status("paused"), "paused")
    }

    func testStatusKindKeepsTheStoredValue() {
        XCTAssertEqual(StatusKind("done"), .resolved)
        XCTAssertEqual(StatusKind.resolved.raw, "done")
        XCTAssertNil(StatusKind("resolved"), "the Mac never sends resolved")
        for kind in StatusKind.allCases { XCTAssertEqual(StatusKind(kind.raw), kind) }
        XCTAssertEqual(BoardLook.columns.map(\.word), ["Working", "Needs you", "Ready", "Resolved"])
    }

    // MARK: Board

    func testWorkingSaysWhatItDoesInPlainWords() throws {
        XCTAssertEqual(BoardLook.meta(try task("working", line: "Editing the route planner"), prs: [], now: now).text, "Editing the route planner")
    }

    func testWorkingLeavesOutCommandsAndPathsForTheTime() throws {
        for raw in ["Ran `npm test`", "$ git push", "Editing src/ui/app.tsx", "npm ci && npm test"] {
            XCTAssertEqual(BoardLook.meta(try task("working", line: raw), prs: [], now: now).text, "5 min ago", raw)
        }
        XCTAssertEqual(BoardLook.meta(try task("working"), prs: [], now: now), BoardLook.Meta(text: "5 min ago", symbol: "timer", spoken: "Started"))
    }

    func testNeedsYouShowsTheQuestionShortened() throws {
        let long = "Should I also move the stop list into its own screen, or keep it in the planner where people already look for it?"
        let t = try task("needs", extra: #","question":{"id":"q","kind":"question","text":"\#(long)","options":[]}"#)
        let text = BoardLook.meta(t, prs: [], now: now).text
        XCTAssertTrue(text.hasSuffix("…"))
        XCTAssertLessThanOrEqual(text.count, 71)
        XCTAssertTrue(long.hasPrefix(String(text.dropLast())))
        let perm = try task("needs", extra: #","question":{"id":"q","kind":"permission","text":"Run `npm publish`?","options":[]}"#)
        XCTAssertEqual(BoardLook.meta(perm, prs: [], now: now).text, "Run npm publish?")
        XCTAssertEqual(BoardLook.meta(try task("needs"), prs: [], now: now).text, "Waiting for you")
    }

    func testReadyShowsThePrChipGreenOnlyWhenReadyToMerge() throws {
        let ready = BoardLook.meta(try task("ready"), prs: [try pr("open")], now: now)
        XCTAssertEqual(ready, BoardLook.Meta(text: "#111 ready to merge", ready: true))
        let running = BoardLook.meta(try task("ready"), prs: [try pr("open", checks: "pending")], now: now)
        XCTAssertEqual(running, BoardLook.Meta(text: "#111 checks running", ready: false))
        // One that needs a fix wins, as on the PRs pill, and the card says there are several.
        let both = BoardLook.meta(try task("ready"), prs: [try pr("open", number: 7, checks: "fail"), try pr("open")], now: now)
        XCTAssertEqual(both, BoardLook.Meta(text: "2 PRs · 1 failing", ready: false, fail: true))
        XCTAssertEqual(BoardLook.meta(try task("ready"), prs: [try pr("open", number: 31, checks: "pending"), try pr("open", number: 215, checks: "fail")], now: now).text, "2 PRs · 1 failing")
        XCTAssertEqual(BoardLook.meta(try task("ready"), prs: [try pr("open", number: 7, checks: "fail")], now: now), BoardLook.Meta(text: "#7 needs a fix", fail: true))
        // Running before ready.
        XCTAssertEqual(BoardLook.meta(try task("ready"), prs: [try pr("open"), try pr("open", number: 9, checks: "pending")], now: now).text, "2 PRs · checks running")
        XCTAssertEqual(BoardLook.meta(try task("ready"), prs: [try pr("untracked", number: nil)], now: now).text, "PR not created yet")
        XCTAssertEqual(BoardLook.meta(try task("ready"), prs: [try pr("untracked", number: nil), try pr("untracked", number: nil)], now: now).text, "2 PRs · 2 not created yet")
        XCTAssertEqual(BoardLook.meta(try task("ready"), prs: [], now: now), BoardLook.Meta(text: "1 min ago", symbol: "eye", spoken: "Ready for review"))
    }

    func testSettledReadySaysMergedClosedOrFinished() throws {
        let merged = try task("ready", extra: #","settled":{"kind":"merged","at":1}"#)
        let prs = [try pr("merged", number: 51), try pr("merged", number: 47), try pr("merged", number: 48)]
        XCTAssertEqual(BoardLook.meta(merged, prs: prs, now: now), BoardLook.Meta(text: "Merged #47 #48 #51", symbol: "arrow.triangle.merge", spoken: "Merged"))
        XCTAssertEqual(BoardLook.meta(merged, prs: prs + [try pr("merged", number: 60)], now: now).text, "Merged #48 #51 #60 +1")
        // A follow-up PR still open wins over the merged ones.
        XCTAssertEqual(BoardLook.meta(merged, prs: prs + [try pr("open", number: 52)], now: now).text, "#52 ready to merge")
        XCTAssertEqual(BoardLook.meta(try task("ready", extra: #","settled":{"kind":"closed","at":1}"#), prs: [], now: now), BoardLook.Meta(text: "Closed", symbol: "xmark.circle", spoken: "Closed without merging"))
        XCTAssertEqual(BoardLook.meta(try task("ready", extra: #","settled":{"kind":"finished","at":1}"#), prs: [], now: now), BoardLook.Meta(text: "Finished", symbol: "checkmark.circle", spoken: "Finished, nothing to merge"))
        // A settled field in a shape this phone doesn't know is dropped, not a broken snapshot.
        XCTAssertNil(try task("ready", extra: #","settled":"merged""#).settled)
    }

    func testResolvedSaysHowItEnded() throws {
        let yesterday = nowMs - 86_400_000
        XCTAssertEqual(BoardLook.meta(try task("done", updated: yesterday), prs: [try pr("merged")], now: now), BoardLook.Meta(text: "yesterday", symbol: "arrow.triangle.merge", spoken: "Merged"))
        let mergedHere = try task("done", extra: #","worktrees":[{"path":"/x","merged":true}]"#, updated: yesterday)
        XCTAssertEqual(BoardLook.meta(mergedHere, prs: [], now: now).label, "Merged, yesterday")
        XCTAssertEqual(BoardLook.meta(try task("done", updated: nowMs - 1000), prs: [try pr("closed")], now: now), BoardLook.Meta(text: "today", symbol: "xmark.circle", spoken: "Closed"))
        XCTAssertEqual(BoardLook.meta(try task("done", updated: yesterday), prs: [], now: now), BoardLook.Meta(text: "yesterday", symbol: "checkmark.circle", spoken: "Resolved"))
    }

    func testNextStepsGetTheMacsIcons() {
        XCTAssertEqual(NextIcon.of("Merge PR #12"), "arrow.triangle.merge")
        XCTAssertEqual(NextIcon.of("Open a pull request"), "arrow.triangle.pull")
        XCTAssertEqual(NextIcon.of("Take screenshots"), "camera")
        XCTAssertEqual(NextIcon.of("Add a test for empty lists"), "flask")
        XCTAssertNil(NextIcon.of("Deploy to Vercel"))
    }

        func testShortenCutsAtAWord() {
        XCTAssertEqual(BoardLook.shorten("Short one"), "Short one")
        XCTAssertEqual(BoardLook.shorten("First line\nSecond line"), "First line")
        XCTAssertEqual(BoardLook.shorten("one two three four", max: 10), "one two…")
    }

    // MARK: Artifacts in a chat

    func testArtifactsShowAfterTheirTurnsLastReply() {
        let chat = [
            message("u1", "user"), message("r1", "run"), message("a1", "artifact", "Mock"), message("m1", "assistant"),
            message("m2", "assistant"), message("c1", "card"),
            message("u2", "user"), message("m3", "assistant"),
        ]
        XCTAssertEqual(ChatTurns.arrange(chat).map(\.id), ["u1", "r1", "m1", "m2", "a1", "c1", "u2", "m3"])
    }

    func testArtifactWithoutAReplyYetStaysAtTheTurnsEnd() {
        let chat = [message("u1", "user"), message("a1", "artifact", "Mock"), message("r1", "run")]
        XCTAssertEqual(ChatTurns.arrange(chat).map(\.id), ["u1", "r1", "a1"])
    }

    func testAnUpdatedArtifactShowsOnceAtTheNewestTurn() {
        let chat = [
            message("u1", "user"), message("a1", "artifact", "Mock"), message("m1", "assistant"),
            message("u2", "user"), message("a2", "artifact", "Mock"), message("b1", "artifact", "Report"), message("m2", "assistant"),
        ]
        XCTAssertEqual(ChatTurns.arrange(chat).map(\.id), ["u1", "m1", "u2", "m2", "a2", "b1"])
        XCTAssertEqual(ChatTurns.version(of: chat[4], in: chat), 2)
        XCTAssertEqual(ChatTurns.version(of: chat[5], in: chat), 1)
        // The stored order is left alone.
        XCTAssertEqual(chat.map(\.id), ["u1", "a1", "m1", "u2", "a2", "b1", "m2"])
    }

    func testArtifactCardMetaLine() {
        XCTAssertEqual(ArtifactWords.meta(kind: .html, version: 2, at: nowMs - 10_000, now: now), "Page · v2 · just now")
        XCTAssertEqual(ArtifactWords.meta(kind: .markdown, version: 1, at: nowMs - 10 * 60_000, now: now), "Document · 10 min ago")
    }
}
