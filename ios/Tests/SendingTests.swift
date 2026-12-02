import XCTest
@testable import Surfers

/// What you send shows in its chat at once, with one tick (P08).
@MainActor
final class SendingTests: XCTestCase {
    func testYourMessageIsDrawnAsItWillBeOnceTheMacHasIt() throws {
        let bot = try XCTUnwrap(AppStore.sendingMessage(id: "s1", "Fix the map", files: [], in: "p:p_a", owner: nil))
        XCTAssertEqual(bot.role, "user")
        XCTAssertEqual(bot.projectId, "p_a")
        XCTAssertNil(bot.taskId)
        XCTAssertEqual(bot.delivery, "queued", "one tick: sent, not read yet")
        let task = try XCTUnwrap(AppStore.sendingMessage(id: "s2", "And the legend", files: [], in: "t:t_a", owner: "p_a"))
        XCTAssertEqual(task.taskId, "t_a")
        XCTAssertEqual(task.projectId, "p_a")
        let thread = try XCTUnwrap(AppStore.sendingMessage(id: "s3", "@Designer go", files: [], in: "th:th_1", owner: "g_1"))
        XCTAssertEqual(thread.threadId, "th_1")
        XCTAssertEqual(thread.groupId, "g_1")
        let post = try XCTUnwrap(AppStore.sendingMessage(id: "s4", "New idea", files: [], in: "g:g_1", owner: nil))
        XCTAssertEqual(post.groupId, "g_1")
    }

    /// With the Mac away a message waits in the outbox, which shows it: it isn't shown twice.
    func testNothingIsShownTwiceWhileTheMacIsAway() {
        let store = AppStore()
        XCTAssertNotEqual(store.reach, .live)
        XCTAssertNil(store.beginSending("Hello", files: [], in: "p:p_a"))
        XCTAssertTrue(store.sending(in: "p:p_a").isEmpty)
    }

    /// A form filled and sent while the Mac sleeps is kept on the phone, to go when it is back (P16).
    func testAFormSentWhileTheMacSleepsIsKept() async throws {
        let store = AppStore()
        defer { FormDrafts.set("f_test", nil) }
        let draft = ["q1": FormDraftAnswer(status: nil, value: .string("Blue"), detail: nil, guess: nil)]
        await store.saveForm("f_test", draft: draft, step: 1)
        XCTAssertEqual(FormDrafts.get("f_test")?.draft, draft, "kept as you type")
        XCTAssertEqual(FormDrafts.get("f_test")?.step, 1)
        let ok = await store.sendForm("f_test", draft: draft)
        XCTAssertTrue(ok, "taken: it goes when the Mac is back")
        XCTAssertEqual(FormDrafts.get("f_test")?.send, true)
        XCTAssertNotNil(store.notice, "says so")
        store.forgetAccount()
        XCTAssertNil(FormDrafts.get("f_test"), "gone on sign-out")
    }

    /// Review of P07: a send that falls back to the outbox keeps its idempotency key, so it can't land twice.
    func testAFallbackSendKeepsItsKey() async {
        let store = AppStore()
        defer { store.forgetAccount() }
        store.enqueueOffline(projectId: "p_a", taskId: nil, text: "Hello", id: "k1")
        store.enqueueOffline(projectId: "p_a", taskId: nil, text: "Hello", id: "k1")
        XCTAssertEqual(store.outbox.map(\.id), ["k1"], "the outbox sends it with the same key, once")
    }
}

/// Pull requests are checked when a task or its list opens, at most once a minute (P23).
final class PRCheckTests: XCTestCase {
    func testAtMostOnceAMinute() {
        let now = Date()
        XCTAssertTrue(AppStore.checksPRs(last: nil, now: now))
        XCTAssertFalse(AppStore.checksPRs(last: now.addingTimeInterval(-20), now: now))
        XCTAssertTrue(AppStore.checksPRs(last: now.addingTimeInterval(-61), now: now))
    }
}
