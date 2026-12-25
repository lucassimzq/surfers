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
    @Lenient var prAutofix: Bool?
    @Lenient var mergedPrs: [String]?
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
    /// Present only when the update card changed (`hasUpdateCard == true`); null means it went away.
    var hasUpdateCard = false
    var updateCard: UpdateCard?

    enum CodingKeys: String, CodingKey {
        case full, cursor, unchanged, state, collections, settings, usage, sideOrder, updateCard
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
        if c.contains(.updateCard) {
            hasUpdateCard = true
            updateCard = try? c.decodeIfPresent(UpdateCard.self, forKey: .updateCard)
        }
    }
}

/// Where each message is in Snapshot.messages, by id, handed from one state to the next. Without it every change from
/// the Mac read every message's id again to find the one that changed (92 ms for 100,000 messages in a debug build).
/// Only the newest state of a line may use it: `take` hands the places out once, and the state made from them puts
/// them back under its own stamp, so an older state finds nothing and makes its own.
final class MessageIndex: @unchecked Sendable {
    private let lock = NSLock()
    private var places: [String: Int]?
    private var stamp = 0

    func take(_ stamp: Int) -> [String: Int]? {
        lock.withLock {
            guard self.stamp == stamp, let got = places else { return nil }
            places = nil
            return got
        }
    }

    func put(_ places: [String: Int]) -> Int {
        lock.withLock {
            self.places = places
            stamp += 1
            return stamp
        }
    }
}

extension Snapshot {
    /// Applies one `StateDeltaResponse` to this snapshot. Pure value-type operation; safe to run off the main thread.
    func applying(_ delta: StateDeltaResponse) -> Snapshot {
        if delta.full, let state = delta.state { return state }
        if delta.unchanged == true { return self }
        var next = self
        next.apply(delta)
        return next
    }

    /// The same, in place: a state nothing else holds takes a change without copying its lists.
    mutating func apply(_ delta: StateDeltaResponse) {
        if delta.full, let state = delta.state { self = state; return }
        if delta.unchanged == true { return }
        var changed = MessageChange(base: rev)
        rev = Self.nextRev()
        defer {
            changed.count = messages.count
            change = changed
        }
        if let cols = delta.collections {
            if let d = cols.projects { projects = Self.apply(d, to: projects) }
            if let d = cols.tasks { tasks = Self.apply(d, to: tasks) }
            if let d = cols.messages { applyMessages(d, &changed) }
            if let d = cols.prs { prs = Self.apply(d, to: prs) }
            if let d = cols.notes { notes = Self.apply(d, to: notes) }
            if let d = cols.mcpServers { mcpServers = Self.apply(d, to: mcpServers) }
            if let d = cols.workflows { workflows = Self.apply(d, to: workflows) }
            if let d = cols.queued { queued = Self.apply(d, to: queued) }
            if let d = cols.jobs { jobs = Self.apply(d, to: jobs) }
            if let d = cols.groups { groups = Self.apply(d, to: groups) }
            if let d = cols.threads { threads = Self.apply(d, to: threads) }
        }
        if delta.hasSettings {
            tipsSeen = delta.settings?.tipsSeen ?? []
            defaultWorkflow = delta.settings?.defaultWorkflow
            prAutofix = delta.settings?.prAutofix
            mergedPrs = delta.settings?.mergedPrs ?? []
        }
        if delta.hasUsage {
            usage = delta.usage ?? [:]
        }
        if delta.hasSideOrder {
            sideOrder = delta.sideOrder
        }
        if delta.hasUpdateCard {
            updateCard = delta.updateCard
        }
    }

    /// The same rules as `apply` below, for messages: the work is as long as the change, not as the chat. The places
    /// come from the state before (MessageIndex); a message replaced or added costs one lookup, and a live run moved to
    /// the end shifts only the few messages after it.
    private mutating func applyMessages(_ delta: CollectionDelta<Message>, _ changed: inout MessageChange) {
        var places: [String: Int]
        if let got = messageIndex?.take(messageStamp), got.count == messages.count {
            places = got
        } else {
            places = Dictionary(minimumCapacity: messages.count)
            for (i, m) in messages.enumerated() { places[m.id] = i }
        }
        func renumber(from start: Int) {
            for j in start..<messages.count { places[messages[j].id] = j }
        }
        if let remove = delta.remove, !remove.isEmpty {
            changed.plain = false
            let rm = Set(remove)
            if let first = remove.compactMap({ places[$0] }).min() {
                for id in rm { places[id] = nil }
                var kept = Array(messages[..<first])
                kept.reserveCapacity(messages.count)
                for m in messages[first...] where !rm.contains(m.id) { kept.append(m) }
                messages = kept
                renumber(from: first)
            }
        }
        if let upsert = delta.upsert, !upsert.isEmpty {
            for item in upsert {
                if let i = places[item.id] {
                    changed.replaced.append((messages[i], item))
                    messages[i] = item
                } else {
                    places[item.id] = messages.count
                    messages.append(item)
                    changed.added.append(item)
                }
            }
        }
        if let move = delta.moveToEnd, !move.isEmpty {
            let spots = Set(move).compactMap { places[$0] }.sorted()
            if let first = spots.first {
                var moved: [String: Message] = [:]
                for i in spots.reversed() {
                    let m = messages.remove(at: i)
                    moved[m.id] = m
                }
                for id in move {
                    if let m = moved.removeValue(forKey: id) {
                        messages.append(m)
                        changed.moved.append(m)
                    }
                }
                renumber(from: first)
            }
        }
        if let order = delta.order {
            changed.plain = false
            let byId = Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
            messages = order.compactMap { byId[$0] }
            places = Dictionary(minimumCapacity: messages.count)
            for (i, m) in messages.enumerated() { places[m.id] = i }
        }
        let index = messageIndex ?? MessageIndex()
        messageStamp = index.put(places)
        messageIndex = index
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
