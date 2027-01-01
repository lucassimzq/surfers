import Foundation

/// Writing to an agent while it works, the same as the Mac (app/src/shared/live.ts): these AIs take a message in the
/// middle of their work, and a command they were in goes on beside it. The others read it after their turn.
enum MidTurn {
    static let agents: Set<String> = ["claude", "codex", "grok", "antigravity"]
    /// How long a message may wait to be read before the chat says why. Most are read sooner.
    static let waitSaidMs: Double = 3000
    /// How long an AI that has read a message may take to answer before the chat says that it was read.
    static let readSaidMs: Double = 15000

    static func takes(_ agent: String?) -> Bool { agents.contains(agent ?? "claude") }

    /// Under your message while it has no answer: why, in one line. Nil when there is nothing to say.
    static func waitLine(_ state: String?, at: Double, agent: String?, now: Double) -> String? {
        guard now - at >= waitSaidMs else { return nil }
        let ai = Words.agent(agent ?? "claude")
        switch state {
        case "read": return now - at < readSaidMs ? nil : "\(ai) has read this, no answer yet"
        case "held": return "\(ai) reads this when it finishes what it’s doing"
        case "sent": return agent == "antigravity" ? "\(ai) reads this once its command steps aside, about 10s" : "\(ai) reads this after its current step"
        default: return nil
        }
    }

    /// The tray's title for messages that wait for the work to end.
    static func trayTitle(_ count: Int, agent: String?) -> String {
        takes(agent) ? "After this" : "\(Words.agent(agent ?? "claude")) reads \(count == 1 ? "this" : "these") after its turn"
    }
}
