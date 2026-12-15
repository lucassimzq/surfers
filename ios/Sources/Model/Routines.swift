import Foundation

/// A crew member's routine: work it does on a schedule, as the Mac keeps it (app/src/shared/types.ts Routine).
/// The phone only reads them, turns them on or off and runs one now; making and changing them is in chat or on
/// the Mac. Every field past the id and name is optional here, so a newer or older Mac still reads.
struct Routine: Codable, Identifiable, Hashable, Sendable {
    let id: String
    var projectId: String = ""
    let name: String
    /// What each run does, passed as the task's brief.
    var prompt: String = ""
    var schedule = RoutineSchedule()
    /// What starts it instead of the schedule (a GitHub event, a webhook, a new file, a page change, an email, an
    /// event about to start); nil for a schedule.
    var trigger: RoutineTrigger?
    var enabled = true
    /// Epoch ms of the next run.
    var nextRunAt: Double?
    var lastRunAt: Double?
    /// Failed runs in a row; the Mac pauses it at three.
    var consecutiveFailures: Int?
    /// Why the Mac paused it by itself, in plain words.
    var pausedReason: String?
    /// The last runs, newest first.
    var runs: [RoutineRun] = []

    enum CodingKeys: String, CodingKey { case id, projectId, name, prompt, schedule, trigger, enabled, nextRunAt, lastRunAt, consecutiveFailures, pausedReason, runs }

    init(id: String, projectId: String = "", name: String, prompt: String = "", schedule: RoutineSchedule = RoutineSchedule(), trigger: RoutineTrigger? = nil, enabled: Bool = true,
         nextRunAt: Double? = nil, lastRunAt: Double? = nil, consecutiveFailures: Int? = nil, pausedReason: String? = nil, runs: [RoutineRun] = []) {
        self.id = id
        self.projectId = projectId
        self.name = name
        self.prompt = prompt
        self.schedule = schedule
        self.trigger = trigger
        self.enabled = enabled
        self.nextRunAt = nextRunAt
        self.lastRunAt = lastRunAt
        self.consecutiveFailures = consecutiveFailures
        self.pausedReason = pausedReason
        self.runs = runs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decode(String.self, forKey: .name)) ?? "Routine"
        projectId = (try? c.decode(String.self, forKey: .projectId)) ?? ""
        prompt = (try? c.decode(String.self, forKey: .prompt)) ?? ""
        schedule = (try? c.decode(RoutineSchedule.self, forKey: .schedule)) ?? RoutineSchedule()
        trigger = try? c.decode(RoutineTrigger.self, forKey: .trigger)
        enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? true
        nextRunAt = try? c.decode(Double.self, forKey: .nextRunAt)
        lastRunAt = try? c.decode(Double.self, forKey: .lastRunAt)
        consecutiveFailures = try? c.decode(Int.self, forKey: .consecutiveFailures)
        pausedReason = try? c.decode(String.self, forKey: .pausedReason)
        runs = (try? c.decode(Lossy<RoutineRun>.self, forKey: .runs))?.items ?? []
    }
}

/// When a routine runs (app/src/shared/types.ts RoutineSchedule): kind is daily, weekdays, weekly, monthly or interval.
struct RoutineSchedule: Codable, Hashable, Sendable {
    var kind = "daily"
    var hour: Int?
    var minute: Int?
    /// 0 is Sunday.
    var daysOfWeek: [Int]?
    var dayOfMonth: Int?
    var everyMinutes: Double?
    var timezone: String?

    enum CodingKeys: String, CodingKey { case kind, hour, minute, daysOfWeek, dayOfMonth, everyMinutes, timezone }

    init(kind: String = "daily", hour: Int? = nil, minute: Int? = nil, daysOfWeek: [Int]? = nil, dayOfMonth: Int? = nil, everyMinutes: Double? = nil, timezone: String? = nil) {
        self.kind = kind
        self.hour = hour
        self.minute = minute
        self.daysOfWeek = daysOfWeek
        self.dayOfMonth = dayOfMonth
        self.everyMinutes = everyMinutes
        self.timezone = timezone
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)) ?? "daily"
        hour = try? c.decode(Int.self, forKey: .hour)
        minute = try? c.decode(Int.self, forKey: .minute)
        daysOfWeek = try? c.decode([Int].self, forKey: .daysOfWeek)
        dayOfMonth = try? c.decode(Int.self, forKey: .dayOfMonth)
        everyMinutes = try? c.decode(Double.self, forKey: .everyMinutes)
        timezone = try? c.decode(String.self, forKey: .timezone)
    }
}

/// What starts a routine (app/src/shared/types.ts RoutineTrigger): kind is schedule, github, webhook, folder, page,
/// email or calendar, with the fields that kind has. Every field is optional, so a kind this phone doesn't know yet
/// still reads (and shows as "When something happens").
struct RoutineTrigger: Codable, Hashable, Sendable {
    var kind = "schedule"
    /// github
    var event: String?
    var repo: String?
    /// folder
    var path: String?
    /// folder: file names; calendar: event titles.
    var match: String?
    /// page
    var url: String?
    var find: String?
    var below: Double?
    var above: Double?
    var everyMinutes: Double?
    /// email
    var from: String?
    var subject: String?
    var contains: String?
    /// calendar
    var minutesBefore: Double?
    var calendar: String?

    enum CodingKeys: String, CodingKey { case kind, event, repo, path, match, url, find, below, above, everyMinutes, from, subject, contains, minutesBefore, calendar }

    init(kind: String = "schedule", event: String? = nil, repo: String? = nil, path: String? = nil, match: String? = nil, url: String? = nil, find: String? = nil,
         below: Double? = nil, above: Double? = nil, everyMinutes: Double? = nil, from: String? = nil, subject: String? = nil, contains: String? = nil,
         minutesBefore: Double? = nil, calendar: String? = nil) {
        self.kind = kind
        self.event = event
        self.repo = repo
        self.path = path
        self.match = match
        self.url = url
        self.find = find
        self.below = below
        self.above = above
        self.everyMinutes = everyMinutes
        self.from = from
        self.subject = subject
        self.contains = contains
        self.minutesBefore = minutesBefore
        self.calendar = calendar
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)) ?? "schedule"
        event = try? c.decode(String.self, forKey: .event)
        repo = try? c.decode(String.self, forKey: .repo)
        path = try? c.decode(String.self, forKey: .path)
        match = try? c.decode(String.self, forKey: .match)
        url = try? c.decode(String.self, forKey: .url)
        find = try? c.decode(String.self, forKey: .find)
        below = try? c.decode(Double.self, forKey: .below)
        above = try? c.decode(Double.self, forKey: .above)
        everyMinutes = try? c.decode(Double.self, forKey: .everyMinutes)
        from = try? c.decode(String.self, forKey: .from)
        subject = try? c.decode(String.self, forKey: .subject)
        contains = try? c.decode(String.self, forKey: .contains)
        minutesBefore = try? c.decode(Double.self, forKey: .minutesBefore)
        calendar = try? c.decode(String.self, forKey: .calendar)
    }

    /// True when it starts on something happening rather than the schedule.
    var isEvent: Bool { kind != "schedule" }
}

/// One run of a routine (RoutineRunRecord): outcome is running, done, ready, quiet, failed or skipped_….
struct RoutineRun: Codable, Identifiable, Hashable, Sendable {
    let id: String
    var taskId: String?
    var startedAt: Double = 0
    var outcome = "done"
    var summary: String?
    var error: String?

    enum CodingKeys: String, CodingKey { case id, taskId, startedAt, outcome, summary, error }

    init(id: String, taskId: String? = nil, startedAt: Double = 0, outcome: String = "done", summary: String? = nil, error: String? = nil) {
        self.id = id
        self.taskId = taskId
        self.startedAt = startedAt
        self.outcome = outcome
        self.summary = summary
        self.error = error
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        taskId = try? c.decode(String.self, forKey: .taskId)
        startedAt = (try? c.decode(Double.self, forKey: .startedAt)) ?? 0
        outcome = (try? c.decode(String.self, forKey: .outcome)) ?? "done"
        summary = try? c.decode(String.self, forKey: .summary)
        error = try? c.decode(String.self, forKey: .error)
    }
}

/// A routine in words, the same as the Mac (app/src/shared/routines.ts formatSchedule, formatNextRun).
enum RoutineWords {
    private static let dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    private static let dayPlural = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"]

    /// "9:00 AM" or "5:30 PM".
    static func time(hour: Int = 9, minute: Int = 0) -> String {
        let h12 = hour % 12 == 0 ? 12 : hour % 12
        return "\(h12):\(String(format: "%02d", minute)) \(hour < 12 ? "AM" : "PM")"
    }

    /// "Weekdays at 9:00 AM", "Mondays at 10:00 AM", "Every 4 hours".
    static func schedule(_ s: RoutineSchedule) -> String {
        if s.kind == "interval" {
            let mins = max(15, Int((s.everyMinutes ?? 60).rounded()))
            if mins % (24 * 60) == 0 {
                let d = mins / (24 * 60)
                return d == 1 ? "Every day" : "Every \(d) days"
            }
            if mins % 60 == 0 {
                let h = mins / 60
                return h == 1 ? "Every hour" : "Every \(h) hours"
            }
            return "Every \(mins) minutes"
        }
        let at = time(hour: s.hour ?? 9, minute: s.minute ?? 0)
        switch s.kind {
        case "daily": return "Every day at \(at)"
        case "weekdays": return "Weekdays at \(at)"
        case "weekly":
            let days = Array(Set((s.daysOfWeek ?? []).filter { (0...6).contains($0) })).sorted()
            if days.count == 7 { return "Every day at \(at)" }
            if days == [1, 2, 3, 4, 5] { return "Weekdays at \(at)" }
            if days.count == 1 { return "\(dayPlural[days[0]]) at \(at)" }
            return "\(days.map { dayNames[$0] }.joined(separator: ", ")) at \(at)"
        default:
            let dom = (s.dayOfMonth ?? 0) > 0 ? s.dayOfMonth! : 1
            return "Monthly on day \(dom) at \(at)"
        }
    }

    /// "Today 9:00 AM", "Tomorrow 9:00 AM", "Mon 10:00 AM", or "Not scheduled".
    static func nextRun(_ ms: Double?, now: Date = Date(), calendar: Calendar = .current) -> String {
        guard let ms, ms > 0, ms.isFinite else { return "Not scheduled" }
        let d = Date(timeIntervalSince1970: ms / 1000)
        let parts = calendar.dateComponents([.hour, .minute, .weekday], from: d)
        let at = time(hour: parts.hour ?? 0, minute: parts.minute ?? 0)
        if calendar.isDate(d, inSameDayAs: now) { return "Today \(at)" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(d, inSameDayAs: tomorrow) { return "Tomorrow \(at)" }
        return "\(dayNames[((parts.weekday ?? 1) - 1) % 7]) \(at)"
    }

    /// Under its name in the list: "Weekdays at 9:00 AM · next Tomorrow 9:00 AM", "When a file lands in Downloads ·
    /// listening", "Paused · was Mondays at 10:00 AM", or the Mac's own words when it paused it after failed runs
    /// ("Paused after 3 failed runs · was …").
    static func line(_ r: Routine, now: Date = Date(), calendar: Calendar = .current) -> String {
        let when = starts(r)
        guard r.enabled else { return "\(pausedWhy(r) ?? "Paused") · was \(when)" }
        if r.trigger?.isEvent == true { return "\(when) · listening" }
        return "\(when) · next \(nextRun(r.nextRunAt, now: now, calendar: calendar))"
    }

    /// What starts it, the same as the Mac (formatTrigger): its schedule, or its trigger in words.
    static func starts(_ r: Routine) -> String {
        guard let t = r.trigger, t.isEvent else { return schedule(r.schedule) }
        return trigger(t)
    }

    private static let githubLabels = [
        "ci_failed": "CI check fails on PR", "changes_requested": "Changes requested on PR",
        "review_requested": "Review requested on PR", "pr_ready": "PR ready to merge",
    ]

    /// A trigger in words (app/src/shared/routines.ts formatTrigger, formatLifeTrigger): "When a file lands in
    /// Downloads", "When the price on example.com drops below 300", "When an email from my bank arrives".
    static func trigger(_ t: RoutineTrigger) -> String {
        func clean(_ s: String?) -> String? {
            guard let v = s?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty else { return nil }
            return v
        }
        func short(_ s: String, _ max: Int = 40) -> String { s.count > max ? String(s.prefix(max - 1)) + "…" : s }
        switch t.kind {
        case "github":
            let label = githubLabels[t.event ?? ""] ?? "GitHub PR event"
            if let repo = clean(t.repo) { return "On \(label) · \(repo)" }
            return "On \(label)"
        case "webhook": return "On webhook event"
        case "folder":
            let place = folderName(t.path ?? "")
            if let m = clean(t.match) { return "When a file matching \"\(m)\" lands in \(place)" }
            return "When a file lands in \(place)"
        case "page":
            let host = pageName(t.url ?? "")
            switch (t.below, t.above) {
            case let (b?, a?): return "When the price on \(host) drops below \(amount(b)) or rises above \(amount(a))"
            case let (b?, nil): return "When the price on \(host) drops below \(amount(b))"
            case let (nil, a?): return "When the price on \(host) rises above \(amount(a))"
            default:
                if let f = clean(t.find) { return "When \"\(short(f))\" changes on \(host)" }
                return "When \(pageName(t.url ?? "", withPath: true)) changes"
            }
        case "email":
            let from = clean(t.from), subject = clean(t.subject), contains = clean(t.contains)
            if from == nil && subject == nil && contains == nil { return "When a new email arrives" }
            var s = "When an email"
            if let from { s += " from \(from)" }
            if let subject { s += " about \"\(short(subject))\"" }
            if let contains { s += " mentioning \"\(short(contains))\"" }
            return s + " arrives"
        case "calendar":
            let mins = max(1, Int((t.minutesBefore ?? 15).rounded()))
            let inWhen = mins % 60 == 0 ? (mins == 60 ? "an hour" : "\(mins / 60) hours") : mins == 1 ? "1 minute" : "\(mins) minutes"
            let what: String
            if let m = clean(t.match) { what = "\"\(short(m))\"" }
            else if let cal = clean(t.calendar) { what = "\("aeiouAEIOU".contains(cal.first!) ? "an" : "a") \(cal) event" }
            else { what = "an event" }
            return "When \(what) starts in \(inWhen)"
        default: return "When something happens"
        }
    }

    /// The last part of a folder path: "Downloads", or "your home folder" for the home folder itself.
    static func folderName(_ path: String) -> String {
        var p = path
        while p.count > 1, p.hasSuffix("/") || p.hasSuffix("\\") { p.removeLast() }
        if p.isEmpty || p == "~" || p.range(of: #"^/Users/[^/]+$"#, options: .regularExpression) != nil { return "your home folder" }
        return p.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? p
    }

    /// "example.com", or "example.com/careers" (short) with the path.
    static func pageName(_ url: String, withPath: Bool = false) -> String {
        guard let u = URL(string: url), let rawHost = u.host, !rawHost.isEmpty else { return String(url.prefix(40)) }
        let host = rawHost.hasPrefix("www.") ? String(rawHost.dropFirst(4)) : rawHost
        guard withPath else { return host }
        var path = u.path
        while path.hasSuffix("/") { path.removeLast() }
        let full = host + path
        return full.count > 40 ? String(full.prefix(39)) + "…" : full
    }

    /// 300, 1,299.5: as the Mac writes it (en-US, up to 2 decimals).
    static func amount(_ n: Double) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US")
        f.numberStyle = .decimal
        f.maximumFractionDigits = 2
        return f.string(from: NSNumber(value: n)) ?? String(n)
    }

    /// "Paused after 3 failed runs", without the error the Mac adds after a colon; nil when you paused it.
    static func pausedWhy(_ r: Routine) -> String? {
        guard !r.enabled, let why = r.pausedReason?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty else { return nil }
        return why.split(separator: ":", maxSplits: 1).first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? why
    }

    /// The crew member's Routines row: "2 on", "1 paused" when none is on, or "None".
    static func count(_ routines: [Routine]) -> String {
        guard !routines.isEmpty else { return "None" }
        let on = routines.filter(\.enabled).count
        return on > 0 ? "\(on) on" : "\(routines.count) paused"
    }

    /// A run's outcome in one word, as the Mac's Recent runs, in the status words where it is the task's status:
    /// Working, Ready, Resolved; or Quiet, Failed, Skipped.
    static func outcome(_ run: RoutineRun) -> String {
        switch run.outcome {
        case "running": return "Working"
        case "ready": return "Ready"
        case "quiet": return "Quiet"
        case "failed": return "Failed"
        case let o where o.hasPrefix("skipped"): return "Skipped"
        default: return "Resolved"
        }
    }

    /// Where the shown runs' tasks stand, as one value: when it changes, a run has moved on and the list is asked
    /// for again. Only the last runs shown.
    static func runStatuses(_ routines: [Routine], task: (String) -> String?) -> [String] {
        routines.flatMap { r in r.runs.prefix(6).compactMap { run in run.taskId.map { $0 + ":" + (task($0) ?? "") } } }
    }

    /// A run's one-line summary: what it found, why it failed, or why it was skipped.
    static func summary(_ run: RoutineRun) -> String {
        if let s = run.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty { return ReplyWords.line(s) }
        if let e = run.error?.trimmingCharacters(in: .whitespacesAndNewlines), !e.isEmpty { return ReplyWords.line(e) }
        switch run.outcome {
        case "skipped_overlap": return "The last run was still going"
        case "skipped_missed": return "Missed while the \(Desktop.word) was asleep"
        case "skipped_limit": return "Plan limit reached"
        default: return ""
        }
    }
}
