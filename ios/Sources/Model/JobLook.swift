import Foundation

/// What an agent at work looks like: a small flat shape in its own cat's fur that says what it is doing. The Mac's
/// app/src/shared/job-look.ts has the same words, shapes and furs, and its test/job-look.test.ts holds the two to each
/// other. UI/WorkMark.swift draws it.
enum Job: String, CaseIterable {
    case think, look, read, make, run, ask, rest

    /// The first word of what it is doing, without "ing". Anything else is thinking.
    static let words: [(Job, String)] = [
        (.look, "search|look|find|check|brows|explor|open|visit|watch|compar|verify|measur|inspect"),
        (.read, "read|review|study|go|learn"),
        (.make, "edit|writ|mak|build|creat|draw|draft|add|fix|chang|updat|design|generat|mov|renam|clean|polish|refactor|remov|sett|prepar|sav"),
        (.run, "runn|us|test|install|commit|push|merg|deploy|start"),
    ]

    /// And how a step starts as the Mac writes it down: "Edited styles.css".
    static let steps: [(Job, String)] = [
        (.look, "Searched|Looked|Opened|Checked|Asked"),
        (.read, "Read"),
        (.make, "Edited|Wrote|Made|Created|Saved|Changed"),
        (.run, "Ran|Used|Started|Installed"),
    ]

    private static let rules: [(Job, NSRegularExpression)] =
        words.compactMap { rule($0.0, "^(?:\($0.1))ing\\b", .caseInsensitive) } + steps.compactMap { rule($0.0, "^(?:\($0.1))\\b", []) }

    private static func rule(_ job: Job, _ pattern: String, _ how: NSRegularExpression.Options) -> (Job, NSRegularExpression)? {
        (try? NSRegularExpression(pattern: pattern, options: how)).map { (job, $0) }
    }

    private static func match(_ words: String?) -> Job? {
        guard let s = words?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        let all = NSRange(s.startIndex..., in: s)
        return rules.first { $0.1.firstMatch(in: s, range: all) != nil }?.0
    }

    /// Its last step says what it looks like, whatever it writes about it meanwhile; then the words themselves:
    /// "Searching the web" is a magnifier.
    init(words: String, step: String? = nil) {
        self = Self.match(step) ?? Self.match(words) ?? .think
    }

    /// In a 24-unit square.
    var shape: JobShape {
        switch self {
        case .think:
            JobShape(outline: "head", a: "M11.53 12.77L11.63 14.46", b: "M17.02 12.47L17.11 14.1", fur: [5.5, 5.6, 4.6, 17.6, 18.2, 3.2])
        case .look:
            JobShape(outline: "M10.6 3.2A7.4 7.4 0 0 1 10.6 18A7.4 7.4 0 0 1 10.6 3.2", a: "M16.1 16.1L20.8 20.8", b: "M7.4 10.6A3.2 3.2 0 0 1 10.6 7.4", fur: [5, 5, 4.6, 16, 15, 3])
        case .read:
            JobShape(outline: "M12 6.3C10 4.9 7.4 4.3 4 4.4A1.2 1.2 0 0 0 2.8 5.6V16.6A1.2 1.2 0 0 0 4 17.8C7.4 17.7 10 18.3 12 19.7C14 18.3 16.6 17.7 20 17.8A1.2 1.2 0 0 0 21.2 16.6V5.6A1.2 1.2 0 0 0 20 4.4C16.6 4.3 14 4.9 12 6.3", a: "M12 6.3V19.7", b: "M15.6 9.6C16.4 9.4 17.1 9.3 17.9 9.2", fur: [4, 5, 5, 20, 19, 3.4])
        case .make:
            JobShape(outline: "M8.2 2.8H15.8A3.6 3.6 0 0 1 19.4 6.4V17.6A3.6 3.6 0 0 1 15.8 21.2H8.2A3.6 3.6 0 0 1 4.6 17.6V6.4A3.6 3.6 0 0 1 8.2 2.8", a: "M8.6 9.2H15.4", b: "M8.6 13.4H13", fur: [5.5, 4, 5, 18.6, 20, 3.4])
        case .run:
            JobShape(outline: "M6.4 4.2H17.6A3.6 3.6 0 0 1 21.2 7.8V16.2A3.6 3.6 0 0 1 17.6 19.8H6.4A3.6 3.6 0 0 1 2.8 16.2V7.8A3.6 3.6 0 0 1 6.4 4.2", a: "M7.6 9L10.8 12L7.6 15", b: "M13.4 15H16.6", fur: [4, 5, 4.6, 20, 18.8, 3.2])
        case .ask:
            JobShape(outline: "M12 2.8A9 9 0 1 1 8 20.05L3.4 21.2L4.55 16.6A9 9 0 0 1 12 2.8", a: "M9.5 9.4A2.6 2.6 0 0 1 14.6 10.1C14.6 11.8 12.1 12.3 12.1 13.6", b: "M12.1 16.7L12.11 16.7", fur: [5, 5.6, 4.6, 18.6, 17.6, 3.2])
        case .rest:
            JobShape(outline: "low head", a: "M9.7 15.2A1.55 1.25 0 0 0 12.7 15.1", b: "M15.4 14.9A1.5 1.25 0 0 0 18.3 14.7", fur: [5.5, 7.6, 4.6, 17.6, 19, 3.2])
        }
    }

    /// Nothing is going on: it stands still.
    var still: Bool { self == .ask || self == .rest }
}

struct JobShape {
    let outline: String
    /// The two strokes on it.
    let a: String
    let b: String
    /// Where its markings are: x, y and size of the one at the top left, then of the one at the bottom right.
    let fur: [Double]
    /// How flat the resting cat's head is, and how far down.
    static let low = (flat: 0.82, down: 2.0)
    /// The head in the square: its size, and its own middle.
    static let head = (scale: 0.2555, x: 59.67, y: 63.7)
}

/// The colours a cat's shapes are drawn in: the cat's own (CatAvatar.swift), black fur lifted in the dark.
struct Fur {
    struct Tint: Equatable {
        let light: UInt
        let dark: UInt
        init(_ light: UInt, dark: UInt? = nil) {
            self.light = light
            self.dark = dark ?? light
        }
    }

    enum Marking: String { case patch, stripes, spots, hood }

    let coat: Tint
    var near: Tint?
    var how = Marking.patch
    var far: Tint?
    /// What sticks out of the coat: the magnifier's handle.
    let handle: Tint
    /// Eyes, and everything written on it.
    var ink: UInt = 0x231E1B

    static func of(_ id: String) -> Fur { all[id] ?? all["british-shorthair"]! }

    static let all: [String: Fur] = [
        "british-shorthair": Fur(coat: .init(0x8E9BB0), near: nil, how: .patch, far: .init(0xB4BECE), handle: .init(0x8E9BB0)),
        "calico": Fur(coat: .init(0xFFFBF4), near: .init(0xEB893D), how: .patch, far: .init(0x393432, dark: 0x5A5451), handle: .init(0xEB893D)),
        "maine-coon": Fur(coat: .init(0xA37C58), near: .init(0x593D27), how: .stripes, far: .init(0xF5EBD9), handle: .init(0xA37C58)),
        "orange-tabby": Fur(coat: .init(0xF39B4A), near: .init(0xD46B21), how: .stripes, far: .init(0xFFF0DA), handle: .init(0xF39B4A)),
        "siamese": Fur(coat: .init(0xF6EDE0), near: .init(0x5A4438, dark: 0x8B6F5F), how: .patch, far: .init(0xB79E8D), handle: .init(0x8B6F5F)),
        "tuxedo": Fur(coat: .init(0xFCFAF6), near: .init(0x32353C, dark: 0x626673), how: .hood, far: nil, handle: .init(0x32353C, dark: 0x626673)),
        "bombay": Fur(coat: .init(0x2E3037, dark: 0x626673), near: nil, how: .patch, far: .init(0x464A55, dark: 0x787C8A), handle: .init(0x2E3037, dark: 0x626673), ink: 0xF7CA57),
        "ragdoll": Fur(coat: .init(0xFBF9F5), near: .init(0x89776D), how: .patch, far: .init(0xB5A399), handle: .init(0x89776D)),
        "silver-tabby": Fur(coat: .init(0xCFD6DE), near: .init(0x5B6370), how: .stripes, far: .init(0xF5F7FA), handle: .init(0x8D96A3, dark: 0xCFD6DE)),
        "bengal": Fur(coat: .init(0xE3A94D), near: .init(0x73461E), how: .spots, far: .init(0xFDF4E4), handle: .init(0xE3A94D)),
        "abyssinian": Fur(coat: .init(0xCC724C), near: .init(0x853B20), how: .patch, far: .init(0xF9EBD9), handle: .init(0xCC724C)),
        "snow-white": Fur(coat: .init(0xFFFFFF), near: nil, how: .patch, far: nil, handle: .init(0xEC99A6)),
    ]

    /// The markings that aren't a round patch, in a square of their own from -1 to 1.
    static let stripes = "M-1 0.3L-0.1 1.2M-0.7 -0.7L0.5 0.5M0.3 -1L1.2 -0.1"
    static let spots = "M0.32 0A0.36 0.3 0 1 1 -0.4 0A0.36 0.3 0 1 1 0.32 0M1.36 -0.3A0.28 0.22 0 1 1 0.8 -0.3A0.28 0.22 0 1 1 1.36 -0.3M0.36 1A0.28 0.24 0 1 1 -0.2 1A0.28 0.24 0 1 1 0.36 1"
    static let hood = "M-1.6 -1.6H4V0.4C3.2 0.35 2.8 -0.1 2.2 0.4C1.6 -0.1 0.9 -0.05 0.4 0.5C0 0.95 -0.7 1.2 -1.6 1.25"
}
