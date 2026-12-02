import XCTest
@testable import Surfers

/// The lead's brief folds to its first line and stays folded per task, like the Mac.
final class BriefTests: XCTestCase {
    func testPreviewIsTheFirstLineWithText() {
        XCTAssertEqual(FoldedBriefs.preview("\n  Goal: make a mock  \n\nBackground"), "Goal: make a mock")
        XCTAssertEqual(FoldedBriefs.preview("one line"), "one line")
    }

    func testRemembersFoldedTasks() {
        let id = "test-" + UUID().uuidString
        XCTAssertFalse(FoldedBriefs.contains(id))
        FoldedBriefs.set(id, folded: true)
        XCTAssertTrue(FoldedBriefs.contains(id))
        FoldedBriefs.set(id, folded: false)
        XCTAssertFalse(FoldedBriefs.contains(id))
    }
}
