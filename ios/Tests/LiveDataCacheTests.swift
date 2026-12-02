import XCTest
@testable import Surfers

final class LiveDataCacheTests: XCTestCase {
    private var tempDir: URL!
    private var defaults: UserDefaults!
    private var suiteName: String!
    private var cache: LiveDataCache!

    override func setUp() {
        super.setUp()
        tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("surfers-cache-\(UUID().uuidString)", isDirectory: true)
        suiteName = "surfers.test.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)!
        cache = LiveDataCache(directory: tempDir, defaults: defaults, queueKey: "testQueue")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: tempDir)
        defaults.removePersistentDomain(forName: suiteName)
        super.tearDown()
    }

    func testCachesHTMLAndStoreJSONOnDisk() throws {
        cache.saveHTML(attachmentId: "f_123", html: "<html><body>Tracker</body></html>")
        XCTAssertEqual(cache.loadHTML(attachmentId: "f_123"), "<html><body>Tracker</body></html>")

        let payload = Data("{\"rev\":3,\"updatedAt\":1000,\"collections\":{\"budgets\":{\"Dining\":400}}}".utf8)
        cache.saveStore(projectId: "p_spend", data: payload)
        XCTAssertEqual(cache.loadStore(projectId: "p_spend"), payload)
    }

    func testQueuesOfflineMutationsInFIFOOrderWithUUIDKeys() throws {
        let first = try XCTUnwrap(cache.enqueue(projectId: "p_1", payload: ["collection": "expenses", "op": "upsert", "items": [["title": "Coffee", "amount": 6]]]))
        let second = try XCTUnwrap(cache.enqueue(projectId: "p_1", payload: ["collection": "budgets", "op": "patch", "patch": ["Dining": 500]]))
        _ = try XCTUnwrap(cache.enqueue(projectId: "p_2", payload: ["collection": "notes", "op": "set", "value": [:]]))

        XCTAssertFalse(first.idempotencyKey.isEmpty)
        XCTAssertNotEqual(first.idempotencyKey, second.idempotencyKey)
        XCTAssertEqual(cache.queued(for: "p_1").map(\.idempotencyKey), [first.idempotencyKey, second.idempotencyKey])
        XCTAssertEqual(cache.queued().count, 3)

        cache.remove(idempotencyKey: first.idempotencyKey)
        XCTAssertEqual(cache.queued(for: "p_1").map(\.idempotencyKey), [second.idempotencyKey])
    }

    func testAppliesOptimisticMutationsOffline() throws {
        let step1 = LiveDataCache.applyOptimistic(storeJSON: nil, mutation: [
            "collection": "expenses",
            "op": "upsert",
            "items": [["id": "ex_1", "title": "Ramen", "amount": 14.5]],
        ])
        let step2 = LiveDataCache.applyOptimistic(storeJSON: step1, mutation: [
            "collection": "expenses",
            "op": "patch",
            "id": "ex_1",
            "patch": ["amount": 16.0],
        ])
        let step3 = LiveDataCache.applyOptimistic(storeJSON: step2, mutation: [
            "collection": "budgets",
            "op": "set",
            "value": ["Dining": 500],
        ])

        let obj = try XCTUnwrap(try JSONSerialization.jsonObject(with: step3) as? [String: Any])
        XCTAssertEqual(obj["rev"] as? Int, 3)
        let cols = try XCTUnwrap(obj["collections"] as? [String: Any])
        let rows = try XCTUnwrap(cols["expenses"] as? [[String: Any]])
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows.first?["amount"] as? Double, 16.0)
        let budgets = try XCTUnwrap(cols["budgets"] as? [String: Any])
        XCTAssertEqual(budgets["Dining"] as? Int, 500)

        let step4 = LiveDataCache.applyOptimistic(storeJSON: step3, mutation: [
            "collection": "expenses",
            "op": "delete",
            "id": "ex_1",
        ])
        let cols4 = try XCTUnwrap((try JSONSerialization.jsonObject(with: step4) as? [String: Any])?["collections"] as? [String: Any])
        XCTAssertEqual((cols4["expenses"] as? [[String: Any]])?.count, 0)
    }

    func testPageFrameInjectsSurfersDataBridgeAndStrictPolicy() {
        let framed = PageFrame.framed("<!doctype html><html><head><title>App</title></head><body>Hi</body></html>")
        XCTAssertTrue(framed.contains(PageFrame.policy))
        XCTAssertTrue(framed.contains("window.surfers"))
        XCTAssertTrue(framed.contains("window.__surfersDeliver"))
        XCTAssertTrue(framed.contains("data.get"))
        XCTAssertTrue(framed.contains("data.mutate"))
    }

    func testDecodesDataChangeMessageAndProjectDataRev() throws {
        let json = """
        {
          "projects": [{"id": "p_1", "name": "Spending", "face": "k", "leadBusy": false, "lastActivity": 1, "lastLine": "", "dataRev": 7}],
          "tasks": [],
          "messages": [{
            "id": "m_1", "projectId": "p_1", "role": "data", "text": "", "at": 1000,
            "dataChange": {"entryId": "dh_1", "collection": "expenses", "summary": "+1 row · Ramen", "rev": 7}
          }],
          "prs": [],
          "notes": []
        }
        """
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snap.projects.first?.dataRev, 7)
        XCTAssertEqual(snap.messages.first?.dataChange?.collection, "expenses")
        XCTAssertEqual(snap.messages.first?.dataChange?.rev, 7)
    }
}
