import XCTest
@testable import Surfers

/// The Mac decides when a task is done, sends its "Fixed and left" list and next steps, and reopens a Done task you write to.
final class TaskLifecycleTests: XCTestCase {
    private let base = #""id":"t","projectId":"p","title":"T","brief":"b","model":"m","effort":"medium","busy":false,"line":"","createdAt":1,"updatedAt":1"#

    private func task(_ extra: String = "", status: String = "done") throws -> AgentTask {
        try JSONDecoder().decode(AgentTask.self, from: Data(("{" + base + #","status":""# + status + "\"" + extra + "}").utf8))
    }

    private func message(_ id: String, _ role: String, _ text: String = "") -> Message {
        try! JSONDecoder().decode(Message.self, from: Data(#"{"id":"\#(id)","projectId":"p","taskId":"t","role":"\#(role)","text":"\#(text)","at":1}"#.utf8))
    }

    func testReadsChecklistAndNextSteps() throws {
        let t = try task(#","checklist":[{"text":"Fix the login button","done":true},{"text":"Dark mode","done":false}],"nextSteps":[{"label":"Open a pull request","line":"Into main","recommended":true},{"label":"Merge here"}]"#)
        XCTAssertEqual(t.checklist, [ChecklistItem(text: "Fix the login button", done: true), ChecklistItem(text: "Dark mode", done: false)])
        XCTAssertEqual(t.nextSteps?.map(\.label), ["Open a pull request", "Merge here"])
        XCTAssertEqual(t.nextSteps?.first?.line, "Into main")
        XCTAssertEqual(t.nextSteps?.first?.recommended, true)
        XCTAssertNil(t.nextSteps?.last?.line)
        XCTAssertNil(t.nextSteps?.last?.recommended)
    }

    /// A task the Mac keeps Ready with nothing to merge (files it made outside the repos, or your changes still
    /// coming): its report shows in the thread with the files, and its Next card takes taps, Mark it done last.
    func testReadyWithFilesAndNothingToMergeShowsReportAndOpenNextCard() throws {
        let t = try task(#","worktrees":[{"path":"/w/app","folderName":"app"}],"hasChanges":false,"readyAt":5,"report":{"files":[{"path":"landing.html","size":12}],"notes":0},"nextSteps":[{"label":"Save the files to Downloads","line":"Copies them to your Downloads folder.","recommended":true},{"label":"Mark it done","line":"Closes the task. Your files stay."}]"#, status: "ready")
        XCTAssertTrue(t.reviewsInThread)
        XCTAssertTrue(t.showsReport)
        XCTAssertEqual(StatusKind(t.status), .ready)
        XCTAssertEqual(t.nextSteps?.map(\.label), ["Save the files to Downloads", "Mark it done"])
        let chat = [message("1", "user", "Make the hero darker"), message("2", "assistant", "Updated the page.")]
        XCTAssertEqual(NextCard.place(chat), .init(replyId: "2", answered: false))
        XCTAssertEqual(NextCard.place(chat + [message("3", "user", "Mark it done")]).answered, true)

        // A code task with changes to merge keeps its Review, not the report.
        let code = try task(#","worktrees":[{"path":"/w/app","folderName":"app"}],"hasChanges":true"#, status: "ready")
        XCTAssertFalse(code.showsReport)
        // Ready with nothing made only says it finished, which its mark shows; something missing is said.
        XCTAssertFalse(try task(#","hasChanges":false,"report":{"files":[],"notes":2}"#, status: "ready").showsReport)
        XCTAssertTrue(try task(#","hasChanges":false,"report":{"files":[],"notes":0,"incomplete":"The phone was locked."}"#, status: "ready").showsReport)
        // Resolved with nothing made: no report.
        XCTAssertFalse(try task().showsReport)
    }

    func testOlderMacWithoutTheNewFieldsStillReads() throws {
        let t = try task()
        XCTAssertNil(t.checklist)
        XCTAssertNil(t.nextSteps)
        XCTAssertEqual(t.status, "done")
    }

    /// A task resolved long ago comes without its chat. Opening it asks the Mac for it; marking a crew member as read
    /// doesn't, or every old chat would come back at once.
    @MainActor
    func testOpeningATaskResolvedLongAgoAsksForItsChat() async throws {
        let mac = FakeMac(["projects": []])
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        defer { MacAPI.fake = nil }
        let store = AppStore()
        let old = try task(#","seenAt":2,"archived":true"#)
        store.seen(task: old)
        store.opened(task: try task(#","seenAt":2"#))
        try await Task.sleep(for: .seconds(0.2))
        XCTAssertTrue(mac.called("POST", "/api/tasks/t/seen").isEmpty, "nothing new, and its chat is here")
        store.opened(task: old)
        let asked = await Wait.until(5) { !mac.called("POST", "/api/tasks/t/seen").isEmpty }
        XCTAssertTrue(asked)
    }

    func testOddShapedNewFieldsAreDroppedNotFatal() throws {
        let t = try task(#","checklist":"soon","nextSteps":[{"text":"no label"}]"#)
        XCTAssertNil(t.checklist)
        XCTAssertNil(t.nextSteps)
        XCTAssertEqual(t.id, "t")
    }

    func testNextCardSitsUnderTheLatestReplyAndGoesQuietOnceYouWrite() {
        let reply = [message("1", "user", "go"), message("2", "assistant", "Done."), message("3", "run")]
        XCTAssertEqual(NextCard.place(reply), .init(replyId: "2", answered: false))

        let answered = reply + [message("4", "user", "Open a pull request")]
        XCTAssertEqual(NextCard.place(answered), .init(replyId: "2", answered: true))

        // A system line (like "Reopened") after the reply is not you answering.
        XCTAssertEqual(NextCard.place(reply + [message("5", "system", "Reopened")]).answered, false)

        // A newer reply gets the card back, live.
        XCTAssertEqual(NextCard.place(answered + [message("6", "assistant", "Opened.")]), .init(replyId: "6", answered: false))

        XCTAssertEqual(NextCard.place([message("1", "user", "go")]), .init(replyId: nil, answered: false))
    }

    func testStepsOnlyWhileTheTaskCanTakeThem() throws {
        let q = #","question":{"id":"q","kind":"question","text":"Which?","options":[]}"#
        XCTAssertTrue(try task(status: "ready").takesSteps)
        XCTAssertFalse(try task(status: "working").takesSteps, "the buttons are gone while it works")
        XCTAssertFalse(try task(q, status: "needs").takesSteps, "its question comes first")
    }

    func testAChatReplyCarriesItsCheckedStep() throws {
        let m = try JSONDecoder().decode(Message.self, from: Data(#"{"id":"1","projectId":"p","role":"assistant","text":"All done.","at":1,"next":[{"label":"Tidy the old branches"}]}"#.utf8))
        XCTAssertEqual(m.next?.map(\.label), ["Tidy the old branches"])
        XCTAssertNil(message("2", "assistant", "Older Mac").next)
    }

    func testDoneTaskMessageBoxStaysOpenAndSaysItReopens() throws {
        XCTAssertEqual(try task().composerPlaceholder, "Add to this task")
        XCTAssertEqual(try task(status: "working").composerPlaceholder, "Message this task")
        XCTAssertEqual(try task(#","question":{"id":"q","kind":"question","text":"Which?","options":["A"]}"#, status: "needs").composerPlaceholder, "Or type an answer")
    }

    func testReopenedLineIsQuiet() {
        XCTAssertTrue(HairlineNote.shows(message("1", "system", "Reopened")))
        XCTAssertTrue(HairlineNote.shows(message("1", "system", "Reopened · new branch fix/a from main")))
        XCTAssertTrue(HairlineNote.shows(message("1", "system", "Picked up again · new branch fix/a-2 from main")))
        XCTAssertFalse(HairlineNote.shows(message("1", "system", "Reopening soon")))
        XCTAssertFalse(HairlineNote.shows(message("1", "assistant", "Reopened")))
    }
}

/// Mark as resolved in the task's … menu: hidden once Resolved, and only a Working task asks first.
final class ResolveRuleTests: XCTestCase {
    private func task(status: String, busy: Bool = false) throws -> AgentTask {
        let json = #"{"id":"t","projectId":"p","title":"T","brief":"b","model":"m","effort":"medium","line":"","createdAt":1,"updatedAt":1,"status":""# + status + #"","busy":\#(busy)}"#
        return try JSONDecoder().decode(AgentTask.self, from: Data(json.utf8))
    }

    func testHiddenOnlyOnResolvedTasks() throws {
        XCTAssertTrue(ResolveRule.shows(try task(status: "ready")))
        XCTAssertTrue(ResolveRule.shows(try task(status: "needs")))
        XCTAssertTrue(ResolveRule.shows(try task(status: "working")))
        XCTAssertFalse(ResolveRule.shows(try task(status: "done")))
    }

    func testOnlyAWorkingTaskAsksFirst() throws {
        XCTAssertTrue(ResolveRule.asksFirst(try task(status: "working")))
        XCTAssertFalse(ResolveRule.asksFirst(try task(status: "needs", busy: true)), "waiting on a question is Needs you, not Working")
        XCTAssertFalse(ResolveRule.asksFirst(try task(status: "ready")))
        XCTAssertFalse(ResolveRule.asksFirst(try task(status: "needs")))
    }
}
