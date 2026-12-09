import PDFKit
import SwiftUI
import XCTest
@testable import Surfers

/// PDFs an agent shows as artifacts: the card draws the first page, and the open artifact is a PDFKit view that fits
/// the width, zooms up to five times and swaps in a new version in place.
@MainActor
final class ArtifactPdfTests: XCTestCase {
    /// A US Letter PDF with `pages` pages, each a red band across the top on white paper.
    private func makePdf(pages: Int = 2, name: String = "report.pdf") throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "-" + name)
        let box = CGRect(x: 0, y: 0, width: 612, height: 792)
        try UIGraphicsPDFRenderer(bounds: box).writePDF(to: url) { ctx in
            for _ in 0..<pages {
                ctx.beginPage()
                UIColor.red.setFill()
                ctx.fill(CGRect(x: 0, y: 0, width: 612, height: 100))
            }
        }
        return url
    }

    func testTheCardShowsTheFirstPageOnWhitePaper() throws {
        let url = try makePdf()
        let image = try XCTUnwrap(ThumbCache.firstPage(url, width: 400))
        XCTAssertEqual(image.size.width, 400)
        XCTAssertEqual(image.size.height, (400 * 792 / 612).rounded(), "keeps the page's shape")
        let top = try XCTUnwrap(pixel(image, x: 200, y: 10))
        let bottom = try XCTUnwrap(pixel(image, x: 200, y: Int(image.size.height) - 10))
        XCTAssertGreaterThan(top.r, 200); XCTAssertLessThan(top.g, 60)
        XCTAssertGreaterThan(bottom.r, 245); XCTAssertGreaterThan(bottom.g, 245); XCTAssertGreaterThan(bottom.b, 245)
    }

    func testTheCardFallsBackToTheIconForAFileThatIsNotAPdf() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
        try Data("not a pdf".utf8).write(to: url)
        XCTAssertNil(ThumbCache.firstPage(url))
    }

    func testTheOpenPdfFitsTheWidthZoomsAndTakesANewVersion() throws {
        let first = try makePdf(pages: 3)
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        let host = UIHostingController(rootView: PDFPage(url: first))
        window.rootViewController = host
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()
        let view = try XCTUnwrap(find(FitPDFView.self, in: host.view))
        view.layoutIfNeeded()
        XCTAssertEqual(view.document?.pageCount, 3)
        XCTAssertEqual(view.displayMode, .singlePageContinuous)
        XCTAssertEqual(view.minScaleFactor, view.scaleFactorForSizeToFit, accuracy: 0.001)
        XCTAssertEqual(view.maxScaleFactor, view.scaleFactorForSizeToFit * 5, accuracy: 0.001)
        XCTAssertGreaterThan(view.maxScaleFactor, view.minScaleFactor)
        // TEST_RUNNER_SURFERS_SHOTS=<folder> saves how the open PDF and the card's first page look.
        if let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"] {
            let shot = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try shot.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("pdf-open.png"))
            try ThumbCache.firstPage(first, width: 800)?.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("pdf-card.png"))
        }

        let second = try makePdf(pages: 1, name: "report-v2.pdf")
        host.rootView = PDFPage(url: second)
        host.view.layoutIfNeeded()
        XCTAssertEqual(view.document?.documentURL, second)
        XCTAssertEqual(view.document?.pageCount, 1)
    }

    private func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let v = view as? T { return v }
        for sub in view.subviews { if let v = find(type, in: sub) { return v } }
        return nil
    }

    private func pixel(_ image: UIImage, x: Int, y: Int) -> (r: Int, g: Int, b: Int)? {
        guard let cg = image.cgImage else { return nil }
        var px = [UInt8](repeating: 0, count: 4)
        guard let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.draw(cg, in: CGRect(x: -x, y: -(cg.height - 1 - y), width: cg.width, height: cg.height))
        return (Int(px[0]), Int(px[1]), Int(px[2]))
    }
}
