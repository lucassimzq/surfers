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

    /// A small real picture, as PNG bytes.
    private func png(_ side: CGFloat = 400) -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).pngData { ctx in
            UIColor.systemPurple.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: side, height: side))
        }
    }

    /// The complaint: a pasted or picked picture showed nothing until it had been read, converted and shrunk.
    /// Now its chip is there before any of that starts.
    @MainActor
    func testAChipShowsAtOnceWhileThePictureIsStillBeingRead() async {
        let store = AppStore()
        let data = png()
        let gate = AsyncStream<Void>.makeStream()
        let files = ReadingFiles(hints: [.init(mime: "image/jpeg"), .init(name: "notes.pdf", mime: "application/pdf")]) { i in
            // The read takes as long as it takes; the chips don't wait for it.
            for await _ in gate.stream { break }
            return i == 0 ? PickedFile(data: data, name: "Photo 1.png", mime: "image/png") : nil
        }
        let tasks = store.attach(reading: files, to: "p:1", project: "1")
        // Same turn of the main thread: both chips are in the draft, spinning, the photo's place held.
        let now = store.draftFiles["p:1"] ?? []
        XCTAssertEqual(now.count, 2)
        XCTAssertTrue(now.allSatisfy { $0.uploading && $0.reading })
        XCTAssertNil(now[0].preview)
        XCTAssertEqual(now[0].name, "")
        XCTAssertEqual(now[1].name, "notes.pdf")
        gate.continuation.finish()
        for t in tasks { await t.value }
        let after = store.draftFiles["p:1"] ?? []
        // The photo's chip filled in with its name and a small picture; the one that couldn't be read says so.
        XCTAssertEqual(after[0].name, "Photo 1.png")
        XCTAssertEqual(after[0].size, data.count)
        XCTAssertFalse(after[0].reading)
        XCTAssertNotNil(after[0].preview)
        XCTAssertEqual(after[1].error, "Couldn't read it. Try picking it again.")
        XCTAssertEqual(after[1].name, "notes.pdf")
    }

    @MainActor
    func testAChipTakenOutWhileItIsReadStaysOut() async {
        let store = AppStore()
        let data = png(40)
        let gate = AsyncStream<Void>.makeStream()
        let tasks = store.attach(reading: ReadingFiles(hints: [.init(mime: "image/jpeg")]) { _ in
            for await _ in gate.stream { break }
            return PickedFile(data: data, name: "Photo.png", mime: "image/png")
        }, to: "p:1", project: "1")
        store.dropFile(store.draftFiles["p:1"]![0].id, from: "p:1")
        gate.continuation.finish()
        for t in tasks { await t.value }
        XCTAssertNil(store.draftFiles["p:1"])
    }

    @MainActor
    func testReadingKeepsTheLimits() async {
        let store = AppStore()
        let hints = (0..<(AttachLimits.maxFiles + 1)).map { _ in ReadingFiles.Hint(mime: "image/jpeg") }
        let tasks = store.attach(reading: ReadingFiles(hints: hints) { i in
            i == 0 ? PickedFile(data: Data(), name: "huge.mov", mime: "video/quicktime", byteCount: AttachLimits.maxFile + 1) : nil
        }, to: "p:1", project: "1")
        // One over the count is refused at once, without being read.
        XCTAssertEqual(tasks.count, AttachLimits.maxFiles)
        XCTAssertEqual(store.draftFiles["p:1"]?.last?.error, "Attach up to 10 files at a time.")
        for t in tasks { await t.value }
        XCTAssertEqual(store.draftFiles["p:1"]?.first?.error, "Bigger than 30 MB.")
    }

    /// The chip's small picture comes straight from the file's bytes, without opening the picture at full size.
    func testThumbnailIsSmallAndComesFromTheBytes() {
        let thumb = Pick.thumbnail(png(1200))
        XCTAssertNotNil(thumb)
        XCTAssertLessThanOrEqual(max(thumb!.size.width * thumb!.scale, thumb!.size.height * thumb!.scale), 168)
        XCTAssertNil(Pick.thumbnail(Data("not a picture".utf8)))
    }
}
