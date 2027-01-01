import Foundation

/// Something shared to Surfers from another app (a photo, a link, a file), waiting for the app to send it.
/// The Share extension can't reach the Mac itself: the connection and its keys live in the app. So it leaves what you
/// shared here, in the folder both can read, and the app sends it the next time it is open (AppStore.sendShared).
struct SharedItem: Codable, Equatable, Identifiable {
    struct File: Codable, Equatable {
        /// The name the Mac gets.
        let name: String
        let mime: String
        /// Its name inside the item's folder.
        let stored: String
    }

    /// Also the message's idempotency key, so a send that is tried twice arrives once.
    let id: String
    /// The crew member's or group's id.
    let target: String
    let group: Bool
    /// Its name when you shared, for the notice if it is gone by the time the app sends.
    let targetName: String
    var text: String
    var files: [File] = []
    /// When you shared it (ms since 1970).
    let at: Double
    /// Whose crew it is for, when that isn't this phone's first account (AccountPlace).
    var account: String?

    /// Only the account it is for sends it.
    func isFor(_ place: String) -> Bool { (account ?? "") == place }
}

enum ShareInbox {
    static let folder = "share-inbox"
    /// The same limits as the "+" in a chat (AttachLimits).
    static let maxFile = 30 * 1024 * 1024
    static let maxFiles = 10

    static func dir(_ base: URL? = SharedBox.dir) -> URL? { base?.appendingPathComponent(folder, isDirectory: true) }

    /// The message's words: your note, then anything shared as text, then the links, each on its own line.
    static func text(note: String, texts: [String] = [], links: [String] = []) -> String {
        ([note] + texts + links)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n\n")
    }

    /// A file's name made safe to keep on disk, numbered when two share a name.
    static func storedName(_ name: String, taken: Set<String>) -> String {
        let clean = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        let base = clean.isEmpty ? "file" : clean
        guard taken.contains(base) else { return base }
        let ext = (base as NSString).pathExtension
        let stem = (base as NSString).deletingPathExtension
        var n = 2
        while taken.contains(ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)") { n += 1 }
        return ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)"
    }

    /// Keeps what was shared: a folder per item with the files and an item.json, written last so a half-written item
    /// is never picked up. Files past the limits are left out. Returns nil when there is no shared folder or nothing to keep.
    @discardableResult
    static func add(target: String, group: Bool, targetName: String, text: String, files: [(name: String, mime: String, data: Data)],
                    id: String = UUID().uuidString, at: Double = Date().timeIntervalSince1970 * 1000, account: String = "", base: URL? = SharedBox.dir) -> SharedItem? {
        guard let root = dir(base) else { return nil }
        let kept = files.filter { $0.data.count <= maxFile && !$0.data.isEmpty }.prefix(maxFiles)
        guard !text.isEmpty || !kept.isEmpty else { return nil }
        let home = root.appendingPathComponent(id, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
            var out: [SharedItem.File] = []
            var taken: Set<String> = ["item.json"]
            for f in kept {
                let stored = storedName(f.name, taken: taken)
                taken.insert(stored)
                try f.data.write(to: home.appendingPathComponent(stored), options: .atomic)
                out.append(.init(name: f.name, mime: f.mime, stored: stored))
            }
            let item = SharedItem(id: id, target: target, group: group, targetName: targetName, text: text, files: out, at: at, account: account.isEmpty ? nil : account)
            try JSONEncoder().encode(item).write(to: home.appendingPathComponent("item.json"), options: .atomic)
            return item
        } catch {
            try? FileManager.default.removeItem(at: home)
            return nil
        }
    }

    /// Everything waiting, oldest first.
    static func all(base: URL? = SharedBox.dir) -> [SharedItem] {
        guard let root = dir(base), let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return [] }
        return names.compactMap { name -> SharedItem? in
            guard let data = try? Data(contentsOf: root.appendingPathComponent(name).appendingPathComponent("item.json")) else { return nil }
            return try? JSONDecoder().decode(SharedItem.self, from: data)
        }
        .sorted { $0.at < $1.at }
    }

    static func data(of file: SharedItem.File, in item: SharedItem, base: URL? = SharedBox.dir) -> Data? {
        guard let root = dir(base) else { return nil }
        return try? Data(contentsOf: root.appendingPathComponent(item.id).appendingPathComponent(file.stored))
    }

    static func remove(_ id: String, base: URL? = SharedBox.dir) {
        guard let root = dir(base) else { return }
        try? FileManager.default.removeItem(at: root.appendingPathComponent(id, isDirectory: true))
    }

    /// Signing out: nothing shared under one account goes out under the next. What was for another account stays.
    static func clear(_ account: String = "", base: URL? = SharedBox.dir) {
        guard let root = dir(base) else { return }
        let others = all(base: base).filter { !$0.isFor(account) }
        guard !others.isEmpty else { try? FileManager.default.removeItem(at: root); return }
        for item in all(base: base) where item.isFor(account) { remove(item.id, base: base) }
    }
}
