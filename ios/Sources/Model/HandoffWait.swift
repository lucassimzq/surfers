import Foundation

/// A request a task passed to its bot while the bot's AI couldn't take a turn (Handoff.wait): what the task's card
/// says, and which AI it offers to run the bot on now. Mirrors app/src/shared/handoff-wait.ts on the Mac.
enum HandoffWait {
    /// The AIs the card offers, best first: connected, not the one that's out, not out of usage themselves. The task's
    /// own AI leads, since it is clearly working.
    static func alts(blocked: String, ready: [String], usage: [String: PlanUsage], prefer: String?, now: Date = Date()) -> [String] {
        let ok = ready.filter { $0 != blocked && usage[$0]?.state(now) != .limited }
        guard let prefer, ok.contains(prefer) else { return ok }
        return [prefer] + ok.filter { $0 != prefer }
    }

    /// The reset as you read it: "3:40 PM", or "9:00 AM on Friday" when it isn't today.
    static func resetWords(_ ms: Double, now: Date = Date()) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        let time = date.formatted(date: .omitted, time: .shortened)
        return Calendar.current.isDate(date, inSameDayAs: now) ? time : time + " on " + date.formatted(.dateTime.weekday(.wide))
    }

    /// The card's title and line. lead: the bot's name; alt: the AI offered first, if any.
    static func copy(lead: String, block b: AgentBlock, alt: String?, now: Date = Date()) -> (title: String, body: String) {
        let name = Words.agent(b.agent)
        let orNow = alt.map { ", or run \(lead) on \(Words.agent($0)) now" } ?? ""
        switch b.why {
        case "signin":
            return ("\(lead)'s \(name) sign-in expired", "Your request is saved. Sign in again in \(lead)'s chat\(orNow).")
        case "off":
            return ("\(lead) is waiting for an AI", "\(name) isn't connected. Your request is saved and goes to \(lead) once an AI is ready\(orNow).")
        case "error":
            return ("\(lead) stopped", "\(b.error ?? "Something went wrong.") Your request is saved\(orNow.isEmpty ? ". Try again in \(lead)'s chat" : orNow).")
        default:
            let when: String
            if let at = b.resetAt, at > now.timeIntervalSince1970 * 1000 { when = " at " + resetWords(at, now: now) } else { when = " once \(name) can take it" }
            return ("\(lead) is waiting on \(name)", "\(name) hit its usage limit. Your request is saved and goes to \(lead) by itself\(when)\(orNow).")
        }
    }
}
