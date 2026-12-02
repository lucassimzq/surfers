import XCTest
import UIKit
@testable import Surfers

/// Home's rows lift on a hold to reorder, but a drag that starts on a row still scrolls the list.
@MainActor
final class HoldToDragTests: XCTestCase {
    func testHoldGivesWayToAScroll() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("iOS 17 uses SwiftUI's own gestures") }
        let delegate = HoldToDrag.Coordinator()
        let g = HoldToDrag.recognizer(delegate: delegate)
        // A hold, not an instant press: a quick touch and move is a scroll or a tap.
        XCTAssertEqual(g.minimumPressDuration, 0.35, accuracy: 0.001)
        // Moving more than a few points before the hold is up fails it, so the scroll view takes the drag.
        XCTAssertLessThanOrEqual(g.allowableMovement, 10)
        // It never blocks the scroll view's pan or the row's tap.
        let scroll = UIScrollView()
        XCTAssertTrue(delegate.gestureRecognizer(g, shouldRecognizeSimultaneouslyWith: scroll.panGestureRecognizer))
        XCTAssertTrue(delegate.gestureRecognizer(g, shouldRecognizeSimultaneouslyWith: UITapGestureRecognizer()))
        XCTAssertTrue(g.delegate === delegate)
    }
}
