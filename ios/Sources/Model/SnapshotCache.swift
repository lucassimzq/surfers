import Foundation

/// The Mac's last state, kept on the phone, so Home and chats can still be read while the Mac sleeps.
/// Saved at most every so often (the Mac sends a whole new state up to 16 times a second while agents work), removed
/// on sign-out. Supports a base full snapshot plus an optional append-only delta log for incremental sync.
final class SnapshotCache: @unchecked Sendable {
    struct Saved: Sendable {
        let snap: Snapshot
        /// When the Mac sent it (ms since 1970).
        let at: Double
        /// The Mac's delta cursor for exactly this state: a cold start asks only for what changed since (P06). Nil
        /// from a state that came whole without one (an older Mac), or an older version of the app.
        var cursor: String? = nil
    }

    private let file: URL
    private let deltasFile: URL
    private let defaults: UserDefaults
    private let key: String
    /// Seconds between saves.
    let every: Double
    private let lock = NSLock()
    private var lastSave: Double?
    private let ioQueue = DispatchQueue(label: "com.heysurfers.snapshot-cache", qos: .utility)

    init(directory: URL? = nil, defaults: UserDefaults = .standard, key: String = "surfers.lastState", every: Double = 15) {
        let dir = directory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        self.file = dir.appendingPathComponent("surfers-last-state.json")
        self.deltasFile = dir.appendingPathComponent("surfers-last-deltas.jsonl")
        self.defaults = defaults
        self.key = key
        self.every = every
    }

    /// The change log is folded into the kept state once it is bigger than this. Replaying a full 2 MB log took
    /// 6.9 s at launch, and at 2 MB the log used to stop taking changes, so the kept state went stale.
    static let foldAt = 384 * 1024
    /// Past this the log stops taking changes, in case folding keeps failing (a kept state that can't be read).
    static let logCap = 2 * 1024 * 1024
    /// Written into the kept state when the log is folded in: the cursor of the last change folded. A change in the
    /// log up to that one is already in the state (the app stopped after writing the state, before emptying the log).
    static let foldedKey = "_phoneFoldedCursor"

    /// The state last saved for this Mac, if any (synchronous; prefer `loadAsync` on launch).
    func load(mac: String) -> Saved? {
        guard let meta = defaults.dictionary(forKey: key), meta["mac"] as? String == mac, let at = meta["at"] as? Double else { return nil }
        // A big log (one left full by an older version too) is folded in first: far quicker than replaying it.
        ioQueue.sync { if logSize > foldSize { fold() } }
        guard let data = try? Data(contentsOf: file), var snap = try? JSONDecoder().decode(Snapshot.self, from: data) else { return nil }
        if let deltaLog = try? Data(contentsOf: deltasFile), !deltaLog.isEmpty {
            let decoder = JSONDecoder()
            let folded = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?[Self.foldedKey] as? String
            for line in Self.unfolded(deltaLog, after: folded) {
                if let delta = try? decoder.decode(StateDeltaResponse.self, from: Data(line)) {
                    snap.apply(delta)
                }
            }
        }
        return Saved(snap: snap, at: at, cursor: meta["cursor"] as? String)
    }

    private var logSize: Int {
        ((try? FileManager.default.attributesOfItem(atPath: deltasFile.path))?[.size] as? Int) ?? 0
    }

    /// How big the log gets before it is folded in: foldAt, or half the kept state when that is more. Folding reads and
    /// writes the whole state, so at a fixed size a long history was folded every few seconds of a reply streaming in
    /// (4 s of work each time at 100,000 messages). Growing with the state, the work stays in step with what changed;
    /// reading a long log back is cheap now that a change costs only its own size (Snapshot.apply).
    private var foldSize: Int {
        let state = ((try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? Int) ?? 0
        return max(Self.foldAt, state / 2)
    }

    private var capSize: Int { max(Self.logCap, foldSize * 4) }

    /// The log's lines still to apply: all of them, or the ones after the change with cursor `folded` when it is there.
    static func unfolded(_ log: Data, after folded: String?) -> [Data.SubSequence] {
        let lines = log.split(separator: 0x0A).filter { !$0.isEmpty }
        guard let folded else { return lines }
        let cut = lines.lastIndex { line in
            ((try? JSONSerialization.jsonObject(with: Data(line))) as? [String: Any])?["cursor"] as? String == folded
        }
        return cut.map { Array(lines[(lines.index(after: $0))...]) } ?? lines
    }

    /// Folds the log into the kept state: the state with every change applied (StateJSON.apply, the same rules as
    /// Snapshot.applying), written in one step, then the log emptied. Stopped between the two, the state names the
    /// last change in it, so nothing is applied twice. Runs on ioQueue.
    private func fold() {
        guard let data = try? Data(contentsOf: file), var state = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let log = try? Data(contentsOf: deltasFile) else { return }
        var last = state[Self.foldedKey] as? String
        for line in Self.unfolded(log, after: last) {
            guard let delta = (try? JSONSerialization.jsonObject(with: Data(line))) as? [String: Any] else { continue }
            StateJSON.apply(delta, to: &state)
            if let c = delta["cursor"] as? String { last = c }
        }
        state[Self.foldedKey] = last
        guard let out = try? JSONSerialization.data(withJSONObject: state),
              (try? out.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return }
        try? FileManager.default.removeItem(at: deltasFile)
    }

    /// Loads and decodes the cached snapshot off the main thread so app launch never blocks.
    func loadAsync(mac: String) async -> Saved? {
        await Task.detached(priority: .userInitiated) { [self] in
            self.load(mac: mac)
        }.value
    }

    /// Keeps the Mac's answer as it came. Skipped when the last save was moments ago, unless `force`.
    func save(_ data: Data, mac: String, cursor: String? = nil, now: Double = Date().timeIntervalSince1970 * 1000, force: Bool = false) {
        lock.lock()
        if !force, let lastSave, now - lastSave < every * 1000 {
            lock.unlock()
            return
        }
        lastSave = now
        lock.unlock()
        do {
            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            try? FileManager.default.removeItem(at: deltasFile)
            defaults.set(Self.meta(mac, now, cursor), forKey: key)
        } catch {}
    }

    /// Saves a full snapshot asynchronously off the main thread (and clears any prior delta log).
    func saveAsync(_ data: Data, mac: String, cursor: String? = nil, now: Double = Date().timeIntervalSince1970 * 1000, force: Bool = false) {
        lock.lock()
        if !force, let lastSave, now - lastSave < every * 1000 {
            lock.unlock()
            return
        }
        lastSave = now
        lock.unlock()
        ioQueue.async { [self] in
            do {
                try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                try? FileManager.default.removeItem(at: deltasFile)
                defaults.set(Self.meta(mac, now, cursor), forKey: key)
            } catch {}
        }
    }

    private static func meta(_ mac: String, _ at: Double, _ cursor: String?) -> [String: Any] {
        var m: [String: Any] = ["mac": mac, "at": at]
        if let cursor { m["cursor"] = cursor }
        return m
    }

    /// Appends a small incremental delta to the offline cache off the main thread. `cursor`: the delta's own, kept with
    /// the state only once the delta is in the log, so the state and its cursor never disagree.
    func appendDeltaAsync(_ data: Data, mac: String, cursor: String? = nil, now: Double = Date().timeIntervalSince1970 * 1000) {
        ioQueue.async { [self] in
            guard FileManager.default.fileExists(atPath: file.path) else { return }
            if logSize > foldSize { fold() }
            // Still too big: folding failed. Never grows without end, and the kept state now misses a change, so it
            // keeps no cursor until a whole state is saved again.
            if logSize > capSize { return markGap(mac: mac) }
            var line = data
            line.append(0x0A)
            var written = false
            if FileManager.default.fileExists(atPath: deltasFile.path) {
                if let handle = try? FileHandle(forWritingTo: deltasFile) {
                    defer { try? handle.close() }
                    _ = try? handle.seekToEnd()
                    written = (try? handle.write(contentsOf: line)) != nil
                }
            } else {
                written = (try? line.write(to: deltasFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil
            }
            // Not written: the kept state misses this change, so its cursor can't move past it.
            let gap = !written || defaults.dictionary(forKey: key)?["gap"] as? Bool == true
            var m = Self.meta(mac, now, gap ? nil : cursor)
            if gap { m["gap"] = true }
            defaults.set(m, forKey: key)
            if logSize > foldSize { fold() }
        }
    }

    /// The cursor kept with the state, if any.
    var keptCursor: String? { defaults.dictionary(forKey: key)?["cursor"] as? String }

    private func markGap(mac: String) {
        var m = defaults.dictionary(forKey: key) ?? ["mac": mac]
        m["cursor"] = nil
        m["gap"] = true
        defaults.set(m, forKey: key)
    }

    /// Waits for the saves and appends asked so far (for tests).
    func settle() { ioQueue.sync {} }

    func remove() {
        lock.lock()
        lastSave = nil
        lock.unlock()
        // In turn with saves, appends and folds: one already under way can't write the state back after this.
        ioQueue.sync {
            try? FileManager.default.removeItem(at: file)
            try? FileManager.default.removeItem(at: deltasFile)
            defaults.removeObject(forKey: key)
        }
    }
}

/// The Mac's state as plain JSON, with a change from `GET /api/state/delta` applied the same way Snapshot.applying
/// applies it, so the kept state can take its log without being read into a Snapshot (which can't be written back).
enum StateJSON {
    static let collections = ["projects", "tasks", "messages", "prs", "notes", "mcpServers", "workflows", "queued", "jobs", "groups", "threads"]

    /// Whether an item of a collection reads as the app reads it. A change's items that don't are left out, as the
    /// change's own reading leaves them out (Lossy), so one bad item can't spoil the whole kept state.
    private static func reads(_ name: String, _ item: [String: Any]) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: item) else { return false }
        let d = JSONDecoder()
        switch name {
        case "projects": return (try? d.decode(Project.self, from: data)) != nil
        case "tasks": return (try? d.decode(AgentTask.self, from: data)) != nil
        case "messages": return (try? d.decode(Message.self, from: data)) != nil
        case "prs": return (try? d.decode(PullRequest.self, from: data)) != nil
        case "notes": return (try? d.decode(Note.self, from: data)) != nil
        case "mcpServers": return (try? d.decode(McpServer.self, from: data)) != nil
        case "workflows": return (try? d.decode(Workflow.self, from: data)) != nil
        case "queued": return (try? d.decode(QueuedPrompt.self, from: data)) != nil
        case "jobs": return (try? d.decode(BackgroundJob.self, from: data)) != nil
        case "groups": return (try? d.decode(ChatGroup.self, from: data)) != nil
        case "threads": return (try? d.decode(GroupThread.self, from: data)) != nil
        default: return true
        }
    }

    /// The bytes of one top-level value of a JSON object ("state" in the Mac's whole answer), found by walking the
    /// text: nothing is read into objects. Nil when the text isn't an object or has no such key.
    static func slice(_ key: String, of data: Data) -> Data? {
        let want = Array(key.utf8)
        return data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> Data? in
            let b = raw.bindMemory(to: UInt8.self)
            let n = b.count
            var i = 0
            func space() { while i < n, b[i] == 0x20 || b[i] == 0x0A || b[i] == 0x0D || b[i] == 0x09 { i += 1 } }
            /// Past a string that starts here; its contents' range.
            func string() -> Range<Int>? {
                guard i < n, b[i] == 0x22 else { return nil }
                i += 1
                let start = i
                while i < n {
                    if b[i] == 0x5C { i += 2; continue }
                    if b[i] == 0x22 { i += 1; return start..<(i - 1) }
                    i += 1
                }
                return nil
            }
            /// Past any value that starts here.
            func value() -> Bool {
                guard i < n else { return false }
                switch b[i] {
                case 0x22:
                    return string() != nil
                case 0x7B, 0x5B:
                    var depth = 0
                    while i < n {
                        let c = b[i]
                        if c == 0x22 {
                            if string() == nil { return false }
                            continue
                        }
                        if c == 0x7B || c == 0x5B {
                            depth += 1
                        } else if c == 0x7D || c == 0x5D {
                            depth -= 1
                            if depth == 0 { i += 1; return true }
                        }
                        i += 1
                    }
                    return false
                default:
                    let start = i
                    while i < n, b[i] != 0x2C, b[i] != 0x7D, b[i] != 0x5D, b[i] != 0x20, b[i] != 0x0A, b[i] != 0x0D, b[i] != 0x09 { i += 1 }
                    return i > start
                }
            }
            space()
            guard i < n, b[i] == 0x7B else { return nil }
            i += 1
            while true {
                space()
                guard let name = string() else { return nil }
                space()
                guard i < n, b[i] == 0x3A else { return nil }
                i += 1
                space()
                let start = i
                guard value() else { return nil }
                if name.count == want.count, b[name].elementsEqual(want) { return Data(b[start..<i]) }
                space()
                guard i < n, b[i] == 0x2C else { return nil }
                i += 1
            }
        }
    }

    static func apply(_ delta: [String: Any], to state: inout [String: Any]) {
        if delta["full"] as? Bool == true, let whole = delta["state"] as? [String: Any] {
            let folded = state[SnapshotCache.foldedKey]
            state = whole
            state[SnapshotCache.foldedKey] = folded
            return
        }
        if delta["unchanged"] as? Bool == true { return }
        if let cols = delta["collections"] as? [String: Any] {
            for name in collections {
                guard let d = cols[name] as? [String: Any] else { continue }
                state[name] = apply(d, to: state[name] as? [[String: Any]] ?? [], name: name)
            }
        }
        // Present means changed; null means none.
        for name in ["settings", "usage", "sideOrder", "updateCard"] where delta.keys.contains(name) {
            state[name] = delta[name] is NSNull ? nil : delta[name]
        }
    }

    private static func apply(_ d: [String: Any], to existing: [[String: Any]], name: String) -> [[String: Any]] {
        func id(_ item: [String: Any]) -> String? { item["id"] as? String }
        var out = existing
        if let remove = d["remove"] as? [String], !remove.isEmpty {
            let rm = Set(remove)
            out.removeAll { id($0).map(rm.contains) ?? false }
        }
        if let upsert = d["upsert"] as? [[String: Any]], !upsert.isEmpty {
            var at: [String: Int] = [:]
            for (i, item) in out.enumerated() { if let k = id(item) { at[k] = i } }
            for item in upsert {
                guard let k = id(item), reads(name, item) else { continue }
                if let i = at[k] { out[i] = item } else { at[k] = out.count; out.append(item) }
            }
        }
        if let move = d["moveToEnd"] as? [String], !move.isEmpty {
            let set = Set(move)
            var moved: [String: [String: Any]] = [:]
            var kept: [[String: Any]] = []
            for item in out {
                if let k = id(item), set.contains(k) { moved[k] = item } else { kept.append(item) }
            }
            for k in move { if let item = moved[k] { kept.append(item) } }
            out = kept
        }
        if let order = d["order"] as? [String] {
            var byId: [String: [String: Any]] = [:]
            for item in out { if let k = id(item) { byId[k] = item } }
            out = order.compactMap { byId[$0] }
        }
        return out
    }
}
