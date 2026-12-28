import SwiftUI
import XCTest
@testable import Surfers

/// The PR file list's status letters (A, M, D, R) are plain coloured letters with no badge (owner's pick 2026-12-06).
/// Renders each row at 3x and finds the letter's own pixels: its ink box must sit in the middle of its 16pt column
/// and of the row, both ways, to within half a 3x pixel, measured to a fraction of a pixel.
/// TEST_RUNNER_SURFERS_SHOTS=<dir> also saves the list and a diff with zebra rows, light and dark.
@MainActor
final class FileRowCentreTests: XCTestCase {
    /// The letter's ink box in 3x pixels, to a fraction of a pixel: an edge column (or row) only counts as far as its
    /// ink covers it, so antialiasing at a fractional position doesn't move the box a whole pixel.
    private struct Ink { var left = 0.0, right = -1.0, top = 0.0, bottom = -1.0; let w: Int, h: Int }

    private func ink(_ status: String) throws -> Ink {
        let row = FileRow(file: ChangeFile(path: "app/src/ui/styles.css", added: 14, removed: 10, status: status))
            .frame(width: 360).background(Color.white).environment(\.colorScheme, .light)
        let renderer = ImageRenderer(content: row)
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.uiImage?.cgImage, "\(status) didn't render")
        if let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], let png = UIImage(cgImage: image).pngData() {
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("filerow-\(status).png"))
        }
        let w = image.width, h = image.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        var box = Ink(w: Int(FileRow.letterColumn * 3), h: h)
        // Only the letter's column. Darkness 0 is the white background, 1 the letter's solid colour.
        var dark = [[Double]](repeating: [Double](repeating: 0, count: box.w), count: h)
        var solid = 0.0
        for y in 0..<h { for x in 0..<box.w {
            let i = (y * w + x) * 4
            dark[y][x] = Double(3 * 255 - Int(px[i]) - Int(px[i + 1]) - Int(px[i + 2]))
            solid = max(solid, dark[y][x])
        }}
        guard solid > 0 else { return box }
        let cols = (0..<box.w).map { x in min(1, (0..<h).map { dark[$0][x] }.max()! / solid) }
        let rows = (0..<h).map { y in min(1, dark[y].max()! / solid) }
        func span(_ v: [Double]) -> (Double, Double) {
            guard let a = v.firstIndex(where: { $0 > 0.04 }), let b = v.lastIndex(where: { $0 > 0.04 }) else { return (0, -1) }
            return (Double(a) + 1 - v[a], Double(b) + v[b])
        }
        (box.left, box.right) = span(cols)
        (box.top, box.bottom) = span(rows)
        return box
    }

    func testEveryStatusLetterIsCentredInItsColumnAndRow() throws {
        var report: [String] = []
        for status in ["A", "M", "D", "R"] {
            let b = try ink(status)
            XCTAssertGreaterThan(b.right, b.left, "\(status): no letter pixels found")
            let dx = ((b.left + b.right) / 2 - Double(b.w) / 2).rounded(toPlaces: 2)
            let dy = ((b.top + b.bottom) / 2 - Double(b.h) / 2).rounded(toPlaces: 2)
            report.append("\(status): column \(b.w)x\(b.h) ink x \(b.left.rounded(toPlaces: 2))–\(b.right.rounded(toPlaces: 2)) y \(b.top.rounded(toPlaces: 2))–\(b.bottom.rounded(toPlaces: 2)) → dx \(dx) dy \(dy)")
            XCTAssertLessThanOrEqual(abs(dx), 0.5, "\(status) is \(dx) px (3x) off centre across")
            XCTAssertLessThanOrEqual(abs(dy), 0.5, "\(status) is \(dy) px (3x) off centre down")
        }
        print("FILEROW " + report.joined(separator: " | "))
    }

    /// The file list and one file's diff (zebra rows) in a real window, light and dark, for screenshots.
    func testFileListAndDiffShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let files = [
            ChangeFile(path: "app/src/ui/styles.css", added: 14, removed: 10, status: "M"),
            ChangeFile(path: "app/src/ui/ui.tsx", added: 5, removed: 4, status: "M", patch: Self.patch),
            ChangeFile(path: "app/src/ui/diff-viewer.tsx", added: 0, removed: 212, status: "D"),
            ChangeFile(path: "ios/Sources/UI/ChatParts.swift", added: 48, removed: 7, status: "M"),
            ChangeFile(path: "ios/Tests/RoundIconCentreTests.swift", added: 77, removed: 0, status: "A"),
        ]
        let loaded = PRFiles(.init(list: { RepoChanges(taskId: "t", folderName: "surfers", baseBranch: "main", files: files) }, file: { path in DiffText(diff: files.first { $0.path == path }?.patch ?? "") }, all: { DiffTexts(files: files.map { .init(path: $0.path, diff: $0.patch ?? "") }) }))
        await loaded.refresh().value
        for style in [UIUserInterfaceStyle.light, .dark] {
            let screens: [(String, AnyView)] = [
                ("list", AnyView(ScrollView { FilesListView(files: loaded, comments: [], empty: "").padding(.horizontal, 16) }.screenBackground())),
                ("diff", AnyView(FileDiffView(files: loaded, path: files[1].path, comments: []))),
            ]
            for (name, view) in screens {
                let w = UIWindow(windowScene: scene)
                w.frame = CGRect(x: 0, y: 0, width: 393, height: name == "list" ? 360 : 760)
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { view }.environment(AppStore()))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(1))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("files-\(name)-\(style == .dark ? "dark" : "light").png"))
                w.isHidden = true
            }
        }
    }

    /// Real content: the ui.tsx change from PR #75.
    static let patch = """
    @@ -41,7 +41,8 @@ const PATHS: Record<string, ReactNode> = {
       term: <path d="M3 4.5l3.5 3.5L3 11.5M8.5 12H13" />,
       code: <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" />,
       git: <><circle cx="5" cy="3.8" r="1.6" /><circle cx="5" cy="12.2" r="1.6" /></>,
    -  chev: <path d="M4.5 6.5L8 10l3.5-3.5" />,
    +  // Symmetric about the 8,8 centre (y 6.25–9.75), so the chevron sits exactly mid-height wherever it goes.
    +  chev: <path d="M4.5 6.25L8 9.75l3.5-3.5" />,
       back: <path d="M10 3.5L5.5 8l4.5 4.5" />,
       expand: <path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" />,
       collapse: <path d="M13 7H9V3M9 7l4.5-4.5M3 9h4v4M7 9l-4.5 4.5" />,
    @@ -769,8 +770,8 @@ function measureComposerExpand(
       }
       const rowW = rowEl.clientWidth;
       if (rowW <= 0) return currentlyExpanded;
    -  const rightW = rightSlotEl ? Math.max(30, rightSlotEl.offsetWidth) : 30;
    -  const inlineCap = Math.max(80, rowW - (hasPlus ? 36 : 0) - rightW - 12);
    +  const rightW = rightSlotEl ? Math.max(26, rightSlotEl.offsetWidth) : 26;
    +  const inlineCap = Math.max(80, rowW - (hasPlus ? 34 : 0) - rightW - 16);
       const lineH = parseFloat(getComputedStyle(rich).lineHeight) || 20;
       if (first.getBoundingClientRect().height > lineH * 1.45) return true;
       // Measure actual inline content width (including bold, code, @mentions and model tag buttons).
    """
}

private extension Double {
    func rounded(toPlaces n: Int) -> Double { let p = pow(10, Double(n)); return (self * p).rounded() / p }
}
