import XCTest
@testable import Surfers

/// What the app says back after a tap (Sources/Model/Feedback.swift): the line at the bottom and its kind, a pick on
/// its way, Send with a file that didn't attach, a message taken out of the queue, and how registering for
/// notifications went.
@MainActor
final class FeedbackTests: XCTestCase {
    // MARK: The line at the bottom

    func testAPlainLineIsInfoAndAFailureIsAnError() {
        let store = AppStore()
        XCTAssertNil(store.shown)
        store.notice = "Copied"
        XCTAssertEqual(store.shown?.kind, .info)
        XCTAssertNil(store.shown?.symbol, "no mark before a plain line")
        store.fail("Can't reach Studio")
        XCTAssertEqual(store.notice, "Can't reach Studio")
        XCTAssertEqual(store.shown?.kind, .error)
        XCTAssertNotNil(store.shown?.symbol, "a failure carries the warning mark")
        // The next plain line isn't an error any more.
        store.notice = "Sent to the crew"
        XCTAssertEqual(store.shown?.kind, .info)
        store.notice = nil
        XCTAssertNil(store.shown)
    }

    func testEachLineIsItsOwnSoTheSameWordsShowAgain() {
        let store = AppStore()
        store.fail("Couldn't send")
        let first = store.shown?.id
        store.fail("Couldn't send")
        XCTAssertNotEqual(store.shown?.id, first, "said again, it gets its own time on screen")
    }

    func testALineWithUndoRunsItAndStaysLongEnoughToReach() {
        let store = AppStore()
        var undone = 0
        store.say("Removed from the queue") { undone += 1 }
        XCTAssertEqual(store.shown?.kind, .info)
        store.shown?.undo?()
        XCTAssertEqual(undone, 1)
        XCTAssertEqual(Notice.seconds("Removed"), 4)
        XCTAssertEqual(Notice.seconds("Removed", undo: true), 6)
        XCTAssertEqual(Notice.seconds(String(repeating: "x", count: 400), undo: true), 10)
    }

    // MARK: A pick on its way

    func testAPickLocksItsChatUntilItEnds() {
        var lock = PickLock()
        XCTAssertNil(lock.pick(in: "t:a"))
        XCTAssertTrue(lock.begin("Option A", in: "t:a"))
        XCTAssertEqual(lock.pick(in: "t:a"), "Option A")
        XCTAssertFalse(lock.begin("Option A", in: "t:a"), "a second tap is dropped")
        XCTAssertFalse(lock.begin("Option B", in: "t:a"), "and so is a tap on another option")
        XCTAssertEqual(lock.pick(in: "t:a"), "Option A")
        // Another chat is its own.
        XCTAssertTrue(lock.begin("Yes", in: "p:b"))
        lock.end(in: "t:a")
        XCTAssertNil(lock.pick(in: "t:a"))
        XCTAssertEqual(lock.pick(in: "p:b"), "Yes")
        XCTAssertTrue(lock.begin("Option B", in: "t:a"), "given back, it takes taps again")
    }

    func testATappedPickIsSentOnceAndGivenBackWhenItFails() async {
        let store = AppStore()
        var sends = 0
        let done = expectation(description: "the send ended")
        store.pick("Option A", in: "t:a") {
            sends += 1
            // A second tap while the first is on its way.
            store.pick("Option A", in: "t:a") { sends += 1; return true }
            XCTAssertEqual(store.picking(in: "t:a"), "Option A")
            done.fulfill()
            return false
        }
        XCTAssertEqual(store.picking(in: "t:a"), "Option A", "locked from the tap")
        await fulfillment(of: [done], timeout: 2)
        for _ in 0..<20 where store.picking(in: "t:a") != nil { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(sends, 1)
        XCTAssertNil(store.picking(in: "t:a"), "a send that failed gives the card back")
    }

    // MARK: Send with a file that didn't attach

    private func file(_ state: PendingFile.State, source: Bool = false) -> PendingFile {
        var f = PendingFile(name: "a.jpg", size: 10, mime: "image/jpeg")
        f.state = state
        if source { f.source = PickedFile(data: Data([1]), name: "a.jpg", mime: "image/jpeg") }
        return f
    }

    func testSendAsksOnlyWhenAFileFailed() throws {
        let ready = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"f1","name":"a.jpg"}"#.utf8))
        XCTAssertEqual(AttachGate.failed([]), 0)
        XCTAssertEqual(AttachGate.failed([file(.ready(ready)), file(.uploading)]), 0)
        XCTAssertEqual(AttachGate.failed([file(.ready(ready)), file(.failed("Bigger than 30 MB."))]), 1)
        XCTAssertEqual(AttachGate.failed([file(.failed("x")), file(.failed("y"))]), 2)
    }

    func testRetryIsOfferedOnlyForAFileStillHere() {
        XCTAssertFalse(AttachGate.canRetry([file(.failed("Bigger than 30 MB."))]), "over a limit: trying again can't help")
        XCTAssertTrue(AttachGate.canRetry([file(.failed("Can't reach Studio"), source: true)]))
        XCTAssertFalse(AttachGate.canRetry([file(.uploading, source: true)]))
    }

    func testTheQuestionCountsTheFiles() {
        XCTAssertEqual(AttachGate.question(1), "1 file didn't attach. Send without it?")
        XCTAssertEqual(AttachGate.question(3), "3 files didn't attach. Send without them?")
        XCTAssertEqual(AttachGate.without(1), "Send without it")
        XCTAssertEqual(AttachGate.without(2), "Send without them")
    }

    func testAFileThatFailedCanBeRetriedOnlyWithItsBytes() {
        let store = AppStore()
        store.attach([PickedFile(data: Data(), name: "big.mov", mime: "video/quicktime", byteCount: AttachLimits.maxFile + 1)], to: "p:a", project: "a")
        let big = store.draftFiles["p:a"]?.first
        XCTAssertNotNil(big?.error)
        XCTAssertNil(big?.source, "over the limit: nothing kept to try again")
        store.retryFiles(in: "p:a", project: "a")
        XCTAssertNotNil(store.draftFiles["p:a"]?.first?.error, "still failed")
    }

    // MARK: A message taken out of the queue

    func testARemovedMessageGoesBackInAnEmptyBoxOnly() {
        XCTAssertTrue(QueueRemove.backInBox(draft: nil, files: 0))
        XCTAssertTrue(QueueRemove.backInBox(draft: "  \n", files: 0))
        XCTAssertFalse(QueueRemove.backInBox(draft: "Half a thought", files: 0), "never over what you are typing: Undo instead")
        XCTAssertFalse(QueueRemove.backInBox(draft: nil, files: 1), "its files can't go back in the box: Undo instead")
    }

    func testUndoPutsAnOutboxMessageBackWhereItWas() {
        let store = AppStore()
        store.outbox = []
        defer { store.outbox.map(\.id).forEach(store.cancelOutbox) }
        store.enqueueOffline(projectId: "p", taskId: nil, text: "one", id: "o1")
        store.enqueueOffline(projectId: "p", taskId: nil, text: "two", id: "o2")
        let first = store.outbox[0]
        store.cancelOutbox(first.id)
        XCTAssertEqual(store.outbox.map(\.text), ["two"])
        store.restoreOutbox(first, at: 0)
        XCTAssertEqual(store.outbox.map(\.text), ["one", "two"])
        store.restoreOutbox(first, at: 0)
        XCTAssertEqual(store.outbox.count, 2, "never twice")
    }

    // MARK: Home and Settings

    func testHomeSaysALoadFailedOnlyAfterItsRowsHadTheirTime() {
        XCTAssertFalse(HomeWords.showsLoadFailure(failed: nil, waited: true))
        XCTAssertFalse(HomeWords.showsLoadFailure(failed: "Something went wrong (500)", waited: false))
        XCTAssertTrue(HomeWords.showsLoadFailure(failed: "Something went wrong (500)", waited: true))
        XCTAssertEqual(HomeWords.loadFailed("Studio"), "Couldn't load from Studio")
        XCTAssertEqual(HomeWords.needsDesktop("your \(Desktop.word)"), "Needs your \(Desktop.word) awake")
    }

    func testTryAgainWaitsForTheMacOrItsPatience() {
        XCTAssertTrue(MacAsleep.waitOver(reach: .live, waited: 0))
        XCTAssertFalse(MacAsleep.waitOver(reach: .down, waited: 1))
        XCTAssertFalse(MacAsleep.waitOver(reach: .connecting, waited: MacAsleep.patience - 0.1))
        XCTAssertTrue(MacAsleep.waitOver(reach: .down, waited: MacAsleep.patience))
    }

    func testTheNotificationsRowSaysHowRegisteringReallyWent() {
        XCTAssertTrue(Push.Registered.registered.ok)
        XCTAssertFalse(Push.Registered.noToken.ok)
        XCTAssertFalse(Push.Registered.failed("No connection.").ok)
        XCTAssertEqual(Push.Registered.failed("No connection.").words, "Couldn't register this iPhone: No connection.")
        XCTAssertTrue(Push.Registered.noToken.words.contains("token"))
    }
}
