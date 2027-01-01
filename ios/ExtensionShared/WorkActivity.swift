import ActivityKit
import Foundation

/// Work you are waiting for, on the Lock Screen and in the Dynamic Island (owner's pick, 2027-01-01).
///
/// What it is (the title, who works on it, the cat) is put in here, on the phone, when it starts, and never leaves it.
/// How far it is comes from your computer through the relay and Apple, which see only ContentState: "step 2 of 3".
/// Contract: docs/relay-api.md, "Work on the Lock Screen", and docs/phone-api.md. The app and the widget build this file.
struct WorkActivity: ActivityAttributes, Hashable {
    /// Exactly what a push carries. A word this version doesn't know counts as still working.
    struct ContentState: Codable, Hashable {
        /// "working", "needs", "ready", "done" or "stopped".
        var state = "working"
        var step: Int?
        var of: Int?
        /// How long it ran, in seconds, once it is over.
        var took: Int?

        var needs: Bool { state == "needs" }
        var over: Bool { state == "ready" || state == "done" || state == "stopped" }

        /// The step it is on and how many there are, while it works by a plan.
        var steps: Steps? {
            guard !needs, !over, let step, let of, of > 0, step >= 1, step <= of else { return nil }
            return Steps(at: step, of: of)
        }
    }

    struct Steps: Hashable {
        let at: Int
        let of: Int
        /// The step being worked on counts as partly done: nobody knows how far it is.
        static let partly = 0.45
        /// All of it, 0 to 1.
        var part: Double { (Double(at - 1) + Self.partly) / Double(of) }
    }

    /// "task:<id>", "lead:<project>" or "thread:<id>", as the Mac names a chat.
    let key: String
    /// The task's or thread's name. A crew member's own chat: their name.
    let title: String
    /// Who works on it. Empty when the title says so already.
    let crew: String
    /// Their cat (Avatars).
    let face: String
    let since: Date
    /// "Mac", "PC" or "computer".
    let desktop: String
    /// Whose work it is, when that isn't this phone's first account (AccountPlace).
    var account: String?

    /// "Garden shop, step 2 of 3". `stale`: nothing was heard from the computer for a long time.
    func line(_ now: ContentState, stale: Bool = false) -> String {
        let what: String
        switch now.state {
        case "needs": return crew.isEmpty ? "Needs you" : "\(crew) needs you"
        case "ready": what = "ready to look at"
        case "done": what = key.hasPrefix("lead:") ? "answered" : "done"
        case "stopped": what = "stopped"
        default:
            if stale { what = "no word from your \(desktop)" }
            else if let s = now.steps { what = "step \(s.at) of \(s.of)" }
            else { what = "working" }
        }
        return crew.isEmpty ? what.prefix(1).uppercased() + what.dropFirst() : "\(crew), \(what)"
    }

    /// "2:22", or "1:02:09" past an hour.
    static func clock(_ seconds: Int) -> String {
        let (h, m, s) = (seconds / 3600, seconds / 60 % 60, seconds % 60)
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
}

/// Where a tap on it goes: the chat it is about.
enum WorkLink {
    static func url(_ key: String, account: String? = nil) -> URL? {
        let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
        return parts.count == 2 ? URL(string: "surfers://work/\(parts[0])/\(parts[1])" + (account.map { "?in=" + $0 } ?? "")) : nil
    }

    /// The account it names, or the first one. Only an account already on this phone opens (Accounts).
    static func account(_ url: URL) -> String {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "in" }?.value ?? ""
    }

    /// The chat's key again, or nil for any other link. Ids only: the link can come from outside the app.
    static func key(_ url: URL) -> String? {
        let parts = url.pathComponents.filter { $0 != "/" }
        guard url.scheme == "surfers", url.host() == "work", parts.count == 2, ["task", "lead", "thread"].contains(parts[0]),
              !parts[1].isEmpty, parts[1].count <= 80, parts[1].allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") })
        else { return nil }
        return parts.joined(separator: ":")
    }
}
