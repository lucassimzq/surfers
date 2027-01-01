import Foundation

// The Mac app's data, as its API sends it (app/src/shared/types.ts in the Mac repo).
// Only what the phone shows is read. Words like status and role stay as text, so a new
// word from a newer Mac app shows as-is and never breaks reading the whole state.

struct Snapshot: Decodable {
    var projects: [Project] = []
    var tasks: [AgentTask] = []
    var messages: [Message] = []
    var prs: [PullRequest] = []
    var notes: [Note] = []
    /// The MCP server library from the Mac's Settings. Only names are read here.
    var mcpServers: [McpServer] = []
    /// One-time tips already seen, on the Mac or here. Missing on older Mac apps.
    var tipsSeen: [String] = []
    /// Linked pull requests found to be merged (PrRef.key), so their links are purple from the start. Missing on older Mac apps.
    var mergedPrs: [String] = []
    /// Workflows from Settings: steps a project's or bot's tasks follow. Missing on older Mac apps.
    var workflows: [Workflow] = []
    /// The workflow new projects and bots start with.
    var defaultWorkflow: String?
    /// Settings, Pull requests: fix failing CI automatically. Missing (nil) means on.
    var prAutofix: Bool?
    /// Plan limits per AI ("claude", "codex"), as the Mac last heard them from each AI's own program. Missing on older Mac apps.
    var usage: [String: PlanUsage] = [:]
    /// Prompts waiting in a chat's queue tray (queued behind a live turn, paused, scheduled, or after another task). Missing on older Mac apps.
    var queued: [QueuedPrompt] = []
    /// App-managed background jobs running or finished for tasks. Missing on older Mac apps.
    var jobs: [BackgroundJob] = []
    /// Group chats and their threads. Missing on older Mac apps; one that doesn't read is left out, never the snapshot.
    var groups: [ChatGroup] = []
    var threads: [GroupThread] = []
    /// Your order of bots and groups in one mixed list of ids, from your last drag. Missing on older Mac apps.
    var sideOrder: [String]?
    /// The update card, words and all, as the Mac made it (UpdateCard). Missing: nothing to say, or an older Mac app.
    var updateCard: UpdateCard?
    /// Where each message is, kept from one change to the next (MessageIndex), and this state's stamp on it.
    var messageIndex: MessageIndex?
    var messageStamp = 0
    /// A number of its own for each state read or changed (never the same twice), and what the last change did to the
    /// messages: the index is then made from the one before by putting that change in (StateIndex.Facts.patched).
    var rev = Snapshot.nextRev()
    var change: MessageChange?

    /// What one change from the Mac did to the messages.
    struct MessageChange: Sendable {
        /// `rev` of the state it was applied to, and how many messages there are after it.
        var base: Int
        var count = 0
        /// False when something was removed or the whole order was sent: nothing short of reading every message is right then.
        var plain = true
        var replaced: [(was: Message, now: Message)] = []
        var added: [Message] = []
        /// Moved to the end, in the order they have there.
        var moved: [Message] = []
    }

    private static let revs = RevCounter()
    static func nextRev() -> Int { revs.next() }

    private final class RevCounter: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        func next() -> Int { lock.withLock { n += 1; return n } }
    }

    init() {}

    enum CodingKeys: String, CodingKey { case projects, tasks, messages, prs, notes, mcpServers, settings, workflows, usage, queued, jobs, groups, threads, sideOrder, updateCard }

    private struct SettingsPart: Decodable { var tipsSeen: [String]?; var defaultWorkflow: String?; @Lenient var prAutofix: Bool?; @Lenient var mergedPrs: [String]? }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projects = try c.decodeIfPresent([Project].self, forKey: .projects) ?? []
        tasks = try c.decodeIfPresent([AgentTask].self, forKey: .tasks) ?? []
        messages = try c.decodeIfPresent([Message].self, forKey: .messages) ?? []
        notes = try c.decodeIfPresent([Note].self, forKey: .notes) ?? []
        prs = try c.decodeIfPresent([PullRequest].self, forKey: .prs) ?? []
        mcpServers = try c.decodeIfPresent([McpServer].self, forKey: .mcpServers) ?? []
        let settings = try? c.decodeIfPresent(SettingsPart.self, forKey: .settings)
        tipsSeen = settings?.tipsSeen ?? []
        defaultWorkflow = settings?.defaultWorkflow
        prAutofix = settings?.prAutofix
        mergedPrs = settings?.mergedPrs ?? []
        workflows = (try? c.decodeIfPresent([Workflow].self, forKey: .workflows)) ?? []
        usage = (try? c.decodeIfPresent([String: PlanUsage].self, forKey: .usage)) ?? [:]
        queued = (try? c.decodeIfPresent([QueuedPrompt].self, forKey: .queued)) ?? []
        jobs = (try? c.decodeIfPresent([BackgroundJob].self, forKey: .jobs)) ?? []
        groups = (try? c.decodeIfPresent(Lossy<ChatGroup>.self, forKey: .groups))?.items ?? []
        threads = (try? c.decodeIfPresent(Lossy<GroupThread>.self, forKey: .threads))?.items ?? []
        sideOrder = try? c.decodeIfPresent([String].self, forKey: .sideOrder)
        updateCard = try? c.decodeIfPresent(UpdateCard.self, forKey: .updateCard)
    }
}

/// A list where an item that doesn't read is skipped instead of failing the whole list.
struct Lossy<T: Decodable>: Decodable {
    var items: [T] = []
    private struct Skip: Decodable {}

    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        while !c.isAtEnd {
            if let x = try? c.decode(T.self) { items.append(x) } else { _ = try? c.decode(Skip.self) }
        }
    }
}

/// One plan limit window: how much is used, 0 to 100, and when it resets (ms).
struct PlanWindow: Decodable, Hashable {
    let pct: Int
    var resetsAt: Double?

    /// A window that has reset since it was last reported counts as unused.
    func live(_ now: Date = Date()) -> Int {
        if let at = resetsAt, at <= now.timeIntervalSince1970 * 1000 { return 0 }
        return pct
    }
}

/// An AI's plan limits, the same as the Mac's (app/src/shared/types.ts there). A warning or limit ends at its time.
struct PlanUsage: Decodable, Hashable {
    /// A per-model or per-group limit (Opus weekly, Antigravity's Claude & GPT pool). `span` is "session" or "week".
    struct ModelWeek: Decodable, Hashable {
        let name: String
        let pct: Int
        var resetsAt: Double?
        var span: String?
        var window: PlanWindow { PlanWindow(pct: pct, resetsAt: resetsAt) }
        /// "This session, Gemini" or "This week, Opus".
        var title: String { (span == "session" ? "This session, " : "This week, ") + name }

        enum CodingKeys: String, CodingKey { case name, pct, resetsAt, span = "window" }
    }

    /// One model group whose limit is reached until `until` (ms). Other models on the AI still run.
    struct GroupLimit: Decodable, Hashable {
        let name: String
        let until: Double
    }

    var session: PlanWindow?
    var week: PlanWindow?
    var models: [ModelWeek]?
    var warnUntil: Double?
    var limitedUntil: Double?
    @Lenient var limits: [GroupLimit]? = nil
    var checkedAt: Double?

    enum State { case ok, warning, limited }

    func state(_ now: Date = Date()) -> State {
        let ms = now.timeIntervalSince1970 * 1000
        if let at = limitedUntil, at > ms { return .limited }
        if let at = warnUntil, at > ms { return .warning }
        return .ok
    }

    /// The fullest window, live now.
    func fullest(_ now: Date = Date()) -> PlanWindow? {
        ([session, week].compactMap { $0 } + (models ?? []).map(\.window)).max { $0.live(now) < $1.live(now) }
    }

    /// Whether there is anything to show: a window, or a limit reached.
    var hasNumbers: Bool { session != nil || week != nil || !(models ?? []).isEmpty || limitedUntil != nil || !(limits ?? []).isEmpty }

    /// Percent of the fullest window, 100 while the whole AI is limited. What the ⋯ menu shows beside "Plan usage".
    func headline(_ now: Date = Date()) -> Int? {
        if state(now) == .limited { return 100 }
        return fullest(now)?.live(now)
    }

    /// The two short bars on a Settings row: session and week, or the fullest model limits when the plan has neither.
    func summary(_ now: Date = Date()) -> [(name: String, pct: Int)] {
        var out: [(name: String, pct: Int)] = []
        if let s = session { out.append(("Session", s.live(now))) }
        if let w = week { out.append(("Week", w.live(now))) }
        if out.isEmpty {
            out = (models ?? []).sorted { $0.window.live(now) > $1.window.live(now) }.prefix(2).map { ($0.name, $0.window.live(now)) }
        }
        return out
    }

    /// Group limits still reached now.
    func activeLimits(_ now: Date = Date()) -> [GroupLimit] {
        (limits ?? []).filter { $0.until > now.timeIntervalSince1970 * 1000 }
    }
}

extension Snapshot {
    /// The tasks you see as tasks: a bot's part of a group thread stays hidden (its work shows in the thread).
    var ownTasks: [AgentTask] { tasks.filter { $0.threadId == nil } }

    /// AIs with plan numbers, connected ones first in the Mac's order, then the rest by name.
    func usageAgents(ready: [String]) -> [String] {
        let have = usage.filter { $0.value.hasNumbers }.keys
        return ready.filter { have.contains($0) } + have.filter { !ready.contains($0) }.sorted()
    }
}

struct Project: Decodable, Identifiable, Hashable {
    let id: String
    var kind: String?
    let name: String
    var job: String?
    /// The old coloured face tile. Still sent by the Mac, no longer drawn.
    let face: String
    /// Its face: one of the 12 Surfers cat ids (Avatars.swift). Read `avatarId`. `avatarColor` is from older Macs and unused.
    var avatar: String?
    /// Optional mix-and-match surfer accessory (Avatars.swift). Missing uses the breed's default; "none" is bare.
    var avatarAccessory: String?
    var avatarColor: String?
    let leadBusy: Bool
    var leadStep: String?
    /// Live health of the running lead turn: active, retrying, slow, or stalled.
    @Lenient var leadHealth: RunHealth?
    let lastActivity: Double
    let lastLine: String
    var seenAt: Double?
    /// "local:<id>" or "remote:<tailscale ip>:<id>". Empty means no sandbox.
    var computer: String?
    var folders: [Folder]?
    /// Who does its work: "claude", "codex" (ChatGPT), "grok" or "gemini". Missing means Claude.
    var agent: String?
    /// The model and effort the lead and new tasks use, from that agent's list.
    var model: String?
    var effort: String?
    /// The lead's conversation and the agent it is on: a different agent means its next turn starts there with a recap.
    var leadSessionId: String?
    var leadSessionAgent: String?
    /// Ids of the MCP servers its agents get.
    var mcp: [String]?
    /// How tasks run shell commands: "all", "auto", "safe" or "ask". Missing means Words.defaultCommands ("all").
    var commands: String?
    /// Commands you picked "Always allow" for.
    var allowCommands: [String]?
    /// Where tasks work: "copy" (their own git worktree, the default) or "folder" (straight in your folder). Missing means "copy".
    var workIn: String?
    /// Keep a task's branch after it is merged. Missing means merged branches are deleted.
    var keepMergedBranches: Bool?
    /// The workflow its tasks follow. Missing means none.
    var workflow: String?
    /// Revision of this bot/project's live JSON store (stored outside state.json).
    var dataRev: Int?
    /// When this bot was pinned to the top of the list (ms since 1970). Missing means unpinned.
    @Lenient var pinnedAt: Double? = nil
    /// Hidden from the sidebar, on the Mac and iPhone.
    @Lenient var hiddenFromSidebar: Bool? = nil
    /// Notifications muted for this bot.
    @Lenient var muted: Bool? = nil

    /// True when this bot uses a remote/local VNC sandbox (not Ego Lite / My browser "mac:browser").
    var hasSandbox: Bool {
        guard let computer, !computer.isEmpty else { return false }
        return computer != "mac:browser"
    }

    // Everything is a bot now. Older Macs still send kind "project" for ones made before the merge: the phone reads
    // both the same and never looks at kind.
}

/// A folder on the Mac.
struct Folder: Decodable, Hashable {
    let path: String
    let name: String
    let isGit: Bool
    /// A plain folder the bot may change files in. Plain folders are read only without it; git repos ignore it.
    /// Missing on older Macs.
    @Lenient var canChange: Bool? = nil
}

/// One folder inside your home folder on the Mac and the folders in it, for picking from here.
struct FolderList: Decodable {
    let path: String
    let name: String
    /// Missing at the home folder itself.
    var parent: String?
    let isGit: Bool
    let folders: [Folder]
}

struct McpServer: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    /// Which of its app's accounts it is ("Prod"), once the app has several; `name` is then "Grafana Prod" and `app` "Grafana".
    @Lenient var account: String? = nil
    @Lenient var app: String? = nil
    /// What makes several accounts one app: the gallery entry, or a group of your own servers.
    @Lenient var catalogId: String? = nil
    @Lenient var group: String? = nil
    /// "ask" or "read" when agents are limited on it.
    @Lenient var limit: String? = nil

    var appName: String { app ?? name }
    var appKey: String { catalogId.map { "gallery:" + $0 } ?? group.map { "group:" + $0 } ?? "one:" + id }
    /// Beside an account in a list, only when it's limited. Same words as the Mac's.
    var limitWord: String? { limit == "ask" ? "Asks first" : limit == "read" ? "Read only" : nil }

    /// The library as apps, each with its accounts, in the order they were added (app-accounts.ts on the Mac).
    static func byApp(_ servers: [McpServer]) -> [[McpServer]] {
        var order: [String] = []
        var by: [String: [McpServer]] = [:]
        for s in servers {
            if by[s.appKey] == nil { order.append(s.appKey) }
            by[s.appKey, default: []].append(s)
        }
        return order.compactMap { by[$0] }
    }
}

struct PullRequest: Decodable, Identifiable, Hashable {
    let id: String
    let taskId: String
    /// Other tasks that pushed to its branch, so it counts as theirs too. Missing on older Macs.
    @Lenient var alsoTasks: [String]? = nil
    let folderName: String
    var number: Int?
    let url: String
    /// "open", "merged", "closed" or "untracked".
    let state: String
    var title: String?
    /// "pass", "fail", "pending" or "none".
    var checks: String?
    var draft: Bool?
    /// The branch it merges from and into.
    var branch: String?
    var base: String?
    /// Its newest commit: a new one means its files may have changed.
    var headSha: String? = nil
    /// GitHub's mergeable_state, from the Mac. Missing for Bitbucket and from older Macs.
    var mergeable: Mergeable?
    /// The Mac is asking the host about it right now: a spinner and "Checking…".
    var checking: Bool?
    /// Where autofix stands on it, while a run is on or just stopped. Missing on older Macs.
    @Lenient var autofix: PrAutofix? = nil
    /// You turned autofix off for this pull request (its ⋯ menu), whatever Settings says. Missing on older Macs.
    @Lenient var autofixOff: Bool? = nil

    /// Autofix is on a failing pull request right now, as the Mac's autofixing (pr-status.ts).
    var autofixing: Bool { state == "open" && autofix?.state == "fixing" }

    /// Whether GitHub would merge it now. Values this app doesn't know read as unknown.
    enum Mergeable: String, Decodable, Hashable {
        case clean, conflicts, blocked, unknown

        init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Mergeable(rawValue: raw) ?? .unknown
        }
    }

    var isOpen: Bool { state == "open" || state == "untracked" }

    /// The short name: repo folder and number, like "slowjar #214".
    var label: String { folderName + (number.map { " #\($0)" } ?? "") }

    /// Open, checks pass or none, and nothing known in the way. The only green state.
    var isReady: Bool { tone == "ready" }

    /// Where it stands, first match wins, as the Mac's prStage: "untracked", "merged", "closed", "draft",
    /// "fail" (a check failed), "conflicts", "run" (checks running), "blocked" (waiting for review) or "ready".
    var stage: String {
        if state == "untracked" || state == "merged" || state == "closed" { return state }
        if draft == true { return "draft" }
        if checks == "fail" { return "fail" }
        if mergeable == .conflicts { return "conflicts" }
        if checks == "pending" { return "run" }
        if mergeable == .blocked { return "blocked" }
        return "ready"
    }

    /// Same words as the Mac's PR list, but for a pushed branch with no pull request made yet: "Not opened yet"
    /// read as if the pull request were made and closed (P24).
    var statusWord: String {
        if checking == true { return "Checking…" }
        switch stage {
        case "untracked": return "PR not created yet"
        case "merged": return "Merged"
        case "closed": return "Closed"
        case "draft": return "Draft"
        case "fail": return "Needs a fix"
        case "conflicts": return "Has conflicts"
        case "run": return "Checks running"
        case "blocked": return "Waiting for review"
        default: return "Ready to merge"
        }
    }

    /// The colour, as the Mac's prTone: "ready" green, "wait" amber (checks running or waiting for review),
    /// "fail" red (a failed check or conflicts), "merged" purple, "quiet" grey (closed, draft, not opened yet).
    var tone: String {
        switch stage {
        case "ready", "merged": return stage
        case "run", "blocked": return "wait"
        case "fail", "conflicts": return "fail"
        default: return "quiet"
        }
    }

    /// The PRs pill's icon colour, as the Mac's prPillTone: red if any is red, else amber if any is amber,
    /// else green if any is ready (merged ones don't stop it), else purple when all are merged. Grey ones don't count;
    /// nil when every one is grey.
    static func pillTone(_ prs: [PullRequest]) -> String? {
        // A failing one autofix is working on is amber, like checks running: it is being handled.
        let tones = prs.map { $0.autofixing && $0.tone == "fail" ? "wait" : $0.tone }.filter { $0 != "quiet" }
        if tones.isEmpty { return nil }
        for t in ["fail", "wait", "ready"] where tones.contains(t) { return t }
        return "merged"
    }

    /// The PRs pill in words, as the Mac's prPillSays. One: its number and where it stands ("PR #147", "Ready to merge").
    /// Several: the count and what matters most ("3 PRs", "1 failing"). Open ones, or all of them once none is open.
    static func pillSays(_ prs: [PullRequest]) -> (main: String, note: String, tone: String) {
        let live = prs.filter(\.isOpen)
        let shown = live.isEmpty ? prs : live
        let tone = pillTone(shown) ?? "quiet"
        if shown.count == 1, let pr = shown.first {
            return (pr.number.map { "PR #\($0)" } ?? "PR", pr.autofixing ? "Fixing" : pr.statusWord, tone)
        }
        let note = pillNote(shown)
        return ("\(shown.count) PRs", note.map { String($0.text.dropFirst(2)) } ?? (tone == "merged" ? "Merged" : ""), note?.tone ?? tone)
    }

    /// What the PRs pill says after its count, as the Mac's prPillNote: "· N failing" in red, else "· N fixing" in
    /// amber (failing ones autofix is working on), else "· N ready" in green, else nothing. Open ones only.
    static func pillNote(_ prs: [PullRequest]) -> (text: String, tone: String)? {
        let live = prs.filter { $0.state == "open" }
        let failing = live.filter { $0.stage == "fail" }
        let fails = failing.filter { !$0.autofixing }.count
        if fails > 0 { return ("· \(fails) failing", "fail") }
        if !failing.isEmpty { return ("· \(failing.count) fixing", "wait") }
        let ready = live.filter { $0.stage == "ready" }.count
        if ready > 0 { return ("· \(ready) ready", "ready") }
        return nil
    }
}

/// Autofix on a pull request (PrAutofix in the Mac's types.ts): a check failed and the task's agent was sent its logs
/// to fix it and push. state: "fixing" (a turn is on it), "pushed" (checks run again) or "stopped" (why says why).
struct PrAutofix: Decodable, Hashable {
    let state: String
    /// Tries so far in this run, up to PRView.autofixTries.
    let tries: Int
    var sha: String?
    /// The checks that failed, by name.
    var failed: [String]?
    var why: String?
    let at: Double
}

struct Question: Decodable, Hashable {
    let id: String
    /// "question", "permission", "error" or "form".
    let kind: String
    let text: String
    let options: [String]
    /// For permission questions: the command or path.
    var detail: String?
    /// For kind "form": the chat message that holds the form.
    var formId: String?
    /// About a workflow step the task couldn't finish: its options include "Skip this step".
    var step: Bool?
    /// For kind "computer" (a sign-in handed to you on the sandbox): which sandbox, and the site when known.
    @Lenient var computer: QuestionComputer? = nil
    /// For kind "error": the task stopped because this AI's sign-in expired. The card offers Sign in (SignIn.swift).
    @Lenient var signIn: String? = nil
}

struct QuestionComputer: Decodable, Hashable {
    let key: String
    let name: String
    var site: String?
}

/// A task. Named AgentTask because Swift already has a Task.
struct AgentTask: Decodable, Identifiable, Hashable {
    let id: String
    let projectId: String
    let title: String
    let brief: String
    /// Its agent, which can differ from the project's. Missing means Claude.
    var agent: String?
    let model: String
    let effort: String
    /// The task's conversation and the agent it is on, as for a project's lead.
    var sessionId: String?
    var sessionAgent: String?
    /// After a move to another AI: "full" hands the new AI the whole conversation instead of the short handover.
    @Lenient var handover: String? = nil
    /// How many tokens its session carries now (Claude reports it): what a same-AI model change re-reads once.
    @Lenient var context: Double? = nil
    /// "working", "needs", "ready" or "done".
    let status: String
    let busy: Bool
    /// What the Mac itself is doing for this task right now ("Saving the work", "Checking pull request #12"), shown as
    /// a live line so no step happens silently. Missing from older Macs.
    @Lenient var appStep: String? = nil
    /// Live health of the running task turn: active, retrying, slow, or stalled.
    @Lenient var liveHealth: RunHealth?
    var line: String
    /// When it last used its computer (a computer_ tool), in ms. "Using <computer>" shows only shortly after.
    var computerAt: Double?
    var question: Question?
    var summary: String?
    let createdAt: Double
    var updatedAt: Double
    var readyAt: Double?
    /// Its work is settled but it stays Ready until you resolve it (or a few quiet days pass): kind is "merged",
    /// "closed" or "finished". Missing on older Macs.
    @Lenient var settled: TaskSettled? = nil
    var seenAt: Double?
    /// When it last said something to you: a reply, a question, a form, or something it made. Missing on older Macs.
    @Lenient var repliedAt: Double? = nil
    /// One per repo it works in. Empty for research and bot work.
    var worktrees: [WorktreeRef]?
    /// False when it ended without changing anything in your repos. Missing on older tasks.
    var hasChanges: Bool?
    /// What a finished task left behind: files in its own folder, notes for memory.
    var report: TaskReport?
    /// Its branch, type/slug like fix/login-button. Empty when it works straight in your folder.
    var branch: String?
    /// Getting each copy ready: env files copied in and the setup command.
    var setup: [CopySetup]?
    /// Other open tasks that changed some of the same files.
    var overlaps: [TaskOverlap]?
    /// Works straight in your folder, no copy.
    var inPlace: Bool?
    /// For a task working in your folder that waits for another one.
    var waitingFor: String?
    /// The workflow it follows, copied when it started, and how far it got.
    var workflow: TaskWorkflow?
    /// The agent's "Fixed and left" list, kept up to date in place. Missing on older Macs.
    @Lenient var checklist: [ChecklistItem]?
    /// What to do next, at most two, worked out by the Mac: the step for its pull request and one idea. Missing on older Macs.
    @Lenient var nextSteps: [NextStep]?
    /// Its bot's part in a group thread: the thread, and the plan step it does. Missing on older Macs.
    @Lenient var threadId: String? = nil
    @Lenient var planItemId: String? = nil
    /// The message of yours in the bot's chat it came from: the chat hangs it there as a thread (BotThreads). A routine
    /// or another task started it when it has routineId or handedFrom. Missing on older tasks and Macs.
    @Lenient var fromMessageId: String? = nil
    @Lenient var routineId: String? = nil
    @Lenient var handedFrom: String? = nil
    /// A routine run that finished with nothing new: it never speaks up on its own (CrewChat digest). Missing on older Macs.
    @Lenient var quiet: Bool? = nil
    /// Resolved long ago: the Mac keeps its chat in a file, so it comes without one until you open it (AppStore.opened).
    @Lenient var archived: Bool? = nil

    /// No repo, nothing changed, or it only made something to look at: nothing to merge, you check it in its own thread. Same rule as the Mac.
    var reviewsInThread: Bool { (worktrees ?? []).isEmpty || hasChanges == false }

    /// The report at the end of its thread (Finished or Resolved, with its files): a Ready task with nothing to
    /// merge, or a Resolved one, that made files, or a Ready one where something is missing. With neither it only said
    /// that it finished, which its mark shows already.
    var showsReport: Bool { !(report?.files ?? []).isEmpty ? status == "done" || (status == "ready" && reviewsInThread) : status == "ready" && reviewsInThread && !(report?.incomplete ?? "").isEmpty }

    /// What the message box says. A Resolved task's box stays open: sending reopens it on the Mac.
    /// The task without what changes on every step it takes (its line, when it last changed, when it last used its
    /// computer): what its own screen shows around the chat, so a step doesn't draw that screen again.
    var steady: AgentTask {
        var t = self
        t.line = ""
        t.updatedAt = 0
        t.repliedAt = nil
        t.computerAt = nil
        return t
    }

    var composerPlaceholder: String {
        switch question?.kind {
        case "question": return ComposerWords.answer
        case "form": return ComposerWords.insteadOfForm
        default: return status == "done" ? ComposerWords.reopen : ComposerWords.task
        }
    }
}

/// The grey words in an empty message box. Short enough to fit on one line on the smallest iPhone: the box never
/// cuts them off, and the name of who you're writing to is already in the bar above.
enum ComposerWords {
    static let task = "Message this task"
    static let answer = "Or type an answer"
    static let insteadOfForm = "Or type a message"
    /// On a Resolved task: what you send reopens it.
    static let reopen = "Add to this task"
    static let group = "Message the crew"
    static let thread = "Reply in thread"
    static let artifact = "Reply about this"
    static let pinning = "Tap to pin a note"

    /// A crew member's chat. With an AI that can't read while it works, what you send waits its turn.
    static func chat(busy: Bool, live: Bool = false) -> String { busy && !live ? "Follow up (queues next)" : "Message" }

    /// Every one of them, for the test that keeps them short.
    static let all = [task, answer, insteadOfForm, reopen, group, thread, artifact, pinning, chat(busy: true), chat(busy: false)]
    /// The longest that fits beside "+" and Send at the default text size on a 375pt-wide iPhone.
    static let maxLength = 24
}

/// A field from a newer Mac that may be missing or shaped differently: nil then, instead of failing the whole snapshot.
@propertyWrapper
struct Lenient<Value: Decodable & Hashable>: Decodable, Hashable {
    var wrappedValue: Value?
    init(wrappedValue: Value?) { self.wrappedValue = wrappedValue }
    init(from decoder: Decoder) throws {
        wrappedValue = try? decoder.singleValueContainer().decode(Value.self)
    }
}

extension KeyedDecodingContainer {
    /// A missing key is nil too, not an error.
    func decode<T>(_ type: Lenient<T>.Type, forKey key: Key) throws -> Lenient<T> {
        try decodeIfPresent(type, forKey: key) ?? Lenient(wrappedValue: nil)
    }
}

/// One line of a task's "Fixed and left" list.
/// A Ready task whose work all went in (merged), was closed, or finished with nothing to merge.
struct TaskSettled: Decodable, Hashable {
    let kind: String
    let at: Double
}

struct ChecklistItem: Decodable, Hashable {
    let text: String
    let done: Bool
}

extension AgentTask {
    /// It takes a next step now: it isn't working or asking you something. The Mac's takesSteps in shared/next-steps.ts.
    var takesSteps: Bool { !busy && question == nil && ["ready", "done", "needs"].contains(status) }
}

/// A step for a task that isn't working. Tapping it sends the label as your message.
struct NextStep: Decodable, Hashable {
    let label: String
    var line: String?
    var recommended: Bool?
}

extension NextStep {
    /// The Mac's steps without any naming a pull request of the task that is merged or closed ("Merge PR #1" after it
    /// was merged), in case the phone hears of the merge before the Mac's steps catch up. The first left leads.
    static func live(_ steps: [NextStep], prs: [PullRequest]) -> [NextStep] {
        let steps = unique(steps)
        let gone = Set(prs.filter { $0.state == "merged" || $0.state == "closed" }.compactMap(\.number))
        if gone.isEmpty { return steps }
        let kept = steps.filter { step in
            !numbers(in: step.label).contains { gone.contains($0) }
        }
        if kept.count == steps.count || kept.contains(where: { $0.recommended == true }) { return kept }
        return kept.enumerated().map { i, s in NextStep(label: s.label, line: s.line, recommended: i == 0) }
    }

    /// Each step once, the first of its words: Macs up to 0.5.0 could send one twice (uniqueSteps on the Mac).
    static func unique(_ steps: [NextStep]) -> [NextStep] {
        var seen = Set<String>()
        return steps.filter { seen.insert($0.label.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()).inserted }
    }

    /// The pull request numbers a label names: "PR #1", "pull request #1", or a bare "#1".
    private static func numbers(in label: String) -> [Int] {
        let pattern = /(?i)(?:\bPRs?\s*|\bpull requests?\s*|^|\s)#(\d+)\b/
        return label.matches(of: pattern).compactMap { Int($0.output.1) }
    }
}

/// Where a task's Next card goes and whether it was answered: under the agent's latest reply, quiet once you wrote after it.
enum NextCard {
    struct Place: Equatable {
        /// The reply it sits under. Nil: no reply yet, so it goes at the end of the chat.
        let replyId: String?
        let answered: Bool
    }

    static func place(_ messages: [Message]) -> Place {
        guard let i = messages.lastIndex(where: { $0.role == "assistant" && !$0.isProgressNote }) else {
            return Place(replyId: nil, answered: false)
        }
        let after = messages[messages.index(after: i)...]
        return Place(replyId: messages[i].id, answered: after.contains { $0.steers })
    }
}

/// The task's own copy of one repo (a git worktree in <repo>/.surfers/worktrees, .ao/worktrees before the rename), or your folder itself when inPlace.
struct WorktreeRef: Decodable, Hashable {
    let path: String
    var folderName: String?
    var baseBranch: String?
    var baseCommit: String?
    var merged: Bool?
    var removed: Bool?
    var inPlace: Bool?
    /// Files you hadn't committed in your folder when the copy was made. They aren't in the copy.
    var leftOut: [String]?
    /// Files the task changed so far (the first 300), from the Mac after each turn. Missing on older Macs.
    @Lenient var changed: [String]? = nil
}

struct CopySetup: Decodable, Hashable {
    let folderName: String
    let copied: [String]
    var command: String?
    var ok: Bool?
    var seconds: Int?
    var output: String?
    var running: Bool?
}

struct TaskOverlap: Decodable, Hashable {
    let taskId: String
    let title: String
    let files: [String]
}

/// Project settings, "Set up each copy".
/// Project settings, Commits as: who the project's commits are by, for the Mac's own commits and its agents'.
/// From GET /api/projects/:id/commit-as; changed with PUT { use: git | github | custom, name?, email? }.
struct CommitAsView: Decodable {
    struct Setting: Decodable, Hashable {
        let use: String
        var name: String?
        var email: String?
    }
    struct Person: Decodable, Hashable {
        let name: String
        let email: String
    }
    struct Current: Decodable, Hashable {
        let name: String
        let email: String
        /// git, github, custom, or mac (a stand-in when git has no email set).
        let from: String
    }
    let setting: Setting
    let git: Person
    var github: Person?
    let current: Current
    var warn: String?
    var hint: String?
}

struct CopySettingsView: Decodable {
    struct FolderSetup: Decodable, Hashable {
        let path: String
        let name: String
        let command: String
        let guess: String
        let custom: Bool
    }
    let folders: [FolderSetup]
    let copyFiles: [String]
    let copyGuess: Bool
}

struct UpdateBaseResult: Decodable {
    let updated: [String]
    let clashes: [String]
}

struct TaskReport: Decodable, Hashable {
    let files: [ReportFile]
    var notes: Int?
    var incomplete: String?
    /// It only made something to look at but saved it in a repo: how many files it added there. They're copied into its folder (in files) and stay on its branch; nothing to merge.
    var addedToRepo: Int?
}

struct ReportFile: Decodable, Hashable {
    /// Relative to the task's folder, like "applications/00_CHECKLIST.md".
    let path: String
    let size: Int
    /// When it was last written (ms). Missing on today's Macs: the task's last update stands in (FileCache).
    var mtime: Double?

    var name: String { path.split(separator: "/").last.map(String.init) ?? path }
    var folder: String { path.contains("/") ? String(path[..<path.lastIndex(of: "/")!]) : "" }
}

/// A message's fields, as the Mac sends them. Read through Message, which keeps them in one place.
struct MessageFields: Decodable, Hashable {
    let id: String
    let projectId: String
    /// Empty for the lead's chat.
    var taskId: String?
    /// "user", "assistant", "system", "card", "run", "memory", "form" or "artifact".
    /// For "artifact", text is its title and attachments[0] the page the Mac kept.
    let role: String
    let text: String
    var cardTaskId: String?
    /// For role "card" in a bot's chat: the lead sent this task a message rather than starting it, "reopened" (it was
    /// Resolved) or "sent". The task's row or card is tagged with it.
    var cardSent: String?
    /// For a cardSent card: your message the lead was answering, so the task hangs under it like a started one.
    var cardFrom: String?
    var run: Run?
    var attachments: [Attachment]?
    /// For role "data": a write to this bot/project's live JSON data store, with one-tap Undo.
    var dataChange: DataChange?
    /// Worked out here, never sent: every change of the turn, on its first one (DataLines).
    @Lenient var changes: [DataStep]? = nil
    /// For role "system": a pull request's one line, which changes as it goes. text is all of it. Missing on older Macs.
    @Lenient var pr: PrLine? = nil
    /// For role "artifact": a page, document or picture an agent showed you.
    var artifact: ArtifactInfo?
    /// For role "form": the questions an agent asked, your draft, and what you sent.
    var form: FormState?
    /// For role "system": the lead or bot was cut off when the Mac app closed. The chat offers Continue.
    var resume: Bool?
    /// For role "system": why your messages are waiting (the AI isn't connected, or hit its usage limit).
    var blocked: AgentBlock?
    /// For role "user": kept until an AI can take it. It sends by itself once one can.
    var waiting: Bool?
    /// For role "assistant": a progress note, text the agent wrote between tool calls in a turn ("Now the pane UI.").
    /// It folds into the turn's worked row instead of showing as a bubble. Missing on older Macs: a normal message.
    @Lenient var progress: Bool?
    /// With progress: words for you while long work goes on, so they show where they were said (ProgressNotes). Still a
    /// note everywhere else: never unread or the answer. Missing on older Macs.
    @Lenient var told: Bool? = nil
    /// For role "assistant" in a bot's chat: the step it suggests, checked by the Mac, which takes it away once it's
    /// done or you write. A [!NEXT] block in the text itself is never drawn. Missing on older Macs.
    @Lenient var next: [NextStep]?
    /// For role "run" or "assistant" in a bot chat: part of a turn that only started tasks under your message, whose
    /// cards already say so. Left out of the chat and never unread (Message.quiet on the Mac). Missing on older Macs.
    /// For role "system": a line that said nothing you needed, left out too.
    @Lenient var quiet: Bool?
    /// For role "access": the bot asked for a folder, an app, a computer or images, and what you did about it.
    @Lenient var access: AccessAsk? = nil
    /// For role "talk": one bot asked another bot a question (ask_crew), and its answer. Shows in both bots' chats.
    @Lenient var talk: CrewTalk? = nil
    /// For role "system" in a task's chat: a line about a request the task passed to its bot ("passed", "started",
    /// "replied"). A "passed" one with wait shows the waiting card (HandoffWaitCard). Missing on older Macs.
    @Lenient var handoff: Handoff? = nil
    /// Group messages: projectId is the group's id (not a bot's), groupId says so, threadId is the thread.
    /// botId is the bot that wrote it; missing on your messages and the group's own. Missing on older Macs.
    @Lenient var groupId: String? = nil
    @Lenient var threadId: String? = nil
    @Lenient var botId: String? = nil
    /// For role "assistant": the AI and model that wrote it, as they were then. Missing on older replies and Macs.
    @Lenient var by: ModelStamp? = nil
    /// For role "system": a bot moved to another model or AI (shown as from → to with the logos).
    @Lenient var switched: ModelSwitch? = nil
    /// For role "assistant" in a bot's chat: this reply is about a task (a request it passed on, or its news).
    @Lenient var fromTask: FromTask? = nil
    /// For role "assistant" in a bot's own chat: the bot telling you its work is done or waits on you, written by the
    /// Mac (CrewChat). Unread only in a plain chat (Unread); elsewhere the task's own state counts it. Missing on older Macs.
    @Lenient var news: CrewNews? = nil
    /// For role "system": the app sent this to the agent, not you (AppSent). Missing on older Macs.
    @Lenient var app: AppSent? = nil
    /// For role "user": you scheduled it. Missing on older Macs.
    @Lenient var scheduled: ScheduledFor? = nil
    /// For role "user", sent while the agent worked: "sent", "held" or "read" until it is answered (MidTurn).
    @Lenient var midTurn: String? = nil
    /// For role "assistant": an emoji on your message instead of a reply; text is the emoji (Reactions).
    @Lenient var react: Reaction? = nil
    /// For role "assistant": the emoji you put on it.
    @Lenient var yours: String? = nil
    let at: Double
}

/// Which task a bot's reply is about (Message.fromTask).
struct FromTask: Decodable, Hashable {
    let id: String
    let title: String
}

/// Message.news: "done" when the work finished (text is its summary), "ask" when it waits on you (ask: the question's
/// id, or "pick" when it waits on your pick of options it showed), "said" in a plain chat (CrewChat.chatShape): what a
/// task's turn ended on, in full, since there is no task to open.
struct CrewNews: Decodable, Hashable {
    let kind: String
    var ask: String?
}

/// One message. Its fields (over 1 KB of them, most empty) are kept once on the heap and shared by every list that
/// holds the message: the Mac's state, its chat, the rows a screen draws. A list of messages is then a list of
/// pointers, so copying a long chat, or comparing it with the one before (every update does both), costs almost
/// nothing: with the fields inline a 100,000-message chat was 114 MB per copy, and each update made several.
struct Message: Decodable, Identifiable, Hashable, Sendable {
    private final class Box: Sendable {
        let f: MessageFields
        /// Message.isProgressNote, worked out once: every update asked it of every note.
        let note: Bool
        /// What Search reads of it, folded into one number (StateIndex.searchRev).
        let searchKey: Int
        /// Letters in it, for a task's size (TaskMade.chars). Only counted for a task's messages.
        let chars: Int

        init(_ f: MessageFields) {
            self.f = f
            // An emoji on your message is no reply either: it draws on your bubble (Reactions).
            note = f.react != nil || (f.role == "assistant" && f.progress == true && !ProgressNotes.neverFolds(f.text))
            if f.role == "user" || f.role == "assistant" || f.app?.words != nil {
                var h = Hasher()
                h.combine(f.id); h.combine(f.text.utf8.count); h.combine(f.progress); h.combine(f.taskId); h.combine(f.projectId)
                searchKey = h.finalize()
                chars = f.taskId == nil ? 0 : f.text.count
            } else {
                searchKey = 0
                chars = 0
            }
        }
    }

    private var box: Box

    init(_ fields: MessageFields) { box = Box(fields) }
    init(from decoder: Decoder) throws { box = Box(try MessageFields(from: decoder)) }

    init(id: String, projectId: String, taskId: String? = nil, role: String, text: String, cardTaskId: String? = nil, run: Run? = nil, attachments: [Attachment]? = nil, at: Double) {
        box = Box(MessageFields(id: id, projectId: projectId, taskId: taskId, role: role, text: text, cardTaskId: cardTaskId, run: run, attachments: attachments, at: at))
    }

    /// The same message held twice is equal without reading it; two copies are compared field by field.
    static func == (a: Message, b: Message) -> Bool { a.box === b.box || a.box.f == b.box.f }
    func hash(into hasher: inout Hasher) { hasher.combine(box.f.id); hasher.combine(box.f.at) }

    var fields: MessageFields { box.f }
    var cachedNote: Bool { box.note }
    var searchKey: Int { box.searchKey }
    /// Letters in a task's message (0 for messages outside tasks, which nothing counts).
    var chars: Int { box.chars }

    var id: String { box.f.id }
    var projectId: String { box.f.projectId }
    var taskId: String? { box.f.taskId }
    var role: String { box.f.role }
    var text: String { box.f.text }
    var cardTaskId: String? { box.f.cardTaskId }
    var cardSent: String? { box.f.cardSent }
    var cardFrom: String? { box.f.cardFrom }
    var run: Run? { box.f.run }
    var attachments: [Attachment]? { box.f.attachments }
    var dataChange: DataChange? { box.f.dataChange }
    var changes: [DataStep]? {
        get { box.f.changes }
        set {
            var f = box.f
            f.changes = newValue
            box = Box(f)
        }
    }
    var pr: PrLine? { box.f.pr }
    var artifact: ArtifactInfo? { box.f.artifact }
    var form: FormState? { box.f.form }
    var resume: Bool? { box.f.resume }
    var blocked: AgentBlock? { box.f.blocked }
    var waiting: Bool? { box.f.waiting }
    var progress: Bool? {
        get { box.f.progress }
        set {
            var f = box.f
            f.progress = newValue
            box = Box(f)
        }
    }
    var told: Bool? {
        get { box.f.told }
        set {
            var f = box.f
            f.told = newValue
            box = Box(f)
        }
    }
    var next: [NextStep]? {
        get { box.f.next }
        set {
            var f = box.f
            f.next = newValue
            box = Box(f)
        }
    }
    var quiet: Bool? {
        get { box.f.quiet }
        set {
            var f = box.f
            f.quiet = newValue
            box = Box(f)
        }
    }
    var access: AccessAsk? { box.f.access }
    var talk: CrewTalk? { box.f.talk }
    var handoff: Handoff? { box.f.handoff }
    var groupId: String? { box.f.groupId }
    var threadId: String? { box.f.threadId }
    var botId: String? { box.f.botId }
    var by: ModelStamp? { box.f.by }
    var switched: ModelSwitch? { box.f.switched }
    var fromTask: FromTask? { box.f.fromTask }
    var news: CrewNews? { box.f.news }
    var app: AppSent? { box.f.app }
    var scheduled: ScheduledFor? { box.f.scheduled }
    var midTurn: String? { box.f.midTurn }
    var react: Reaction? { box.f.react }
    var yours: String? { box.f.yours }
    var at: Double { box.f.at }
}

/// Which AI and model wrote a reply. Model "" is the AI's default.
struct ModelStamp: Decodable, Hashable {
    let agent: String
    var model: String?
    var effort: String?
    /// Its name when it ran, for a model that has since left the AI's list.
    var label: String?
}

struct ModelSwitch: Decodable, Hashable {
    let botId: String
    let taskId: String
    let from: ModelStamp
    let to: ModelStamp
}

/// One bot asking another (ask_crew), as the Mac's CrewTalk. "asker" in the chat or task that asked, "asked" as a
/// quiet line in the other bot's chat, which never counts as unread.
struct CrewTalk: Decodable, Hashable {
    let id: String
    let side: String
    let fromId: String
    let fromName: String
    let toId: String
    let toName: String
    let ask: String
    var answer: String?
    /// "asking", "answered" or "failed".
    let state: String
    var doneAt: Double?
}

/// What a bot asked for in its chat: "folder", "app", "computer" or "images".
struct AccessAsk: Decodable, Hashable {
    let kind: String
    /// Why it needs it, in a line.
    var why: String = ""
    /// For "app": the app it named, like "Google Sheets".
    var app: String?
    /// For "folder": a folder it suggested.
    var path: String?
    /// "open", "given" or "declined".
    var status: String = "open"
    /// What you gave it, in a few words: "Finance 2026 (can change files)".
    var given: String?

    enum CodingKeys: String, CodingKey { case kind, why, app, path, status, given }

    init(kind: String, why: String = "", app: String? = nil, path: String? = nil, status: String = "open", given: String? = nil) {
        self.kind = kind
        self.why = why
        self.app = app
        self.path = path
        self.status = status
        self.given = given
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        why = (try? c.decodeIfPresent(String.self, forKey: .why)) ?? ""
        app = try? c.decodeIfPresent(String.self, forKey: .app)
        path = try? c.decodeIfPresent(String.self, forKey: .path)
        status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? "open"
        given = try? c.decodeIfPresent(String.self, forKey: .given)
    }
}

// MARK: - Groups

/// A chat with several bots. Every message you post starts a thread; the bots work on it together.
/// Named ChatGroup because SwiftUI already has a Group.
struct ChatGroup: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    var about: String?
    /// The bots in it, by project id, in the order you picked them.
    var members: [String] = []
    var createdAt: Double = 0
    var lastActivity: Double = 0
    var lastLine: String = ""
    var seenAt: Double?
    /// The group's live data revision (its Apps' data); bumps on every write so open Apps refresh.
    var dataRev: Int?
    /// When this group was pinned to the top of the list (ms since 1970). Missing means unpinned.
    var pinnedAt: Double? = nil

    enum CodingKeys: String, CodingKey { case id, name, about, members, createdAt, lastActivity, lastLine, seenAt, dataRev, pinnedAt }

    init(id: String, name: String, about: String? = nil, members: [String] = [], createdAt: Double = 0, lastActivity: Double = 0, lastLine: String = "", seenAt: Double? = nil, pinnedAt: Double? = nil) {
        self.id = id
        self.name = name
        self.about = about
        self.members = members
        self.createdAt = createdAt
        self.lastActivity = lastActivity
        self.lastLine = lastLine
        self.seenAt = seenAt
        self.pinnedAt = pinnedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? "Group"
        about = try? c.decodeIfPresent(String.self, forKey: .about)
        members = (try? c.decodeIfPresent([String].self, forKey: .members)) ?? []
        createdAt = (try? c.decodeIfPresent(Double.self, forKey: .createdAt)) ?? 0
        lastActivity = (try? c.decodeIfPresent(Double.self, forKey: .lastActivity)) ?? createdAt
        lastLine = (try? c.decodeIfPresent(String.self, forKey: .lastLine)) ?? ""
        dataRev = try? c.decodeIfPresent(Int.self, forKey: .dataRev)
        seenAt = try? c.decodeIfPresent(Double.self, forKey: .seenAt)
        pinnedAt = try? c.decodeIfPresent(Double.self, forKey: .pinnedAt)
    }
}

/// One step of a thread's plan: one bot owns it.
struct PlanItem: Decodable, Identifiable, Hashable {
    let id: String
    let botId: String
    let text: String
    /// Steps that must be done first, by id.
    var after: [String]?
    /// The bot's task doing it, once started.
    var taskId: String?
    /// "todo", "live" or "done".
    let state: String
}

/// The group stopping to ask you something (only: keep going after the step limit).
struct ThreadQuestion: Decodable, Hashable {
    let text: String
    let options: [String]
}

/// Your message in a group and everything the bots did about it. Named GroupThread because Foundation has a Thread.
struct GroupThread: Decodable, Identifiable, Hashable {
    let id: String
    let groupId: String
    var title: String = "New thread"
    var createdAt: Double = 0
    var lastActivity: Double = 0
    var lastLine: String = ""
    var seenAt: Double?
    /// The group's plan, when it planned one (none when you @mentioned bots yourself).
    @Lenient var plan: [PlanItem]? = nil
    var steps: Int = 0
    var stepLimit: Int = Groups.stepLimit
    var coordSessionId: String?
    var coordBusy: Bool?
    @Lenient var question: ThreadQuestion? = nil
    var stopped: Bool?
    var summarized: Bool?

    enum CodingKeys: String, CodingKey { case id, groupId, title, createdAt, lastActivity, lastLine, seenAt, plan, steps, stepLimit, coordSessionId, coordBusy, question, stopped, summarized }

    init(id: String, groupId: String, title: String = "New thread", createdAt: Double = 0, lastActivity: Double = 0, lastLine: String = "", seenAt: Double? = nil, plan: [PlanItem]? = nil, coordSessionId: String? = nil, coordBusy: Bool? = nil, question: ThreadQuestion? = nil, stopped: Bool? = nil, summarized: Bool? = nil) {
        self.id = id
        self.groupId = groupId
        self.title = title
        self.createdAt = createdAt
        self.lastActivity = lastActivity
        self.lastLine = lastLine
        self.seenAt = seenAt
        self.plan = plan
        self.coordSessionId = coordSessionId
        self.coordBusy = coordBusy
        self.question = question
        self.stopped = stopped
        self.summarized = summarized
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        groupId = try c.decode(String.self, forKey: .groupId)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? "New thread"
        createdAt = (try? c.decodeIfPresent(Double.self, forKey: .createdAt)) ?? 0
        lastActivity = (try? c.decodeIfPresent(Double.self, forKey: .lastActivity)) ?? createdAt
        lastLine = (try? c.decodeIfPresent(String.self, forKey: .lastLine)) ?? ""
        seenAt = try? c.decodeIfPresent(Double.self, forKey: .seenAt)
        plan = (try? c.decodeIfPresent(Lossy<PlanItem>.self, forKey: .plan))?.items
        steps = (try? c.decodeIfPresent(Int.self, forKey: .steps)) ?? 0
        stepLimit = (try? c.decodeIfPresent(Int.self, forKey: .stepLimit)) ?? Groups.stepLimit
        coordSessionId = try? c.decodeIfPresent(String.self, forKey: .coordSessionId)
        coordBusy = try? c.decodeIfPresent(Bool.self, forKey: .coordBusy)
        question = try? c.decodeIfPresent(ThreadQuestion.self, forKey: .question)
        stopped = try? c.decodeIfPresent(Bool.self, forKey: .stopped)
        summarized = try? c.decodeIfPresent(Bool.self, forKey: .summarized)
    }
}

/// A prompt waiting in a chat's queue tray on the Mac.
struct QueuedPrompt: Decodable, Identifiable, Hashable {
    let id: String
    let projectId: String
    var taskId: String?
    let text: String
    var attachments: [Attachment]?
    /// "next", "scheduled", "after_task" or "paused".
    let kind: String
    var runAt: Double?
    var afterTaskId: String?
    var paused: Bool?
    /// The key it was sent with: a tapped offer's, so the offer isn't shown again while it waits here.
    var idempotencyKey: String?
    /// The app or an agent put it there, not you. Missing on older Macs.
    @Lenient var app: AppSent? = nil
    let createdAt: Double
}

/// A message composed while the Mac was offline. Stored locally on the iPhone and auto-flushed on wake with idempotencyKey.
struct OfflineOutboxItem: Codable, Identifiable, Hashable {
    let id: String
    /// The crew member's chat, or the group's.
    let projectId: String
    var taskId: String?
    var text: String
    let createdAt: Double
    /// In a group: the thread it answers, or nil for a new post.
    var threadId: String? = nil
    var groupId: String? = nil
    /// The models you picked for the crew it mentions.
    var models: [String: ModelPick]? = nil
    /// Said from a notification about a task this phone didn't know yet: its own chat may be a group's thread or the crew
    /// member's. Where it goes is read from the Mac's state before it is sent (AppStore.placed).
    var unplaced: Bool? = nil
    /// The computer it is for. Nil in one kept before this was written down.
    var mac: String? = nil

    /// The chat it stands in, as its draft's key.
    var key: String { threadId.map { "th:" + $0 } ?? groupId.map { "g:" + $0 } ?? taskId.map { "t:" + $0 } ?? "p:" + projectId }

    /// How the Mac takes it.
    var call: (method: String, path: String) {
        if let threadId { return ("POST", "/api/threads/\(threadId)/messages") }
        if let groupId { return ("POST", "/api/groups/\(groupId)/messages") }
        if let taskId { return ("POST", "/api/tasks/\(taskId)/messages") }
        return ("POST", "/api/projects/\(projectId)/messages")
    }
}

/// An app-managed background shell job running or finished for a task.
struct BackgroundJob: Decodable, Identifiable, Hashable {
    let id: String
    let projectId: String
    let taskId: String
    let label: String
    let command: String
    /// "running", "done", "failed", or "stopped".
    let status: String
    var exitCode: Int?
    let startedAt: Double
    var endedAt: Double?
    var tail: String?
    /// When it last printed anything (its start, before the first line). Missing from older Macs.
    var lastOutputAt: Double?
    /// A command of the agent's own that moved aside when you wrote. Its output comes when it ends.
    @Lenient var moved: Bool? = nil
    /// It stops only with the whole turn.
    @Lenient var noStop: Bool? = nil

    /// From this long without a line of output, a running job's pill says so ("quiet 12m").
    static let quietShownMs: Double = 10 * 60_000

    /// How long a running job has printed nothing, once that is long enough to say (10 minutes), else 0.
    /// A job that hangs and one that waits look the same, so the pill shows it. Same rule as the Mac
    /// (`jobQuietMs` in shared/task-meta.ts).
    func quietMs(now: Double) -> Double {
        guard status == "running", moved != true else { return 0 }
        let quiet = now - (lastOutputAt ?? startedAt)
        return quiet >= Self.quietShownMs ? quiet : 0
    }

    /// "12m" or "1h 5m".
    static func quietWords(_ ms: Double) -> String {
        let m = max(1, Int(ms / 60_000))
        return m < 60 ? "\(m)m" : "\(m / 60)h" + (m % 60 > 0 ? " \(m % 60)m" : "")
    }
}

/// An artifact in a chat. A new one opens by itself while its chat is on screen, as on the Mac.
struct ArtifactInfo: Decodable, Hashable {
    /// A newer one with the same title came in this chat since.
    var old: Bool?
    /// The file it was copied from, when the agent passed a path.
    var from: String?
    /// An App: a page you come back to, which keeps its own data. It belongs to its bot, not one chat (Apps.swift).
    var app: Bool?
    /// For an App: the emoji on its icon.
    var icon: String?
    /// For an App made in a group thread: the group it belongs to. Its data is the group's store (Apps.owner).
    var groupId: String?
}

/// A write to this bot/project's live JSON data store, shown as a quiet undoable line in chat.
struct DataChange: Decodable, Hashable {
    let entryId: String
    let collection: String
    let summary: String
    let rev: Int
    var undone: Bool?
    /// Whose store it changed, when not the message's own bot: a group id or a teammate's bot id.
    var store: String?
}

/// One change to the live data, as its line opens to it. id is its message, for Undo.
struct DataStep: Decodable, Hashable, Identifiable {
    let id: String
    let change: DataChange
}

/// How a pull request's line is drawn: head ("#42", or "#42 needs you.") is the bolder start of its text, more the whole
/// reason it opens to, needs that it waits on you.
struct PrLine: Decodable, Hashable {
    let id: String
    let head: String
    var more: String?
    var needs: Bool?
}

/// Why a project's messages are waiting for its AI.
struct AgentBlock: Decodable, Hashable {
    let agent: String
    /// "off" (not connected), "limit" (hit its usage limit), "error" (turn failed), or "signin" (its sign-in expired).
    let why: String
    /// When the limit should lift, if the AI said (ms since 1970).
    var resetAt: Double?
    /// Plain error message when why == "error".
    @Lenient var error: String?
    /// For "error": the AI's program on the Mac is too old. The message sends by itself once that is updated.
    @Lenient var update: Bool?
    /// Requests tasks passed on that wait with it, so the card can say so. Missing on older Macs.
    @Lenient var requests: [BlockRequest]?
}

/// A request a task passed on that waits with a bot's block card (AgentBlock.requests).
struct BlockRequest: Decodable, Hashable {
    let taskId: String
    let title: String
}

/// Message.handoff: a task's line about a request it passed to its bot. wait: the bot's AI can't take it yet.
struct Handoff: Decodable, Hashable {
    let kind: String
    var taskId: String?
    @Lenient var wait: AgentBlock?
}

/// Live health of a running turn: active, retrying a transient error, slow (45s+), or stalled (3m+).
struct RunHealth: Decodable, Hashable {
    /// "active", "retrying", "slow", or "stalled".
    let phase: String
    let since: Double
    var lastEventAt: Double?
    var attempt: Int?
    var maxAttempts: Int?
    var retryAt: Double?
    var reason: String?
}

enum RunAtEnd {
    /// Messages that are not somebody speaking: a card, a memory or data line, an artifact, a picture, a form, a
    /// question to another crew member. Made while the agent works, they don't end its run's place at the bottom of
    /// the chat. Mirrors QUIET_ROLES in app/src/shared/run-at-end.ts: change both together.
    static let quietRoles: Set<String> = ["card", "image", "form", "artifact", "memory", "routine", "data", "access", "talk"]
}

extension Array where Element == Message {
    /// Whether the chat's last item is a live run with a phase going, so its spinner already shows what
    /// the agent is doing. When it isn't (no step yet, or the agent wrote a line since its last step),
    /// the chat shows a working line at the bottom instead. Same rule as the Mac (`runShowsAtEnd` in shared/run-at-end.ts).
    var runShowsAtEnd: Bool { runShowsAtEnd(hidden: []) }

    /// Same check, also skipping any message ids the chat hides in place (like BotThreads.hidden task cards).
    func runShowsAtEnd(hidden: Set<String>) -> Bool {
        // Progress notes and hidden cards don't show in place, so ones after the last step don't count as "after" it.
        // Nor does anything that isn't words (RunAtEnd.quietRoles): only your message or the agent's own words after
        // the run mean the run no longer says what is happening now.
        guard let last = last(where: { !$0.isProgressNote && !hidden.contains($0.id) && !RunAtEnd.quietRoles.contains($0.role) }), last.role == "run", let run = last.run, run.live else { return false }
        return run.phases.contains { $0.state == "live" }
    }
}

struct Run: Decodable, Hashable {
    let phases: [RunPhase]
    let live: Bool
    let startedAt: Double
    var endedAt: Double?
    /// Set when the turn didn't finish on its own: "closed" (the Mac app quit mid-turn), "stopped" or "failed".
    var cut: String?
}

struct RunPhase: Decodable, Hashable {
    let title: String
    /// "done", "live" or "todo".
    let state: String
    let steps: [String]
    var thinking: String?
    var auto: Bool?
    var startedAt: Double?
    var endedAt: Double?
}

struct Attachment: Decodable, Hashable {
    let id: String
    let name: String
    var size: Int?
    var mime: String?

    /// How a message sends it back to the Mac, which checks the file is still there.
    var json: [String: Any] { ["id": id, "name": name, "size": size ?? 0, "mime": mime ?? ""] }
}

struct Note: Decodable, Identifiable, Hashable {
    let id: String
    let projectId: String
    let text: String
    let source: String
    /// Always "kept" now. "new" (waiting for Keep) only comes from a Mac that hasn't updated yet.
    let status: String
    let at: Double
    /// An agent saved or changed it and nobody has opened Memory since: shows New.
    var unseen: Bool?
    /// The words an agent replaced, shown struck through for a day.
    var was: String?
    var changedAt: Double?

    /// The old words to show under the note, for a day after an agent changed it (as on the Mac).
    var recentlyReplaced: String? {
        guard let was, let changedAt, Date().timeIntervalSince1970 * 1000 - changedAt < 24 * 60 * 60 * 1000 else { return nil }
        return was
    }
}

/// A note saved, changed or removed, as Memory's Recent changes lists it (GET /api/projects/:id/memory/changes).
struct MemoryChange: Decodable, Hashable, Identifiable {
    let id: String
    /// "saved", "updated" or "removed".
    let kind: String
    let noteId: String
    /// The words after the change (for "removed": the words it had).
    let text: String
    /// The memory file, like "design/rules.md".
    var path: String?
    var shared: Bool?
    /// For "updated": the words before.
    var was: String?
    var undone: Bool?
    /// "From Fix login, 3 Dec", or "You".
    let from: String
    let at: Double
    var canUndo: Bool?
    var canEdit: Bool?

    /// "Added to design/rules.md · Fix login · 14:02", as on the Mac.
    var line: String {
        let done = kind == "saved" ? "Added" : kind == "updated" ? "Changed" : "Removed"
        let link = kind == "saved" ? "to" : kind == "updated" ? "in" : "from"
        let file = path.map { " \(link) \(shared == true ? "shared " : "")\($0)" } ?? ""
        var who = from.hasPrefix("From ") ? String(from.dropFirst(5)) : from
        who = who.replacingOccurrences(of: #", \d{1,2} \p{L}+\.?$"#, with: "", options: .regularExpression)
        if who == "chat" { who = "From the chat" }
        let when = Stamp.message(at)
        // Same words, another place: the weekly clean-up moved it.
        if kind == "updated", was == text, let path { return ((undone == true ? ["Undone"] : []) + ["Moved to \(shared == true ? "shared " : "")\(path)", who, when]).joined(separator: " · ") }
        return ((undone == true ? ["Undone"] : []) + [done + file, who, when]).filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct MemoryChanged: Decodable {
    let changes: [MemoryChange]
}

struct ReviewView: Decodable {
    let taskId: String
    let summary: String
    let repos: [ReviewRepo]
}

struct ReviewRepo: Decodable, Hashable {
    let folderName: String
    let baseBranch: String
    var basePr: Int?
    /// "github", "bitbucket", "other" or "none".
    var host: String?
    let files: [ReviewFile]
    let merged: Bool
    /// The task's branch here. Missing when it worked straight in your folder.
    var branch: String?
    var inPlace: Bool?
    var removed: Bool?
    /// Commits the base branch got since this branch left it, and which of those files this task changed too.
    var behind: Int?
    var behindOverlap: [String]?
    /// Your folder on the Mac: its branch and how many tracked files you haven't committed. Says what Merge here does.
    var yourBranch: String?
    var yourChanges: Int?
}

struct ReviewFile: Decodable, Hashable {
    let path: String
    let added: Int
    let removed: Int
}

struct ComputersView: Decodable {
    let local: [SandboxInfo]
    /// Docker on the Mac. Older Macs may not send it.
    var docker: DockerInfo?
}

struct DockerInfo: Decodable, Hashable {
    /// "ok", "missing" or "stopped".
    let state: String
    /// The Mac app that runs Docker there, like "OrbStack", when the Mac knows.
    var app: String?
    /// The Mac can open that app for you.
    var canOpen: Bool?
}

struct SandboxInfo: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    /// "installing", "failed", "running", "stopped" or "offline" (the Mac knows it, but Docker can't reach it right now).
    let state: String
    /// When offline: why, like "OrbStack isn't running".
    var step: String?
    /// Its screen size, like "1440x900" or the phone-shaped "390x844". Older Macs don't send it.
    var viewport: String?
}

struct ScreenView: Decodable {
    /// A path on the Mac's own address, or a full address on another device.
    let url: String
}

// MARK: - Main agents

/// A model an agent offers, read from the agent program. No efforts means the agent picks its own.
struct AgentModel: Decodable, Hashable, Identifiable {
    let id: String
    let label: String
    let efforts: [String]
    var defaultEffort: String?
    /// Claude Code's short name for it, like "opus". Missing on older Macs.
    @Lenient var alias: String? = nil
    /// The program's own default for your sign-in. Missing on older Macs.
    @Lenient var isDefault: Bool? = nil
    /// An older model the program still runs: kept usable, left out of menus. Missing on older Macs.
    @Lenient var older: Bool? = nil
}

/// One main agent as the Mac has it (GET /api/agents). Sign-ins and keys stay on the Mac.
struct AgentInfo: Decodable, Hashable, Identifiable {
    let id: String
    let installed: Bool
    let plan: Bool
    let key: Bool
    let ready: Bool
    /// One plain line, like "Signed in with ChatGPT".
    let line: String
    /// "ok" green, "need" yellow, "work" blue, or "".
    let tone: String
    var waiting: String?
    let models: [AgentModel]
    /// "agent" once its program has answered, "known" while Claude Code hasn't (the Mac's stand-in names), "none"
    /// before that ("built-in" on older Macs).
    let modelsFrom: String
    /// Asking its program for the list right now. Missing on older Macs.
    @Lenient var modelsChecking: Bool? = nil
    /// Why its program couldn't be asked for the list. Missing on older Macs.
    @Lenient var modelsError: String? = nil
    /// Its sign-in stopped working: "plan" (expired or revoked) or "key" (the AI refused its API key). Missing on older Macs.
    @Lenient var expired: String? = nil
    /// Who its plan is signed in with, when the AI's program says. Missing on older Macs.
    @Lenient var account: AgentAccount? = nil
}

/// The account and organization (or ChatGPT workspace) an AI is signed in with on the Mac.
struct AgentAccount: Decodable, Hashable {
    var email: String?
    var org: String?
    var plan: String?
    /// "you@example.com · Acme · Team plan", as on the Mac.
    var line: String { [email, org, plan].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
}

struct AgentsView: Decodable {
    let `default`: String
    let agents: [AgentInfo]

    /// The agents the Mac knows, in its order.
    var choices: [Choice] { agents.map { Choice(id: $0.id, label: Words.agent($0.id)) } }
    func info(_ id: String) -> AgentInfo? { agents.first { $0.id == id } }
    /// Every model the agent's program reported (older ones too), or empty before it has answered.
    func models(_ id: String) -> [AgentModel] { info(id)?.models ?? [] }
    /// The models to offer in menus: leaves out `older: true` models, same as the Mac.
    func menuModels(_ id: String) -> [AgentModel] { Words.menuModels(models(id)) }
}

// MARK: - Words

/// One pick in a list of choices, like a model.
struct Choice: Identifiable, Hashable {
    let id: String
    let label: String
    var note = ""
}

enum Words {
    // Effort levels, the same as ALL_EFFORTS on the Mac (app/src/shared/types.ts).
    static let efforts = [
        Choice(id: "low", label: "Low"),
        Choice(id: "medium", label: "Medium"),
        Choice(id: "high", label: "High"),
        Choice(id: "xhigh", label: "Extra high"),
        Choice(id: "max", label: "Max"),
        Choice(id: "ultra", label: "Ultra"),
    ]
    static let defaultEffort = "medium"

    // Main agents, the same as AGENTS on the Mac. No built-in model lists: menus show only what the Mac reports.
    static let agents = [
        Choice(id: "claude", label: "Claude"),
        Choice(id: "codex", label: "ChatGPT"),
        Choice(id: "grok", label: "Grok"),
        Choice(id: "gemini", label: "Gemini"),
        Choice(id: "antigravity", label: "Antigravity"),
        Choice(id: "opencode", label: "OpenCode"),
        Choice(id: "openrouter", label: "OpenRouter"),
        Choice(id: "custom", label: "Your own API"),
    ]
    static func agent(_ id: String?) -> String {
        let key = (id?.isEmpty == false) ? id! : "claude"
        return agents.first { $0.id == key }?.label ?? (key.prefix(1).uppercased() + key.dropFirst())
    }

    /// Why a crew member's messages wait, on one line.
    static func blocked(_ b: AgentBlock) -> String {
        b.why == "off" ? "Connect an AI" : "\(agent(b.agent)) hit its usage limit"
    }

    /// The models to offer in menus (same as menuModels on the Mac).
    static func menuModels(_ list: [AgentModel]) -> [AgentModel] {
        list.filter { $0.older != true }
    }

    /// The model an AI runs when none is picked: the one its program calls the default, else the first menu model, else the first.
    static func defaultModel(in list: [AgentModel]) -> AgentModel? {
        list.first { $0.isDefault == true && $0.older != true } ?? menuModels(list).first ?? list.first
    }

    /// Each AI's program, the same as AGENTS[...].program on the Mac.
    static func program(_ id: String) -> String {
        ["claude": "Claude Code", "codex": "Codex", "grok": "Grok Build", "gemini": "Gemini CLI", "antigravity": "Antigravity CLI", "openrouter": "OpenCode", "custom": "OpenCode"][id] ?? agent(id)
    }

    /// The line under an AI's models in a picker, the same as ModelsStatus on the Mac: asking its program, or why it
    /// couldn't (retry: offer Try again). Nil once the program has answered. `none`: no models to show at all.
    static func modelsStatus(_ a: AgentInfo, none: Bool) -> (text: String, retry: Bool)? {
        let known = a.modelsFrom == "known"
        guard none || known else { return nil }
        if a.modelsChecking == true { return (none ? "Asking for its models…" : "Checking with \(program(a.id))…", false) }
        if a.modelsError != nil { return (none ? "Couldn't get its models" : "Couldn't reach \(program(a.id))", true) }
        return none ? ("Models not listed yet", false) : nil
    }

    /// "Default (Opus 4.8)" or "Its default": the menu entry when model is "".
    static func defaultEntry(in list: [AgentModel]) -> String {
        if let d = defaultModel(in: list) { return "Default (\(d.label))" }
        return "Its default"
    }

    /// "Opus 4.8" for claude-opus-4-8 (a date at the end is left out), for Claude ids no list knows.
    static func claudeIdLabel(_ id: String) -> String? {
        let pattern = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/
        guard let m = id.wholeMatch(of: pattern) else { return nil }
        let family = m.1.prefix(1).uppercased() + m.1.dropFirst()
        let tail = m.3.map { ".\($0)" } ?? ""
        return "\(family) \(m.2)\(tail)"
    }

    /// The effort to use with a model: the one asked for when it has it, else the nearest it has. Same as pickEffort on the Mac.
    static func pickEffort(_ model: AgentModel?, _ wanted: String) -> String {
        let all = efforts.map(\.id)
        guard let has = model?.efforts, !has.isEmpty, !has.contains(wanted) else { return wanted }
        let at = all.firstIndex(of: wanted) ?? 1
        return has.min { abs((all.firstIndex(of: $0) ?? 0) - at) < abs((all.firstIndex(of: $1) ?? 0) - at) } ?? has[0]
    }
    /// What a project without a choice uses. Same as DEFAULT_COMMANDS on the Mac.
    static let defaultCommands = "all"
    /// Same order and words as COMMAND_MODES on the Mac. In every mode, commands that can't be undone ask first.
    static let commandModes = [
        Choice(id: "all", label: "Run everything", note: "Every command runs on its own. Only ones that can't be undone, like a force push or deleting folders, ask you first."),
        Choice(id: "auto", label: "Auto", note: "A check model decides each command and asks you only when unsure. Each check uses a few extra tokens."),
        Choice(id: "safe", label: "Safe ones", note: "Commands that only read, like git log, ls or grep, run on their own. Anything that changes files, installs or pushes asks you."),
        Choice(id: "ask", label: "Ask every time", note: "Every command waits for you, unless you always allowed it below."),
    ]

    static func status(_ id: String) -> String {
        // The stored "done" reads Resolved.
        StatusKind(id)?.word ?? id
    }

    /// A model's name for the chat and menus. "" is the AI's default (named when its list is known);
    /// Claude ids no list knows get a name made from the id; other unknown ids show as they are.
    static func model(_ id: String, agent: String? = nil, in list: [AgentModel] = []) -> String {
        if id.isEmpty { return defaultModel(in: list)?.label ?? "Default model" }
        if let known = list.first(where: { $0.id == id })?.label { return known }
        if (agent ?? "claude") == "claude", let label = claudeIdLabel(id) { return label }
        return id
    }

    static func effort(_ id: String) -> String { efforts.first { $0.id == id }?.label ?? id }

    /// "38s", "1m 52s", "1h 4m".
    static func duration(ms: Double) -> String {
        let s = max(1, Int((ms / 1000).rounded()))
        if s < 60 { return "\(s)s" }
        let m = s / 60
        if m < 60 { return "\(m)m \(s % 60)s" }
        return "\(m / 60)h \(m % 60)m"
    }

    /// A time for a row: "9:41 AM" today, then "Yesterday", a weekday, or "12 Nov".
    /// "4:10 PM" today or within the next hours, "Mon 9:00 AM" later in the week. Same as the Mac.
    static func reset(_ ms: Double, now: Date = Date()) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let time = d.formatted(date: .omitted, time: .shortened)
        if Calendar.current.isDate(d, inSameDayAs: now) || d.timeIntervalSince(now) < 18 * 3600 { return time }
        if d.timeIntervalSince(now) < 6 * 86_400 { return d.formatted(.dateTime.weekday(.abbreviated)) + " " + time }
        return d.formatted(.dateTime.day().month(.abbreviated))
    }

    /// "2h 10m", "25m": time left until a reset.
    static func left(_ ms: Double, now: Date = Date()) -> String {
        let m = max(1, Int(((ms / 1000 - now.timeIntervalSince1970) / 60).rounded()))
        return m < 60 ? "\(m)m" : "\(m / 60)h" + (m % 60 > 0 ? " \(m % 60)m" : "")
    }

    static func when(_ ms: Double, now: Date = Date()) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let cal = Calendar.current
        if cal.isDate(d, inSameDayAs: now) { return d.formatted(date: .omitted, time: .shortened) }
        if let y = cal.date(byAdding: .day, value: -1, to: now), cal.isDate(d, inSameDayAs: y) { return "Yesterday" }
        if now.timeIntervalSince(d) < 6 * 86_400 { return d.formatted(.dateTime.weekday(.wide)) }
        return d.formatted(.dateTime.day().month(.abbreviated))
    }
}


// MARK: - Workflows

struct WorkflowStep: Codable, Hashable, Identifiable {
    var id: String
    var title: String
    /// What to do and what to show, in the owner's words.
    var text: String?
}

/// A way of working written once in Settings. Projects and bots pick one; their tasks follow it.
struct Workflow: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let steps: [WorkflowStep]
}

/// One workflow step in a task, with what it handed in.
struct TaskStep: Decodable, Hashable, Identifiable {
    let id: String
    let title: String
    var text: String?
    /// "todo", "live", "done" or "skipped".
    let state: String
    var startedAt: Double?
    var endedAt: Double?
    /// Screenshots, relative to the task's folder.
    var shots: [String]?
    var link: String?
    var linkChecked: Bool?
    var note: String?
    var sentBack: String?
}

struct TaskWorkflow: Decodable, Hashable {
    let id: String
    let name: String
    let steps: [TaskStep]

    /// "Step 2 of 5 · Work on it", or nil when every step is finished.
    var line: String? {
        guard let i = steps.firstIndex(where: { $0.state == "live" }) else { return nil }
        return "Step \(i + 1) of \(steps.count) · \(steps[i].title)"
    }
}
