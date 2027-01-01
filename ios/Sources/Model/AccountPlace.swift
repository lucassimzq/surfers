import Foundation

/// Where one account keeps its things on this phone. Each account signed in here has a place of its own: its sign-in and
/// key, its state, its files and everything you typed there. Nothing is looked up across two of them, so work and
/// personal can't get mixed.
///
/// The first account keeps the names everything had before there could be two, so nothing has to move.
final class AccountPlace: @unchecked Sendable {
    /// "" for the first account, then a short random id.
    let id: String
    let defaults: UserDefaults
    /// Where its state is kept (SnapshotCache), and its Apps' pages and data (LiveDataCache).
    let caches: URL
    /// Files fetched from its computer.
    let files: FileCache

    static let first = AccountPlace("")
    /// The one in front (Accounts), for what the screens keep by themselves: what to call its computer, folded briefs.
    static var front = first

    init(_ id: String) {
        self.id = id
        let all = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        guard !id.isEmpty else {
            (defaults, caches, files) = (.standard, all, .shared)
            return
        }
        defaults = UserDefaults(suiteName: Self.suite(id)) ?? .standard
        caches = all.appendingPathComponent("account-" + id, isDirectory: true)
        files = FileCache(directory: caches.appendingPathComponent("surfers-files", isDirectory: true))
        try? FileManager.default.createDirectory(at: caches, withIntermediateDirectories: true)
    }

    static func suite(_ id: String) -> String { "com.heysurfers.ios.account." + id }

    /// A new one's id. Short: it goes into file and Keychain names, and into links of its own (WorkLink).
    static func newId() -> String { String(UUID().uuidString.prefix(8)).lowercased() }

    /// What it calls something in the Keychain.
    func secret(_ name: String) -> String { PushSecrets.name(name, id) }

    /// Signed out for good: whatever is left of it goes too. Never the first one's, whose defaults are the app's own.
    func erase() {
        guard !id.isEmpty else { return }
        UserDefaults.standard.removePersistentDomain(forName: Self.suite(id))
        try? FileManager.default.removeItem(at: caches)
    }
}
