import CryptoKit
import Foundation

/// Files fetched from the Mac (a chat's attachments and artifact pages, a task's files), kept on the phone by what
/// they are, so opening one again doesn't download it again. Each open used to save a fresh copy in a new temporary
/// folder that was never reused or removed. Cleared on sign-out.
final class FileCache: @unchecked Sendable {
    static let shared = FileCache()

    let dir: URL
    private let lock = NSLock()

    init(directory: URL? = nil) {
        dir = directory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("surfers-files", isDirectory: true)
    }

    /// The key for a chat's file: its id never points at other bytes.
    static func key(attachment id: String) -> String { "a|" + id }

    /// The key for a task's file: its path, size and a version that moves when it may have changed (the file's
    /// modified time when the Mac sends one, else the task's last update). Size alone opened the old copy of a file
    /// rewritten to the same size. Nil when either isn't known: not kept.
    static func key(task: String, path: String, size: Int?, version: Double?) -> String? {
        guard let size, size > 0, let version, version > 0 else { return nil }
        return "t|\(task)|\(path)|\(size)|\(Int64(version))"
    }

    /// The key for a workflow step's screenshot: the size isn't listed with it, so its task's last update stands in.
    /// Nil without one: not kept.
    static func key(shot task: String, path: String, version: Double?) -> String? {
        guard let version, version > 0 else { return nil }
        return "s|\(task)|\(path)|\(Int64(version))"
    }

    /// Where a file is kept: a folder per key (hashed), holding the file under its own name.
    func url(for key: String, name: String) -> URL {
        let digest = SHA256.hash(data: Data(key.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        return dir.appendingPathComponent(digest, isDirectory: true).appendingPathComponent(name.isEmpty ? "file" : name)
    }

    /// The kept copy, if there is one.
    func cached(_ key: String, name: String) -> URL? {
        let u = url(for: key, name: name)
        return FileManager.default.fileExists(atPath: u.path) ? u : nil
    }

    /// Keeps the bytes and returns where. Written whole, so a half-written file is never read as kept.
    func store(_ data: Data, key: String, name: String) throws -> URL {
        let u = url(for: key, name: name)
        lock.lock()
        defer { lock.unlock() }
        try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: u, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return u
    }

    func removeAll() {
        lock.lock()
        defer { lock.unlock() }
        try? FileManager.default.removeItem(at: dir)
    }
}
