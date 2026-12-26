import Foundation

/// An AI's sign-in that expired (or a refused API key), the same steps as the Mac's SignInCard
/// (app/src/ui/views.tsx): expired, its sign-in open on the Mac and waiting for you, then back in with Try again.
/// Nothing goes again by itself: after signing in you tap Try again (lead and bot chats) or Continue (tasks).
enum SignIn {
    enum Stage: Equatable { case expired, signing, back }

    /// Where the AI's sign-in is, from the Mac's agents list. Missing (older Mac, not loaded yet) reads as expired.
    static func stage(_ a: AgentInfo?) -> Stage {
        guard let a else { return .expired }
        if a.waiting == "sign-in" { return .signing }
        if a.expired != nil || !a.ready { return .expired }
        return .back
    }

    /// What stopped working is an API key (or Gemini, which only takes one): that's changed on the Mac, not signed in.
    /// OpenRouter's browser sign-in hands over a new key by itself, so it's signed in to like a plan (needsNewKey on the Mac).
    static func isKey(_ agent: String, _ a: AgentInfo?) -> Bool { agent == "gemini" || (a?.expired == "key" && agent != "openrouter") }

    static func title(_ agent: String, _ a: AgentInfo?) -> String {
        let name = Words.agent(agent)
        switch stage(a) {
        case .signing: return "Finish signing in to \(name)"
        case .back: return "You're signed in to \(name) again"
        case .expired: return isKey(agent, a) ? "\(name) didn't accept your API key" : "Your \(name) sign-in expired"
        }
    }

    /// task: a stopped task (Continue); otherwise a waiting message in a chat (Try again).
    static func detail(_ agent: String, _ a: AgentInfo?, task: Bool) -> String {
        let desk = Desktop.word
        switch stage(a) {
        case .signing:
            let place = agent == "claude" || agent == "grok" ? "Terminal" : "the browser"
            return "It's open in \(place) on your \(desk). This updates by itself when you're done."
        case .back:
            // Who it's signed in as now: the browser can come back with another account or organization than you meant.
            let who = a?.account.map(\.line) ?? ""
            return (who.isEmpty ? "" : "As \(who). ") + (task ? "Continue the task from where it stopped?" : "Send your message again?")
        case .expired:
            if isKey(agent, a) { return task ? "This task stopped partway. Update the key on your \(desk), then continue it here." : "Your message is saved. Update the key on your \(desk), then send it again here." }
            return task ? "This task stopped partway. Sign in again, then continue it here." : "Your message is saved. Sign in again, then send it again here."
        }
    }

    /// The main button while expired: starts the AI's own sign-in on the Mac. None for a key.
    static func button(_ agent: String, _ a: AgentInfo?) -> String? {
        isKey(agent, a) ? nil : "Sign in on \(Desktop.word)"
    }
}
