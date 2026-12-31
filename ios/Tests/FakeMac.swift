import Foundation
@testable import Surfers

/// A Mac for tests, behind MacAPI.fake: it keeps a state (from a fixture), answers the state, messages, forms and
/// routines routes as the Mac does, and logs what the phone called. From the review of batch 2 (ReviewReproTests).
final class FakeMac: @unchecked Sendable {
    private let lock = NSLock()
    private var state: [String: Any]
    private var seq = 1
    private var log: [(method: String, path: String, body: [String: Any], timeout: Double)] = []
    var deltaDelay = 0.15
    var failState = false
    /// Seconds the Mac keeps changing after a message (a crew member at work), one change every 50 ms.
    var burst = 0.0
    /// Milliseconds between the answer to a send and the Mac's "changed": negative, "changed" comes first.
    var changedLag = 0
    var routines: [[String: Any]] = []
    var routinesStatus = 200
    var patchStatus = 200
    var onChanged: (@Sendable () -> Void)?

    init(_ state: [String: Any]) { self.state = state }

    func called(_ method: String, _ suffix: String) -> [[String: Any]] {
        lock.withLock { log.filter { $0.method == method && $0.path.hasSuffix(suffix) }.map(\.body) }
    }

    /// The timeouts the phone gave the calls ending so.
    func timeouts(_ method: String, _ suffix: String) -> [Double] {
        lock.withLock { log.filter { $0.method == method && $0.path.hasSuffix(suffix) }.map(\.timeout) }
    }

    /// Answers with this status to calls ending so (a 4xx refusal, say).
    var refuse: [String: Int] = [:]
    /// The state paths the phone asked, in order ("/api/state/delta?since=…").
    var deltaPaths: [String] = []

    private func form(_ id: String, _ change: (inout [String: Any]) -> Void) {
        lock.withLock {
            var msgs = state["messages"] as? [[String: Any]] ?? []
            guard let i = msgs.firstIndex(where: { $0["id"] as? String == id }), var f = msgs[i]["form"] as? [String: Any] else { return }
            change(&f)
            msgs[i]["form"] = f
            state["messages"] = msgs
            seq += 1
        }
    }

    func draft(_ id: String) -> [String: Any]? {
        lock.withLock {
            let msgs = state["messages"] as? [[String: Any]] ?? []
            return (msgs.first { $0["id"] as? String == id }?["form"] as? [String: Any])?["draft"] as? [String: Any]
        }
    }

    func setDraft(_ id: String, _ draft: [String: Any]) { form(id) { $0["draft"] = draft } }
    func answerOnMac(_ id: String) { form(id) { $0["status"] = "sent"; $0["sentAt"] = 5.0 } }

    /// Changes the Mac's state by hand and tells the phone: an agent that starts, or replies.
    func change(_ edit: (inout [String: Any]) -> Void) {
        lock.withLock {
            edit(&state)
            seq += 1
        }
        onChanged?()
    }

    private func bump() {
        lock.withLock {
            seq += 1
            var ps = state["projects"] as? [[String: Any]] ?? []
            if !ps.isEmpty { ps[0]["lastLine"] = "step \(seq)"; state["projects"] = ps }
        }
    }

    func handle(_ method: String, _ path: String, _ body: Data?, _ timeout: Double = 20) async throws -> (Int, Data) {
        let json = (body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
        if method == "GET", path.hasPrefix("/api/state/delta") {
            lock.withLock { deltaPaths.append(path) }
            try? await Task.sleep(for: .seconds(deltaDelay))
            if failState { return (500, Data("{}".utf8)) }
            let out: [String: Any] = lock.withLock { ["full": true, "cursor": "ep:\(seq)", "state": state] }
            return (200, try JSONSerialization.data(withJSONObject: out))
        }
        lock.withLock { log.append((method, path, json, timeout)) }
        if let status = lock.withLock({ refuse.first { path.hasSuffix($0.key) }?.value }) {
            return (status, Data(#"{"error":"Refused"}"#.utf8))
        }
        if method == "GET", path.hasPrefix("/api/routines") {
            if routinesStatus != 200 { return (routinesStatus, Data(#"{"error":"Not found"}"#.utf8)) }
            return (200, try JSONSerialization.data(withJSONObject: lock.withLock { routines }))
        }
        if method == "PATCH", path.hasPrefix("/api/routines/") {
            try? await Task.sleep(for: .milliseconds(80))
            if patchStatus != 200 { return (patchStatus, Data(#"{"error":"Something went wrong on the Mac"}"#.utf8)) }
            let id = String(path.dropFirst("/api/routines/".count))
            lock.withLock {
                if let i = routines.firstIndex(where: { $0["id"] as? String == id }) { routines[i]["enabled"] = json["enabled"] }
            }
            return (200, Data("{}".utf8))
        }
        if method == "POST", path.hasSuffix("/run") {
            try? await Task.sleep(for: .milliseconds(80))
            return (200, Data(#"{"id":"t_new"}"#.utf8))
        }
        // A file attached to a chat: the Mac answers with what it kept.
        if method == "POST", path.hasSuffix("/uploads") {
            let n = lock.withLock { () -> Int in seq += 1; return seq }
            return (200, Data(#"{"id":"f_up\#(n)","name":"upload","size":\#(body?.count ?? 0)}"#.utf8))
        }
        // A post in a group starts a thread, which the Mac answers with.
        if method == "POST", path.hasPrefix("/api/groups/"), path.hasSuffix("/messages") {
            let gid = String(path.split(separator: "/")[2])
            return (200, Data(#"{"id":"th_new","groupId":"\#(gid)"}"#.utf8))
        }
        if method == "POST", path.hasSuffix("/messages"), let text = json["text"] as? String {
            let parts = path.split(separator: "/")
            let pid = parts.count > 2 ? String(parts[2]) : ""
            lock.withLock {
                seq += 1
                var msgs = state["messages"] as? [[String: Any]] ?? []
                msgs.append(["id": "m_echo\(seq)", "projectId": pid, "role": "user", "text": text, "at": Date().timeIntervalSince1970 * 1000])
                state["messages"] = msgs
            }
            if changedLag < 0 {
                onChanged?()
                try? await Task.sleep(for: .milliseconds(-changedLag))
            } else if changedLag > 0 {
                let lag = changedLag
                Task.detached { [self] in
                    try? await Task.sleep(for: .milliseconds(lag))
                    onChanged?()
                }
            } else {
                onChanged?()
            }
            if burst > 0 {
                let n = Int(burst / 0.05)
                Task.detached { [self] in
                    for _ in 0..<n {
                        try? await Task.sleep(for: .milliseconds(50))
                        bump()
                        onChanged?()
                    }
                }
            }
            return (200, Data("{}".utf8))
        }
        if method == "POST", path.hasSuffix("/draft") {
            let id = String(path.split(separator: "/")[2])
            form(id) { $0["draft"] = json["draft"] }
        }
        if method == "POST", path.hasSuffix("/answer") {
            let id = String(path.split(separator: "/")[2])
            form(id) { $0["status"] = "sent" }
        }
        return (200, Data("{}".utf8))
    }
}
