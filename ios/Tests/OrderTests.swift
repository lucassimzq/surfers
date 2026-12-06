import XCTest
@testable import Surfers

/// Your own order of projects and bots: the request to the Mac, and keeping it on the phone when the Mac is older.
@MainActor
final class OrderTests: XCTestCase {
    private struct Row: Identifiable { let id: String }
    private func ids(_ xs: [Row]) -> [String] { xs.map(\.id) }

    private func keeper() -> OrderKeeper {
        let name = "order-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return OrderKeeper(defaults: d, key: "projectOrder")
    }

    private func project(_ id: String) throws -> Project {
        let json = #"{"id":"\#(id)","name":"\#(id)","face":"a","lastActivity":0,"lastLine":"","leadBusy":false}"#
        return try JSONDecoder().decode(Project.self, from: Data(json.utf8))
    }

    func testSendsTheWholeOrderToTheMac() async {
        let k = keeper()
        var sent: [(String, String, [String])] = []
        let out = await k.save(["p_b", "p_a"]) { method, path, body in sent.append((method, path, body["ids"] as? [String] ?? [])) }
        XCTAssertEqual(out, .saved)
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent.first?.0, "PUT")
        XCTAssertEqual(sent.first?.1, "/api/projects/order")
        XCTAssertEqual(sent.first?.2, ["p_b", "p_a"])
        XCTAssertNil(k.local, "the Mac keeps it, so nothing is kept here")
    }

    func testKeepsTheOrderHereWhenTheMacIsOlder() async throws {
        let k = keeper()
        let out = await k.save(["p_b", "p_a"]) { _, _, _ in throw APIError(status: 404, message: "Not found") }
        XCTAssertEqual(out, .keptHere)
        XCTAssertEqual(k.local, ["p_b", "p_a"])
        // Home shows it, with projects this phone hasn't seen yet on top.
        let shown = k.apply(try ["p_new", "p_a", "p_b"].map(project))
        XCTAssertEqual(shown.map(\.id), ["p_new", "p_b", "p_a"])
        // Once the Mac has the call, it keeps the order and the phone's copy goes.
        _ = await k.save(["p_a", "p_b"]) { _, _, _ in }
        XCTAssertNil(k.local)
        XCTAssertEqual(k.apply(try ["p_a", "p_b"].map(project)).map(\.id), ["p_a", "p_b"])
    }

    func testOtherFailuresSaySoAndKeepNothing() async {
        let k = keeper()
        let out = await k.save(["p_a"]) { _, _, _ in throw APIError(status: 500, message: "Broke") }
        XCTAssertEqual(out, .failed("Broke"))
        XCTAssertNil(k.local)
    }

    func testOrderMath() {
        let rows = ["a", "b", "c", "d"].map(Row.init)
        XCTAssertEqual(ids(SidebarOrder.byIds(rows, ["c", "x", "a", "c"])), ["c", "a", "b", "d"])
        XCTAssertEqual(SidebarOrder.replacing(["b1", "p1", "b2", "p2"], section: ["p2", "p1"]), ["b1", "p2", "b2", "p1"])
        XCTAssertEqual(SidebarOrder.move(["a", "b", "c"], from: 2, to: 0), ["c", "a", "b"])
        // Four 60 pt rows, 4 pt apart.
        let tops: [CGFloat] = [0, 64, 128, 192], hs: [CGFloat] = [60, 60, 60, 60]
        XCTAssertEqual(SidebarOrder.dropIndex(tops: tops, heights: hs, from: 2, dy: -30), 2)
        XCTAssertEqual(SidebarOrder.dropIndex(tops: tops, heights: hs, from: 2, dy: -40), 1)
        XCTAssertEqual(SidebarOrder.dropIndex(tops: tops, heights: hs, from: 0, dy: 900), 3)
        XCTAssertEqual((0..<4).map { SidebarOrder.shift($0, from: 2, to: 0, step: 64) }, [64, 64, 0, 0])
        XCTAssertEqual((0..<4).map { SidebarOrder.shift($0, from: 0, to: 2, step: 64) }, [0, -64, -64, 0])
        XCTAssertEqual(SidebarOrder.settle(tops: tops, heights: hs, from: 3, to: 0), -192)
        XCTAssertEqual(SidebarOrder.settle(tops: tops, heights: hs, from: 0, to: 2), 128)
    }

    private func group(_ id: String) -> ChatGroup { ChatGroup(id: id, name: id) }

    func testOneMixedListOfBotsAndGroupsLikeTheMac() throws {
        let bots = try ["p_a", "p_b", "p_c"].map(project)
        let groups = [group("g_1"), group("g_2")]
        // No order yet (an older Mac): every group, then every bot.
        XCTAssertEqual(SideOrder.ids(projects: bots, groups: groups, order: nil), ["g_1", "g_2", "p_a", "p_b", "p_c"])
        // Your order, mixed; gone and repeated ids are dropped; ones not in it yet go on top, groups first.
        XCTAssertEqual(SideOrder.ids(projects: bots, groups: groups, order: ["p_b", "g_2", "p_gone", "p_a", "g_2"]), ["g_1", "p_c", "p_b", "g_2", "p_a"])
        XCTAssertEqual(SideOrder.ids(projects: bots, groups: [], order: ["p_c", "p_a", "p_b"]), ["p_c", "p_a", "p_b"])
        XCTAssertEqual(SideOrder.ids(projects: [], groups: [], order: ["p_a"]), [])
        let rows = SideRow.rows(["p_b", "g_1", "nope", "p_a"], projects: bots, groups: groups)
        XCTAssertEqual(rows.map(\.id), ["p_b", "g_1", "p_a"])
        if case .group(let g) = rows[1] { XCTAssertEqual(g.id, "g_1") } else { XCTFail("the group row is a group") }
        XCTAssertEqual(SideOrder.byIds(["g_1", "p_a", "p_b"], ["p_b", "g_1"]), ["p_b", "g_1", "p_a"])
    }

    func testReadsSideOrderAndToleratesAnOlderMac() throws {
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[],"sideOrder":["g_1","p_a"]}"#.utf8))
        XCTAssertEqual(snap.sideOrder, ["g_1", "p_a"])
        XCTAssertNil(try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[]}"#.utf8)).sideOrder)
        XCTAssertNil(try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[],"sideOrder":"odd"}"#.utf8)).sideOrder)
    }

    func testSavesAndKeepsTheMixedList() async throws {
        let k = keeper()
        var sent: [String] = []
        _ = await k.save(["g_1", "p_b", "p_a"]) { _, _, body in sent = body["ids"] as? [String] ?? [] }
        XCTAssertEqual(sent, ["g_1", "p_b", "p_a"], "groups and bots go in one list")
        // An older Mac: kept here, and new ids (bots or groups) go on top.
        _ = await k.save(["p_b", "g_1", "p_a"]) { _, _, _ in throw APIError(status: 404, message: "Not found") }
        XCTAssertEqual(k.apply(ids: ["g_new", "g_1", "p_a", "p_b"]), ["g_new", "p_b", "g_1", "p_a"])
    }

    func testLatestFirstPinsAndExcludesHiddenBots() throws {
        func bot(_ id: String, at: Double, pinned: Double? = nil, hidden: Bool = false, computer: String? = nil) throws -> Project {
            var parts = [
                "\"id\":\"\(id)\"", "\"name\":\"\(id)\"", "\"face\":\"a\"",
                "\"lastActivity\":\(at)", "\"lastLine\":\"\"", "\"leadBusy\":false",
            ]
            if let pinned { parts.append("\"pinnedAt\":\(pinned)") }
            if hidden { parts.append("\"hiddenFromSidebar\":true") }
            if let computer { parts.append("\"computer\":\"\(computer)\"") }
            return try JSONDecoder().decode(Project.self, from: Data("{\(parts.joined(separator: ","))}".utf8))
        }
        let bots = [
            try bot("p_old", at: 100),
            try bot("p_new", at: 500),
            try bot("p_pin2", at: 50, pinned: 20),
            try bot("p_hidden", at: 999, hidden: true),
            try bot("p_ego", at: 200, computer: "mac:browser"),
            try bot("p_box", at: 200, computer: "local:vm1"),
        ]
        let groups = [
            ChatGroup(id: "g_pin1", name: "g_pin1", lastActivity: 10, pinnedAt: 10),
            ChatGroup(id: "g_tie", name: "g_tie", lastActivity: 200),
        ]
        let rows = SideOrder.latestFirst(projects: bots, groups: groups)
        XCTAssertEqual(rows.map(\.id), ["g_pin1", "p_pin2", "p_new", "g_tie", "p_ego", "p_box", "p_old"])
        // Ego Lite ("mac:browser") is not a VNC sandbox.
        XCTAssertFalse(bots[4].hasSandbox)
        XCTAssertTrue(bots[5].hasSandbox)
        XCTAssertFalse(bots[0].hasSandbox)
    }

    func testRunShowsAtEndSkipsHiddenCards() throws {
        let json = """
        [
          {"id":"m1","role":"run","text":"","at":1000,"projectId":"p1","run":{"live":true,"startedAt":1000,"phases":[{"title":"Starting task","state":"live","steps":[]}]}},
          {"id":"m2","role":"card","text":"","at":1001,"projectId":"p1","cardTaskId":"t1"}
        ]
        """
        let msgs = try JSONDecoder().decode([Message].self, from: Data(json.utf8))
        XCTAssertFalse(msgs.runShowsAtEnd)
        XCTAssertTrue(msgs.runShowsAtEnd(hidden: ["m2"]))
    }
}
