import Foundation

extension RunAtEnd {
    /// The one working indicator a chat shows: either the working line at the bottom, or the live run's own row with
    /// a label. Never both for the same turn.
    struct Shown: Equatable, Sendable {
        /// The working line under the chat's rows (dots and these words). Nil: none.
        var line: String?
        /// What the live run's live row says in place of its phase title. Nil: the phase's own title, or no live run.
        var runLabel: String?
    }

    /// A note longer than this doesn't fit the run's live row: the row keeps its phase title. As on the Mac.
    static let labelMax = 72

    /// What a chat shows of its agent at work.
    /// `runAtEnd`: the live run is the last spoken thing in the chat (ChatLook.runAtEnd).
    /// `special`: the turn is retrying, slow or stalled. The working line says so and offers Retry, so it shows.
    /// `live`: the newest progress note of the running turn (ChatLook.live).
    /// `working`: what the screen would say on the working line, like "Thinking" or a task's "Wrapping up…".
    /// `appStep`: what the Mac itself is doing for a task (Task.appStep). Comes before the note in the run's row.
    static func shown(runAtEnd: Bool, special: Bool, live: String?, working: String?, appStep: String? = nil) -> Shown {
        if special { return Shown(line: live ?? working ?? "Working") }
        guard runAtEnd else { return Shown(line: live ?? working) }
        return Shown(runLabel: appStep.flatMap(label) ?? live.flatMap(label))
    }

    /// A line as the run's live row says it: trailing dots and punctuation off (the spinner says it goes on). Nil when
    /// it is empty; its first sentence, or nil, when it is too long for the row. Same as the Mac's liveRunTitle (app/src/ui/runs.tsx).
    static func label(_ text: String) -> String? {
        let whole = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var tries = [whole]
        if let end = whole.range(of: "[.!?…](?=\\s)", options: .regularExpression) { tries.append(String(whole[..<end.upperBound])) }
        for words in tries {
            var t = Substring(words)
            while let c = t.last, c.isWhitespace || ".…:;,".contains(c) { t.removeLast() }
            if !t.isEmpty, t.count <= labelMax { return String(t) }
        }
        return nil
    }
}
