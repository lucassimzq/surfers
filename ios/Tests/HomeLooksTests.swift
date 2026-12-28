import XCTest
@testable import Surfers

/// Words and small layout rules on Home and around the message box: the board's line, the grey words in an empty
/// message box, Home's compact question card, and when a bubble says its own time.
final class HomeLooksTests: XCTestCase {
    // MARK: Board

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
        XCTAssertEqual(ComposerWords.chat(busy: true, live: true), "Message")
        XCTAssertEqual(ComposerWords.group, "Message the crew")
        XCTAssertEqual(ComposerWords.thread, "Reply in thread")
    }

    // MARK: Pull request words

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
