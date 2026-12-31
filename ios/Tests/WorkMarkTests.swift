import SwiftUI
import XCTest
@testable import Surfers

/// What an agent is doing, in its cat's fur (WorkMark.swift, JobLook.swift). The words, shapes and furs themselves are
/// held to the Mac's by app/test/job-look.test.ts.
@MainActor
final class WorkMarkTests: XCTestCase {
    func testTheFirstWordSaysWhatItLooksLike() {
        let want: [(String, Job)] = [
            ("Searching the web", .look), ("Reading files", .read), ("Editing styles.css", .make), ("Running tests", .run),
            ("Using git", .run), ("Thinking", .think), ("King tides are next week", .think), ("", .think),
        ]
        for (words, job) in want { XCTAssertEqual(Job(words: words), job, words) }
        XCTAssertEqual(Job(words: "Now the pane UI", step: "Edited computers.tsx"), .make, "what it does, whatever it writes")
    }

    func testEveryShapeIsReadWhole() {
        for job in Job.allCases {
            let p = WorkPoints.of[job]!
            XCTAssertEqual(p.outline.count, WorkPoints.round * 2, "\(job)")
            XCTAssertEqual(p.a.count, WorkPoints.stroke * 2, "\(job)")
            for v in p.outline + p.a + p.b { XCTAssert((1.5...22.5).contains(v), "\(job) stays in its square: \(v)") }
            let xs = stride(from: 0, to: p.outline.count, by: 2).map { p.outline[$0] }
            XCTAssertGreaterThan(xs.max()! - xs.min()!, 13, "\(job)")
            XCTAssertLessThan(p.outline[1], 9, "\(job) starts at its top")
        }
        // The round ones really are round.
        let lens = WorkPoints.of[.look]!.outline
        for i in stride(from: 0, to: lens.count, by: 2) { XCTAssertEqual(hypot(lens[i] - 10.6, lens[i + 1] - 10.6), 7.4, accuracy: 0.05) }
        for id in Avatars.ids { XCTAssertNotNil(Fur.all[id], id) }
    }

    func testOneShapeFlowsIntoTheNextAndCanTurnRoundHalfway() {
        func gap(_ a: WorkPoints, _ b: WorkPoints) -> Double { zip(a.outline + a.a + a.b, b.outline + b.a + b.b).map { abs($0 - $1) }.max()! }
        let first = WorkFlow(.think, at: 100).turned(into: .look, at: 105, calm: false)
        XCTAssertLessThan(gap(first.points(at: 105, calm: false), WorkFlow(.think, at: 100).points(at: 105, calm: false)), 0.01, "it starts where it was")
        let back = first.turned(into: .think, at: 105.12, calm: false)
        XCTAssertLessThan(gap(back.points(at: 105.12, calm: false), first.points(at: 105.12, calm: false)), 0.01, "caught midway")
        var last = back.points(at: 105.12, calm: false)
        for i in 1...60 {
            let now = back.points(at: 105.12 + Double(i) / 60, calm: false)
            XCTAssertLessThan(gap(now, last), 3, "no jump at frame \(i)")
            last = now
        }
        XCTAssertLessThan(gap(first.points(at: 105 + WorkMark.settled, calm: false), WorkPoints.of[.look]!), 0.05, "there")
        XCTAssertEqual(first.points(at: 105, calm: true), WorkPoints.of[.look]!, "no movement with Reduce Motion")
        XCTAssertEqual(WorkFlow(.ask, at: 100).rock(at: 103), 0, "it stands still while it waits for you")
    }

    /// Dead centre in its square: the cat's head, in every look.
    func testTheMarkIsInTheMiddleOfItsSquare() throws {
        for style in [UIUserInterfaceStyle.dark, .light] {
            let renderer = ImageRenderer(content: WorkMark(job: .run, cat: "british-shorthair", size: 20).environment(\.colorScheme, style == .dark ? .dark : .light))
            renderer.scale = 6
            let cg = try XCTUnwrap(renderer.uiImage?.cgImage)
            var px = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
            let space = CGColorSpaceCreateDeviceRGB()
            let ctx = try XCTUnwrap(CGContext(data: &px, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            var box = (x0: cg.width, x1: 0, y0: cg.height, y1: 0)
            for y in 0..<cg.height { for x in 0..<cg.width where px[(y * cg.width + x) * 4 + 3] > 200 { box = (min(box.x0, x), max(box.x1, x), min(box.y0, y), max(box.y1, y)) } }
            XCTAssertEqual(Double(box.x0 + box.x1 + 1) / 2, Double(cg.width) / 2, accuracy: 1)
            XCTAssertEqual(Double(box.y0 + box.y1 + 1) / 2, Double(cg.height) / 2, accuracy: 1)
            XCTAssertEqual(Double(box.x1 - box.x0 + 1) / 6, 18.4 * 20 / 24, accuracy: 0.6, "as large as on the Mac")
        }
    }

    /// Only with TEST_RUNNER_SURFERS_SHOTS=<folder>: every cat in every shape, and the pill.
    func testShots() throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        for dark in [true, false] {
            let sheet = Grid(horizontalSpacing: 12, verticalSpacing: 10) {
                ForEach(Avatars.ids, id: \.self) { id in
                    GridRow {
                        CatAvatarView(id: id, size: 28, blink: false)
                        ForEach(Job.allCases, id: \.self) { WorkMark(job: $0, cat: id, size: 40) }
                        WorkPill(words: "Searching the web", cat: id).frame(width: 190)
                    }
                }
            }
            .padding(16)
            .background(Theme.bg)
            .environment(\.colorScheme, dark ? .dark : .light)
            let host = UIHostingController(rootView: sheet)
            host.overrideUserInterfaceStyle = dark ? .dark : .light
            let size = host.sizeThatFits(in: CGSize(width: 700, height: 900))
            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let w = UIWindow(windowScene: scene)
            w.frame = CGRect(origin: .zero, size: size)
            w.rootViewController = host
            w.makeKeyAndVisible()
            RunLoop.main.run(until: Date().addingTimeInterval(0.6))
            let image = UIGraphicsImageRenderer(size: size).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
            try image.pngData()!.write(to: URL(fileURLWithPath: dir).appendingPathComponent("work-marks-\(dark ? "dark" : "light").png"))
            w.isHidden = true
        }
    }
}
