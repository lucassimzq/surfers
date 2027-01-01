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
        AppStore.fakeMac = "d_fake"
        AppStore.fakeOthers = []
    }

    private func payload(from mac: String = "") throws -> Push.Payload {
        try XCTUnwrap(Push.Payload([Push.key: ["kind": "ready", "projectId": "p_cards", "taskId": "t_part", "id": "n_1", "mac": mac]]))
    }

    func testAReplyWaitsToKnowWhereItBelongs() async throws {
        mac.deltaDelay = 1
        let said = Task { await store.perform(.say(project: "p_cards", task: "t_part", text: "Yes please"), from: try payload()) }
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertTrue(mac.called("POST", "/messages").isEmpty, "connected, but the state isn't in")
        XCTAssertEqual(store.outbox.map(\.text), ["Yes please"], "on disk from the start")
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

    /// With the Mac asleep they wait in the chat they belong to, where you can take them back. Then nothing was said.
    func testWhatWaitsIsInItsChat() async throws {
        await store.refresh()
        store.setReachForTests(.down)
        let said = Task { await store.perform(.say(project: "p_cards", task: "t_part", text: "Yes please"), from: try payload()) }
        try await Task.sleep(for: .milliseconds(300))
        let item = try XCTUnwrap(store.outbox.first)
        XCTAssertEqual(item.key, "th:th_1")
        store.cancelOutbox(item.id)
        let went = try await said.value
        XCTAssertFalse(went)
        XCTAssertTrue(mac.called("POST", "/messages").isEmpty)
    }

    /// The app opens on what it showed last, with the Mac asleep: what you said from a notification is in its chat.
    func testWhatWasSaidBeforeTheAppKnewAnythingFindsItsChat() async throws {
        store.enqueueOffline(projectId: "p_cards", taskId: "t_part", text: "Yes please", id: "k_1", unplaced: true, mac: "d_fake")
        XCTAssertEqual(store.outbox.first?.key, "t:t_part")
        await store.refresh()
        XCTAssertEqual(store.outbox.first?.key, "th:th_1")
        XCTAssertTrue(mac.called("POST", "/messages").isEmpty)
    }

    /// Two to a crew member that is gone: what can be copied is both.
    func testEverythingForAChatThatIsGoneCanBeCopied() async throws {
        mac.refuse = ["/api/projects/p_gone/messages": 404]
        store.enqueueOffline(projectId: "p_gone", taskId: nil, text: "First", id: "k_1", mac: "d_fake")
        store.enqueueOffline(projectId: "p_gone", taskId: nil, text: "Second", id: "k_2", mac: "d_fake")
        await store.flushOutbox()
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertEqual(store.shown?.copy, "First\nSecond")
    }

    /// The app was only put away: what it shows is from before the crew started on this.
    func testWhatThePhoneShowedLastIsNotAskedAboutNewWork() async throws {
        await store.refresh()
        mac.change { s in
            var tasks = s["tasks"] as? [[String: Any]] ?? []
            var new = tasks[0]
            new["id"] = "t_new"
            tasks.append(new)
            s["tasks"] = tasks
        }
        let went = await store.perform(.say(project: "p_cards", task: "t_new", text: "Go on"), from: try payload())
        XCTAssertTrue(went)
        XCTAssertEqual(mac.called("POST", "/api/threads/th_1/messages").map { $0["text"] as? String }, ["@Cards Go on"])
    }

    /// A task deleted since: its words come back, and what waits behind them still goes.
    func testOneThatCanNeverGoHoldsUpNothing() async throws {
        store.enqueueOffline(projectId: "p_cards", taskId: "t_gone", text: "About that", id: "k_1", unplaced: true)
        store.enqueueOffline(projectId: "p_movie", taskId: nil, text: "Any good films?", id: "k_2")
        await store.flushOutbox()
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertEqual(store.drafts["p:p_cards"], "About that")
        XCTAssertEqual(mac.called("POST", "/api/projects/p_movie/messages").count, 1)
        // One for your other computer waits for that one, and isn't in the way.
        AppStore.fakeOthers = ["d_other"]
        store.restoreOutbox(OfflineOutboxItem(id: "k_other", projectId: "p_far", text: "Ship it", createdAt: 1, mac: "d_other"), at: 0)
        // The same for one written in a chat that is gone by the time the Mac is back. A refusal alone isn't that.
        mac.refuse = ["/api/tasks/t_part/messages": 404]
        store.enqueueOffline(projectId: "p_cards", taskId: "t_part", text: "And this", id: "k_3")
        await store.flushOutbox()
        XCTAssertEqual(store.outbox.map(\.id), ["k_other", "k_3"], "its chat is still there")
        mac.change { $0["tasks"] = [] as [[String: Any]] }
        store.enqueueOffline(projectId: "p_movie", taskId: nil, text: "Or a series?", id: "k_4")
        await store.flushOutbox()
        XCTAssertEqual(store.outbox.map(\.id), ["k_other"])
        XCTAssertEqual(store.drafts["p:p_cards"], "And this\nAbout that")
        XCTAssertEqual(store.shown?.kind, .error)
        XCTAssertEqual(mac.called("POST", "/api/projects/p_movie/messages").count, 2)
        // That computer leaves the account: what was for it holds on to nothing either.
        AppStore.fakeOthers = []
        mac.refuse = ["/api/projects/p_far/messages": 404]
        await store.flushOutbox()
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertEqual(store.shown?.copy, "Ship it", "no chat left to put it in")
    }

    /// The Mac says no to one (its group has nobody left, say): it stays in its chat with what came after it there, and
    /// the other chats' messages go.
    func testOneTheMacSaysNoToHoldsUpOnlyItsChat() async throws {
        await store.refresh()
        mac.refuse = ["/api/projects/p_cards/messages": 400]
        for (id, project) in [("k_1", "p_cards"), ("k_2", "p_cards"), ("k_3", "p_movie")] {
            store.enqueueOffline(projectId: project, taskId: nil, text: "Words of \(id)", id: id)
        }
        await store.flushOutbox()
        XCTAssertEqual(store.outbox.map(\.id), ["k_1", "k_2"])
        XCTAssertEqual(mac.called("POST", "/api/projects/p_cards/messages").count, 1, "in the order you wrote them")
        XCTAssertEqual(mac.called("POST", "/api/projects/p_movie/messages").count, 1)
        XCTAssertEqual(store.shown?.kind, .error)
        // Said once, not each time it is tried.
        store.say(nil)
        await store.flushOutbox()
        XCTAssertNil(store.shown)
        // While you change it, it doesn't go with its old words. Then it goes at once, and what waited behind it follows.
        mac.refuse = [:]
        store.change(waiting: "k_1")
        await store.flushOutbox()
        XCTAssertEqual(store.outbox.map(\.id), ["k_1", "k_2"])
        store.editOutbox("k_1", text: "Other words")
        store.change(waiting: nil)
        for _ in 0..<40 where !store.outbox.isEmpty { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertEqual(mac.called("POST", "/api/projects/p_cards/messages").suffix(2).compactMap { $0["text"] as? String }, ["Other words", "Words of k_2"])
        // A clock that is off says nothing about the message.
        XCTAssertFalse(APIError(status: 400, message: "This request is too old. Check that the clocks on your phone and your Mac are set automatically.").refusal)
    }

    /// Cut short by iOS closing the app: it still is for the computer it was going to.
    func testASendCutShortKeepsItsComputer() async throws {
        await store.refresh()
        _ = store.hold("Book the ferry", in: "p:p_cards")
        AppStore.fakeMac = "d_other"
        let next = AppStore()
        XCTAssertEqual(next.outbox.map(\.mac), ["d_fake"])
        next.forgetAccount()
    }

    /// From your other computer: this one is not asked, and the words wait for that one.
    func testWordsForYourOtherComputerWaitForIt() async throws {
        await store.refresh()
        AppStore.fakeOthers = ["d_other"]
        let start = Date()
        let went = await store.perform(.say(project: "p_cards", task: "t_part", text: "Yes please"), from: try payload(from: "d_other"))
        XCTAssertFalse(went)
        XCTAssertLessThan(Date().timeIntervalSince(start), 3, "nothing to wait for")
        XCTAssertEqual(store.outbox.map(\.mac), ["d_other"])
        XCTAssertTrue(mac.called("POST", "/messages").isEmpty)
        // You switch to it.
        AppStore.fakeMac = "d_other"
        AppStore.fakeOthers = ["d_fake"]
        await store.flushOutbox()
        XCTAssertEqual(mac.called("POST", "/api/threads/th_1/messages").map { $0["text"] as? String }, ["@Cards Yes please"])
        XCTAssertTrue(store.outbox.isEmpty)
    }

    /// You pick the other computer while this one is asked where the words belong: its answer says nothing about them.
    func testPickingAnotherComputerMeanwhileLosesNothing() async throws {
        mac.deltaDelay = 0.5
        await store.refresh()
        store.enqueueOffline(projectId: "p_cards", taskId: "t_gone", text: "About that", id: "k_1", unplaced: true)
        store.enqueueOffline(projectId: "p_movie", taskId: nil, text: "Any good films?", id: "k_2")
        let flush = Task { await store.flushOutbox() }
        try await Task.sleep(for: .milliseconds(200))
        AppStore.fakeMac = "d_other"
        AppStore.fakeOthers = ["d_fake"]
        await flush.value
        XCTAssertEqual(store.outbox.map(\.id), ["k_1", "k_2"])
        XCTAssertTrue(store.drafts.isEmpty)
        XCTAssertTrue(mac.called("POST", "/messages").isEmpty)
    }
}
