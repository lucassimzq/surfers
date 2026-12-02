import XCTest
@testable import Surfers

final class AttachTests: XCTestCase {
    func testFileLabelsMatchTheMac() {
        XCTAssertEqual(FileLabel.kind("report.pdf", "application/pdf"), "PDF")
        XCTAssertEqual(FileLabel.kind("notes", "text/markdown"), "MARKD")
        XCTAssertEqual(FileLabel.size(900), "900 B")
        XCTAssertEqual(FileLabel.size(2048), "2 KB")
        XCTAssertEqual(FileLabel.size(1_258_291), "1.2 MB")
    }

    @MainActor
    func testPhotoNamesStayApartInTheSameSecond() {
        let at = Date(timeIntervalSince1970: 0)
        Pick.resetSeq()
        let a = Pick.stampName(ext: "jpg", now: at)
        let b = Pick.stampName(ext: "jpg", now: at)
        XCTAssertTrue(a.hasPrefix("Photo ") && a.hasSuffix(".jpg"))
        XCTAssertNotEqual(a, b)
        XCTAssertTrue(b.hasSuffix(" 2.jpg"))
    }

    func testAttachmentGoesBackWithItsMime() throws {
        let a = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"f_1","name":"a.png","size":3,"mime":"image/png"}"#.utf8))
        XCTAssertEqual(a.json["mime"] as? String, "image/png")
        XCTAssertEqual(a.json["id"] as? String, "f_1")
    }

    @MainActor
    func testVideoNamesAndOversizedLimit() {
        let at = Date(timeIntervalSince1970: 0)
        Pick.resetSeq()
        let v1 = Pick.stampName(prefix: "Video", ext: "mov", now: at)
        let v2 = Pick.stampName(prefix: "Video", ext: "mp4", now: at)
        XCTAssertTrue(v1.hasPrefix("Video ") && v1.hasSuffix(".mov"))
        XCTAssertTrue(v2.hasPrefix("Video ") && v2.hasSuffix(" 2.mp4"))

        let pending = PendingFile(name: v1, size: 1024, mime: "video/quicktime")
        XCTAssertTrue(pending.isVideo)

        let oversized = PickedFile(data: Data(), name: "huge.mov", mime: "video/quicktime", byteCount: AttachLimits.maxFile + 1)
        XCTAssertEqual(oversized.size, AttachLimits.maxFile + 1)
        let store = AppStore()
        store.attach([oversized], to: "p:1", project: "1")
        let item = store.draftFiles["p:1"]?.first
        XCTAssertEqual(item?.error, "Bigger than 30 MB.")
    }

    @MainActor
    func testLongPasteSnippetAndInlineUndo() throws {
        XCTAssertFalse(Paste.isLongPaste("hello world"))
        XCTAssertTrue(Paste.isLongPaste(String(repeating: "x", count: 800)))
        let log = (1...20).map { "Frame \($0): crash" }.joined(separator: "\n")
        XCTAssertTrue(Paste.isLongPaste(log))
        XCTAssertEqual(Paste.snippetLines(log), 20)

        Pick.resetSeq()
        let picked = Pick.pastedText(log, now: Date(timeIntervalSince1970: 0))
        XCTAssertTrue(picked.name.hasPrefix("Pasted text ") && picked.name.hasSuffix(".txt"))
        XCTAssertEqual(picked.mime, "text/plain")
        XCTAssertEqual(picked.snippet, log)

        let att = try JSONDecoder().decode(Attachment.self, from: Data(#"{"id":"f_9","name":"Pasted text 2026-11-24 at 09.30.00.txt","size":400,"mime":"text/plain"}"#.utf8))
        XCTAssertTrue(Paste.isSnippet(att))

        let store = AppStore()
        store.drafts["p:2"] = "Check this"
        store.attach([picked], to: "p:2", project: "2")
        let id = try XCTUnwrap(store.draftFiles["p:2"]?.first?.id)
        store.inlineSnippet(id, from: "p:2")
        XCTAssertNil(store.draftFiles["p:2"])
        XCTAssertEqual(store.drafts["p:2"], "Check this\n" + log)
    }
}
