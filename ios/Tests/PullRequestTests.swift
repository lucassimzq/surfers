import XCTest
@testable import Surfers

/// The PR status the phone shows, in the Mac's order: purple merged, grey closed, not opened or draft,
/// red a failed check or conflicts, amber checks running or waiting for review, green ready to merge.
final class PullRequestTests: XCTestCase {
    private func pr(_ extra: String = "", state: String = "open") throws -> PullRequest {
        let json = #"{"id":"pr_1","taskId":"t_1","folderName":"slowjar","number":214,"url":"https://github.com/o/slowjar/pull/214","state":"\#(state)""# + extra + "}"
        return try JSONDecoder().decode(PullRequest.self, from: Data(json.utf8))
    }

    /// The pill goes straight to the only pull request there is.
    func testTheOnlyOneOpensStraightAway() throws {
        func copy(_ folder: String, _ changed: String = #"["a.ts"]"#) throws -> WorktreeRef {
            try JSONDecoder().decode(WorktreeRef.self, from: Data(#"{"path":"/x","folderName":"\#(folder)","changed":\#(changed)}"#.utf8))
        }
        let one = try pr()
        XCTAssertEqual(PrsPill.only([one], [])?.id, one.id)
        XCTAssertEqual(PrsPill.only([one], [try copy("slowjar"), try copy("site", "[]")])?.id, one.id)
        XCTAssertNil(PrsPill.only([one], [try copy("slowjar"), try copy("site")]), "the other repo's changes are in no pull request yet")
        XCTAssertNil(PrsPill.only([one, one], []))
        XCTAssertNil(PrsPill.only([], []))
    }

    /// One Merge: work with an open pull request is merged there, not from the task's menu too.
    func testMergeHereIsOnlyForWorkWithNoPullRequest() throws {
        let review: ReviewView = try JSONDecoder().decode(ReviewView.self, from: Data(#"{"taskId":"t_1","summary":"","repos":[{"folderName":"slowjar","baseBranch":"main","merged":false,"files":[{"path":"a.ts","added":1,"removed":0}]}]}"#.utf8))
        XCTAssertTrue(RepoPlan(review: review, prs: []).mergesHere)
        XCTAssertFalse(RepoPlan(review: review, prs: [try pr()]).mergesHere)
        XCTAssertTrue(RepoPlan(review: review, prs: [try pr(state: "closed")]).mergesHere)
    }

    func testReadsMergeableWithAndWithoutTheField() throws {
        XCTAssertNil(try pr().mergeable)
        XCTAssertNil(try pr(#","mergeable":null"#).mergeable)
        XCTAssertEqual(try pr(#","mergeable":"clean""#).mergeable, .clean)
        XCTAssertEqual(try pr(#","mergeable":"conflicts""#).mergeable, .conflicts)
        XCTAssertEqual(try pr(#","mergeable":"blocked""#).mergeable, .blocked)
        XCTAssertEqual(try pr(#","mergeable":"unknown""#).mergeable, .unknown)
        XCTAssertEqual(try pr(#","mergeable":"unstable""#).mergeable, .unknown)
    }

    func testStateWithAPullRequestWithoutMergeableStillReads() throws {
        let json = #"{"projects":[],"tasks":[],"messages":[],"notes":[],"prs":[{"id":"pr_1","taskId":"t_1","folderName":"slowjar","number":3,"url":"https://github.com/o/s/pull/3","state":"open","checks":"pass"}]}"#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snap.prs.map(\.statusWord), ["Ready to merge"])
    }

    func testMergedIsPurpleAndTheRestOfDoneAndDraftStayGrey() throws {
        for (state, word, tone) in [("merged", "Merged", "merged"), ("closed", "Closed", "quiet"), ("untracked", "PR not created yet", "quiet")] {
            let p = try pr(#","checks":"pass","mergeable":"clean""#, state: state)
            XCTAssertEqual(p.statusWord, word)
            XCTAssertEqual(p.tone, tone)
            XCTAssertFalse(p.isReady)
        }
        let draft = try pr(#","draft":true,"checks":"fail","mergeable":"conflicts""#)
        XCTAssertEqual(draft.statusWord, "Draft")
        XCTAssertEqual(draft.tone, "quiet")
    }

    func testOrderOfTheOpenStates() throws {
        let cases: [(String, String, String)] = [
            (#","checks":"fail","mergeable":"conflicts""#, "Needs a fix", "fail"),
            (#","checks":"pending","mergeable":"conflicts""#, "Has conflicts", "fail"),
            (#","checks":"pending","mergeable":"blocked""#, "Checks running", "wait"),
            (#","checks":"pass","mergeable":"blocked""#, "Waiting for review", "wait"),
            (#","checks":"pass","mergeable":"clean""#, "Ready to merge", "ready"),
            (#","checks":"none","mergeable":"unknown""#, "Ready to merge", "ready"),
            (#","checks":"pass""#, "Ready to merge", "ready"),
            ("", "Ready to merge", "ready"),
        ]
        for (extra, word, tone) in cases {
            let p = try pr(extra)
            XCTAssertEqual(p.statusWord, word, extra)
            XCTAssertEqual(p.tone, tone, extra)
            XCTAssertEqual(p.isReady, tone == "ready", extra)
        }
    }

    func testPillNamesOnePullRequestAndCountsSeveral() throws {
        let open = try pr(state: "open"), merged = try pr(state: "merged"), untracked = try pr(state: "untracked")
        let failing = try pr(#","checks":"fail""#)
        func says(_ prs: [PullRequest]) -> String { let s = PullRequest.pillSays(prs); return "\(s.main) | \(s.note) | \(s.tone)" }
        XCTAssertEqual(says([open, merged]), "PR #214 | Ready to merge | ready")
        XCTAssertEqual(says([untracked]), "PR #214 | PR not created yet | quiet")
        XCTAssertEqual(says([merged]), "PR #214 | Merged | merged")
        XCTAssertEqual(says([open, open, failing]), "3 PRs | 1 failing | fail")
        XCTAssertEqual(says([open, open]), "2 PRs | 2 ready | ready")
        XCTAssertEqual(says([merged, merged]), "2 PRs | Merged | merged")
        XCTAssertEqual(PullRequest.pillTone([merged]), "merged")
    }


    func testNextCardDropsStepsNamingAMergedPullRequest() throws {
        let steps = [
            NextStep(label: "Merge PR #214", line: "Merge the Next.js monorepo into main", recommended: true),
            NextStep(label: "Deploy to Vercel"),
            NextStep(label: "Fix issue #12"),
        ]
        XCTAssertEqual(NextStep.live(steps, prs: [try pr(state: "open")]), steps)
        let left = NextStep.live(steps, prs: [try pr(state: "merged")])
        XCTAssertEqual(left.map(\.label), ["Deploy to Vercel", "Fix issue #12"])
        XCTAssertEqual(left.map(\.recommended), [true, false])
    }
}
