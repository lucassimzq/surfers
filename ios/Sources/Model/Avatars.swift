import Foundation

/// One of the 12 Surfers natural ink & fur cat breeds, drawn natively as a clean vector (CatAvatar.swift).
struct AvatarFace: Hashable, Identifiable {
    let id: String
    let name: String
    let defaultAccessory: String
}

/// Kept for snapshot/API compatibility; cats render without accessories.
struct AvatarAccessory: Hashable, Identifiable {
    let id: String
    let name: String
}

/// The same rules as the Mac (app/src/shared/avatars.ts there): the same 12 cat breeds, 13 accessory IDs,
/// the same guess from the name and the same pick for a project without one.
enum Avatars {
    /// Every cat breed, British Shorthair first.
    static let all: [AvatarFace] = [
        AvatarFace(id: "british-shorthair", name: "British Shorthair", defaultAccessory: "none"),
        AvatarFace(id: "calico", name: "Calico", defaultAccessory: "none"),
        AvatarFace(id: "maine-coon", name: "Maine Coon", defaultAccessory: "none"),
        AvatarFace(id: "orange-tabby", name: "Orange Tabby", defaultAccessory: "none"),
        AvatarFace(id: "siamese", name: "Siamese", defaultAccessory: "none"),
        AvatarFace(id: "tuxedo", name: "Tuxedo", defaultAccessory: "none"),
        AvatarFace(id: "bombay", name: "Bombay", defaultAccessory: "none"),
        AvatarFace(id: "ragdoll", name: "Ragdoll", defaultAccessory: "none"),
        AvatarFace(id: "silver-tabby", name: "Silver Tabby", defaultAccessory: "none"),
        AvatarFace(id: "bengal", name: "Bengal", defaultAccessory: "none"),
        AvatarFace(id: "abyssinian", name: "Abyssinian", defaultAccessory: "none"),
        AvatarFace(id: "snow-white", name: "Turkish Angora", defaultAccessory: "none"),
    ]

    static let accessories: [AvatarAccessory] = [
        AvatarAccessory(id: "none", name: "None"),
        AvatarAccessory(id: "backwards-cap", name: "Backwards cap"),
        AvatarAccessory(id: "hibiscus", name: "Hibiscus"),
        AvatarAccessory(id: "beanie", name: "Beanie"),
        AvatarAccessory(id: "sunglasses", name: "Surfer shades"),
        AvatarAccessory(id: "straw-hat", name: "Straw hat"),
        AvatarAccessory(id: "bucket-hat", name: "Bucket hat"),
        AvatarAccessory(id: "goggles", name: "Dive goggles"),
        AvatarAccessory(id: "seashell", name: "Shell clip"),
        AvatarAccessory(id: "bandana", name: "Headband"),
        AvatarAccessory(id: "surfboard", name: "Mini surfboard"),
        AvatarAccessory(id: "sailor-cap", name: "Skipper cap"),
        AvatarAccessory(id: "lei", name: "Flower lei"),
    ]

    static let ids = all.map(\.id)
    static let accessoryIds = accessories.map(\.id)
    /// The app's own face, for tips and empty screens.
    static let appFace = "british-shorthair"
    /// Thinking while its lead works. Needs you keeps its yellow dot as well.
    static let moods = ["idle", "thinking"]

    static func isFace(_ id: String?) -> Bool { id.map(ids.contains) ?? false }
    static func face(_ id: String) -> AvatarFace { all.first { $0.id == id } ?? all[0] }
    static func defaultAccessory(for id: String) -> String { face(id).defaultAccessory }

    static func isAccessory(_ id: String?) -> Bool { id.map(accessoryIds.contains) ?? false }
    static func accessory(_ id: String) -> AvatarAccessory { accessories.first { $0.id == id } ?? accessories[0] }

    private static let hints: [(pattern: String, id: String)] = [
        ("budget|money|financ|spend|expense|price|shop|invoice|tax", "tuxedo"),
        ("chat|inbox|mail|email|support|reply|message", "siamese"),
        ("coffee|morning|daily|brief|news|weather", "orange-tabby"),
        ("learn|study|note|language|read|book|course", "abyssinian"),
        ("habit|garden|grow|plant|health|gym|fit|workout", "snow-white"),
        ("calm|routine|mind|meditat|sleep", "ragdoll"),
        ("plan|remind|todo|calendar|schedule", "maine-coon"),
        ("focus|sprint|productiv|launch|deploy|ship|release|startup", "bombay"),
        ("game|fun|party|play|photo|video|camera|film|music", "bengal"),
        ("idea|brain|think|strategy|design|portfolio|art|brand|logo|ui\\b|figma", "calico"),
        ("job|hunt|search|find|research|watch|lookup", "silver-tabby"),
        ("api|server|backend|infra|build|fix|bug|app|web|site|code|dev|secur|auth", "british-shorthair"),
    ]

    /// A first guess from the name, used until you pick one. Plain word match, nothing clever.
    static func suggest(_ name: String) -> String {
        for hint in hints where name.range(of: hint.pattern, options: [.regularExpression, .caseInsensitive]) != nil {
            return hint.id
        }
        return "maine-coon"
    }

    /// A face picked from the id, for a project without one of the 12 (an older Mac's shapes).
    /// The Mac's avatarOf: h = h * 31 + each UTF-16 unit, kept to 32 bits.
    static func fromId(_ id: String) -> String {
        var h: UInt32 = 0
        for unit in id.utf16 { h = h &* 31 &+ UInt32(unit) }
        return ids[Int(h % UInt32(ids.count))]
    }
}

extension Project {
    /// Its face: the one it picked, or one from its id.
    var avatarId: String { Avatars.isFace(avatar) ? avatar! : Avatars.fromId(id) }
    /// Kept for compatibility; cats render without accessories.
    var avatarAccessoryId: String {
        if let acc = avatarAccessory, Avatars.isAccessory(acc) { return acc }
        return Avatars.defaultAccessory(for: avatarId)
    }
    /// Thinking while its lead works.
    var avatarMood: String { leadBusy ? "thinking" : "idle" }
}
