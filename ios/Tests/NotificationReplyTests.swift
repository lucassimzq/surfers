import XCTest
@testable import Surfers

/// Words typed on a notification go where they belong, also when the phone hears of the task only after that.
@MainActor
final class NotificationReplyTests: XCTestCase {
    private var mac = FakeMac([:])
    private var store = AppStore()

    /// Cards works on its part of a thread of the group Family trip, in a task nobody sees.
    override func setUp() async throws {
        var state = SideShotsTests.state()
        state["threads"] = [["id": "th_1", "groupId": "g_trip", "title": "Flights", "createdAt": 1, "lastActivity": 2]]
        state["tasks"] = [["id": "t_part", "projectId": "p_cards", "threadId": "th_1", "title": "Flights", "brief": "", "model": "", "effort": "medium",
                           "status": "ready", "busy": false, "line": "", "createdAt": 1, "updatedAt": 2]]
        mac = FakeMac(state)
        let mac = mac
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        store = AppStore()
        store.forgetAccount()
        store.setReachForTests(.live)
    }

    override func tearDown() async throws {
        store.forgetAccount()
        MacAPI.fake = nil
    }

    private func payload() throws -> Push.Payload {
        try XCTUnwrap(Push.Payload([Push.key: ["kind": "ready", "projectId": "p_cards", "taskId": "t_part", "id": "n_1"]]))
    }

    func testAReplyWaitsToKnowWhereItBelongs() async throws {
        let said = Task { await store.perform(.say(project: "p_cards", task: "t_part", text: "Yes please"), from: try payload()) }
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertTrue(mac.called("POST", "/messages").isEmpty, "connected, but the state isn't in")
        await store.refresh()
        let went = try await said.value
        XCTAssertTrue(went)
        XCTAssertEqual(mac.called("POST", "/api/threads/th_1/messages").map { $0["text"] as? String }, ["@Cards Yes please"])
        XCTAssertTrue(mac.called("POST", "/api/tasks/t_part/messages").isEmpty, "that chat shows nowhere")
    }

    /// Typed with the Mac asleep, about a task the phone never heard of: kept, and placed before it goes.
    func testKeptWordsArePlacedWhenTheMacIsBack() async throws {
        store.enqueueOffline(projectId: "p_cards", taskId: "t_part", text: "Yes please", id: "k_1", unplaced: true)
        await store.flushOutbox()
        XCTAssertTrue(store.outbox.isEmpty)
        let sent = mac.called("POST", "/api/threads/th_1/messages")
        XCTAssertEqual(sent.map { $0["text"] as? String }, ["@Cards Yes please"])
        XCTAssertEqual(sent.first?["idempotencyKey"] as? String, "k_1")
    }

    func testWordsTheMacRefusesWaitInTheBox() async throws {
        await store.refresh()
        mac.refuse = ["/api/threads/th_1/messages": 400]
        let went = await store.perform(.say(project: "p_cards", task: "t_part", text: "Yes please"), from: try payload())
        XCTAssertFalse(went)
        XCTAssertEqual(store.drafts["th:th_1"], "Yes please")
    }
}
