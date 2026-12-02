import UIKit
import XCTest
@testable import Surfers

/// What the phone keeps of an account: drafts survive a restart (P19), and nothing survives sign-out (P21).
@MainActor
final class SignOutTests: XCTestCase {
    func testDraftsAreKeptAcrossRestartsWithoutBlankOnes() throws {
        let d = try XCTUnwrap(UserDefaults(suiteName: "drafts-\(UUID().uuidString)"))
        AppStore.saveDrafts(["p:p1": "Half a thought", "t:t1": "  \n"], d)
        XCTAssertEqual(AppStore.loadDrafts(d), ["p:p1": "Half a thought"])
        AppStore.saveDrafts([:], d)
        XCTAssertNil(d.object(forKey: AppStore.draftsKey))
    }

    func testSignOutForgetsWhatThePhoneKeptOfTheAccount() throws {
        let store = AppStore()
        let d = UserDefaults.standard
        store.drafts["p:p1"] = "Unsent words"
        store.outbox = [OfflineOutboxItem(id: "o1", projectId: "p1", taskId: nil, text: "queued while asleep", createdAt: 1)]
        d.set("me@example.com", forKey: "signInEmail")
        d.set(["g1": "thread:th1"], forKey: OpenMemory.key)
        store.liveCache.saveStore(projectId: "p1", data: Data("{}".utf8))
        _ = store.liveCache.enqueue(projectId: "p1", payload: ["op": "add"])
        let kept = try FileCache.shared.store(Data("file".utf8), key: FileCache.key(attachment: "att_signout"), name: "a.txt")
        store.forgetAccount()
        XCTAssertTrue(store.drafts.isEmpty)
        XCTAssertNil(d.object(forKey: AppStore.draftsKey))
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertNil(d.object(forKey: "surfers.offlineOutbox"))
        XCTAssertNil(d.string(forKey: "signInEmail"))
        XCTAssertNil(d.object(forKey: OpenMemory.key))
        XCTAssertNil(store.liveCache.loadStore(projectId: "p1"))
        XCTAssertTrue(store.liveCache.queued().isEmpty, "a different account never replays these edits")
        XCTAssertFalse(FileManager.default.fileExists(atPath: kept.path), "downloads are gone")
    }

    func testTheFileCacheKeepsAFileByWhatItIs() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let cache = FileCache(directory: dir)
        XCTAssertNil(FileCache.key(task: "t1", path: "a.md", size: nil, version: 1), "a working task's file can change under its path")
        let key = try XCTUnwrap(FileCache.key(task: "t1", path: "a.md", size: 4, version: 1))
        XCTAssertNil(cache.cached(key, name: "a.md"))
        let u = try cache.store(Data("abcd".utf8), key: key, name: "a.md")
        XCTAssertEqual(cache.cached(key, name: "a.md"), u)
        XCTAssertEqual(u.lastPathComponent, "a.md", "kept under its own name, for sharing")
        XCTAssertNil(cache.cached(try XCTUnwrap(FileCache.key(task: "t1", path: "a.md", size: 5, version: 1)), name: "a.md"), "a new size is a new file")
        XCTAssertNil(cache.cached(try XCTUnwrap(FileCache.key(task: "t1", path: "a.md", size: 4, version: 2)), name: "a.md"), "rewritten to the same size: a new version, not the old copy")
        XCTAssertNil(FileCache.key(task: "t1", path: "a.md", size: 4, version: nil), "no version known: not kept")
        cache.removeAll()
        XCTAssertNil(cache.cached(key, name: "a.md"))
    }
}

/// Pictures for cards are made small off the main thread (P15).
final class ThumbTests: XCTestCase {
    func testAPictureIsMadeCardSized() throws {
        let big = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 2000), format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }()).image { ctx in
            UIColor.orange.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 3000, height: 2000))
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("thumb-\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: url) }
        try XCTUnwrap(big.pngData()).write(to: url)
        let small = try XCTUnwrap(ThumbCache.downsampled(url, maxPixels: 600))
        XCTAssertEqual(max(small.size.width * small.scale, small.size.height * small.scale), 600, accuracy: 1)
    }
}
