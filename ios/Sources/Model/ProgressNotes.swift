import Foundation

extension Message {
    /// A progress note that folds away: an agent's line between tool calls ("Now the pane UI."), flagged by the Mac.
    /// A question, a choice card or next steps always show, whatever the flag says.
    var isProgressNote: Bool { cachedNote }
    /// A note that shows where it was said: words for you while long work goes on. Never the reply.
    var isTold: Bool { told == true && cachedNote }
}

/// Progress notes in a chat: hidden as bubbles, the newest one is the live line while a turn runs, and once the turn
/// is done they fold into its worked row ("Worked for 4m · 9 updates"). Same rules as the Mac.
enum ProgressNotes {
    struct Layout: Equatable {
        /// The messages that draw as rows, in order.
        var shown: [Message]
        /// The notes folded into each run, by the run message's id, oldest first.
        var notes: [String: [Message]]
        /// The newest note of the running turn, as one line. Nil when no turn runs or it wrote none.
        var live: String?
    }

    /// Text that must never fold: it asks you something or offers buttons.
    static func neverFolds(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasSuffix("?") { return true }
        // Buttons only come from a "[!NEXT]" or "[!CHOOSE]" mark. Without one there is nothing to read: this is asked
        // of every note on every update, and reading each note's Markdown was most of the work of an update.
        guard t.contains("[!") else { return false }
        return ReplyFormat.blocks(t).contains {
            switch $0 {
            case .next, .choose: return true
            default: return false
            }
        }
    }

    /// Splits a chat into turns (each starts at a message you sent) and folds each turn's notes into its run.
    /// `busy`: the agent is at work, so the last turn is running even before it has a run to show.
    static func layout(_ messages: [Message], busy: Bool) -> Layout {
        // Older Macs never send the flag: nothing to do.
        guard messages.contains(where: \.isProgressNote) else { return Layout(shown: messages, notes: [:], live: nil) }
        // An emoji on your message isn't a note of the turn: it draws on your bubble.
        let messages = messages.contains { $0.react != nil } ? messages.filter { $0.react == nil } : messages
        var out = Layout(shown: [], notes: [:], live: nil)
        out.shown.reserveCapacity(messages.count)
        var turn: [Message] = []
        func flush(last: Bool) {
            defer { turn = [] }
            let runs = turn.indices.filter { turn[$0].role == "run" && turn[$0].run != nil }
            let running = last && busy && (runs.isEmpty || turn[runs.last!].run!.live)
            // A finished turn with no run has no row to fold into: its notes stay as they were.
            guard !runs.isEmpty || running else { out.shown += turn; return }
            for (i, m) in turn.enumerated() {
                // Words for you (Message.told) show where they were said, and the live line goes back to what it does now.
                if m.isTold {
                    out.shown.append(m)
                    if running { out.live = nil }
                    continue
                }
                guard m.isProgressNote else { out.shown.append(m); continue }
                // Into the run before it, or the turn's first run when it came before any.
                if let r = runs.last(where: { $0 < i }) ?? runs.first {
                    out.notes[turn[r].id, default: []].append(m)
                }
                if running { out.live = ReplyWords.line(m.text) }
            }
        }
        for m in messages {
            if m.role == "user" && !turn.isEmpty { flush(last: false) }
            turn.append(m)
        }
        flush(last: true)
        if out.live?.isEmpty == true { out.live = nil }
        return out
    }

    /// " · 9 updates" after the worked row, "1 update" when there is one.
    static func count(_ n: Int) -> String { n == 1 ? "1 update" : "\(n) updates" }

    /// How long a running turn has been at work, "3m". Nothing in its first minute. As the Mac's liveFor (ui/runs.tsx).
    static func sofar(since: Double, now: Double) -> String {
        let m = Int((now - since) / 60_000)
        return m < 1 ? "" : m < 60 ? "\(m)m" : "\(m / 60)h \(m % 60)m"
    }

    /// One line of an unfolded worked row: a phase of the run, or a note.
    enum Entry: Equatable {
        case phase(Int)
        case note(Message)
    }

    /// Phases and notes in the order they happened: a note goes before the first phase that started after it.
    /// Steps carry no times, so a note never splits a phase.
    static func timeline(phases: [RunPhase], notes: [Message]) -> [Entry] {
        var out: [Entry] = []
        var rest = notes[...]
        for (i, p) in phases.enumerated() {
            if let start = p.startedAt {
                while let n = rest.first, n.at < start { out.append(.note(n)); rest = rest.dropFirst() }
            }
            out.append(.phase(i))
        }
        out += rest.map { .note($0) }
        return out
    }
}
