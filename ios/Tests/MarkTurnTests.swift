import SwiftUI
import XCTest
@testable import Surfers

/// One status mark turning into the next (MarkTurn, MarkArt), the same as the Mac's mark-motion.ts.
@MainActor
final class MarkTurnTests: XCTestCase {
    private var pairs: [(TaskMark, TaskMark)] {
        TaskMark.allCases.flatMap { a in TaskMark.allCases.filter { $0 != a }.map { (a, $0) } }
    }

    func testItIsOverInTime() {
        for (a, b) in pairs {
            for angle in [0, 0.25, 0.55, 0.99] {
                let turn = MarkTurn(from: a, to: b, angle: angle)
                XCTAssertLessThanOrEqual(turn.line?.seconds ?? 0, MarkTurn.seconds)
                for dot in turn.dotsIn { XCTAssertLessThanOrEqual(dot.delay + 0.22, MarkTurn.seconds, "\(a) to \(b)") }
                if let disc = turn.disc { XCTAssertLessThanOrEqual(disc + 0.13 + 0.22, MarkTurn.seconds, "\(a) to \(b)") }
            }
        }
    }

    func testNeedsYouEndsAtTheTopWithoutAWholeExtraTurn() throws {
        for angle in stride(from: 0, to: 1, by: 0.05) {
            let line = try XCTUnwrap(MarkTurn(from: .working, to: .needs, angle: angle).line)
            XCTAssertEqual(line.to, 0.5)
            XCTAssertEqual(line.start, angle)
            XCTAssertEqual(line.end.truncatingRemainder(dividingBy: 1), 0)
            XCTAssertLessThan(abs(line.end - angle), 0.75)
        }
    }

    func testReadysDotsComeInTheOrderTheLinePassesThem() {
        let turn = MarkTurn(from: .working, to: .ready, angle: 0)
        XCTAssertEqual(turn.line?.fades, true)
        XCTAssertEqual(turn.dotsIn.sorted { $0.delay < $1.delay }.map(\.place), Array(0..<8))
        XCTAssertEqual(turn.dotsOut, [])
    }

    func testDotsBothHaveStay() {
        XCTAssertEqual(MarkTurn(from: .ready, to: .needs).dotsIn, [])
        XCTAssertEqual(MarkTurn(from: .ready, to: .needs).dotsOut, [0, 1, 2, 6, 7])
        XCTAssertEqual(MarkTurn(from: .needs, to: .ready).dotsIn.map(\.place), [0, 1, 2, 6, 7])
        XCTAssertNil(MarkTurn(from: .ready, to: .resolved).line)
    }

    func testOnlyTheColourOfTheSameDrawingChanges() {
        XCTAssertTrue(MarkTurn.sameShape(.ready, .idle))
        XCTAssertTrue(MarkTurn.sameShape(.needs, .waiting))
        XCTAssertFalse(MarkTurn.sameShape(.needs, .failed))
        XCTAssertFalse(MarkTurn.sameShape(.ready, .resolved))
    }

    /// Whatever turns into whatever, the first frame is the old mark at rest and the last one the new mark at rest.
    func testItStartsAndEndsOnThePlainDrawings() throws {
        for (a, b) in pairs {
            let turn = MarkTurn(from: a, to: b)
            let first = try pixels { MarkArt.draw(turn, at: 0, in: $0) }
            let last = try pixels { MarkArt.draw(turn, at: MarkTurn.seconds, in: $0) }
            XCTAssertLessThan(apart(first, try pixels { MarkArt.draw(a, in: $0) }), 3, "\(a) to \(b), first frame")
            XCTAssertLessThan(apart(last, try pixels { MarkArt.draw(b, in: $0) }), 3, "\(a) to \(b), last frame")
        }
    }

    /// Every change, frame by frame, to look at: TEST_RUNNER_SURFERS_SHOTS is the folder.
    func testShots() throws {
        guard let folder = ProcessInfo.processInfo.environment["SURFERS_SHOTS"] else { throw XCTSkip("Set TEST_RUNNER_SURFERS_SHOTS") }
        let rows: [(TaskMark, TaskMark, Double)] = [(.working, .needs, 0.55), (.needs, .working, 0), (.working, .ready, 0.55), (.ready, .resolved, 0), (.working, .resolved, 0.3), (.resolved, .working, 0), (.working, .failed, 0.4), (.needs, .ready, 0), (.ready, .idle, 0)]
        for scheme in [ColorScheme.light, .dark] {
            let sheet = VStack(spacing: 10) {
                ForEach(rows.indices, id: \.self) { i in
                    HStack(spacing: 14) {
                        ForEach([0, 0.06, 0.12, 0.18, 0.24, 0.3, 0.38, 0.47], id: \.self) { t in
                            Canvas { ctx, box in
                                var ctx = ctx
                                ctx.scaleBy(x: box.width / 18, y: box.height / 18)
                                MarkArt.draw(MarkTurn(from: rows[i].0, to: rows[i].1, angle: rows[i].2), at: t, spin: t / 1.6, in: ctx)
                            }
                            .frame(width: 18, height: 18)
                        }
                    }
                }
            }
            .padding(12)
            .background(Theme.bg)
            .environment(\.colorScheme, scheme)
            let renderer = ImageRenderer(content: sheet)
            renderer.scale = 5
            let data = try XCTUnwrap(renderer.uiImage?.pngData())
            try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent("marks-\(scheme).png"))
        }
    }

    // MARK: Pixels

    private func pixels(_ draw: @escaping (GraphicsContext) -> Void) throws -> [UInt8] {
        let side = 108
        let art = Canvas { ctx, _ in
            var ctx = ctx
            ctx.scaleBy(x: 6, y: 6)
            draw(ctx)
        }
        .frame(width: CGFloat(side), height: CGFloat(side))
        .background(Color.white)
        let renderer = ImageRenderer(content: art)
        renderer.scale = 1
        let image = try XCTUnwrap(renderer.cgImage)
        var bytes = [UInt8](repeating: 0, count: side * side * 4)
        let context = try XCTUnwrap(CGContext(data: &bytes, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
        return bytes
    }

    /// How many pixels differ by more than an eighth in any colour.
    private func apart(_ a: [UInt8], _ b: [UInt8]) -> Int {
        stride(from: 0, to: a.count, by: 4).reduce(0) { n, i in n + ((0..<4).contains { abs(Int(a[i + $0]) - Int(b[i + $0])) > 32 } ? 1 : 0) }
    }
}
