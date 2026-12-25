import Foundation

/// Something the app sent an agent in a chat that you didn't write (Message.app): a background job's report, a note
/// from the main chat to a task, or a follow-up the agent set for itself. Role "system", never your bubble. Same rules
/// as the Mac (app/src/shared/app-sent.ts). Older Macs send none of it, and an app that doesn't know it shows
/// Message.text, one plain line.
struct AppSent: Decodable, Hashable {
    /// "job", "note" or "followup".
    let kind: String
    @Lenient var job: JobReport? = nil
    /// For "note": the crew member that sent it.
    var from: String?
    /// For "note" and "followup": the words, as sent.
    var words: String?
    /// For "followup": when it was set for.
    var at: Double?

    /// The reports that go in their turn's activity row, by the run's id, and the messages left to draw.
    static func layout(_ messages: [Message]) -> (shown: [Message], jobs: [String: [Message]]) {
        guard messages.contains(where: { $0.app?.job?.runId != nil }) else { return (messages, [:]) }
        let runs = Set(messages.lazy.filter { $0.run != nil }.map(\.id))
        var jobs: [String: [Message]] = [:]
        let shown = messages.filter { m in
            // A report whose run isn't here (you stopped the job, so no turn followed) keeps its own line.
            guard let run = m.app?.job?.runId, runs.contains(run) else { return true }
            jobs[run, default: []].append(m)
            return false
        }
        return (shown, jobs)
    }
}

/// What a background job's report shows.
struct JobReport: Decodable, Hashable {
    let id: String
    let label: String
    /// "passed", "failed", "stopped", or "running" when the agent was asked to look at a long one.
    let state: String
    let ms: Double
    var exitCode: Int?
    var tail: String?
    var byYou: Bool?
    var runId: String?
    /// The code changed after it started, so its result is about older code.
    @Lenient var old: Bool? = nil

    /// "Full check failed", "You stopped Full check".
    var title: String {
        switch state {
        case "stopped": return byYou == true ? "You stopped \(label)" : "\(label) stopped"
        case "running": return "Checked on \(label), still running"
        default: return "\(label) \(state)" + (old == true ? " on older code" : "")
        }
    }

    /// A pass on older code is no pass: a clock, not the tick.
    var symbol: String { old == true && state == "passed" ? "clock" : Self.symbol(state) }

    static func symbol(_ state: String) -> String {
        switch state {
        case "passed": return "checkmark.circle"
        case "failed": return "xmark.circle"
        case "stopped": return "stop.circle"
        default: return "clock"
        }
    }

    /// The job itself, or "3 jobs finished, 1 failed".
    static func title(_ jobs: [JobReport]) -> String {
        if jobs.count == 1 { return jobs[0].title }
        let failed = jobs.filter { $0.state == "failed" }.count
        return "\(jobs.count) jobs \(jobs.contains { $0.state == "running" } ? "checked" : "finished")" + (failed > 0 ? ", \(failed) failed" : "")
    }

    static func symbol(_ jobs: [JobReport]) -> String { jobs.count == 1 ? jobs[0].symbol : symbol(state(jobs)) }

    /// A failure first, then one still running, then stopped.
    static func state(_ jobs: [JobReport]) -> String {
        ["failed", "running", "stopped"].first { s in jobs.contains { $0.state == s } } ?? "passed"
    }

    /// "38s", "4m 12s", "4m", "2h 5m".
    static func time(_ ms: Double) -> String {
        let s = max(1, Int((ms / 1000).rounded()))
        if s < 60 { return "\(s)s" }
        let m = s / 60
        if m < 60 { return "\(m)m" + (s % 60 > 0 ? " \(s % 60)s" : "") }
        return "\(m / 60)h" + (m % 60 > 0 ? " \(m % 60)m" : "")
    }
}

/// When a prompt you scheduled ran, or the task it waited for (Message.scheduled).
struct ScheduledFor: Decodable, Hashable {
    var at: Double?
    var after: String?

    func words(sent: Double) -> String {
        if let after { return "Scheduled by you after \(after)" }
        if let at { return "Scheduled by you for " + Words.reset(at, now: Date(timeIntervalSince1970: sent / 1000)) }
        return "Scheduled by you"
    }
}

extension Message {
    /// Somebody steering the agent: you, or the main chat passing on what you want. A job's report never is.
    var steers: Bool { role == "user" || app?.kind == "note" }
}

extension QueuedPrompt {
    /// The tray shows what you queued, and what an agent set for later or is paused. Not a report on its way.
    var yoursToSee: Bool {
        guard let app else { return true }
        return app.kind != "job" && (kind != "next" || paused == true)
    }
}
