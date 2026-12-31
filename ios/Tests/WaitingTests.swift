import SwiftUI
import XCTest
@testable import Surfers

/// One way of waiting: shapes that stay inside their place, one light for all of them, and nothing for a short wait.
@MainActor
final class WaitingTests: XCTestCase {
    private let kinds: [WaitShapes.Kind] = [.chat, .page, .lines(1), .lines(5), .files(6), .code, .rows(4)]

    func testTheShapesStayInTheirPlace() {
        for kind in kinds {
            for wide in [283.0, 343.0, 388.0, 760.0] {
                let box = CGSize(width: wide, height: WaitShapes.height(kind) ?? 600)
                let bars = WaitShapes.bars(kind, in: box)
                XCTAssertFalse(bars.isEmpty, "\(kind)")
                let room = CGRect(origin: .zero, size: box).insetBy(dx: -0.01, dy: -0.01)
                for bar in bars { XCTAssertTrue(room.contains(bar.rect), "\(kind) at \(wide): \(bar.rect)") }
            }
            XCTAssertTrue(WaitShapes.bars(kind, in: .zero).isEmpty, "no room yet, nothing to draw")
        }
    }

    /// A chat's shapes stand at the bottom, where its newest message will be, and yours are on the right.
    func testAChatStandsAtTheBottom() {
        let bars = WaitShapes.bars(.chat, in: CGSize(width: 388, height: 700))
        XCTAssertEqual(bars.first?.rect.maxY, 700)
        XCTAssertEqual(bars.first?.rect.minX, 0)
        XCTAssertEqual(try XCTUnwrap(bars.dropFirst().first?.rect.maxX), 388, accuracy: 0.01)
    }

    /// The names come where their shapes were: the shapes have the rows' own distance.
    func testTheFilesHaveTheRowsDistance() {
        let bars = WaitShapes.bars(.files(3), in: CGSize(width: 388, height: 300)).filter { $0.rect.minX == 0 && $0.rect.width == 16 }
        XCTAssertEqual(bars[1].rect.minY - bars[0].rect.minY, 36)
        let row = UIHostingController(rootView: FileRow(file: ChangeFile(path: "a/b.ts", added: 3, removed: 1, status: "M")))
        XCTAssertEqual(row.sizeThatFits(in: CGSize(width: 388, height: 100)).height + 2, 36, accuracy: 2)
    }

    func testTheLightCrossesOnceAndRests() {
        XCTAssertEqual(Waiting.light(at: 0), 0, accuracy: 0.001)
        XCTAssertEqual(Waiting.light(at: Waiting.pass * 0.75), 1, accuracy: 0.001)
        XCTAssertEqual(Waiting.light(at: Waiting.pass * 0.9), 1, accuracy: 0.001, "a breath before the next")
        var last = -1.0
        for i in 0...50 {
            let now = Waiting.light(at: Waiting.pass * 0.999 * Double(i) / 50)
            XCTAssertGreaterThanOrEqual(now, last)
            last = now
        }
    }

    /// The system's spinner is gone from every screen: a wait is a shape, or a ring in what you pressed. Bars that
    /// know how far they are (a download) stay.
    func testNoScreenHasASpinner() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Sources")
        guard let files = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil) else { throw XCTSkip("the sources aren't on this machine") }
        for case let file as URL in files where file.pathExtension == "swift" {
            let text = try String(contentsOf: file, encoding: .utf8)
            for (n, line) in text.components(separatedBy: "\n").enumerated() where line.contains("ProgressView(") && !line.contains("ProgressView(value:") && !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                XCTFail("\(file.lastPathComponent):\(n + 1) has a spinner; use WaitShapes, WaitLabel or WaitMark")
            }
        }
    }
}
