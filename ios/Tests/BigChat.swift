import Foundation
@testable import Surfers

/// A made-up Mac with one very long chat, the same every time (seeded), for the tests that time long chats
/// (BigChatPerfTests, LongChatTests): a bot "p_big" whose own chat has `messages` messages shaped like a real one
/// (your asks, progress notes, runs with phases and steps, replies with headings, lists, code and tables; about 450 to
/// 700 bytes a message), a few tasks started from it, and a second bot with a short chat.
enum BigChat {
    /// SplitMix64: the same numbers on every run and machine.
    struct Seeded {
        var state: UInt64
        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
        mutating func upTo(_ n: Int) -> Int { Int(next() % UInt64(n)) }
    }

    static let bot = "p_big"
    static let chat = "p:p_big"
    static let other = "p_small"

    private static let words = """
    the chat list draws every reply once only when rows change so scrolling stays smooth and a long history costs nothing \
    more than a short one we read the index off the main thread then hand each screen what it shows a page of older \
    messages goes in above while what you read stays put the phone keeps the last state for when your Mac sleeps tests \
    measure frames memory and how long an update takes from the wire to the screen
    """.split(separator: " ").map(String.init)

    private static func sentence(_ r: inout Seeded, _ n: Int) -> String {
        var out: [String] = []
        for _ in 0..<n { out.append(words[r.upTo(words.count)]) }
        out[0] = out[0].capitalized
        return out.joined(separator: " ") + "."
    }

    private static func reply(_ r: inout Seeded, _ turn: Int) -> String {
        var t = "**Answer \(turn).** " + sentence(&r, 14 + r.upTo(10)) + "\n\n"
        t += "## What I found\n" + sentence(&r, 22 + r.upTo(20)) + " " + sentence(&r, 12 + r.upTo(12)) + "\n\n"
        t += "## What changes\n"
        for _ in 0..<(2 + r.upTo(3)) { t += "- " + sentence(&r, 9 + r.upTo(10)) + "\n" }
        switch turn % 4 {
        case 0:
            t += "\n```swift\nlet first = ChatWindow.split(rows)\nfor row in rows[first...] { draw(row) }\n```\n"
        case 1:
            t += "\n| Chat | Before | After |\n|---|---|---|\n| 1,000 | \(20 + r.upTo(30)) ms | \(2 + r.upTo(5)) ms |\n| 100,000 | \(900 + r.upTo(400)) ms | \(2 + r.upTo(5)) ms |\n"
        case 2:
            t += "\n1. " + sentence(&r, 8) + "\n2. " + sentence(&r, 9) + "\n3. " + sentence(&r, 7) + "\n"
        default:
            t += "\n" + sentence(&r, 18 + r.upTo(14)) + "\n"
        }
        return t
    }

    private static func run(_ r: inout Seeded, at: Double, live: Bool = false) -> [String: Any] {
        var phases: [[String: Any]] = []
        let n = 2 + r.upTo(2)
        var t = at
        for p in 0..<n {
            let steps = (0..<(4 + r.upTo(5))).map { _ in
                ["Read", "Edit", "Search", "Run"][r.upTo(4)] + " ios/Sources/" + words[r.upTo(words.count)].capitalized + words[r.upTo(words.count)].capitalized + ".swift"
            }
            let last = live && p == n - 1
            var phase: [String: Any] = ["title": ["Reading the code", "Making the change", "Checking it works", "Writing it up"][p % 4],
                                        "state": last ? "live" : "done", "steps": steps, "startedAt": t]
            if !last { phase["endedAt"] = t + 9000 }
            phases.append(phase)
            t += 9000
        }
        var out: [String: Any] = ["live": live, "startedAt": at, "phases": phases]
        if !live { out["endedAt"] = t }
        return out
    }

    /// The Mac's state as JSON objects. `messages`: how many the long chat has (the whole state has a few more: the
    /// tasks' own chats and the second bot's).
    static func state(messages n: Int, seed: UInt64 = 42, busy: Bool = false) -> [String: Any] {
        var r = Seeded(state: seed)
        var msgs: [[String: Any]] = []
        msgs.reserveCapacity(n + 200)
        var tasks: [[String: Any]] = []
        var at = 1_760_000_000_000.0
        var count = 0
        func add(_ role: String, _ text: String, _ extra: [String: Any] = [:], project: String = bot, task: String? = nil) {
            var m: [String: Any] = ["id": String(format: "m_%07d", msgs.count), "projectId": project, "role": role, "text": text, "at": at]
            if let task { m["taskId"] = task }
            for (k, v) in extra { m[k] = v }
            msgs.append(m)
            at += 20_000
            if project == bot && task == nil { count += 1 }
        }
        var turn = 0
        while count < n {
            // A new turn a few minutes on; now and then hours later, so some rows get a time line over them.
            at += turn % 20 == 0 ? 7_200_000 : 180_000
            add("user", "Ask \(turn): " + sentence(&r, 12 + r.upTo(14)) + " " + sentence(&r, 8 + r.upTo(10)), ["delivery": "read"])
            if count >= n { break }
            for _ in 0..<(2 + r.upTo(3)) where count < n - 2 {
                add("assistant", sentence(&r, 10 + r.upTo(14)), ["progress": true])
            }
            if count < n - 1 { add("run", "", ["run": run(&r, at: at)]) }
            if turn % 150 == 7, count < n - 1 {
                let tid = "t_\(tasks.count)"
                tasks.append(["id": tid, "projectId": bot, "title": "Task \(tasks.count): " + sentence(&r, 5), "brief": sentence(&r, 12), "model": "", "effort": "medium",
                              "status": "done", "busy": false, "line": "", "createdAt": at, "updatedAt": at + 60_000])
                add("card", "Task", ["cardTaskId": tid])
                add("user", sentence(&r, 12), [:], task: tid)
                add("run", "", ["run": run(&r, at: at)], task: tid)
                add("assistant", reply(&r, turn), [:], task: tid)
            }
            add("assistant", reply(&r, turn), ["by": ["agent": "claude", "model": "opus"]])
            turn += 1
        }
        for i in 0..<30 {
            add(i % 2 == 0 ? "user" : "assistant", i % 2 == 0 ? sentence(&r, 10) : reply(&r, i), [:], project: other)
        }
        return [
            "projects": [
                ["id": bot, "kind": "bot", "name": "Builder", "face": "k", "leadBusy": busy, "leadStep": busy ? "Writing" : "", "lastActivity": at, "lastLine": "", "seenAt": at + 1],
                ["id": other, "kind": "bot", "name": "Designer", "face": "k", "leadBusy": false, "lastActivity": 1.0, "lastLine": "", "seenAt": at + 1],
            ],
            "tasks": tasks,
            "messages": msgs,
        ]
    }

    static func json(_ state: [String: Any]) -> Data { try! JSONSerialization.data(withJSONObject: state) }

    /// The whole state as the Mac's first answer to /api/state/delta.
    static func full(_ state: [String: Any], cursor: String = "c:0") -> Data {
        try! JSONSerialization.data(withJSONObject: ["full": true, "cursor": cursor, "state": state])
    }

    /// One change as the Mac sends it: these messages added or replaced.
    static func delta(cursor: String, upsert: [[String: Any]], moveToEnd: [String]? = nil, projects: [[String: Any]]? = nil) -> Data {
        var messages: [String: Any] = ["upsert": upsert]
        if let moveToEnd { messages["moveToEnd"] = moveToEnd }
        var cols: [String: Any] = ["messages": messages]
        if let projects { cols["projects"] = ["upsert": projects] }
        return try! JSONSerialization.data(withJSONObject: ["full": false, "cursor": cursor, "collections": cols])
    }

    /// A reply being written at the end of the long chat: the same message, `step` chunks long.
    static func streaming(_ step: Int, id: String = "m_stream", at: Double = 1_990_000_000_000) -> [String: Any] {
        var r = Seeded(state: 7)
        var text = "**Streaming.** "
        // A new paragraph every few sentences, as replies have.
        for i in 0...step { text += sentence(&r, 12) + (i % 4 == 3 ? "\n\n" : " ") }
        return ["id": id, "projectId": bot, "role": "assistant", "text": text, "at": at]
    }

    static func snapshot(_ state: [String: Any]) -> Snapshot { try! JSONDecoder().decode(Snapshot.self, from: json(state)) }
}

/// A Mac behind MacAPI.fake that answers /api/state/delta with the whole state first and then with everything put in
/// `push` since the last ask, as one change (the last version of each message), as the real one does: "unchanged"
/// when there is nothing.
final class DeltaMac: @unchecked Sendable {
    private let lock = NSLock()
    private let first: Data
    private var upserts: [[String: Any]] = []
    private var moves: [String] = []
    private var projects: [[String: Any]] = []
    private var seq = 0
    private(set) var asks = 0

    init(_ state: [String: Any]) { first = BigChat.full(state) }

    /// Adds to the next change; the caller then says "changed" to the store.
    func push(upsert: [[String: Any]], moveToEnd: [String]? = nil, projects: [[String: Any]]? = nil) {
        lock.withLock {
            seq += 1
            for m in upsert {
                if let i = upserts.firstIndex(where: { $0["id"] as? String == m["id"] as? String }) { upserts[i] = m } else { upserts.append(m) }
            }
            for id in moveToEnd ?? [] { moves.removeAll { $0 == id }; moves.append(id) }
            if let projects { self.projects = projects }
        }
    }

    func handle(_ method: String, _ path: String) -> (Int, Data) {
        guard method == "GET", path.hasPrefix("/api/state/delta") else {
            return path.hasPrefix("/api/agents") ? (404, Data(#"{"error":"none"}"#.utf8)) : (200, Data("{}".utf8))
        }
        return lock.withLock {
            asks += 1
            if !path.contains("since=") { return (200, first) }
            if upserts.isEmpty && moves.isEmpty && projects.isEmpty { return (200, Data(#"{"full":false,"cursor":"c:\#(seq)","unchanged":true}"#.utf8)) }
            let out = BigChat.delta(cursor: "c:\(seq)", upsert: upserts, moveToEnd: moves.isEmpty ? nil : moves, projects: projects.isEmpty ? nil : projects)
            upserts = []
            moves = []
            projects = []
            return (200, out)
        }
    }

    func install() {
        MacAPI.fake = { [self] method, path, _, _ in handle(method, path) }
    }
}
