import Foundation

/// How a project's tasks are sorted into sections, and the one mark each task wears (owner's pick 2026-12-24): what
/// needs you first, then what is ready for a look, then what is working. Work that is over, and anything nobody has
/// heard from in two weeks, rests in Idle. Nothing here changes a task: one that waits for you stays open however old
/// it gets. The Mac's rules are app/src/shared/task-sections.ts; keep the two in step.
enum TaskSection: String, CaseIterable, Hashable {
    case needs, ready, working, idle, resolved

    var word: String {
        switch self {
        case .needs: return "Needs you"
        case .ready: return "Ready"
        case .working: return "Working"
        case .idle: return "Idle"
        case .resolved: return "Resolved"
        }
    }

    /// Folded until you open them.
    var foldedAtFirst: Bool { self == .idle || self == .resolved }

    /// How many rows it shows before "Show all". What needs you is never cut.
    var shown: Int {
        switch self {
        case .needs, .working: return .max
        case .ready, .idle: return 6
        case .resolved: return 20
        }
    }
}

/// The circle a task wears. `waiting`: it still needs you, in Idle. `failed`: it stopped with an error.
enum TaskMark: String, CaseIterable, Hashable {
    case needs, failed, ready, working, idle, waiting, resolved

    var word: String {
        switch self {
        case .needs: return "Needs you"
        case .failed: return "Needs you, stopped"
        case .ready: return "Ready"
        case .working: return "Working"
        case .idle: return "Idle"
        case .waiting: return "Still waiting for you"
        case .resolved: return "Resolved"
        }
    }

    /// For a plain status, where there is no task to ask.
    init?(status: String) {
        switch StatusKind(status) {
        case .needs: self = .needs
        case .ready: self = .ready
        case .working: self = .working
        case .resolved: self = .resolved
        case nil: return nil
        }
    }
}

enum TaskSections {
    /// With no reply for this long, a task that isn't working rests in Idle.
    static let idleAfter: Double = 14 * 86_400_000

    static func ms(_ date: Date = Date()) -> Double { date.timeIntervalSince1970 * 1000 }

    static func section(_ t: AgentTask, now: Double = ms()) -> TaskSection {
        if t.status == "done" { return .resolved }
        if t.status == "working" { return .working }
        if now - t.lastReply >= idleAfter { return .idle }
        if t.status == "needs" { return .needs }
        // Merged or closed: nothing left to look at. One that finished with nothing to merge stays Ready, since what
        // it made is still there to read.
        if let settled = t.settled, settled.kind != "finished" { return .idle }
        return .ready
    }

    /// It waits for you, and not since weeks ago: what the yellow marks are about.
    static func needsNow(_ t: AgentTask, now: Double = ms()) -> Bool { section(t, now: now) == .needs }

    static func mark(_ t: AgentTask, now: Double = ms()) -> TaskMark {
        switch section(t, now: now) {
        case .needs: return t.question?.kind == "error" ? .failed : .needs
        case .ready: return .ready
        case .working: return .working
        case .idle: return t.status == "needs" ? .waiting : .idle
        case .resolved: return .resolved
        }
    }

    /// Tasks by section, the one that replied last on top. Working ones keep the order they started in, so they never swap.
    static func split(_ tasks: [AgentTask], now: Double = ms()) -> [TaskSection: [AgentTask]] {
        var out = Dictionary(grouping: Spaces.latest(tasks)) { section($0, now: now) }
        for s in [TaskSection.needs, .ready, .idle] {
            out[s] = sorted(out[s] ?? []) { $0.lastReply }
        }
        out[.resolved] = sorted(out[.resolved] ?? []) { $0.updatedAt }
        return out.filter { !$0.value.isEmpty }
    }

    /// Newest first; a tie goes to the one made last, then keeps its order.
    private static func sorted(_ tasks: [AgentTask], by time: (AgentTask) -> Double) -> [AgentTask] {
        tasks.enumerated().sorted { a, b in
            let (x, y) = (time(a.element), time(b.element))
            if x != y { return x > y }
            if a.element.createdAt != b.element.createdAt { return a.element.createdAt > b.element.createdAt }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// Idle tasks that can be resolved together: nothing waits for you in them and no work would be left unmerged.
    static func finished(_ idle: [AgentTask], prs: (AgentTask) -> [PullRequest]) -> [AgentTask] {
        idle.filter { t in t.status == "ready" && (t.settled != nil || (t.hasChanges == false && !prs(t).contains { $0.isOpen })) }
    }

    /// "now", "5m", "2h", "6d", then the date ("27 Nov"), then the month and year once that date would be last year's.
    static func age(_ at: Double, now: Double = ms()) -> String {
        let minutes = Int(max(0, now - at) / 60_000)
        if minutes < 1 { return "now" }
        if minutes < 60 { return "\(minutes)m" }
        if minutes < 1440 { return "\(minutes / 60)h" }
        if minutes < 7 * 1440 { return "\(minutes / 1440)d" }
        let date = Date(timeIntervalSince1970: at / 1000)
        if minutes < 330 * 1440 { return date.formatted(.dateTime.day().month(.abbreviated)) }
        return date.formatted(.dateTime.month(.abbreviated).year())
    }
}

extension AgentTask {
    /// When it last said something to you. updatedAt won't do: it moves on every step. Older Macs don't send
    /// repliedAt, so it falls back the way the Mac does.
    var lastReply: Double { repliedAt ?? readyAt ?? (status == "working" ? createdAt : updatedAt) }
}
