import XCTest
@testable import Surfers

/// Which way a number rolls: up when it grew, down when it fell. The roll itself is SwiftUI's own numeric transition.
final class RollingTextTests: XCTestCase {
    func testItGoesByItsFirstNumber() {
        XCTAssertEqual(RollingText.value("42%"), 42)
        XCTAssertEqual(RollingText.value("3/5"), 3)
        XCTAssertEqual(RollingText.value("99+"), 99)
        XCTAssertEqual(RollingText.value("12"), 12)
        XCTAssertEqual(RollingText.value("New"), 0)
    }
}
