import XCTest
@testable import Surfers

/// Notes pinned on an artifact (the same message the Mac sends) and where the picture-in-picture window settles.
final class ArtifactNotesTests: XCTestCase {
    private func pin(_ n: Int, _ note: String, what: String = "", x: Double = 0.42, y: Double = 380) -> ArtifactPin {
        ArtifactPin(n: n, x: x, y: y, what: what, note: note)
    }

    func testPlace() {
        XCTAssertEqual(ArtifactNotes.place(x: 0.424, y: 380.4), "At 42% across, 380px down")
        XCTAssertEqual(ArtifactNotes.place(x: 1.3, y: -5), "At 100% across, 0px down")
    }

    /// Same words as the Mac's artifactMessage test (app/test/artifact-notes.test.ts).
    func testMessageMatchesTheMac() {
        XCTAssertEqual(
            ArtifactNotes.message(title: "Onboarding mock", version: 2, pins: [pin(1, "say Get started", what: "the \"Continue\" button"), pin(2, " too\n grey ")], text: "Make it warmer"),
            "Make it warmer\n\nNotes on \"Onboarding mock\" (v2):\n1. On the \"Continue\" button: say Get started\n2. At 42% across, 380px down: too grey")
        XCTAssertEqual(ArtifactNotes.message(title: "Plan", version: 1, pins: [pin(1, ""), pin(2, "shorter")], text: ""),
                       "Notes on \"Plan\":\n1. At 42% across, 380px down: shorter")
        XCTAssertEqual(ArtifactNotes.message(title: "Plan", version: 3, pins: [], text: " looks good "), "About \"Plan\" (v3): looks good")
        XCTAssertEqual(ArtifactNotes.message(title: "Plan", version: 1, pins: [pin(1, "")], text: "  "), "")
    }

    func testPipCorners() {
        let area = CGRect(x: 0, y: 0, width: 390, height: 760)
        let s = PipSpot.size
        XCTAssertEqual(PipSpot().frame(in: area), CGRect(x: 390 - 12 - s.width, y: 760 - 12 - s.height, width: s.width, height: s.height))
        XCTAssertEqual(PipSpot(right: false, bottom: false).frame(in: area).origin, CGPoint(x: 12, y: 12))
        // Tucked, only the tab shows.
        XCTAssertEqual(PipSpot(right: true, bottom: true, tucked: true).frame(in: area).minX, 390 - PipSpot.tab)
        XCTAssertEqual(PipSpot(right: false, bottom: true, tucked: true).frame(in: area).maxX, PipSpot.tab)
    }

    func testPipSettles() {
        let area = CGRect(x: 0, y: 0, width: 390, height: 760)
        // A gentle drag to the top left goes to that corner.
        XCTAssertEqual(PipSpot.settle(center: CGPoint(x: 90, y: 150), predicted: CGPoint(x: 80, y: 140), in: area), PipSpot(right: false, bottom: false))
        // Flung off the right edge, it tucks in there.
        XCTAssertEqual(PipSpot.settle(center: CGPoint(x: 300, y: 600), predicted: CGPoint(x: 520, y: 610), in: area), PipSpot(right: true, bottom: true, tucked: true))
        // A fling toward a corner, not past the edge, just goes there.
        XCTAssertEqual(PipSpot.settle(center: CGPoint(x: 200, y: 300), predicted: CGPoint(x: 300, y: 650), in: area), PipSpot(right: true, bottom: true))
    }

    func testPageGetsPinsAndWhat() {
        let page = PageFrame.framed("<!doctype html><html><head></head><body><button>Go</button></body></html>")
        XCTAssertTrue(page.contains("window.__surfersWhat = function"))
        XCTAssertTrue(page.contains("surfersPage: 'pin'"))
        XCTAssertTrue(page.contains("replace(/\\s+/g"), "the regex keeps its backslash")
        XCTAssertEqual(PageFrame.marks(commenting: true, pins: [pin(1, "x", x: 0.5, y: 10)]),
                       "window.__surfersComment = true; window.__surfersPins && window.__surfersPins([{n:1,x:0.5,y:10.0}]);")
    }
}
