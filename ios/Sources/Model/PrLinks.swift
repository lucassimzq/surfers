import Foundation
import Observation

/// Pull request links in chats: which links are one, what colour their icon has, and what their card says.
/// The same rules as the Mac's app/src/shared/pr-link.ts: keep the two in step.
struct PrRef: Hashable {
    let host: String
    let owner: String
    let repo: String
    let number: Int
    /// The same for every link to it, whatever comes after its number: "github:me/app#9".
    var key: String { "\(host):\(owner)/\(repo)#\(number)".lowercased() }
    var hostName: String { host == "github" ? "GitHub" : "Bitbucket" }

    /// Nil for anything that isn't a GitHub or Bitbucket pull request, issues included.
    init?(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", let site = url.host?.lowercased() else { return nil }
        let bare = site.hasPrefix("www.") ? String(site.dropFirst(4)) : site
        let parts = url.path.split(separator: "/").map(String.init)
        guard bare == "github.com" || bare == "bitbucket.org", parts.count >= 4,
              parts[2] == (bare == "github.com" ? "pull" : "pull-requests"),
              parts[3].count <= 9, parts[3].allSatisfy(\.isASCII), let n = Int(parts[3]), n >= 0 else { return nil }
        host = bare == "github.com" ? "github" : "bitbucket"
        owner = parts[0]
        repo = parts[1]
        number = n
    }
}

/// Where a linked pull request stands, for its icon: open green, merged purple (final), closed and draft grey.
enum PrLinkState: String, Decodable {
    case open, draft, closed, merged

    var word: String { rawValue.capitalized }
    /// Its colour, by the names Theme.pr reads.
    var tone: String { self == .open ? "ready" : self == .merged ? "merged" : "quiet" }
    var symbol: String {
        switch self {
        case .open: "arrow.triangle.pull"
        case .merged: "arrow.triangle.merge"
        case .closed: "xmark.circle"
        case .draft: "circle.dashed"
        }
    }
}

/// What a link's card shows, from the host through the Mac.
struct PrCard: Decodable, Equatable {
    let title: String
    let state: PrLinkState
    var author: String?
    var avatar: String?
    var createdAt: Double?
    var added: Int?
    var removed: Int?
    var files: Int?

    static let keepMs = 5 * 60_000.0

    /// Whether it can be used as it is: merged always, others for 5 minutes and while the Mac knows no newer state.
    func fresh(ageMs: Double, tracked: PrLinkState?) -> Bool {
        state == .merged || (ageMs < Self.keepMs && (tracked == nil || tracked == state))
    }

    /// "12 min ago", "yesterday", "last month": when it was opened.
    static func age(_ at: Double, now: Double = Date().timeIntervalSince1970 * 1000) -> String {
        let m = max(0, Int((now - at) / 60_000))
        if m < 1 { return "just now" }
        if m < 60 { return "\(m) min ago" }
        let h = m / 60
        if h < 24 { return "\(h) h ago" }
        let d = h / 24
        if d < 30 { return d == 1 ? "yesterday" : "\(d) days ago" }
        if d < 365 { return d / 30 == 1 ? "last month" : "\(d / 30) months ago" }
        return d / 365 == 1 ? "last year" : "\(d / 365) years ago"
    }

    /// Why the details are missing, in one line under "Couldn't load the details".
    static func why(_ error: String, _ ref: PrRef) -> String {
        switch error {
        case "signin": "Surfers isn't signed in to \(ref.hostName). The link still opens."
        case "access": "Your \(ref.hostName) sign-in can't see this repo. The link still opens."
        case "busy": "\(ref.hostName) asked us to slow down. Try again in a minute."
        default: "Couldn't reach \(ref.hostName). Try again in a moment."
        }
    }
}

/// `GET /api/pr-card`: the card and how long ago the host said it, or why there is none.
struct PrCardAnswer: Decodable {
    var card: PrCard?
    var age: Double?
    var error: String?
}

/// The cards this phone has read so far. The Mac keeps them too, so another ask within 5 minutes costs nothing.
@MainActor @Observable
final class PrCards {
    private(set) var cards: [String: PrCard] = [:]
    private(set) var errors: [String: String] = [:]
    @ObservationIgnored private var at: [String: Double] = [:]
    @ObservationIgnored private var asking: Set<String> = []

    func put(_ card: PrCard, for ref: PrRef, ageMs: Double = 0) {
        at[ref.key] = Date().timeIntervalSince1970 * 1000 - ageMs
        errors[ref.key] = nil
        if cards[ref.key] != card { cards[ref.key] = card }
    }

    func load(_ url: URL, tracked: PrLinkState?, api: MacAPI?) async {
        guard let ref = PrRef(url), !asking.contains(ref.key) else { return }
        if let had = cards[ref.key], had.fresh(ageMs: Date().timeIntervalSince1970 * 1000 - (at[ref.key] ?? 0), tracked: tracked) { return }
        asking.insert(ref.key)
        defer { asking.remove(ref.key) }
        errors[ref.key] = nil
        let q = url.absoluteString.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        let answer: PrCardAnswer? = try? await api?.get("/api/pr-card?url=\(q)")
        if let card = answer?.card { put(card, for: ref, ageMs: answer?.age ?? 0) } else { errors[ref.key] = answer?.error ?? "unreachable" }
    }
}

extension AppStore {
    /// What the Mac tracks for a link: nil when it doesn't, or nobody opened the pull request yet.
    func trackedState(_ ref: PrRef) -> PrLinkState? {
        guard let pr = live.prs.first(where: { URL(string: $0.url).flatMap(PrRef.init)?.key == ref.key }), pr.state != "untracked" else { return nil }
        return pr.state == "open" && pr.draft == true ? .draft : PrLinkState(rawValue: pr.state)
    }

    /// Merged wins whoever says it: it is final. Else what the Mac tracks, else the last card, else open.
    func linkState(_ ref: PrRef) -> PrLinkState {
        let tracked = trackedState(ref), card = prCards.cards[ref.key]?.state
        if tracked == .merged || card == .merged || live.mergedPrs.contains(ref.key) { return .merged }
        return tracked ?? card ?? .open
    }
}
