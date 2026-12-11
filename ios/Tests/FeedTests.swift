import XCTest
@testable import Surfers

/// The feed's rules (Sources/Model/Feed.swift): who gets a face and a name, what a task's pills count, and the thread
/// or task each chat keeps open.
final class FeedTests: XCTestCase {
    private func msgs(_ json: String) throws -> [Message] {
        try JSONDecoder().decode([Message].self, from: Data(json.utf8))
    }

    func testHeadsGoOverTheFirstOfEachSendersRun() throws {
        let m = try msgs(#"""
        [{"id":"u1","projectId":"p","role":"user","text":"a","at":0},
         {"id":"u2","projectId":"p","role":"user","text":"b","at":1000},
         {"id":"a1","projectId":"p","role":"assistant","text":"c","at":2000},
         {"id":"c1","projectId":"p","role":"card","text":"","at":3000},
         {"id":"s1","projectId":"p","role":"system","text":"Stopped","at":4000},
         {"id":"a2","projectId":"p","role":"assistant","text":"d","at":5000},
         {"id":"a3","projectId":"p","role":"assistant","text":"e","at":700000}]
        """#)
        XCTAssertEqual(Feed.heads(m), ["u1", "a1", "a2", "a3"])
        // A stamp starts a new run.
        XCTAssertEqual(Feed.heads(m, stamps: [1]), ["u1", "u2", "a1", "a2", "a3"])
    }

    /// A crew talk (ask_crew): the asking side is the bot's own, the asked side stands alone with no face over it.
    func testCrewTalkDecodesAndOnlyTheAskingSideGetsAFace() throws {
        let m = try msgs(#"""
        [{"id":"k1","projectId":"aus","role":"talk","text":"Asked Job Searcher: Role?","at":0,
          "talk":{"id":"talk_1","side":"asker","fromId":"aus","fromName":"Trip Planner","toId":"job","toName":"Job Searcher","ask":"Role?","answer":"iOS engineer","state":"answered","doneAt":14000}},
         {"id":"k2","projectId":"job","role":"talk","text":"Trip Planner asked: Role?","at":0,
          "talk":{"id":"talk_1","side":"asked","fromId":"aus","fromName":"Trip Planner","toId":"job","toName":"Job Searcher","ask":"Role?","state":"asking"}},
         {"id":"k3","projectId":"job","role":"talk","text":"broken","at":0,"talk":{"side":1}}]
        """#)
        XCTAssertEqual(m[0].talk?.answer, "iOS engineer")
        XCTAssertEqual(m[1].talk?.state, "asking")
        XCTAssertNil(m[2].talk, "a talk of the wrong shape doesn't break the chat")
        XCTAssertEqual(Feed.sender(m[0]), .bot)
        XCTAssertNil(Feed.sender(m[1]))
    }

    /// A hand-off (hand_to_crew) decodes its kind and tasks; one waiting in a bot chat waits for you.
    func testCrewHandOffDecodesAndWaitsForYou() throws {
        let m = try msgs(#"""
        [{"id":"h1","projectId":"jobs","role":"talk","text":"Handed to Job Applier: Apply","at":0,
          "talk":{"id":"talk_2","kind":"hand","side":"asker","fromId":"jobs","fromName":"Job Searcher","toId":"apply","toName":"Job Applier","ask":"Apply","state":"waiting"}},
         {"id":"h2","projectId":"apply","role":"talk","text":"Job Searcher handed over: Apply","at":0,
          "talk":{"id":"talk_2","kind":"hand","side":"asked","fromId":"jobs","fromName":"Job Searcher","toId":"apply","toName":"Job Applier","ask":"Apply","state":"working","taskIds":["t1"]}}]
        """#)
        XCTAssertEqual(m[0].talk?.isHand, true)
        XCTAssertEqual(m[0].talk?.waitsForYou, true)
        XCTAssertEqual(m[1].talk?.taskIds, ["t1"])
        XCTAssertEqual(m[1].talk?.waitsForYou, false)
    }

    func testCountsTakeOneArtifactPerTitle() throws {
        let task = try JSONDecoder().decode(AgentTask.self, from: Data(#"{"id":"t","projectId":"p","title":"T","brief":"","model":"","effort":"medium","status":"working","busy":true,"line":"","createdAt":1,"updatedAt":1,"checklist":[{"text":"a","done":true},{"text":"b","done":false}]}"#.utf8))
        let m = try msgs(#"""
        [{"id":"x1","projectId":"p","taskId":"t","role":"artifact","text":"Page","at":1},
         {"id":"x2","projectId":"p","taskId":"t","role":"artifact","text":"Page","at":2},
         {"id":"x3","projectId":"p","taskId":"t","role":"image","text":"","at":3},
         {"id":"x4","projectId":"p","taskId":"other","role":"image","text":"","at":4}]
        """#)
        let c = WorkCounts.of(tasks: [task], messages: m, prs: [])
        XCTAssertEqual(c.artifacts, 1)
        XCTAssertEqual(c.images, 1)
        XCTAssertEqual(c.done, 1)
        XCTAssertEqual(c.total, 2)
        XCTAssertFalse(c.isEmpty)
    }

    func testOpenThreadIsKeptUntilYouGoBackFromIt() {
        var map: [String: Route] = [:]
        // Open group g, then its thread.
        map = OpenMemory.update(map, old: [.group("g")], new: [.group("g"), .thread("t")])
        XCTAssertEqual(map["g"], .thread("t"))
        // Jump Home (or anywhere else) with it open: kept.
        map = OpenMemory.update(map, old: [.group("g"), .thread("t")], new: [])
        XCTAssertEqual(map["g"], .thread("t"))
        // Opening g again opens the thread too.
        XCTAssertEqual(OpenMemory.reopen(map, old: [], new: [.group("g")]), [.group("g"), .thread("t")])
        // Back from the thread to the group closes it.
        map = OpenMemory.update(map, old: [.group("g"), .thread("t")], new: [.group("g")])
        XCTAssertNil(map["g"])
        XCTAssertNil(OpenMemory.reopen(map, old: [], new: [.group("g")]))
    }

    func testOpenTaskPerBotSurvivesARestart() {
        let d = UserDefaults(suiteName: "feed-tests")!
        d.removePersistentDomain(forName: "feed-tests")
        let map = OpenMemory.update([:], old: [.project("p")], new: [.project("p"), .task("t1")])
        OpenMemory.save(map, d)
        XCTAssertEqual(OpenMemory.load(d), ["p": .task("t1")])
    }

    @MainActor
    func testNoticeStaysLongEnoughToRead() {
        XCTAssertEqual(NoticeBar.seconds("Couldn't send"), 4)
        XCTAssertEqual(NoticeBar.seconds(String(repeating: "x", count: 100)), 8)
        XCTAssertEqual(NoticeBar.seconds(String(repeating: "x", count: 400)), 10)
    }
}

/// The pill row under a thread: rows break the same way when measured and placed, so a pill never drops onto the
/// "5 replies" line under it.
final class FlowRowTests: XCTestCase {
    private let pills = [CGSize(width: 92, height: 22), CGSize(width: 44, height: 22), CGSize(width: 44, height: 22), CGSize(width: 50, height: 22)]

    func testFitsOnOneRowAtItsOwnWidth() {
        let width = 92 + 44 + 44 + 50 + 5 * 3.0
        XCTAssertEqual(FlowRow.rows(pills, width: width, spacing: 5).count, 1)
    }

    func testAFractionNarrowerFromRoundingStillOneRow() {
        let width = 92 + 44 + 44 + 50 + 5 * 3.0 - 0.33
        XCTAssertEqual(FlowRow.rows(pills, width: width, spacing: 5).count, 1)
    }

    func testWrapsWhenReallyTooNarrow() {
        let rows = FlowRow.rows(pills, width: 150, spacing: 5)
        XCTAssertEqual(rows.map { $0.items.map(\.0) }, [[0, 1], [2, 3]])
    }
}
