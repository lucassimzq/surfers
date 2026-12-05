import XCTest
@testable import Surfers

/// Words and small layout rules on Home and around the message box: the Tasks tab's line, the grey words in an empty
/// message box, Home's compact question card, what a held row offers, and when a bubble says its own time.
final class HomeLooksTests: XCTestCase {
    private func bot(_ id: String) throws -> Project {
        try JSONDecoder().decode(Project.self, from: Data(#"{"id":"\#(id)","name":"Atlas","face":"a","leadBusy":false,"lastActivity":1,"lastLine":""}"#.utf8))
    }

    // MARK: Tasks tab

    func testTasksLineSaysCrewMembersNeverWorkspaces() {
        XCTAssertEqual(TaskSheetLook.subtitle(open: 0, crew: 3), "All clear")
        XCTAssertEqual(TaskSheetLook.subtitle(open: 1, crew: 1), "1 open")
        XCTAssertEqual(TaskSheetLook.subtitle(open: 4, crew: 1), "4 open")
        XCTAssertEqual(TaskSheetLook.subtitle(open: 6, crew: 3), "6 open across 3 crew members")
        // One crew member is never "across 1 crew members": the count alone.
        XCTAssertFalse(TaskSheetLook.subtitle(open: 2, crew: 1).contains("crew"))
        for crew in 0...4 { XCTAssertFalse(TaskSheetLook.subtitle(open: 5, crew: crew).contains("workspace")) }
    }

    // MARK: Message box words

    func testPlaceholdersAreShortEnoughToNeverBeCut() {
        for words in ComposerWords.all {
            XCTAssertLessThanOrEqual(words.count, ComposerWords.maxLength, words)
            XCTAssertFalse(words.contains("…"), words)
            XCTAssertFalse(words.contains("—"), words)
        }
        XCTAssertEqual(ComposerWords.chat(busy: false), "Message")
        XCTAssertEqual(ComposerWords.chat(busy: true), "Follow up (queues next)")
        XCTAssertEqual(ComposerWords.group, "Message the crew")
        XCTAssertEqual(ComposerWords.thread, "Reply in thread")
    }

    // MARK: Home's compact question card

    func testPermissionPutsAllowAndDenySideBySide() {
        let plan = QuestionLook.compact(kind: "permission", options: ["Allow", "Always allow npm install", "Deny"])
        XCTAssertEqual(plan.row, [0, 2], "Allow and Deny, in that order")
        XCTAssertEqual(plan.small, [1], "Always allow… is words under them")
        XCTAssertEqual(plan.stack, [])
        XCTAssertEqual(plan.more, 0)
        XCTAssertEqual(QuestionLook.compact(kind: "permission", options: ["Allow", "Deny"]), .init(row: [0, 1]))
    }

    func testShortAnswersSitSideBySideAndLongOnesStackThreeAtMost() {
        XCTAssertEqual(QuestionLook.compact(kind: "question", options: ["Yes", "No"]), .init(row: [0, 1]))
        XCTAssertEqual(QuestionLook.compact(kind: "question", options: ["Go"]), .init(row: [0]))
        let long = ["Block checkout until it is fixed", "Show a warning", "Ask the customer", "Skip it", "Something else"]
        XCTAssertEqual(QuestionLook.compact(kind: "question", options: Array(long.prefix(3))), .init(stack: [0, 1, 2]))
        XCTAssertEqual(QuestionLook.compact(kind: "question", options: long), .init(stack: [0, 1, 2], more: 2))
        // Two answers, one of them long: stacked, so neither is squeezed.
        XCTAssertEqual(QuestionLook.compact(kind: "question", options: ["Yes", "Wait until the tests pass"]), .init(stack: [0, 1]))
        XCTAssertEqual(QuestionLook.compact(kind: "question", options: []), .init())
    }

    // MARK: A held row

    func testAHeldRowOffersOnlyWhatWouldDoSomething() throws {
        let row = SideRow.bot(try bot("p"))
        XCTAssertEqual(RowActions.of(row, unread: 2, hasTasks: true), [.read, .board])
        XCTAssertEqual(RowActions.of(row, unread: 0, hasTasks: true), [.board])
        XCTAssertEqual(RowActions.of(row, unread: 0, hasTasks: false), [])
        let group = SideRow.group(ChatGroup(id: "g", name: "Launch crew"))
        XCTAssertEqual(RowActions.of(group, unread: 1, hasTasks: true), [.read], "a group has no board")
        XCTAssertEqual(RowActions.of(group, unread: 0, hasTasks: false), [])
        XCTAssertEqual(row.name, "Atlas")
        XCTAssertEqual(group.name, "Launch crew")
        XCTAssertEqual(RowActions.Action.read.rawValue, "Mark as read")
    }

    func testOnlyAHoldWithoutADragShowsTheActions() {
        XCTAssertTrue(RowActions.wasHoldOnly(from: 2, to: 2, reach: 0))
        XCTAssertTrue(RowActions.wasHoldOnly(from: 2, to: 2, reach: RowActions.slack))
        XCTAssertFalse(RowActions.wasHoldOnly(from: 2, to: 2, reach: 40), "dragged away and back is a reorder that ended where it began")
        XCTAssertFalse(RowActions.wasHoldOnly(from: 2, to: 3, reach: 80))
    }

    // MARK: Times and pull request words

    func testYourBubbleDoesNotRepeatTheTimeLineAboveIt() {
        XCTAssertTrue(Stamp.showsUnderBubble(feed: false, stamped: false))
        XCTAssertFalse(Stamp.showsUnderBubble(feed: false, stamped: true), "the time line right above just said it")
        XCTAssertFalse(Stamp.showsUnderBubble(feed: true, stamped: false), "a feed's head has the time")
    }

    func testChangesRowLeavesOutZeroNotCommitted() {
        XCTAssertEqual(PrWords.uncommitted(nil), "")
        XCTAssertEqual(PrWords.uncommitted(0), "")
        XCTAssertEqual(PrWords.uncommitted(3), " · 3 not committed")
    }

    func testTapAreasAndRadiiHaveOneName() {
        XCTAssertEqual(Theme.hit, 44)
        XCTAssertLessThanOrEqual(Theme.pillHeight, Theme.hit)
        XCTAssertEqual([Theme.Radius.small, Theme.Radius.button, Theme.Radius.card, Theme.Radius.panel], [10, 12, 16, 22])
    }
}
