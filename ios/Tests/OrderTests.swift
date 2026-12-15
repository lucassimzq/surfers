import UIKit
import XCTest
@testable import Surfers

/// Home's order of bots and groups: the Mac's sideOrder, and latest worked first with pins on top.
@MainActor
final class OrderTests: XCTestCase {
    func testReadsSideOrderAndToleratesAnOlderMac() throws {
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[],"sideOrder":["g_1","p_a"]}"#.utf8))
        XCTAssertEqual(snap.sideOrder, ["g_1", "p_a"])
        XCTAssertNil(try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[]}"#.utf8)).sideOrder)
        XCTAssertNil(try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[],"sideOrder":"odd"}"#.utf8)).sideOrder)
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

    // MARK: Home's Pinned block and swipes

    private func crew(_ id: String, at: Double, pinned: Double? = nil, muted: Bool = false) throws -> Project {
        var parts = ["\"id\":\"\(id)\"", "\"name\":\"\(id)\"", "\"face\":\"a\"", "\"lastActivity\":\(at)", "\"lastLine\":\"\"", "\"leadBusy\":false"]
        if let pinned { parts.append("\"pinnedAt\":\(pinned)") }
        if muted { parts.append("\"muted\":true") }
        return try JSONDecoder().decode(Project.self, from: Data("{\(parts.joined(separator: ","))}".utf8))
    }

    func testHomeHasPinnedAndLatestHeadingsOnlyWithPins() throws {
        let bots = [try crew("p_a", at: 100), try crew("p_b", at: 300), try crew("p_pin", at: 5, pinned: 2)]
        let groups = [ChatGroup(id: "g_pin", name: "g", lastActivity: 1, pinnedAt: 1)]
        let items = SideOrder.items(SideOrder.latestFirst(projects: bots, groups: groups))
        XCTAssertEqual(items.map(\.id), ["heading:Pinned", "g_pin", "p_pin", "heading:Latest", "p_b", "p_a"])
        XCTAssertEqual(Set(items.map(\.id)).count, items.count, "one id each, so rows glide when a pin moves them")

        // Nothing pinned: the list as it always was, no headings.
        let plain = SideOrder.items(SideOrder.latestFirst(projects: Array(bots.prefix(2)), groups: []))
        XCTAssertEqual(plain.map(\.id), ["p_b", "p_a"])
        // Everything pinned: no empty "Latest" under it.
        let all = SideOrder.items(SideOrder.latestFirst(projects: [bots[2]], groups: groups))
        XCTAssertEqual(all.map(\.id), ["heading:Pinned", "g_pin", "p_pin"])
        XCTAssertEqual(SideOrder.items([]), [])
    }

    func testSwipesOfferPinThenReadAndMute() throws {
        let plain = SideRow.bot(try crew("p_a", at: 1))
        let pinned = SideRow.bot(try crew("p_b", at: 1, pinned: 5, muted: true))
        let group = SideRow.group(ChatGroup(id: "g", name: "g"))
        XCTAssertEqual(HomeSwipe.leading(plain), .pin)
        XCTAssertEqual(HomeSwipe.leading(pinned), .unpin)
        XCTAssertEqual(HomeSwipe.leading(group), .pin, "groups pin too")
        // From the right: Mark as read first (the full swipe) when something is new, then Mute for a crew member.
        XCTAssertEqual(HomeSwipe.trailing(plain, unread: 2), [.read, .mute])
        XCTAssertEqual(HomeSwipe.trailing(plain, unread: 0), [.mute])
        XCTAssertEqual(HomeSwipe.trailing(pinned, unread: 0), [.unmute])
        XCTAssertEqual(HomeSwipe.trailing(group, unread: 1), [.read], "a group has no mute")
        XCTAssertEqual(HomeSwipe.trailing(group, unread: 0), [])
        // One short word and a filled symbol each, and none of them the same.
        let every: [HomeSwipe] = [.pin, .unpin, .read, .mute, .unmute]
        XCTAssertEqual(Set(every.map(\.word)).count, every.count)
        XCTAssertEqual(Set(every.map(\.symbol)).count, every.count)
        for a in every {
            XCTAssertLessThanOrEqual(a.word.count, 6, a.word)
            XCTAssertNotNil(UIImage(systemName: a.symbol), a.symbol)
        }
    }

    func testHomeRowsKeepGroksRhythm() {
        // The owner's pick (2026-12-15): 48pt faces, words starting 82pt in, rows 80pt apart.
        XCTAssertEqual(HomeRowLook.side + HomeRowLook.face + HomeRowLook.gap, 82)
        XCTAssertEqual(HomeRowLook.face + 2 * HomeRowLook.vertical + HomeRowLook.between, 80)
    }

    func testRunShowsAtEndSkipsHiddenCards() throws {
        let json = """
        [
          {"id":"m1","role":"run","text":"","at":1000,"projectId":"p1","run":{"live":true,"startedAt":1000,"phases":[{"title":"Starting task","state":"live","steps":[]}]}},
          {"id":"m2","role":"card","text":"","at":1001,"projectId":"p1","cardTaskId":"t1"}
        ]
        """
        let msgs = try JSONDecoder().decode([Message].self, from: Data(json.utf8))
        // A card is nobody speaking (RunAtEnd.quietRoles): hidden or drawn, the run still ends the chat.
        XCTAssertTrue(msgs.runShowsAtEnd)
        XCTAssertTrue(msgs.runShowsAtEnd(hidden: ["m2"]))
        // Hidden messages are skipped whatever their role.
        let said = try JSONDecoder().decode([Message].self, from: Data(json.replacingOccurrences(of: #""role":"card""#, with: #""role":"assistant""#).utf8))
        XCTAssertFalse(said.runShowsAtEnd)
        XCTAssertTrue(said.runShowsAtEnd(hidden: ["m2"]))
    }
}
