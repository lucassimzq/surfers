import Foundation

/// What there is to update on the Mac: its AI tools (Claude Code, Grok Build) and Surfers itself. The Mac writes every
/// word (app/src/shared/updates.ts) and does the updating; the phone draws the card and presses its buttons.
struct UpdateCard: Decodable, Hashable {
    /// "offer", "ask", "waiting", "updating", "failed", "finishing" or "done". A newer Mac's word draws as a plain card.
    let kind: String
    let title: String
    @Lenient var note: String?
    @Lenient var sub: String?
    /// Whose logo, for one update: an AI's id, or "surfers".
    @Lenient var icon: String?
    /// Several updates: a row each.
    @Lenient var items: [Item]?
    /// "need", "bad" or "ok".
    @Lenient var tone: String?
    /// 0 to 100 when known.
    @Lenient var progress: Double?
    /// The main button's word, whether Later is offered, and the word on Close, OK or Cancel.
    @Lenient var act: String?
    /// A second choice beside it, when a restart would stop work: "Restart anyway".
    @Lenient var alt: String?
    @Lenient var later: Bool?
    @Lenient var close: String?
    /// For "need": the AI whose chats wait on it.
    @Lenient var agent: String?

    struct Item: Decodable, Hashable, Identifiable {
        let id: String
        let name: String
        @Lenient var version: String?
        @Lenient var notes: String?
        /// "done" or "now" while several update one after the other.
        @Lenient var state: String?
    }

    /// The title, saying where an offer goes in: the phone itself isn't what gets updated.
    func headline(on desktop: String) -> String {
        kind == "offer" || kind == "ask" ? "\(title) on your \(desktop)" : title
    }

    /// Work is going on and there is no bar to show for it.
    var spins: Bool { kind == "waiting" || kind == "finishing" || (kind == "updating" && progress == nil) }
}
