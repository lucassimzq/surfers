import Foundation

/// A single collection's incremental change from the Mac (`GET /api/state/delta?since=`).
struct CollectionDelta<T: Decodable>: Decodable {
    var upsert: [T]?
    var remove: [String]?
    /// Existing IDs moved to the end after applying remove + upsert (e.g. a live run staying last in messages).
    var moveToEnd: [String]?
    /// Full ID order when items were reordered in a way other than simple appends/removals/moveToEnd.
    var order: [String]?

    enum CodingKeys: String, CodingKey { case upsert, remove, moveToEnd, order }

    init(upsert: [T]? = nil, remove: [String]? = nil, moveToEnd: [String]? = nil, order: [String]? = nil) {
        self.upsert = upsert
        self.remove = remove
        self.moveToEnd = moveToEnd
        self.order = order
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        upsert = (try? c.decodeIfPresent(Lossy<T>.self, forKey: .upsert))?.items
        remove = try? c.decodeIfPresent([String].self, forKey: .remove)
        moveToEnd = try? c.decodeIfPresent([String].self, forKey: .moveToEnd)
        order = try? c.decodeIfPresent([String].self, forKey: .order)
    }
}

struct StateDeltaCollections: Decodable {
    var projects: CollectionDelta<Project>?
    var tasks: CollectionDelta<AgentTask>?
    var messages: CollectionDelta<Message>?
    var prs: CollectionDelta<PullRequest>?
    var notes: CollectionDelta<Note>?
    var mcpServers: CollectionDelta<McpServer>?
    var workflows: CollectionDelta<Workflow>?
    var queued: CollectionDelta<QueuedPrompt>?
    var jobs: CollectionDelta<BackgroundJob>?
    var groups: CollectionDelta<ChatGroup>?
    var threads: CollectionDelta<GroupThread>?
}

struct SnapshotSettingsDelta: Decodable {
    var tipsSeen: [String]?
    var defaultWorkflow: String?
}

/// Answer from `GET /api/state/delta?since=<cursor>`.
struct StateDeltaResponse: Decodable {
    let full: Bool
    let cursor: String
    var unchanged: Bool?
    var state: Snapshot?
    var collections: StateDeltaCollections?
    /// Present only when `settings` changed (`hasSettings == true`).
    var hasSettings = false
    var settings: SnapshotSettingsDelta?
    /// Present only when `usage` changed (`hasUsage == true`).
    var hasUsage = false
    var usage: [String: PlanUsage]?
    /// Present only when `sideOrder` changed (`hasSideOrder == true`).
    var hasSideOrder = false
    var sideOrder: [String]?

    enum CodingKeys: String, CodingKey {
        case full, cursor, unchanged, state, collections, settings, usage, sideOrder
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        full = try c.decode(Bool.self, forKey: .full)
        cursor = try c.decode(String.self, forKey: .cursor)
        unchanged = try c.decodeIfPresent(Bool.self, forKey: .unchanged)
        state = try c.decodeIfPresent(Snapshot.self, forKey: .state)
        collections = try c.decodeIfPresent(StateDeltaCollections.self, forKey: .collections)
        if c.contains(.settings) {
            hasSettings = true
            settings = try? c.decodeIfPresent(SnapshotSettingsDelta.self, forKey: .settings)
        }
        if c.contains(.usage) {
            hasUsage = true
            usage = try? c.decodeIfPresent([String: PlanUsage].self, forKey: .usage)
        }
        if c.contains(.sideOrder) {
            hasSideOrder = true
            sideOrder = try? c.decodeIfPresent([String].self, forKey: .sideOrder)
        }
    }
}

extension Snapshot {
    /// Applies one `StateDeltaResponse` to this snapshot. Pure value-type operation; safe to run off the main thread.
    func applying(_ delta: StateDeltaResponse) -> Snapshot {
        if delta.full, let state = delta.state { return state }
        if delta.unchanged == true { return self }
        var next = self
        if let cols = delta.collections {
            if let d = cols.projects { next.projects = Self.apply(d, to: next.projects) }
            if let d = cols.tasks { next.tasks = Self.apply(d, to: next.tasks) }
            if let d = cols.messages { next.messages = Self.apply(d, to: next.messages) }
            if let d = cols.prs { next.prs = Self.apply(d, to: next.prs) }
            if let d = cols.notes { next.notes = Self.apply(d, to: next.notes) }
            if let d = cols.mcpServers { next.mcpServers = Self.apply(d, to: next.mcpServers) }
            if let d = cols.workflows { next.workflows = Self.apply(d, to: next.workflows) }
            if let d = cols.queued { next.queued = Self.apply(d, to: next.queued) }
            if let d = cols.jobs { next.jobs = Self.apply(d, to: next.jobs) }
            if let d = cols.groups { next.groups = Self.apply(d, to: next.groups) }
            if let d = cols.threads { next.threads = Self.apply(d, to: next.threads) }
        }
        if delta.hasSettings {
            next.tipsSeen = delta.settings?.tipsSeen ?? []
            next.defaultWorkflow = delta.settings?.defaultWorkflow
        }
        if delta.hasUsage {
            next.usage = delta.usage ?? [:]
        }
        if delta.hasSideOrder {
            next.sideOrder = delta.sideOrder
        }
        return next
    }

    private static func apply<T: Identifiable>(_ delta: CollectionDelta<T>, to existing: [T]) -> [T] where T.ID == String {
        var out = existing
        if let remove = delta.remove, !remove.isEmpty {
            let rm = Set(remove)
            out.removeAll { rm.contains($0.id) }
        }
        if let upsert = delta.upsert, !upsert.isEmpty {
            var indexById: [String: Int] = Dictionary(minimumCapacity: out.count)
            for (i, item) in out.enumerated() { indexById[item.id] = i }
            for item in upsert {
                if let i = indexById[item.id] {
                    out[i] = item
                } else {
                    indexById[item.id] = out.count
                    out.append(item)
                }
            }
        }
        if let move = delta.moveToEnd, !move.isEmpty {
            let moveSet = Set(move)
            var movedById: [String: T] = [:]
            var kept: [T] = []
            kept.reserveCapacity(out.count)
            for item in out {
                if moveSet.contains(item.id) {
                    movedById[item.id] = item
                } else {
                    kept.append(item)
                }
            }
            for id in move {
                if let item = movedById[id] { kept.append(item) }
            }
            out = kept
        }
        if let order = delta.order {
            let byId = Dictionary(out.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
            out = order.compactMap { byId[$0] }
        }
        return out
    }
}
