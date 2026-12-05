import Foundation
import SwiftUI

/// Color & chat bubble pairing for one single-color Surfers cat (matches app/src/shared/avatars.ts).
struct AvatarTone: Equatable, Sendable {
    let fillDark: UInt32
    let fillLight: UInt32
    let shadeDark: UInt32
    let shadeLight: UInt32
    let eyeDark: UInt32
    let eyeLight: UInt32
    let bubbleDark: UInt32
    let bubbleLight: UInt32
    let bubbleTextDark: UInt32
    let bubbleTextLight: UInt32

    func fill(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? fillDark : fillLight) }
    func shade(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? shadeDark : shadeLight) }
    func eye(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? eyeDark : eyeLight) }
    func bubbleFill(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? bubbleDark : bubbleLight) }
    func bubbleText(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? bubbleTextDark : bubbleTextLight) }
}

private struct ChatToneKey: EnvironmentKey {
    static let defaultValue: AvatarTone? = nil
}

extension EnvironmentValues {
    /// Active bot's Grok-style owner bubble and Send button color tone (nil in group chats).
    var chatTone: AvatarTone? {
        get { self[ChatToneKey.self] }
        set { self[ChatToneKey.self] = newValue }
    }
}

/// One of the 12 Surfers single-color brilliant cats, drawn natively as a vector (CatAvatar.swift).
struct AvatarFace: Hashable, Identifiable {
    let id: String
    let name: String
    let defaultAccessory: String
}

/// One mix-and-match surfer accessory (or "none" for a bare cat).
struct AvatarAccessory: Hashable, Identifiable {
    let id: String
    let name: String
}

/// The same rules as the Mac (app/src/shared/avatars.ts there): the same 12 cat colors, 13 accessory options,
/// the same guess from the name and the same pick for a project without one.
enum Avatars {
    /// Every cat color, Cobalt (british-shorthair, the app's own face) first. Keeps legacy IDs for compatibility.
    static let all: [AvatarFace] = [
        AvatarFace(id: "british-shorthair", name: "Cobalt", defaultAccessory: "none"),
        AvatarFace(id: "calico", name: "Tangerine", defaultAccessory: "none"),
        AvatarFace(id: "maine-coon", name: "Violet", defaultAccessory: "none"),
        AvatarFace(id: "orange-tabby", name: "Coral", defaultAccessory: "none"),
        AvatarFace(id: "siamese", name: "Mint", defaultAccessory: "none"),
        AvatarFace(id: "tuxedo", name: "Sky", defaultAccessory: "none"),
        AvatarFace(id: "bombay", name: "Graphite", defaultAccessory: "none"),
        AvatarFace(id: "ragdoll", name: "Orchid", defaultAccessory: "none"),
        AvatarFace(id: "silver-tabby", name: "Emerald", defaultAccessory: "none"),
        AvatarFace(id: "bengal", name: "Amber", defaultAccessory: "none"),
        AvatarFace(id: "abyssinian", name: "Berry", defaultAccessory: "none"),
        AvatarFace(id: "snow-white", name: "Snow", defaultAccessory: "none"),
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

    private static let tones: [String: AvatarTone] = [
        "british-shorthair": AvatarTone(fillDark: 0x5E92FF, fillLight: 0x5E92FF, shadeDark: 0x3A6CD9, shadeLight: 0x3A6CD9, eyeDark: 0x091020, eyeLight: 0x091020, bubbleDark: 0x355FD1, bubbleLight: 0x2D55C4, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "calico":            AvatarTone(fillDark: 0xFF7D45, fillLight: 0xFF7D45, shadeDark: 0xD95823, shadeLight: 0xD95823, eyeDark: 0x1A0C06, eyeLight: 0x1A0C06, bubbleDark: 0xC84B1B, bubbleLight: 0xBD4416, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "maine-coon":        AvatarTone(fillDark: 0x9B7BFF, fillLight: 0x9B7BFF, shadeDark: 0x7454D9, shadeLight: 0x7454D9, eyeDark: 0x100C1A, eyeLight: 0x100C1A, bubbleDark: 0x6944D6, bubbleLight: 0x633FD1, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "orange-tabby":      AvatarTone(fillDark: 0xFF6B7E, fillLight: 0xFF6B7E, shadeDark: 0xD94659, shadeLight: 0xD94659, eyeDark: 0x1C0A0D, eyeLight: 0x1C0A0D, bubbleDark: 0xC4384E, bubbleLight: 0xB83046, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "siamese":           AvatarTone(fillDark: 0x4DE0B8, fillLight: 0x4DE0B8, shadeDark: 0x29B892, shadeLight: 0x29B892, eyeDark: 0x081A15, eyeLight: 0x081A15, bubbleDark: 0x167A62, bubbleLight: 0x137059, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "tuxedo":            AvatarTone(fillDark: 0x4CC3FF, fillLight: 0x4CC3FF, shadeDark: 0x249BD6, shadeLight: 0x249BD6, eyeDark: 0x08141C, eyeLight: 0x08141C, bubbleDark: 0x1973B8, bubbleLight: 0x1569AB, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "bombay":            AvatarTone(fillDark: 0x4A4E5B, fillLight: 0x6B7080, shadeDark: 0x6A6F80, shadeLight: 0x4E5362, eyeDark: 0xF3F3F5, eyeLight: 0xFFFFFF, bubbleDark: 0x2C303A, bubbleLight: 0x3B3F4C, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "ragdoll":           AvatarTone(fillDark: 0xD57BFF, fillLight: 0xD57BFF, shadeDark: 0xAE52D9, shadeLight: 0xAE52D9, eyeDark: 0x180B1F, eyeLight: 0x180B1F, bubbleDark: 0x8F3EC0, bubbleLight: 0x8435B5, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "silver-tabby":      AvatarTone(fillDark: 0x4CD97B, fillLight: 0x4CD97B, shadeDark: 0x2AB358, shadeLight: 0x2AB358, eyeDark: 0x081A0E, eyeLight: 0x081A0E, bubbleDark: 0x1A7D41, bubbleLight: 0x16733A, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "bengal":            AvatarTone(fillDark: 0xFFA93A, fillLight: 0xFFA93A, shadeDark: 0xD68218, shadeLight: 0xD68218, eyeDark: 0x1C1105, eyeLight: 0x1C1105, bubbleDark: 0xA85E08, bubbleLight: 0x9C5506, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "abyssinian":        AvatarTone(fillDark: 0xF25C96, fillLight: 0xF25C96, shadeDark: 0xCC3771, shadeLight: 0xCC3771, eyeDark: 0x1C0911, eyeLight: 0x1C0911, bubbleDark: 0xB82E66, bubbleLight: 0xAD265D, bubbleTextDark: 0xFFFFFF, bubbleTextLight: 0xFFFFFF),
        "snow-white":        AvatarTone(fillDark: 0xF3F3F5, fillLight: 0x22242A, shadeDark: 0xC8C9CE, shadeLight: 0x4A4E59, eyeDark: 0x111216, eyeLight: 0xF3F3F5, bubbleDark: 0xF3F3F5, bubbleLight: 0x141518, bubbleTextDark: 0x0B0B0D, bubbleTextLight: 0xFFFFFF),
        "captain":           AvatarTone(fillDark: 0x8E94A0, fillLight: 0x6F7582, shadeDark: 0x636975, shadeLight: 0x4A4F5A, eyeDark: 0x141518, eyeLight: 0xFFFFFF, bubbleDark: 0xF3F3F5, bubbleLight: 0x141518, bubbleTextDark: 0x0B0B0D, bubbleTextLight: 0xFFFFFF),
    ]

    static func tone(for id: String) -> AvatarTone {
        tones[id] ?? tones["british-shorthair"]!
    }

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
    /// Its surfer accessory: its explicit pick (including "none"), else the default ("none").
    var avatarAccessoryId: String {
        if let acc = avatarAccessory, Avatars.isAccessory(acc) { return acc }
        return Avatars.defaultAccessory(for: avatarId)
    }
    /// Thinking while its lead works.
    var avatarMood: String { leadBusy ? "thinking" : "idle" }
}
