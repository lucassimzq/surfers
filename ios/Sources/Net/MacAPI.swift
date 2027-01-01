import Foundation

struct APIError: LocalizedError {
    let status: Int
    let message: String
    /// What a refusal is about, when the Mac says (like "folder_in_use"), so the screen can offer a way through.
    var code: String? = nil
    /// With "folder_in_use": the open tasks that use the repos being removed.
    var inUse: [FolderInUse] = []
    var errorDescription: String? { message }
    /// It said no to this one call. Not: signed out, too slow or too many, or a clock that is off (the Mac's words for
    /// it in relay-link.ts), which say nothing about the call itself.
    var refusal: Bool { (400..<500).contains(status) && ![401, 403, 408, 425, 429].contains(status) && !message.hasPrefix("This request is too old") }
}

/// An open task that uses a repo you are taking off a crew member. only: it has no other folder, so Remove anyway closes it.
struct FolderInUse: Equatable, Sendable {
    let id: String
    let title: String
    let only: Bool
}

/// Calls to the Mac, through the relay. See docs/phone-api.md in the Mac repo for the full list. Each call is sealed
/// end to end and carries the same method, path and JSON it would over HTTP.
struct MacAPI {
    let relay: RelayLink
    /// The Mac's device id on your account.
    let mac: String

    /// "a=1&b=2" with every value fully escaped. URLComponents leaves "+" alone, which the Mac would read as a space.
    static func query(_ pairs: KeyValuePairs<String, String>) -> String {
        pairs.map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")" }.joined(separator: "&")
    }

    #if DEBUG
    /// Tests only: a fake Mac that answers every call (method, path, body, timeout) instead of the relay.
    nonisolated(unsafe) static var fake: (@Sendable (String, String, Data?, Double) async throws -> (Int, Data))?
    #endif

    /// Normal calls get 20 seconds (the relay adds a hop). Patient ones are for when the Mac runs git or talks to GitHub first.
    private func raw(_ method: String, _ path: String, body: Data? = nil, headers: [String: String] = [:], timeout: Double = 20, sent: (@MainActor @Sendable (Double) -> Void)? = nil) async throws -> (Int, Data) {
        #if DEBUG
        if let fake = Self.fake { return try await fake(method, path, body, timeout) }
        #endif
        // Big answers come deflated, a quarter of the size (the whole state is 2 MB). RelayInbox unpacks them.
        let asked = headers.merging(["accept-encoding": "deflate"]) { mine, _ in mine }
        let (status, _, data) = try await relay.request(to: mac, method, path, headers: asked, body: body, timeout: timeout, sent: sent)
        return (status, data)
    }

    private func json(_ body: [String: Any]?) throws -> (Data?, [String: String]) {
        guard let body else { return (nil, [:]) }
        return (try JSONSerialization.data(withJSONObject: body), ["content-type": "application/json"])
    }

    /// The answer as it came, for keeping on the phone.
    func data(_ path: String) async throws -> Data {
        let (status, data) = try await raw("GET", path)
        try Self.check(status, data)
        return data
    }

    private static func check(_ status: Int, _ data: Data) throws {
        guard (200..<300).contains(status) else {
            let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let said = body?["error"] as? String
            let tasks = (body?["tasks"] as? [[String: Any]] ?? []).compactMap { t -> FolderInUse? in
                guard let id = t["id"] as? String, let title = t["title"] as? String else { return nil }
                return FolderInUse(id: id, title: title, only: t["only"] as? Bool ?? false)
            }
            throw APIError(status: status, message: said ?? "Something went wrong (\(status))", code: body?["code"] as? String, inUse: tasks)
        }
    }

    func get<T: Decodable>(_ path: String, as type: T.Type = T.self, headers: [String: String] = [:]) async throws -> T {
        try await call("GET", path, headers: headers)
    }

    func call<T: Decodable>(_ method: String, _ path: String, body: [String: Any]? = nil, headers: [String: String] = [:], patient: Bool = false) async throws -> T {
        let (b, h) = try json(body)
        let (status, data) = try await raw(method, path, body: b, headers: h.merging(headers) { _, x in x }, timeout: patient ? 120 : 20)
        try Self.check(status, data)
        return try JSONDecoder().decode(T.self, from: data)
    }

    /// A call whose answer doesn't matter beyond "it worked".
    func send(_ method: String, _ path: String, body: [String: Any]? = nil, patient: Bool = false) async throws {
        let (b, h) = try json(body ?? [:])
        let (status, data) = try await raw(method, path, body: b, headers: h, timeout: patient ? 120 : 20)
        try Self.check(status, data)
    }

    /// Which chat this phone has open ("lead:…", "task:…"; nil: none), so the words being written there come to it as
    /// they are written. Answers what is being written there right now. A Mac from before this says 404.
    /// `work`: it can also keep work on the Lock Screen up to date, and so can its relay (LockScreenWork).
    func watchLive(_ key: String?) async throws -> (now: [LiveWords], work: Bool) {
        let (b, h) = try json(["key": key ?? NSNull()])
        let (status, data) = try await raw("POST", "/api/live/watch", body: b, headers: h)
        try Self.check(status, data)
        let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let now = said?["now"] as? [[String: Any]]
        return ((now ?? []).compactMap(LiveWords.init), said?["work"] as? Bool ?? false)
    }

    /// Work this phone shows on its Lock Screen: which chat, and iOS's token to move it along with.
    struct WorkShown {
        let id: String
        let key: String
        let token: String
        /// When it started, in ms.
        let since: Double
    }

    /// Asks the Mac to move it along from now on, and answers how it stands. Nil: nothing is shown any more.
    @discardableResult
    func showWork(_ shown: WorkShown?) async throws -> WorkActivity.ContentState? {
        let what: [String: Any] = shown.map { ["id": $0.id, "key": $0.key, "token": $0.token, "environment": Push.environment, "since": $0.since] } ?? [:]
        let (b, h) = try json(what)
        let (status, data) = try await raw("POST", "/api/live/work", body: b, headers: h)
        try Self.check(status, data)
        return shown == nil ? nil : try JSONDecoder().decode(WorkActivity.ContentState.self, from: data)
    }

    /// A page as far as it is written.
    struct PageSoFar: Decodable { let html: String; let done: Bool }
    func pageSoFar(_ id: String) async throws -> PageSoFar { try await get("/api/pages/writing/\(id)") }

    /// Reads this bot/project's live JSON data store (deflated over the relay).
    func readData(project: String) async throws -> Data {
        let (status, data) = try await raw("GET", "/api/projects/\(project)/data", headers: ["accept-encoding": "deflate"], timeout: 20)
        try Self.check(status, data)
        return data
    }

    /// Applies one live-data mutation from an artifact (or flushed offline edit).
    func mutateData(project: String, rawBody: Data) async throws -> Data {
        let (status, data) = try await raw("POST", "/api/projects/\(project)/data/mutate", body: rawBody, headers: ["content-type": "application/json", "accept-encoding": "deflate"], timeout: 20)
        try Self.check(status, data)
        return data
    }
}

extension MacAPI {
    /// Why a call to the Mac failed, in words that say what to fix.
    static func why(_ error: Error) -> String {
        if let e = error as? APIError { return e.message }
        if let e = error as? RelayError { return e.message }
        if error is DecodingError { return "That \(Desktop.word) answered, but not in a way this app understands. Update the app on the \(Desktop.word)." }
        return "Can't reach your \(Desktop.word). \(error.localizedDescription)"
    }
}

// MARK: - Files a task wrote

extension MacAPI {
    /// A file as text (first 2 MB), with code coloured by the Mac.
    func fileText(task: String, path: String) async throws -> FileText {
        try await get("/api/tasks/\(task)/files/text?" + Self.query(["path": path, "colour": "1"]))
    }

    /// The file itself, saved under its own name in a temporary folder, for images, PDFs, Quick Look and Share.
    /// With its size known, the copy is kept on the phone (FileCache) and opened from there next time.
    func download(task: String, path: String, size: Int? = nil, version: Double? = nil) async throws -> URL {
        let name = path.split(separator: "/").last.map(String.init) ?? "file"
        return try await save("/api/tasks/\(task)/files/raw?" + Self.query(["path": path]), name: name, folder: "files/\(task)",
                              key: FileCache.key(task: task, path: path, size: size, version: version))
    }

    /// A workflow step's screenshot, kept on the phone (FileCache) once its task's version is known.
    func shot(task: String, path: String, version: Double?) async throws -> URL {
        let name = path.split(separator: "/").last.map(String.init) ?? "shot.png"
        return try await save("/api/tasks/\(task)/files/raw?" + Self.query(["path": path]), name: name, folder: "files/\(task)",
                              key: FileCache.key(shot: task, path: path, version: version))
    }

    /// A file kept with a chat (an artifact's page, say), saved under its own name in a temporary folder.
    func download(project: String, file: Attachment) async throws -> URL {
        let escaped = file.name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? file.name
        return try await save("/api/projects/\(project)/files/\(file.id)/\(escaped)", name: file.name, folder: "chat/\(project)",
                              key: FileCache.key(attachment: file.id))
    }

    /// Attaches a file to a chat: the body is the file itself, its name in x-surfers-name. Same call as the Mac's "+".
    /// sent: how much of it has gone out so far, 0 to 1, for the ring on its chip.
    func upload(project: String, name: String, mime: String, data: Data, sent: (@MainActor @Sendable (Double) -> Void)? = nil) async throws -> Attachment {
        let (status, out) = try await raw("POST", "/api/projects/\(project)/uploads", body: data, headers: [
            "x-surfers-name": name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file",
            // Older Macs read only x-ao-name.
            "x-ao-name": name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file",
            "content-type": mime.isEmpty ? "application/octet-stream" : mime,
        ], timeout: 120, sent: sent)
        try Self.check(status, out)
        return try JSONDecoder().decode(Attachment.self, from: out)
    }

    private func save(_ path: String, name: String, folder sub: String, key: String? = nil) async throws -> URL {
        if let key, let kept = relay.place.files.cached(key, name: name) { return kept }
        let (status, data) = try await raw("GET", path, timeout: 120)
        if !(200..<300).contains(status) {
            let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw APIError(status: status, message: said ?? "Couldn't get that file (\(status))")
        }
        if let key { return try relay.place.files.store(data, key: key, name: name) }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(sub, isDirectory: true)
        let folder = dir.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try data.write(to: url)
        return url
    }
}
