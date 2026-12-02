import WebKit
import XCTest
@testable import Surfers

/// The review of batch 2, against a fake Mac (FakeMac): each test failed before its fix.
@MainActor
final class ReviewFixTests: XCTestCase {
    private let bot = "p_ed10208894b1"
    private let formId = "m_2a96a31d3fd9"

    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle(for: ReviewFixTests.self).url(forResource: "forms-state", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func start(_ mac: FakeMac) async -> AppStore {
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        let store = AppStore()
        store.setReachForTests(.live)
        await store.refresh()
        return store
    }

    override func tearDown() async throws {
        MacAPI.fake = nil
        FormDrafts.set(formId, nil)
    }

    private func answer(_ s: String) -> FormDraftAnswer { FormDraftAnswer(status: nil, value: .string(s), detail: nil, guess: nil) }

    // MARK: P08, shown twice

    /// Seconds your message is in the chat twice: the Mac's copy and the "sending" row.
    private func shownTwice(burst: Double, lag: Int = 0) async throws -> Double {
        let mac = FakeMac(try fixture())
        mac.burst = burst
        mac.changedLag = lag
        let store = await start(mac)
        let key = "p:" + bot
        let project = try XCTUnwrap(store.project(bot))
        mac.onChanged = { Task { @MainActor in store.macSaidForTests("changed") } }
        let text = "Review repro \(UUID().uuidString.prefix(6))"
        let shown = try XCTUnwrap(store.beginSending(text, files: [], in: key))
        let ok = await store.message(project: project, text)
        XCTAssertTrue(ok)
        var finished = false
        Task { @MainActor in
            await store.sent(shown)
            finished = true
        }
        var both = 0.0
        var last = Date()
        let began = Date()
        while !finished, Date().timeIntervalSince(began) < 15 {
            try await Task.sleep(for: .milliseconds(5))
            let now = Date()
            let real = AppStore.mine(store.everything.messages, in: key, words: text) > 0
            let row = store.sending(in: key).contains { $0.message.text == text }
            if real && row { both += now.timeIntervalSince(last) }
            last = now
        }
        XCTAssertEqual(AppStore.mine(store.everything.messages, in: key, words: text), 1, "the Mac's copy is in the chat")
        return both
    }

    func testASentMessageIsNotShownTwice() async throws {
        for (burst, lag) in [(0.0, 0), (0.0, -20), (0.0, 20), (3.0, 0)] {
            let s = try await shownTwice(burst: burst, lag: lag)
            XCTAssertLessThan(s, 0.05, "burst \(burst) s, lag \(lag) ms: your message was in the chat twice for \(Int(s * 1000)) ms")
        }
    }

    func testTheSameWordsSentTwiceQuicklyShowTwice() async throws {
        let mac = FakeMac(try fixture())
        let store = await start(mac)
        let key = "p:" + bot
        let project = try XCTUnwrap(store.project(bot))
        let text = "Same words \(UUID().uuidString.prefix(6))"
        let a = try XCTUnwrap(store.beginSending(text, files: [], in: key))
        let b = try XCTUnwrap(store.beginSending(text, files: [], in: key))
        _ = await store.message(project: project, text)
        await store.refresh()
        XCTAssertEqual(AppStore.mine(store.everything.messages, in: key, words: text), 1)
        XCTAssertEqual(store.sending(in: key).map(\.id), [b], "the first is the Mac's now; the second is still on its way")
        _ = await store.message(project: project, text)
        await store.refresh()
        XCTAssertEqual(AppStore.mine(store.everything.messages, in: key, words: text), 2)
        XCTAssertTrue(store.sending(in: key).isEmpty)
        // One that didn't go: the same words after it wait for one fewer.
        let c = try XCTUnwrap(store.beginSending(text, files: [], in: key))
        let d = try XCTUnwrap(store.beginSending(text, files: [], in: key))
        store.notSent(c)
        _ = await store.message(project: project, text)
        await store.refresh()
        XCTAssertFalse(store.sending(in: key).contains { $0.id == d }, "the one that went is shown once")
        _ = a
    }

    // MARK: P08, killed mid-send

    func testAMessageCutOffByAKillGoesInTheOutbox() throws {
        let store = AppStore()
        let held = try XCTUnwrap(store.hold("  Book the ferry  ", in: "p:" + bot))
        _ = store.hold("Hello group", in: "th:th_1")
        // The app dies here, before the send ends. Next launch:
        let next = AppStore()
        defer {
            next.cancelOutbox(held)
            next.drafts["th:th_1"] = nil
        }
        XCTAssertEqual(next.outbox.first { $0.id == held }?.text, "Book the ferry", "the message waits in the outbox, under its idempotency key")
        XCTAssertEqual(next.drafts["th:th_1"], "Hello group", "with no outbox for a thread, back in its box")
        XCTAssertTrue(AppStore.loadInFlight().isEmpty)
        // A send that ended lets go of it.
        let other = try XCTUnwrap(next.hold("x", in: "p:" + bot))
        next.release(other)
        XCTAssertTrue(AppStore.loadInFlight().isEmpty)
    }

    func testTheHeldKeyIsTheSendsIdempotencyKey() async throws {
        let mac = FakeMac(try fixture())
        let store = await start(mac)
        let project = try XCTUnwrap(store.project(bot))
        let held = try XCTUnwrap(store.hold("Key check", in: "p:" + bot))
        _ = await store.message(project: project, "Key check")
        store.release(held)
        XCTAssertEqual(mac.called("POST", "/messages").last?["idempotencyKey"] as? String, held)
    }

    // MARK: P16

    func testADraftTheMacHasIsNotKeptOrSentAgain() async throws {
        let mac = FakeMac(try fixture())
        let store = await start(mac)
        await store.saveForm(formId, draft: ["name": answer("Lucas")], step: 0)
        XCTAssertEqual(mac.draft(formId)?.keys.sorted(), ["name"])
        XCTAssertNil(FormDrafts.get(formId), "the Mac has it: not kept on the phone")
        mac.setDraft(formId, ["name": ["value": "Lucas"], "phone": ["value": "555 0100"]])
        await store.refresh()
        await store.sendKeptForms()
        XCTAssertEqual(mac.draft(formId)?.keys.sorted(), ["name", "phone"], "what was filled in on the Mac stays")
    }

    func testWaitingAnswersDontGoToAFormAnsweredOnTheMac() async throws {
        let mac = FakeMac(try fixture())
        let store = await start(mac)
        store.setReachForTests(.down)
        _ = await store.sendForm(formId, draft: ["name": answer("Lucas")])
        XCTAssertEqual(FormDrafts.get(formId)?.send, true)
        mac.answerOnMac(formId)
        store.setReachForTests(.live)
        await store.refresh()
        await store.sendKeptForms()
        XCTAssertTrue(mac.called("POST", "/answer").isEmpty, "a second answer would start a turn on the Mac")
        XCTAssertNil(FormDrafts.get(formId))
    }

    func testWaitingAnswersRefusedByTheMacAreDropped() async throws {
        let mac = FakeMac(try fixture())
        let store = await start(mac)
        mac.refuse = ["/answer": 409]
        FormDrafts.set(formId, FormDrafts.Kept(draft: ["name": answer("Lucas")], step: 0, send: true))
        await store.sendKeptForms()
        XCTAssertEqual(mac.called("POST", "/answer").count, 1)
        XCTAssertNil(FormDrafts.get(formId), "a 4xx won't change by sending again")
    }

    func testWaitingAnswersSurviveAStateThatDidNotLoad() async throws {
        let mac = FakeMac(try fixture())
        mac.failState = true
        let store = await start(mac)
        XCTAssertNil(store.form(formId))
        FormDrafts.set(formId, FormDrafts.Kept(draft: ["name": answer("Lucas")], step: 0, send: true))
        await store.sendKeptForms()
        XCTAssertNotNil(FormDrafts.get(formId), "kept until a fresh state can say where the form stands")
        // The state comes: they go.
        mac.failState = false
        await store.refresh()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(mac.called("POST", "/answer").count, 1)
        XCTAssertNil(FormDrafts.get(formId))
    }

    // MARK: P23

    private var oneRoutine: [[String: Any]] {
        [["id": "r_1", "projectId": bot, "name": "Morning job check", "schedule": ["kind": "weekdays", "hour": 9], "enabled": true,
          "runs": [["id": "rr1", "taskId": "t_run", "startedAt": 1, "outcome": "running"]]]]
    }

    func testARunMovingOnAsksForTheRoutinesAgain() throws {
        let r = try JSONDecoder().decode(Routine.self, from: JSONSerialization.data(withJSONObject: oneRoutine[0]))
        let working = RoutineWords.runStatuses([r]) { _ in "working" }
        let ready = RoutineWords.runStatuses([r]) { _ in "ready" }
        XCTAssertNotEqual(working, ready, "the page's reload key changes with the run's task")
    }

    func testRunNowIsPatientAndAnOlderMacIsNotAnError() async throws {
        let mac = FakeMac(try fixture())
        mac.routines = oneRoutine
        let store = await start(mac)
        defer { store.routines = [:] }
        await store.loadRoutines(of: bot)
        let r = try XCTUnwrap(store.routines[bot]?.first)
        _ = await store.runRoutine(r)
        XCTAssertEqual(mac.timeouts("POST", "/run"), [120], "the Mac may make a worktree first")
        mac.routinesStatus = 404
        store.routines = [:]
        await store.loadRoutines(of: bot)
        XCTAssertFalse(store.routinesFailed.contains(bot), "no Try again for a route an older Mac doesn't have")
        XCTAssertTrue(store.routinesMissing)
    }

    // MARK: P15

    func testPagePicturesAreKeptPerLook() {
        XCTAssertNotEqual(ThumbCache.snapKey("f1", dark: true), ThumbCache.snapKey("f1", dark: false))
    }

    func testThePagePictureWaitsForThePageToSettle() async throws {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 200))
        // Still drawing for a second after it loaded (data coming in, a first animation), then still.
        let html = "<body><p id=a>first</p><script>var n=0;var t=setInterval(function(){n++;document.getElementById('a').textContent=n<10?'step '+n:'settled';if(n>=10)clearInterval(t)},100)</script></body>"
        web.loadHTMLString(html, baseURL: nil)
        while web.isLoading { try await Task.sleep(for: .milliseconds(20)) }
        await PageView.Coordinator.settled(web)
        let text = try await web.evaluateJavaScript("document.getElementById('a').textContent") as? String
        XCTAssertEqual(text, "settled", "the picture would be taken before the page's script drew")
    }
}
