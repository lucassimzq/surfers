import Foundation

/// One offline mutation waiting for the Mac to wake up, keyed by UUID so retries never double-apply.
struct QueuedDataMutation: Codable, Equatable, Identifiable {
    let idempotencyKey: String
    let projectId: String
    let payloadJSON: Data
    let createdAt: Double

    var id: String { idempotencyKey }
}

/// On-device cache for live-data artifacts: keeps the last HTML page and JSON store per bot so
/// artifacts open instantly even while your Mac is asleep, and queues offline UI edits FIFO.
final class LiveDataCache {
    private let dir: URL
    private let defaults: UserDefaults
    private let queueKey: String

    init(directory: URL? = nil, defaults: UserDefaults = .standard, queueKey: String = "surfers.offlineDataQueue") {
        let base = directory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("surfers-live-data", isDirectory: true)
        self.dir = base
        self.defaults = defaults
        self.queueKey = queueKey
    }

    private func ensureDir() {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    private func safeKey(_ raw: String) -> String {
        raw.replacingOccurrences(of: "[^A-Za-z0-9_-]", with: "_", options: .regularExpression)
    }

    // MARK: HTML cache

    func saveHTML(attachmentId: String, html: String) {
        ensureDir()
        let url = dir.appendingPathComponent("html-\(safeKey(attachmentId)).html")
        try? html.data(using: .utf8)?.write(to: url, options: .atomic)
    }

    func loadHTML(attachmentId: String) -> String? {
        let url = dir.appendingPathComponent("html-\(safeKey(attachmentId)).html")
        guard let data = try? Data(contentsOf: url) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: Store JSON cache

    func saveStore(projectId: String, data: Data) {
        ensureDir()
        let url = dir.appendingPathComponent("store-\(safeKey(projectId)).json")
        try? data.write(to: url, options: .atomic)
    }

    func loadStore(projectId: String) -> Data? {
        let url = dir.appendingPathComponent("store-\(safeKey(projectId)).json")
        return try? Data(contentsOf: url)
    }

    // MARK: Offline mutation queue

    func queued(for projectId: String? = nil) -> [QueuedDataMutation] {
        guard let raw = defaults.data(forKey: queueKey),
              let list = try? JSONDecoder().decode([QueuedDataMutation].self, from: raw) else { return [] }
        if let projectId { return list.filter { $0.projectId == projectId } }
        return list
    }

    private func saveQueue(_ list: [QueuedDataMutation]) {
        if let raw = try? JSONEncoder().encode(list) {
            defaults.set(raw, forKey: queueKey)
        }
    }

    @discardableResult
    func enqueue(projectId: String, payload: [String: Any]) -> QueuedDataMutation? {
        var enriched = payload
        let key = (payload["idempotencyKey"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? UUID().uuidString
        enriched["idempotencyKey"] = key
        guard let data = try? JSONSerialization.data(withJSONObject: enriched) else { return nil }
        let entry = QueuedDataMutation(idempotencyKey: key, projectId: projectId, payloadJSON: data, createdAt: Date().timeIntervalSince1970 * 1000)
        var list = queued()
        list.append(entry)
        saveQueue(list)
        return entry
    }

    func remove(idempotencyKey: String) {
        let list = queued().filter { $0.idempotencyKey != idempotencyKey }
        saveQueue(list)
    }

    /// Everything kept for Apps: their pages, their data and edits still waiting to go. On sign-out.
    func removeAll() {
        try? FileManager.default.removeItem(at: dir)
        defaults.removeObject(forKey: queueKey)
    }

    // MARK: Optimistic local apply (for offline responsiveness)

    /// Applies one mutation to a cached JSON store snapshot so taps inside an artifact update immediately offline.
    static func applyOptimistic(storeJSON: Data?, mutation: [String: Any]) -> Data {
        var root: [String: Any]
        if let storeJSON,
           let obj = try? JSONSerialization.jsonObject(with: storeJSON) as? [String: Any] {
            root = obj
        } else {
            root = ["rev": 0, "updatedAt": 0, "collections": [String: Any]()]
        }
        var cols = (root["collections"] as? [String: Any]) ?? [:]
        let now = Date().timeIntervalSince1970 * 1000
        let col = (mutation["collection"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let op = mutation["op"] as? String ?? ""

        if !col.isEmpty {
            switch op {
            case "upsert":
                var rows = (cols[col] as? [[String: Any]]) ?? []
                let incoming: [[String: Any]]
                if let arr = mutation["items"] as? [[String: Any]] { incoming = arr }
                else if let one = mutation["items"] as? [String: Any] { incoming = [one] }
                else { incoming = [] }
                for var item in incoming {
                    let rid = (item["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "row_\(UUID().uuidString.prefix(8))"
                    item["id"] = rid
                    item["updatedAt"] = now
                    if let idx = rows.firstIndex(where: { ($0["id"] as? String) == rid }) {
                        var merged = rows[idx]
                        for (k, v) in item { merged[k] = v }
                        rows[idx] = merged
                    } else {
                        if item["createdAt"] == nil { item["createdAt"] = now }
                        rows.insert(item, at: 0)
                    }
                }
                cols[col] = rows
            case "patch":
                if let patch = mutation["patch"] as? [String: Any] {
                    if let id = mutation["id"] as? String, !id.isEmpty, var rows = cols[col] as? [[String: Any]],
                       let idx = rows.firstIndex(where: { ($0["id"] as? String) == id }) {
                        var merged = rows[idx]
                        for (k, v) in patch {
                            if v is NSNull { merged.removeValue(forKey: k) } else { merged[k] = v }
                        }
                        merged["id"] = id
                        merged["updatedAt"] = now
                        rows[idx] = merged
                        cols[col] = rows
                    } else {
                        var doc = (cols[col] as? [String: Any]) ?? [:]
                        for (k, v) in patch {
                            if v is NSNull { doc.removeValue(forKey: k) } else { doc[k] = v }
                        }
                        cols[col] = doc
                    }
                }
            case "delete":
                var ids = Set<String>()
                if let id = mutation["id"] as? String, !id.isEmpty { ids.insert(id) }
                if let arr = mutation["items"] as? [[String: Any]] {
                    for it in arr { if let id = it["id"] as? String, !id.isEmpty { ids.insert(id) } }
                }
                if var rows = cols[col] as? [[String: Any]] {
                    rows.removeAll { ($0["id"] as? String).map { ids.contains($0) } == true }
                    cols[col] = rows
                } else if var doc = cols[col] as? [String: Any] {
                    for k in ids { doc.removeValue(forKey: k) }
                    cols[col] = doc
                }
            case "set":
                if let val = mutation["value"] { cols[col] = val }
            case "remove":
                cols.removeValue(forKey: col)
            default:
                break
            }
        }
        root["rev"] = ((root["rev"] as? Int) ?? 0) + 1
        root["updatedAt"] = now
        root["collections"] = cols
        return (try? JSONSerialization.data(withJSONObject: root)) ?? Data("{\"rev\":0,\"updatedAt\":0,\"collections\":{}}".utf8)
    }

    static let emptyStoreJSON = Data("{\"rev\":0,\"updatedAt\":0,\"collections\":{}}".utf8)
}
