import XCTest
@testable import Surfers

/// The Mac's last state kept on the phone, for reading while it sleeps (SnapshotCache).
final class SnapshotCacheTests: XCTestCase {
    private func cache(every: Double = 15) -> (SnapshotCache, URL) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let defaults = UserDefaults(suiteName: "snap-\(UUID().uuidString)")!
        return (SnapshotCache(directory: dir, defaults: defaults, every: every), dir)
    }

    private let state = Data(#"{"projects":[],"tasks":[],"messages":[]}"#.utf8)

    func testKeepsTheLastStateForThatMacOnly() {
        let (c, dir) = cache()
        defer { try? FileManager.default.removeItem(at: dir) }
        XCTAssertNil(c.load(mac: "d_mac"))
        c.save(state, mac: "d_mac", now: 1000)
        XCTAssertEqual(c.load(mac: "d_mac")?.at, 1000)
        XCTAssertNil(c.load(mac: "d_other"), "another Mac's chats never show")
        c.remove()
        XCTAssertNil(c.load(mac: "d_mac"))
    }

    func testSavesAtMostEverySoOften() {
        let (c, dir) = cache(every: 15)
        defer { try? FileManager.default.removeItem(at: dir) }
        c.save(state, mac: "d_mac", now: 1000)
        c.save(state, mac: "d_mac", now: 5000)
        XCTAssertEqual(c.load(mac: "d_mac")?.at, 1000)
        c.save(state, mac: "d_mac", now: 17_000)
        XCTAssertEqual(c.load(mac: "d_mac")?.at, 17_000)
    }

    // MARK: The change log is folded into the kept state (P05)

    private let base: [String: Any] = [
        "projects": [["id": "p1", "name": "Alpha", "face": "k", "leadBusy": false, "lastActivity": 1000, "lastLine": ""]],
        "tasks": [],
        "messages": [["id": "m0", "projectId": "p1", "role": "user", "text": "Hi", "at": 1000], ["id": "run", "projectId": "p1", "role": "run", "text": "", "at": 1001]],
        "settings": ["tipsSeen": ["a"]],
    ]

    /// Change `i`: a long reply (so the log fills), the run kept last, now and then a removal, settings and an order.
    private func delta(_ i: Int) -> [String: Any] {
        var messages: [String: Any] = [
            "upsert": [["id": "m\(i)", "projectId": "p1", "role": "assistant", "text": "Reply \(i) " + String(repeating: "words ", count: 400), "at": 2000 + i],
                       ["id": "bad\(i)", "role": "assistant"]],
            "moveToEnd": ["run"],
        ]
        if i % 7 == 0 { messages["remove"] = ["m\(i - 3)"] }
        var d: [String: Any] = ["full": false, "cursor": "e:\(i)", "collections": ["messages": messages]]
        if i % 50 == 0 { d["settings"] = ["tipsSeen": ["a", "t\(i)"], "defaultWorkflow": "w\(i)"] }
        if i % 60 == 0 { d["sideOrder"] = ["p1"] }
        if i == 90 { d["usage"] = NSNull() }
        return d
    }

    private func data(_ json: [String: Any]) -> Data { try! JSONSerialization.data(withJSONObject: json) }

    /// The state the phone would have after replaying every change on the base.
    private func replayed(_ n: ClosedRange<Int>) throws -> Snapshot {
        var snap = try JSONDecoder().decode(Snapshot.self, from: data(base))
        for i in n { snap = snap.applying(try JSONDecoder().decode(StateDeltaResponse.self, from: data(delta(i)))) }
        return snap
    }

    private func assertSame(_ a: Snapshot?, _ b: Snapshot, _ why: String, line: UInt = #line) {
        XCTAssertEqual(a?.messages, b.messages, why, line: line)
        XCTAssertEqual(a?.projects, b.projects, why, line: line)
        XCTAssertEqual(a?.tipsSeen, b.tipsSeen, why, line: line)
        XCTAssertEqual(a?.defaultWorkflow, b.defaultWorkflow, why, line: line)
        XCTAssertEqual(a?.sideOrder, b.sideOrder, why, line: line)
    }

    private func logSize(_ dir: URL) -> Int {
        ((try? FileManager.default.attributesOfItem(atPath: dir.appendingPathComponent("surfers-last-deltas.jsonl").path))?[.size] as? Int) ?? 0
    }

    func testAFullLogIsFoldedIntoTheKeptStateAndKeepsUpdating() throws {
        let (c, dir) = cache()
        defer { try? FileManager.default.removeItem(at: dir) }
        c.save(data(base), mac: "d_mac", now: 1000)
        for i in 1...400 { c.appendDeltaAsync(data(delta(i)), mac: "d_mac", now: 1000 + Double(i)) }
        c.settle()
        XCTAssertLessThanOrEqual(logSize(dir), SnapshotCache.foldAt + 8 * 1024, "the log was folded in, not left to grow")
        let at = CFAbsoluteTimeGetCurrent()
        let kept = c.load(mac: "d_mac")
        print("KEPT load after 400 changes: \(Int((CFAbsoluteTimeGetCurrent() - at) * 1000)) ms")
        assertSame(kept?.snap, try replayed(1...400), "folded state matches replaying every change")
        XCTAssertEqual(kept?.at, 1400, "and it is as new as the last change")
        XCTAssertEqual(kept?.snap.messages.last?.id, "run")
    }

    /// An older version stopped writing at 2 MB and left the whole log to replay at launch (6.9 s).
    func testALogLeftFullByAnOlderVersionIsFoldedAtLaunch() throws {
        let (c, dir) = cache()
        defer { try? FileManager.default.removeItem(at: dir) }
        c.save(data(base), mac: "d_mac", now: 1000)
        var log = Data()
        var n = 0
        while log.count <= SnapshotCache.logCap {
            n += 1
            log.append(data(delta(n)))
            log.append(0x0A)
        }
        try log.write(to: dir.appendingPathComponent("surfers-last-deltas.jsonl"))
        let at = CFAbsoluteTimeGetCurrent()
        let kept = c.load(mac: "d_mac")
        print("KEPT load of a full \(log.count / 1024) KB log from an older version: \(Int((CFAbsoluteTimeGetCurrent() - at) * 1000)) ms")
        assertSame(kept?.snap, try replayed(1...n), "the full log folded in")
        XCTAssertEqual(logSize(dir), 0, "and emptied")
        // It takes changes again.
        c.appendDeltaAsync(data(delta(n + 1)), mac: "d_mac", now: 9000)
        c.settle()
        assertSame(c.load(mac: "d_mac")?.snap, try replayed(1...(n + 1)), "the kept state keeps updating")
    }

    /// Stopped after writing the folded state but before emptying the log: nothing is applied twice.
    func testAFoldCutShortAppliesNothingTwice() throws {
        let (c, dir) = cache()
        defer { try? FileManager.default.removeItem(at: dir) }
        // Change 1 adds m1, change 7 removes m4 among others: m4 must stay gone.
        var folded = base
        let through = try replayed(1...8)
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: data(base)) as? [String: Any])
        folded = state
        for i in 1...8 { StateJSON.apply(delta(i), to: &folded) }
        folded[SnapshotCache.foldedKey] = "e:8"
        c.save(data(folded), mac: "d_mac", now: 1000)
        var log = Data()
        for i in 1...10 { log.append(data(delta(i))); log.append(0x0A) }
        try log.write(to: dir.appendingPathComponent("surfers-last-deltas.jsonl"))
        XCTAssertFalse(through.messages.contains { $0.id == "m4" })
        let kept = c.load(mac: "d_mac")
        assertSame(kept?.snap, try replayed(1...10), "changes 1 to 8 were not applied again")
        XCTAssertFalse(kept?.snap.messages.contains { $0.id == "m4" } ?? true)
    }

    // MARK: The delta cursor kept with the state (P06)

    func testTheCursorIsKeptWithTheStateItBelongsTo() throws {
        let (c, dir) = cache()
        defer { try? FileManager.default.removeItem(at: dir) }
        c.save(data(base), mac: "d_mac", cursor: "ep:5", now: 1000, force: true)
        XCTAssertEqual(c.load(mac: "d_mac")?.cursor, "ep:5")
        c.appendDeltaAsync(data(delta(1)), mac: "d_mac", cursor: "ep:6")
        c.settle()
        XCTAssertEqual(c.load(mac: "d_mac")?.cursor, "ep:6", "moves with each change kept")
        // A state that came whole from an older Mac has none.
        c.save(data(base), mac: "d_mac", now: 2000, force: true)
        XCTAssertNil(c.load(mac: "d_mac")?.cursor)
    }

    func testAChangeTheLogRefusedLeavesNoCursorUntilAWholeState() throws {
        let (c, dir) = cache()
        defer { try? FileManager.default.removeItem(at: dir) }
        c.save(Data("{not json".utf8), mac: "d_mac", cursor: "ep:1", now: 1000, force: true)
        // The kept state can't be read, so folding fails and the log fills to its cap.
        var n = 0
        while logSize(dir) <= SnapshotCache.logCap {
            n += 1
            c.appendDeltaAsync(data(delta(n)), mac: "d_mac", cursor: "ep:\(n + 1)")
            c.settle()
        }
        c.appendDeltaAsync(data(delta(n + 1)), mac: "d_mac", cursor: "ep:\(n + 2)")
        c.settle()
        XCTAssertNil(c.keptCursor, "the kept state misses a change: no cursor")
        c.save(Data("{not json".utf8), mac: "d_mac", now: 2000, force: true)
        try? FileManager.default.removeItem(at: dir.appendingPathComponent("surfers-last-deltas.jsonl"))
        c.appendDeltaAsync(data(delta(1)), mac: "d_mac", cursor: "ep:50")
        c.settle()
        XCTAssertEqual(c.keptCursor, "ep:50", "after a whole state, changes carry their cursor again")
        c.save(data(base), mac: "d_mac", cursor: "ep:99", now: 3000, force: true)
        XCTAssertEqual(c.load(mac: "d_mac")?.cursor, "ep:99", "a whole state starts clean")
    }

    /// Review of P05: a save or fold under way at sign-out can't write the state back after it was removed.
    func testRemoveWaitsForASaveUnderWay() throws {
        let (c, dir) = cache()
        defer { try? FileManager.default.removeItem(at: dir) }
        c.save(data(base), mac: "d_mac", now: 1000)
        for i in 1...300 { c.appendDeltaAsync(data(delta(i)), mac: "d_mac") }
        c.saveAsync(data(base), mac: "d_mac", force: true)
        c.remove()
        c.settle()
        XCTAssertNil(c.load(mac: "d_mac"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("surfers-last-state.json").path))
    }
}
