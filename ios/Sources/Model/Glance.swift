import Foundation

/// The folder the app shares with its widget and its Share extension (an App Group). Nil when the build has no
/// App Group (an unsigned build on a real iPhone): the widget then shows nothing new and sharing has nowhere to go.
enum SharedBox {
    static let group = "group.com.heysurfers.ios"

    /// Looked up once: the app asks on every state the Mac sends.
    static let dir: URL? = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
}

/// What the widget and the Share extension know about the Mac's last state: three counts and who you can write to.
/// A few hundred bytes, written by the app whenever one of them changes. Names only, never messages.
struct Glance: Codable, Equatable {
    /// Someone you can share to: a crew member or a group.
    struct Row: Codable, Equatable, Identifiable {
        let id: String
        let name: String
        let group: Bool
        /// A group: how many crew members are in it.
        var members: Int?
        /// Its face on the Share sheet: a crew member's cat id (Avatars), or a group's first four. Missing from an
        /// older file: the sheet falls back to the face its id gives.
        var faces: [String]?
    }

    var needs = 0
    var working = 0
    var ready = 0
    /// In the sidebar's order: pinned first, then latest.
    var rows: [Row] = []

    /// Each account has a file of its own (AccountPlace's id; "" for the first).
    static func file(_ account: String = "") -> String { account.isEmpty ? "glance.json" : "glance-\(account).json" }

    /// "2 need you · 3 working". "All clear" with nothing open.
    var line: String {
        var parts: [String] = []
        if needs > 0 { parts.append(needs == 1 ? "1 needs you" : "\(needs) need you") }
        if working > 0 { parts.append("\(working) working") }
        if ready > 0 { parts.append("\(ready) ready") }
        return parts.isEmpty ? "All clear" : parts.joined(separator: " · ")
    }

    /// The same three numbers: whether the widget has anything new to draw.
    func sameCounts(as other: Glance?) -> Bool {
        guard let other else { return false }
        return needs == other.needs && working == other.working && ready == other.ready
    }

    static func load(_ account: String = "", from dir: URL? = SharedBox.dir) -> Glance? {
        guard let dir, let data = try? Data(contentsOf: dir.appendingPathComponent(file(account))) else { return nil }
        return try? JSONDecoder().decode(Glance.self, from: data)
    }

    @discardableResult
    func save(_ account: String = "", to dir: URL? = SharedBox.dir) -> Bool {
        guard let dir, let data = try? JSONEncoder().encode(self) else { return false }
        return (try? data.write(to: dir.appendingPathComponent(Self.file(account)), options: .atomic)) != nil
    }

    /// Signing out: the next person on this phone sees nothing of your crew.
    static func clear(_ account: String = "", in dir: URL? = SharedBox.dir) {
        guard let dir else { return }
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(file(account)))
    }
}

/// The accounts on this phone, for the widget and the Share extension: the one in front first. Without it there is the
/// one account, with the names everything had before there could be two.
struct GlanceAccounts: Codable, Equatable {
    struct One: Codable, Equatable, Identifiable {
        let id: String
        /// "Work", "Personal", or what you called it.
        let name: String
    }

    var list: [One]
    /// Whose it is, worth saying only once there are two.
    func name(_ one: One) -> String? { list.count > 1 ? one.name : nil }

    static let file = "accounts.json"

    static func load(from dir: URL? = SharedBox.dir) -> GlanceAccounts? {
        guard let dir, let data = try? Data(contentsOf: dir.appendingPathComponent(file)) else { return nil }
        return try? JSONDecoder().decode(GlanceAccounts.self, from: data)
    }

    /// Taken away when there is nothing to say.
    static func save(_ list: [One], to dir: URL? = SharedBox.dir) {
        guard let dir else { return }
        let to = dir.appendingPathComponent(file)
        guard !list.isEmpty, let data = try? JSONEncoder().encode(GlanceAccounts(list: list)) else { try? FileManager.default.removeItem(at: to); return }
        try? data.write(to: to, options: .atomic)
    }
}

/// Where a tap on the widget goes: Catch up, with what it counted.
enum CatchUpLink {
    static let url = URL(string: "surfers://catchup")
    static func opens(_ url: URL) -> Bool { url.scheme == "surfers" && url.host() == "catchup" }
}
