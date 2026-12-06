import XCTest
@testable import Surfers

/// The PR pages' words and diff, in step with the Mac's app/src/shared/pr-view.ts (test/pr-workspace.test.ts there).
final class PRViewTests: XCTestCase {
    func testParsesADiffAndKeepsARemovedDashLineInsideAHunk() {
        let raw = ["diff --git a/x b/x", "index 1..2", "--- a/x", "+++ b/x", "@@ -3,3 +3,3 @@ f()", " keep", "--- old", "+new", " end"].joined(separator: "\n")
        let lines = PRView.parse(raw)
        XCTAssertEqual(lines.map(\.text), ["@@ -3,3 +3,3 @@ f()", "keep", "-- old", "new", "end"])
        XCTAssertEqual(lines.map(\.oldNo), [nil, 3, 4, nil, 5])
        XCTAssertEqual(lines.map(\.newNo), [nil, 3, nil, 4, 5])
        let c = { (line: Int, side: String) in PrComment(id: side + "\(line)", user: "mia", body: "hm", at: 0, path: "x", line: line, side: side) }
        let notes = [c(4, "new"), c(4, "old")]
        XCTAssertEqual(PRView.comments(at: lines[3], notes).map(\.id), ["new4"])
        XCTAssertEqual(PRView.comments(at: lines[2], notes).map(\.id), ["old4"])
        XCTAssertEqual(PRView.comments(at: lines[0], notes), [])
        // Zebra bands only unchanged lines at odd positions, the same lines as the Mac's zebraRow.
        XCTAssertEqual(lines.map(PRView.zebra), [false, true, false, false, false])
    }

    func testCountsChecksAndSaysHowLongTheyTook() {
        let k = { (s: String) in PrCheck(id: s, name: s, state: s) }
        XCTAssertEqual(PRView.checkCounts([k("fail"), k("running"), k("queued"), k("pass"), k("pass")]), "1 failed · 2 running · 2 passed")
        XCTAssertEqual(PRView.checkCounts([]), "No checks")
        XCTAssertEqual(PrCheck(id: "a", name: "a", state: "pass", startedAt: 0, finishedAt: 41_000).took(), "41s")
        XCTAssertEqual(PrCheck(id: "a", name: "a", state: "running", startedAt: 0).took(now: 65_000), "1m 05s…")
    }

    func testReviewVerdictLikeTheMac() {
        let r = { (u: String, s: String, at: Double) in PrReview(id: u + s, user: u, state: s, at: at) }
        XCTAssertEqual(PRView.verdict([r("mia", "changes", 1), r("al", "approved", 2)]).text, "mia asked for changes")
        XCTAssertEqual(PRView.verdict([r("al", "approved", 1), r("al", "commented", 2)]).tone, "ready")
        XCTAssertEqual(PRView.verdict([]).text, "No reviews yet")
    }

    func testReadsTheMacsDetailsAndChanges() throws {
        let details = #"{"prId":"pr_1","behindBy":4,"checks":[{"id":"55","name":"app tests","state":"fail","job":55}],"reviews":[{"id":"1","user":"mia","state":"changes","at":1}],"comments":[{"id":"9","user":"mia","body":"here","at":1,"path":"a.ts","line":3,"side":"new"}],"at":5}"#
        let d = try JSONDecoder().decode(PrDetails.self, from: Data(details.utf8))
        XCTAssertEqual(d.checks.first?.job, 55)
        XCTAssertEqual(d.behindBy, 4)
        let changes = #"{"source":"copy","taskId":"t_1","folderName":"app","baseBranch":"main","files":[{"path":"src/a.ts","added":2,"removed":1,"status":"M"}],"uncommitted":1}"#
        let c = try JSONDecoder().decode(RepoChanges.self, from: Data(changes.utf8))
        XCTAssertEqual(c.files.map(\.name), ["a.ts"])
        XCTAssertEqual(c.files.map(\.folder), ["src"])
    }

    func testAskCrewWordsMatchTheMac() throws {
        let pr = try JSONDecoder().decode(PullRequest.self, from: Data(#"{"id":"pr_1","taskId":"t_1","folderName":"surfers","number":231,"url":"https://github.com/me/surfers/pull/231","state":"open"}"#.utf8))
        XCTAssertEqual(PRView.Ask.merge(pr), "Merge surfers #231 (https://github.com/me/surfers/pull/231).")
        XCTAssertEqual(PRView.Ask.update(pr, base: "main"), "Update surfers #231 from main and push.")
        XCTAssertEqual(PRView.Ask.answer(pr, user: "mia", body: "Use\n the  cache", path: "a.ts", line: 3), "Answer mia's review on surfers #231 (a.ts:3): \"Use the cache\". Make the change if it's right, and reply on the pull request either way.")
    }
}
