import Foundation

/// Where everything a thread's hidden tasks made goes: under one of the thread's replies, or at the end by bot.
struct ThreadPlace: Sendable {
    struct Bit: Equatable, Sendable {
        var extras: [Message] = []
        var prs: [PullRequest] = []
        var next: [Groups.Next] = []
        var isEmpty: Bool { extras.isEmpty && prs.isEmpty && next.isEmpty }
    }

    var under: [String: Bit] = [:]
    struct Tail: Equatable, Sendable {
        var botId: String
        var bit: Bit
    }

    var tail: [Tail] = []

    /// hidden: forms shown as an open question instead.
    init(items: [Message], tasks: [AgentTask], layout: Groups.Layout, prs: [PullRequest], next: [Groups.Next], hidden: Set<String>) {
        var tails: [String: Bit] = [:]
        var order: [String] = []
        func toTail(_ bot: String, _ change: (inout Bit) -> Void) {
            if tails[bot] == nil { order.append(bot) }
            var bit = tails[bot] ?? Bit()
            change(&bit)
            tails[bot] = bit
        }
        for (reply, msgs) in layout.under {
            let shown = msgs.filter { !hidden.contains($0.id) }
            if !shown.isEmpty { under[reply, default: Bit()].extras = shown }
        }
        for t in layout.tail {
            let shown = t.msgs.filter { !hidden.contains($0.id) }
            if !shown.isEmpty { toTail(t.botId) { $0.extras = shown } }
        }
        // Each task's open pull requests, under its bot's latest reply. One shared by two tasks shows once.
        var seen = Set<String>()
        for t in tasks {
            let mine = prs.filter { $0.isOpen && !seen.contains($0.id) && ($0.taskId == t.id || ($0.alsoTasks ?? []).contains(t.id)) }
            if mine.isEmpty { continue }
            seen.formUnion(mine.map(\.id))
            if let reply = items.last(where: { $0.role == "assistant" && $0.botId == t.projectId }) {
                under[reply.id, default: Bit()].prs += mine
            } else {
                toTail(t.projectId) { $0.prs += mine }
            }
        }
        let ids = Set(items.map(\.id))
        for n in next {
            if !n.replyId.isEmpty, ids.contains(n.replyId) {
                under[n.replyId, default: Bit()].next.append(n)
            } else {
                toTail(n.task.projectId) { $0.next.append(n) }
            }
        }
        tail = order.map { Tail(botId: $0, bit: tails[$0] ?? Bit()) }
    }
}

/// Everything a thread's screen shows, worked out from the Mac's state off the main thread (StateIndex.compute, for
/// the threads you have opened). The index hands a new one to the screen only when it differs from the last, so the
/// screen is left alone while a bot's step changes nothing you can see. A step changes its task (its line, when it
/// was last busy), the thread's last activity and the group's last line: none of that is here, or it is compared by
/// what shows (the thread's title, plan and question; a group's name and bots; a bot's name, face and computer).
struct ThreadLook: Equatable, Sendable {
    var thread: GroupThread
    var group: ChatGroup
    var msgs: [Message]
    /// The emoji on your messages, by message id (Reactions).
    var shows: [String: [Reactions.Shown]] = [:]
    var under: [String: ThreadPlace.Bit]
    var tail: [ThreadPlace.Tail]
    var version: [String: Int]
    var older: Set<String>
    /// Tasks waiting on your answer. They stand still while they wait.
    var asking: [AgentTask]
    /// Working tasks, by id: each draws its own line (WorkingBot), from its own task.
    var working: [String]
    var status: String
    var prs: [PullRequest]
    var made: [Message]
    /// The group's bots, for "@" in the message box.
    var members: [Project]
    /// The thread's bots that have a computer.
    var computers: [Project]
    /// When each working bot last used its computer (ms).
    var computerAts: [Double]
    var done: Int
    var total: Int
    var mentionNames: [String]
    var mentionModels: [String: ModelStamp]

    /// `messages`: the thread's own and its tasks'. `tasks`: its bots' tasks. `prs`: theirs, open ones first.
    /// `members`: the group's bots. `bots`: the ones that have spoken or worked in it.
    static func make(_ th: GroupThread, group: ChatGroup, messages: [Message], tasks: [AgentTask], prs: [PullRequest], members: [Project], bots: [Project]) -> ThreadLook {
        // Progress notes fold away, so what a task made goes under the bot's next real reply.
        let shown = messages.filter { !$0.isProgressNote }
        let layout = Groups.layout(th, messages: shown, tasks: tasks)
        let asking = tasks.filter { $0.status == "needs" && $0.question != nil }
        let openForms = Set(asking.compactMap { $0.question?.kind == "form" ? $0.question?.formId : nil })
        let next = Groups.next(th, messages: shown, tasks: tasks)
        let place = ThreadPlace(items: layout.items, tasks: tasks, layout: layout, prs: prs, next: next, hidden: openForms)
        let progress = Groups.progress(th, tasks)
        // Working, or its turn is over and the Mac is still at work for it (saving, checking its pull request).
        let working = tasks.filter { $0.status == "working" || $0.appStep != nil }
        return ThreadLook(
            thread: th,
            group: group,
            msgs: layout.items,
            shows: Reactions.shown(messages.filter { $0.threadId == th.id }),
            under: place.under,
            tail: place.tail,
            version: layout.version,
            older: layout.older,
            asking: asking,
            working: working.map(\.id),
            status: Groups.status(th, tasks),
            prs: prs,
            made: Groups.made(layout),
            members: members,
            computers: bots.filter(\.hasSandbox),
            computerAts: working.compactMap(\.computerAt),
            done: progress?.done ?? 0,
            total: progress?.total ?? 0,
            mentionNames: Groups.tagNames(Set(members.map(\.name) + bots.map(\.name)).sorted()),
            mentionModels: Dictionary(members.map { ($0.id, Groups.model(of: $0, tasks: tasks)) }, uniquingKeysWith: { a, _ in a })
        )
    }

    /// A bot of the thread is on its computer right now (a computer step in the last 90 seconds).
    func computerLive(now: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
        !computers.isEmpty && computerAts.contains { now - $0 < Groups.computerLiveMs }
    }

    /// When the soonest "using the computer" runs out, in ms. Nil when no bot is on one.
    func computerExpiry(now: Double = Date().timeIntervalSince1970 * 1000) -> Double? {
        computerAts.filter { now - $0 < Groups.computerLiveMs }.map { $0 + Groups.computerLiveMs }.min()
    }

    private static func shown(_ bots: [Project]) -> [[String]] {
        bots.map { [$0.id, $0.name, $0.avatarId, $0.avatarAccessoryId, $0.computer ?? ""] }
    }

    static func == (a: ThreadLook, b: ThreadLook) -> Bool {
        a.thread.id == b.thread.id && a.thread.title == b.thread.title && a.thread.plan == b.thread.plan
            && a.thread.question == b.thread.question && a.thread.coordBusy == b.thread.coordBusy
            && a.group.id == b.group.id && a.group.name == b.group.name && a.group.members == b.group.members
            && a.msgs == b.msgs && a.shows == b.shows && a.under == b.under && a.tail == b.tail
            && a.version == b.version && a.older == b.older && a.asking == b.asking && a.working == b.working
            && a.status == b.status && a.prs == b.prs && a.made == b.made
            && shown(a.members) == shown(b.members) && shown(a.computers) == shown(b.computers) && a.computerAts == b.computerAts
            && a.done == b.done && a.total == b.total
            && a.mentionNames == b.mentionNames && a.mentionModels == b.mentionModels
    }
}
