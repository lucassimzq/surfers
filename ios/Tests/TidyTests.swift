import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// The tidier iPhone: the project's task sheet and the counts on Home, the name pill that never runs off the
/// header, the message box's buttons, the brief that folds once the task replies, and the one-line checklist.
@MainActor
final class TidyTests: XCTestCase {
    private func task(_ id: String, _ status: String, updated: Double) throws -> AgentTask {
        let json = #"{"id":"\#(id)","projectId":"p","title":"T \#(id)","brief":"b","model":"m","effort":"medium","busy":false,"#
            + #""line":"","createdAt":1,"updatedAt":\#(updated),"status":"\#(status)"}"#
        return try JSONDecoder().decode(AgentTask.self, from: Data(json.utf8))
    }

    private func sample() throws -> [AgentTask] {
        [
            try task("w1", "working", updated: 10),
            try task("r1", "ready", updated: 30),
            try task("n1", "needs", updated: 5),
            try task("w2", "working", updated: 20),
            try task("d1", "done", updated: 50),
            try task("d2", "done", updated: 60),
        ]
    }

    // MARK: Task sheet and Home counts

    func testSheetGroupsOpenTasksNeedsYouFirstNewestFirst() throws {
        let groups = TaskSheetLook.groups(try sample())
        XCTAssertEqual(groups.map(\.kind), [.needs, .working, .ready])
        XCTAssertEqual(groups[1].ids, ["w2", "w1"], "newest change first")
        XCTAssertEqual(TaskSheetLook.resolved(try sample()), ["d2", "d1"])
    }

    func testSheetLeavesOutEmptyGroups() throws {
        let groups = TaskSheetLook.groups([try task("r", "ready", updated: 1), try task("d", "done", updated: 2)])
        XCTAssertEqual(groups.map(\.kind), [.ready])
        XCTAssertTrue(TaskSheetLook.groups([try task("d", "done", updated: 2)]).isEmpty)
    }

    func testHomeCountsOnlyOpenStatusesAboveZero() throws {
        let counts = TaskSheetLook.counts(try sample())
        XCTAssertEqual(counts, [.init(kind: .needs, count: 1), .init(kind: .working, count: 2), .init(kind: .ready, count: 1)])
        XCTAssertEqual(TaskSheetLook.spoken(counts), "1 needs you, 2 working, 1 ready")
        XCTAssertTrue(TaskSheetLook.counts([try task("d", "done", updated: 1)]).isEmpty, "nothing open, no counts on the row")
        XCTAssertEqual(TaskSheetLook.spoken([.init(kind: .needs, count: 3)]), "3 need you")
    }

    // MARK: Header pill

    func testPillKeepsRoomForBothSides() {
        XCTAssertEqual(HeaderPill.maxWidth(screen: 393), 225)
        XCTAssertEqual(HeaderPill.maxWidth(screen: 200), HeaderPill.minWidth)
        // A count on the back button takes room: the centred pill gives it up on both sides.
        XCTAssertEqual(HeaderPill.maxWidth(screen: 393, badge: true), 225 - 2 * HeaderPill.badgeRoom)
    }

    func testLongTaskNameStaysInsideThePill() {
        let long = String(repeating: "Tidy up the iPhone app UI and UX ", count: 6)
        let pill = UIHostingController(rootView: NamePill(title: long, status: "working") {})
        let size = pill.sizeThatFits(in: CGSize(width: 2000, height: 200))
        XCTAssertLessThanOrEqual(size.width, HeaderPill.maxWidth(screen: NamePill<EmptyView>.screenWidth) + 0.5, "the name ends in … instead of pushing past the buttons")
        XCTAssertLessThanOrEqual(size.height, Theme.hit, "one line, as tall as the back and ⋯ buttons beside it")

        let short = UIHostingController(rootView: NamePill(title: "Dark icons", status: "ready") {})
        XCTAssertLessThan(short.sizeThatFits(in: CGSize(width: 2000, height: 200)).width, 160, "a short name hugs its text")
    }

    // MARK: Message box

    func testPlusAndSendShareOneSizeWithA44PointTarget() {
        let plus = UIHostingController(rootView: RoundIcon(systemName: "plus"))
        let send = UIHostingController(rootView: RoundIcon(systemName: "arrow.up", fill: .black, tint: .white))
        let a = plus.sizeThatFits(in: CGSize(width: 500, height: 500))
        let b = send.sizeThatFits(in: CGSize(width: 500, height: 500))
        XCTAssertEqual(a, CGSize(width: 44, height: 44))
        XCTAssertEqual(a, b)
        XCTAssertEqual(RoundIcon.face, 28)
    }

    func testPickerWaitsForTheMenuToClose() {
        XCTAssertGreaterThanOrEqual(AttachButton.menuClose, .milliseconds(300))
    }

    // MARK: Pasting files

    func testWhatCountsAsAPastedFile() {
        XCTAssertTrue(Paste.isFile(["public.png"]), "a screenshot")
        XCTAssertTrue(Paste.isFile(["public.jpeg", "public.url"]), "a picture copied from a page")
        XCTAssertTrue(Paste.isFile(["com.adobe.pdf"]))
        XCTAssertTrue(Paste.isFile(["public.file-url"]), "a file copied in Files")
        XCTAssertFalse(Paste.isFile(["public.utf8-plain-text"]))
        XCTAssertFalse(Paste.isFile(["public.url"]), "a link pastes as words")
        XCTAssertFalse(Paste.isFile(["com.apple.flat-rtfd", "public.rtf", "public.utf8-plain-text"]), "rich text from Notes")
        XCTAssertFalse(Paste.isFile(["public.html", "public.utf8-plain-text"]))
        XCTAssertEqual(Paste.bestType(["public.url", "public.png"]), .png)
    }

    @MainActor
    func testPastedPictureAndFileBecomeAttachments() async throws {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }
        XCTAssertFalse(Paste.hasFiles(board), "empty")
        board.string = "hello"
        XCTAssertFalse(Paste.hasFiles(board), "text pastes as text")

        let png = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { ctx in
            UIColor.red.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        }
        board.items = [["public.png": png], ["com.adobe.pdf": Data("%PDF-1.4".utf8)]]
        XCTAssertTrue(Paste.hasFiles(board))
        // A private named board, so no other test or app touching UIPasteboard.general can change what's on it.
        // What is copied is known at once from its types (a chip each); the bytes are read after.
        let reading = try XCTUnwrap(Paste.reading(board))
        XCTAssertEqual(reading.hints.map(\.mime), ["image/jpeg", "application/pdf"])
        var files: [PickedFile] = []
        for i in reading.hints.indices { if let f = await reading.load(i) { files.append(f) } }
        XCTAssertEqual(files.count, 2, "one attachment per copied item: \(files.map(\.mime))")
        // A miss fails here instead of crashing the whole run on files[1].
        guard files.count == 2 else { return }
        XCTAssertEqual(files.map(\.mime), ["image/png", "application/pdf"])
        XCTAssertTrue(files[0].name.hasSuffix(".png"))
        XCTAssertTrue(files[1].name.hasSuffix(".pdf"))
        XCTAssertEqual(files[0].data, png)
    }

    // MARK: Brief and checklist

    func testBriefFoldsOnceTheTaskReplies() {
        let id = "brief-\(UUID().uuidString)"
        XCTAssertFalse(FoldedBriefs.folded(id, replied: false), "open while the task starts")
        XCTAssertTrue(FoldedBriefs.folded(id, replied: true), "folded once it replied")
        FoldedBriefs.set(id, folded: false)
        XCTAssertFalse(FoldedBriefs.folded(id, replied: true), "you opened it, so it stays open")
        FoldedBriefs.set(id, folded: true)
        XCTAssertTrue(FoldedBriefs.folded(id, replied: false), "you folded it, so it stays folded")
    }

    func testChecklistSummary() throws {
        let items = try JSONDecoder().decode([ChecklistItem].self, from: Data(#"[{"text":"a","done":true},{"text":"b","done":true},{"text":"c","done":false}]"#.utf8))
        XCTAssertEqual(ChecklistCard.summary(items), "2 of 3 done")
        XCTAssertEqual(ChecklistCard.summary(Array(items.prefix(2))), "All 2 done")
    }

    // MARK: Global Board, Memory summary & Quick resolve

    private func taskIn(_ id: String, project: String, status: String, updated: Double) throws -> AgentTask {
        let json = #"{"id":"\#(id)","projectId":"\#(project)","title":"T \#(id)","brief":"b","model":"m","effort":"medium","busy":false,"#
            + #""line":"","createdAt":1,"updatedAt":\#(updated),"status":"\#(status)"}"#
        return try JSONDecoder().decode(AgentTask.self, from: Data(json.utf8))
    }

    private func project(_ id: String, name: String) throws -> Project {
        let json = #"{"id":"\#(id)","name":"\#(name)","face":"1","lastActivity":1,"lastLine":"","leadBusy":false}"#
        return try JSONDecoder().decode(Project.self, from: Data(json.utf8))
    }

    private func note(_ id: String, project: String, unseen: Bool = false) throws -> Note {
        let json = #"{"id":"\#(id)","projectId":"\#(project)","text":"Remember this","source":"Task","status":"kept","at":1,"unseen":\#(unseen ? "true" : "false")}"#
        return try JSONDecoder().decode(Note.self, from: Data(json.utf8))
    }

    func testGlobalBoardHelpersFilterAndPreserveProjectOrder() throws {
        let tasks = [
            try taskIn("a1", project: "p2", status: "working", updated: 10),
            try taskIn("a2", project: "p1", status: "needs", updated: 5),
            try taskIn("a3", project: "p2", status: "ready", updated: 30),
            try taskIn("a4", project: "p1", status: "done", updated: 40),
        ]
        XCTAssertEqual(TaskSheetLook.openCount(tasks), 3)
        XCTAssertEqual(TaskSheetLook.filter(tasks, projectId: nil).count, 4)
        XCTAssertEqual(TaskSheetLook.filter(tasks, projectId: "p2").map(\.id), ["a1", "a3"])

        let projects = [try project("p3", name: "Empty"), try project("p2", name: "Second"), try project("p1", name: "First")]
        XCTAssertEqual(TaskSheetLook.projectsWithTasks(in: projects, tasks: tasks).map(\.id), ["p2", "p1"], "keeps sidebar order and skips projects with no tasks")

        XCTAssertEqual(TaskSheetLook.openTasks(in: tasks, limit: 2).map(\.id), ["a2", "a1"], "needs you first, then working, then ready")
        XCTAssertEqual(TaskSheetLook.openTasks(in: tasks, limit: 5).map(\.id), ["a2", "a1", "a3"])
    }

    func testMemorySummaryCountsTotalAndUnseenNotesPerProject() throws {
        let notes = [
            try note("n1", project: "p1", unseen: true),
            try note("n2", project: "p1", unseen: false),
            try note("n3", project: "p2", unseen: true),
        ]
        let s1 = MemorySummary(projectId: "p1", notes: notes)
        XCTAssertEqual(s1.total, 2)
        XCTAssertEqual(s1.unseen, 1)
        XCTAssertEqual(s1.countText, "2 notes")

        let s2 = MemorySummary(projectId: "p2", notes: notes)
        XCTAssertEqual(s2.countText, "1 note")

        let s3 = MemorySummary(projectId: "p3", notes: notes)
        XCTAssertEqual(s3.total, 0)
        XCTAssertEqual(s3.unseen, 0)
        XCTAssertEqual(s3.countText, "None")
    }

    func testQuickResolveAllowedOnlyOnReadyTasks() throws {
        XCTAssertTrue(QuickResolve.allowed(try task("r", "ready", updated: 1)))
        XCTAssertFalse(QuickResolve.allowed(try task("w", "working", updated: 1)))
        XCTAssertFalse(QuickResolve.allowed(try task("n", "needs", updated: 1)))
        XCTAssertFalse(QuickResolve.allowed(try task("d", "done", updated: 1)))
    }

    // Copy says it worked (P25), and copies nothing when there is nothing.
    func testCopySaysSo() {
        let store = AppStore()
        store.copy("feature/x", said: "Branch name copied")
        XCTAssertEqual(UIPasteboard.general.string, "feature/x")
        XCTAssertEqual(store.notice, "Branch name copied")
        store.notice = nil
        store.copy(nil)
        store.copy("")
        XCTAssertNil(store.notice)
        XCTAssertEqual(UIPasteboard.general.string, "feature/x")
    }
}
