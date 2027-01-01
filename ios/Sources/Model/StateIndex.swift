import Foundation
import Observation

/// What a chat shows of a bot: its name and face. A bot's lead step, last line and activity change on every step it
/// takes; a screen that reads only this stays still while that bot, or any other, works.
struct BotFace: Equatable, Sendable {
    let id: String
    let name: String
    let avatarId: String
    let accessoryId: String

    init(_ p: Project) {
        id = p.id
        name = p.name
        avatarId = p.avatarId
        accessoryId = p.avatarAccessoryId
    }
}

/// Precomputed per-chat, per-project, and per-group slices of `Snapshot`.
/// Built in a single linear pass OFF the main thread, then applied to granular `@Observable` boxes on `@MainActor`
/// so screens only redraw when their own data actually changed (not on every unrelated background refresh).
@MainActor
@Observable
final class StateIndex {
    /// Messages and precomputed artifact versions for one chat (lead `"p:<id>"` or task `"t:<id>"`).
    @MainActor
    @Observable
    final class ChatSlice {
        /// Kept as a value that is compared from the end (Held). Setting a watched property compares it with the one
        /// before; a plain list is compared from the start, so a reply growing at the end of a long chat read every
        /// message before it on the main thread, on every update.
        var messages: [Message] {
            get { held.list }
            set { held = Held(list: newValue) }
        }
        private var held = Held()

        struct Held: Equatable {
            var list: [Message] = []
            static func == (a: Held, b: Held) -> Bool { Facts.same(a.list, b.list) }
        }
        /// Artifact `message.id` -> version number in this chat (avoids O(N) scans per ArtifactCard).
        var artifactVersions: [String: Int] = [:]
        /// A bot's chat: your message id -> the tasks hanging under it as threads (BotThreads). Empty in task chats.
        var threadsUnder: [String: [String]] = [:]
        /// A bot's chat: BotThreads.sentKey(message, task) -> "reopened" or "sent", for tasks the lead messaged.
        var threadsSent: [String: String] = [:]
        /// What its screen lays out, once it has been opened (StateIndex.watching). Set only when it differs.
        private(set) var look: ChatLook?
        /// What the screen around the list reads (ChatLook.ends): set with the look, only when it differs.
        private(set) var ends: ChatEnds?

        func take(_ new: ChatLook) {
            if look != new { look = new }
            if ends != new.ends { ends = new.ends }
        }

        /// A look already known to differ from the one in place.
        func set(_ new: ChatLook) {
            look = new
            if ends != new.ends { ends = new.ends }
        }

        /// No longer watched, or the chat is gone.
        func dropLook() {
            if look != nil { look = nil }
            if ends != nil { ends = nil }
        }
    }

    /// Precomputed summary for one bot/project (used by its row in the sidebar and by `ProjectView`).
    @MainActor
    @Observable
    final class ProjectSlice {
        var project: Project?
        /// Its name and face alone (BotFace): for screens that show it but not what it is doing.
        var face: BotFace?
        var ownTasks: [AgentTask] = []
        /// Its own tasks' statuses alone, for the counts on its row at Home: they change when a status does, not on every step.
        var ownStatuses: [String] = []
        var leadUnread: Int = 0
        var totalUnread: Int = 0
        /// Its own chat is plain (CrewChat.chatShape: no repo): just replies, with no task to open.
        var plain: Bool = false
        var busy: Bool = false
        var needs: Bool = false
        /// What its row in the sidebar says when its tasks that need you are listed under it: those say so themselves.
        var row = SideNews()
        /// What a task of its asks you, for its row in Classic.
        var asks: String?
        var blocked: AgentBlock?
        /// A task of its (in its own chat or a group thread) that handed you its sandbox screen, for a sign-in.
        var handoff: AgentTask?
        var apps: [Apps.BotApp] = []
        var appIcons: [String: String] = [:]
    }

    /// Precomputed summary for one group (its row in the sidebar, and `GroupRow` in Search).
    @MainActor
    @Observable
    final class GroupSlice {
        var group: ChatGroup?
        var unread: Int = 0
        var needs: Bool = false
        /// What a thread of its asks you, for its row in Classic.
        var asks: String?
        var working: Bool = false
        /// Its threads as posts, oldest first (Groups.posts). Changes only when one is added or removed.
        var posts: [Post] = []
    }

    /// Precomputed slice for one thread (messages belonging to the thread or its hidden tasks).
    @MainActor
    @Observable
    final class ThreadSlice {
        var thread: GroupThread?
        var tasks: [AgentTask] = []
        /// Thread messages plus its tasks' extra messages (already excludes unrelated chats).
        var messages: [Message] = []
        var unread: Int = 0
        /// The pull requests of its bots' tasks, open ones first (Groups.prs).
        var prs: [PullRequest] = []
        /// The bots that have spoken or worked in it, in order of first showing up (Groups.botsIn), by id.
        var botIds: [String] = []
        /// What its screen shows, once it has been opened (StateIndex.watching). Set only when it differs.
        var look: ThreadLook?
    }

    /// One task, with what its cards show about its chat, so a card never reads every message.
    @MainActor
    @Observable
    final class TaskSlice {
        var task: AgentTask?
        /// The task without what changes on every step (AgentTask.steady), for its own screen.
        var steady: AgentTask?
        /// Its mark (TaskSections.mark), for that screen's title: `steady` has no reply time to work it out from.
        var mark: TaskMark?
        var made = TaskMade()
        /// Its pull requests, open ones first, closed ones left out.
        var prs: [PullRequest] = []
        /// What is new in it since you last opened it (Unread.new).
        var new = 0
    }

    /// What a task's chat holds, counted once per update.
    struct TaskMade: Equatable, Sendable {
        /// Real replies (not progress notes), and when the last one came.
        var replies = 0
        var lastReplyAt: Double = 0
        var artifacts = 0
        var images = 0
        /// Letters you and the bot wrote in it.
        var chars = 0
    }

    /// One post of a group: its thread and when it was posted.
    struct Post: Equatable, Sendable, Identifiable {
        let id: String
        let createdAt: Double
    }

    /// What waits in each chat of the sidebar, by its id; one with nothing isn't here. For its button.
    var waiting: [String: SideNews] = [:]
    /// The same, one thing at a time and in the order you go through them (CatchUp).
    var catchUp: [CatchUp.Item] = []
    var needsYou: [AgentTask] = []
    var workingCount: Int = 0
    var readyCount: Int = 0
    var ownTasks: [AgentTask] = []
    /// The Tasks board's list (TaskSheetLook.entries): changes when a status does, not on every step of a task.
    var board: [TaskSheetLook.Entry] = []
    /// Changes when something Search looks through changes (Search.find): a bot's name, job or place by last activity,
    /// a task's title, anything you or a bot said. Not on a task's step, so an open Search isn't run again for nothing.
    var searchRev = 0
    /// Every bot's name and face, in the Mac's order. Changes only when one is added, removed, renamed or given a new face.
    var crew: [BotFace] = []
    /// Every App version (Apps.isApp), in chat order: all that the Apps rules read. Changes only when an App does.
    var appMessages: [Message] = []
    /// How many artifact cards there are anywhere: an open artifact looks for a newer version when this moves.
    var artifactCount: Int = 0
    /// Every form card by message id, wherever it was asked.
    var forms: [String: Message] = [:]
    /// The oldest Ready task and the oldest task asking to run a command: one-time tips go under those.
    var firstReady: String?
    var firstAsk: String?

    /// Lookup dictionaries kept outside Observation tracking; individual slice objects are `@Observable`.
    @ObservationIgnored private var chats: [String: ChatSlice] = [:]
    @ObservationIgnored private var projects: [String: ProjectSlice] = [:]
    @ObservationIgnored private var groups: [String: GroupSlice] = [:]
    @ObservationIgnored private var threads: [String: ThreadSlice] = [:]
    @ObservationIgnored private var tasks: [String: TaskSlice] = [:]
    /// The threads and chats ("t:<task>", "p:<bot>") opened in this run of the app: each update works out their look
    /// off the main thread.
    @ObservationIgnored var watching: Set<String> = []
    /// The chats in `watching`, the one opened last at the end. Only the last few are kept: each update lays out every
    /// chat watched, and the list only grew while the app was open.
    @ObservationIgnored private(set) var watchedChats: [String] = []
    static let chatsKept = 6

    /// Starts working out a chat's look with every update, and stops for the one opened longest ago past the last few.
    func watch(chat key: String) {
        watching.insert(key)
        watchedChats.removeAll { $0 == key }
        watchedChats.append(key)
        while watchedChats.count > Self.chatsKept {
            let old = watchedChats.removeFirst()
            watching.remove(old)
            chats[old]?.dropLook()
        }
    }
    /// Global artifact versions by message id for quick O(1) lookup from any card.
    @ObservationIgnored private var artifactVersionsById: [String: Int] = [:]
    @ObservationIgnored private var appIconsByKey: [String: String] = [:]

    func chat(_ key: String) -> ChatSlice {
        if let box = chats[key] { return box }
        let box = ChatSlice()
        chats[key] = box
        return box
    }

    func project(_ id: String) -> ProjectSlice {
        if let box = projects[id] { return box }
        let box = ProjectSlice()
        projects[id] = box
        return box
    }

    func group(_ id: String) -> GroupSlice {
        if let box = groups[id] { return box }
        let box = GroupSlice()
        groups[id] = box
        return box
    }

    func thread(_ id: String) -> ThreadSlice {
        if let box = threads[id] { return box }
        let box = ThreadSlice()
        threads[id] = box
        return box
    }

    func task(_ id: String) -> TaskSlice {
        if let box = tasks[id] { return box }
        let box = TaskSlice()
        tasks[id] = box
        return box
    }

    func artifactVersion(of m: Message) -> Int {
        artifactVersionsById[m.id] ?? 1
    }

    func appIcon(of m: Message) -> String {
        if let icon = m.artifact?.icon, !icon.isEmpty { return icon }
        return appIconsByKey["\(m.projectId)\u{0000}\(m.text)"] ?? ""
    }

    /// Pure value-type result computed off the main thread in one O(N) pass.
    struct Computed: Sendable {
        struct ProjectData: Equatable, Sendable {
            var project: Project
            var ownTasks: [AgentTask]
            var leadUnread: Int
            var totalUnread: Int
            var busy: Bool
            var needs: Bool
            /// What its row in the sidebar says when its tasks that need you are listed under it: those say so themselves.
            var row = SideNews()
            var asks: String? = nil
            var blocked: AgentBlock?
            var handoff: AgentTask? = nil
            var apps: [Apps.BotApp]
            var appIcons: [String: String]
        }

        struct GroupData: Equatable, Sendable {
            var group: ChatGroup
            var unread: Int
            var needs: Bool
            var asks: String? = nil
            var working: Bool
            var posts: [Post]
        }

        struct TaskData: Equatable, Sendable {
            var task: AgentTask
            var made: TaskMade
            var prs: [PullRequest]
            /// What is new in it since you last opened it (Unread.new).
            var new = 0
        }

        struct ThreadData: Equatable, Sendable {
            var thread: GroupThread
            var tasks: [AgentTask]
            var messages: [Message]
            var unread: Int
            var prs: [PullRequest]
            var botIds: [String]
            var look: ThreadLook?
        }

        var tasks: [String: TaskData] = [:]
        var appMessages: [Message] = []
        var artifactCount = 0
        var forms: [String: Message] = [:]
        var firstReady: String?
        var firstAsk: String?
        var chatMessages: [String: [Message]]
        var chatThreads: [String: [String: [String]]] = [:]
        var chatSent: [String: [String: String]] = [:]
        /// The looks of the chats you have opened (ChatLook), by chat key.
        var chatLooks: [String: ChatLook] = [:]
        var chatArtifactVersions: [String: [String: Int]]
        var artifactVersionsById: [String: Int]
        var appIconsByKey: [String: String]
        var projects: [String: ProjectData]
        var groups: [String: GroupData]
        var threads: [String: ThreadData]
        var waiting: [String: SideNews] = [:]
        var catchUp: [CatchUp.Item] = []
        var needsYou: [AgentTask]
        var workingCount: Int
        var readyCount: Int
        var ownTasks: [AgentTask]
        var crew: [BotFace] = []
        var board: [TaskSheetLook.Entry] = []
        var searchRev = 0
        /// What the messages gave, for the next update to start from (Facts.patched).
        var facts = Facts()
        /// Whether each look was made with its agent at work, and the looks taken over from the index before unchanged.
        var lookBusy: [String: Bool] = [:]
        var looksKept = Set<String>()
        /// The index those were taken from (its Facts.rev).
        var keptFrom = 0
    }

    /// What Search reads, folded into one number (StateIndex.searchRev). Message texts by length: a reply streams in
    /// longer, and reading every text again on every update would cost as much as searching.
    nonisolated static func searchRev(_ snap: Snapshot, ownTasks: [AgentTask]) -> Int {
        searchRev(snap, ownTasks: ownTasks, said: Facts.said(snap.messages))
    }

    /// `said`: what you and the bots said, as one number (Facts.said), kept up from one update to the next.
    nonisolated static func searchRev(_ snap: Snapshot, ownTasks: [AgentTask], said: Int) -> Int {
        var h = Hasher()
        for p in snap.projects.sorted(by: { $0.lastActivity > $1.lastActivity }) { h.combine(p.id); h.combine(p.name); h.combine(p.job) }
        for t in ownTasks { h.combine(t.id); h.combine(t.title); h.combine(t.projectId) }
        h.combine(said)
        return h.finalize()
    }

    /// What one pass over every message gives the index: each chat's and thread's messages, and what is counted or
    /// looked up from them. Kept with the index (Computed.facts), so the next change is put into these (`patched`)
    /// instead of reading every message again: with 100,000 messages that pass was most of an update.
    struct Facts: Sendable {
        var chatMessages: [String: [Message]] = [:]
        var chatThreads: [String: [String: [String]]] = [:]
        var chatSent: [String: [String: String]] = [:]
        var threadMessages: [String: [Message]] = [:]
        var chatArtifactVersions: [String: [String: Int]] = [:]
        var artifactVersionsById: [String: Int] = [:]
        var openFormProjects = Set<String>()
        var blockedByProject: [String: AgentBlock] = [:]
        /// What a crew member's own chat waits for you with: open forms by their message, and a block by what it is. Its
        /// message is a new one each time you write or try again, and it is the same block still.
        var asksByProject: [String: Set<String>] = [:]
        var appMessagesByProject: [String: [Message]] = [:]
        /// By task id, for every task a message names (TaskMade.artifacts filled in).
        var made: [String: TaskMade] = [:]
        var appMessages: [Message] = []
        var artifactCount = 0
        var forms: [String: Message] = [:]
        /// Every message's Search part added up (Message.searchKey): one that changes moves the sum by its own part.
        var said = 0
        /// Your messages that a "sent" card names as the one it answers (Message.cardFrom): a new message of yours
        /// with one of these ids changes which tasks hang under it.
        var cardFroms = Set<String>()
        /// The state these were made from (Snapshot.rev).
        var rev = 0
        /// Only after `patched`: for each chat the change touched, the first place in its list that differs from the
        /// list before. What is laid out or counted from a chat then starts there, not at the chat's first message.
        var changedFrom: [String: Int] = [:]

        static func said(_ messages: [Message]) -> Int {
            var sum = 0
            for m in messages { sum &+= m.searchKey }
            return sum
        }

        /// The very same list, not a copy of it.
        static func sameList(_ a: [Message], _ b: [Message]) -> Bool {
            a.count == b.count && (a.isEmpty || a.withUnsafeBufferPointer { x in b.withUnsafeBufferPointer { y in x.baseAddress == y.baseAddress } })
        }

        /// The same list: the very same one, or the same messages. Read from the end, where chats change.
        static func same(_ a: [Message], _ b: [Message]) -> Bool {
            guard a.count == b.count else { return false }
            if a.isEmpty { return true }
            if a.withUnsafeBufferPointer({ x in b.withUnsafeBufferPointer { y in x.baseAddress == y.baseAddress } }) { return true }
            var i = a.count - 1
            while i >= 0 {
                if a[i] != b[i] { return false }
                i -= 1
            }
            return true
        }

        /// What decides where a task's messages and cards go: a change to any of these needs the whole pass again.
        private static func routes(_ t: AgentTask) -> [String?] { [t.projectId, t.threadId, t.fromMessageId, t.routineId, t.handedFrom] }

        /// A message that only its own chat (and its task's counts) reads: no card, artifact, form, note from the app
        /// or blocked line, and not left out of the chat.
        private static func plain(_ m: Message) -> Bool {
            (m.role == "user" || m.role == "assistant" || m.role == "run") && m.quiet != true && m.blocked == nil
        }

        /// The facts before with the last change put in (Snapshot.change), or nil when only the whole pass is sure to
        /// be right: the change isn't plain (see `plain`; a removal or a new order), a task moved, or `old` isn't the
        /// index of the state the change was made to.
        static func patched(_ old: Computed, _ snap: Snapshot, tasksById: [String: AgentTask]) -> Facts? {
            guard let change = snap.change, change.plain, change.base == old.facts.rev, change.count == snap.messages.count else { return nil }
            guard old.tasks.count == tasksById.count else { return nil }
            // A bot that got or lost its repo: its chat changes shape, and with it what its list holds (CrewChat.chatShape).
            for p in snap.projects where CrewChat.chatShape(old.projects[p.id]?.project) != CrewChat.chatShape(p) { return nil }
            var froms = Set<String>()
            for (id, t) in tasksById {
                guard let was = old.tasks[id]?.task, routes(was) == routes(t) else { return nil }
                if let from = t.fromMessageId { froms.insert(from) }
            }
            var f = old.facts
            f.rev = snap.rev
            f.changedFrom = [:]
            var tasksTouched = Set<String>()
            func touched(_ key: String, _ at: Int) { f.changedFrom[key] = min(f.changedFrom[key] ?? at, at) }
            /// The lists a message is in: its chat's, and its thread's.
            func places(_ m: Message) -> (chat: String?, thread: String?) {
                if let tid = m.taskId { return ("t:" + tid, tasksById[tid]?.threadId) }
                if let th = m.threadId, !th.isEmpty { return (nil, th) }
                return ("p:" + m.projectId, nil)
            }
            func replace(_ list: inout [Message], _ m: Message) -> Int? {
                guard let i = list.lastIndex(where: { $0.id == m.id }) else { return nil }
                list[i] = m
                return i
            }
            for (was, now) in change.replaced {
                guard plain(was), plain(now), was.role == now.role, was.taskId == now.taskId, was.threadId == now.threadId, was.projectId == now.projectId else { return nil }
                let at = places(now)
                if let key = at.chat {
                    guard let i = replace(&f.chatMessages[key, default: []], now) else { return nil }
                    touched(key, i)
                }
                if let th = at.thread { guard replace(&f.threadMessages[th, default: []], now) != nil else { return nil } }
                f.said = f.said &- was.searchKey &+ now.searchKey
                if let tid = now.taskId, now.role != "run" {
                    f.made[tid, default: TaskMade()].chars += now.chars - was.chars
                    if now.role == "assistant" { f.made[tid, default: TaskMade()].replies += (now.isProgressNote ? 0 : 1) - (was.isProgressNote ? 0 : 1) }
                    tasksTouched.insert(tid)
                }
            }
            for m in change.added {
                guard plain(m) else { return nil }
                let at = places(m)
                // A new message of yours that a task or a card already names: the tasks under it change.
                if m.role == "user", at.chat?.hasPrefix("p:") == true, froms.contains(m.id) || f.cardFroms.contains(m.id) { return nil }
                if let key = at.chat {
                    touched(key, f.chatMessages[key]?.count ?? 0)
                    f.chatMessages[key, default: []].append(m)
                }
                if let th = at.thread { f.threadMessages[th, default: []].append(m) }
                f.said = f.said &+ m.searchKey
                if let tid = m.taskId, m.role != "run" {
                    f.made[tid, default: TaskMade()].chars += m.chars
                    if m.role == "assistant", !m.isProgressNote { f.made[tid, default: TaskMade()].replies += 1 }
                    tasksTouched.insert(tid)
                }
            }
            // Moved to the end (a live run staying last), in the order they now have.
            for m in change.moved {
                guard plain(m) else { return nil }
                let at = places(m)
                func toEnd(_ list: inout [Message]) -> Int? {
                    guard let i = list.lastIndex(where: { $0.id == m.id }) else { return nil }
                    list.remove(at: i)
                    list.append(m)
                    return i
                }
                if let key = at.chat {
                    guard let i = toEnd(&f.chatMessages[key, default: []]) else { return nil }
                    touched(key, i)
                }
                if let th = at.thread { guard toEnd(&f.threadMessages[th, default: []]) != nil else { return nil } }
                if let tid = m.taskId { tasksTouched.insert(tid) }
            }
            // When a task's last real reply came: the last one in its chat, as the whole pass leaves it.
            for tid in tasksTouched {
                let last = f.chatMessages["t:" + tid]?.last { $0.role == "assistant" && !$0.isProgressNote }
                f.made[tid, default: TaskMade()].lastReplyAt = last?.at ?? 0
            }
            return f
        }

        /// One pass over every message: lead chats, task chats, thread chats, artifact versions, open forms, blocked
        /// cards, Apps, and what each task's chat holds.
        static func scan(_ snap: Snapshot, tasksById: [String: AgentTask], ownTasksByProject: [String: [AgentTask]]) -> Facts {
            var f = Facts()
            f.rev = snap.rev
            var chatArtifactCounts: [String: [String: Int]] = [:]
            var madeTitles: [String: Set<String>] = [:]
            var withData: Set<String> = []
            var lastTask = "", lastTaskKey = "", lastProject = "", lastProjectKey = ""
            for m in snap.messages {
                f.said &+= m.searchKey
                // What went into memory isn't chat: only a Mac from before 2026-12-31 still sends it.
                if m.role == "memory" { continue }
                // Lines the Mac no longer writes, kept for the record.
                if m.role == "system" && m.quiet == true { continue }
                if m.role == "form" { f.forms[m.id] = m }
                if m.role == "artifact" {
                    f.artifactCount += 1
                    if Apps.isApp(m) { f.appMessages.append(m) }
                }
                if m.role == "card", let from = m.cardFrom, !from.isEmpty { f.cardFroms.insert(from) }
                if let tid = m.taskId {
                    switch m.role {
                    case "assistant":
                        f.made[tid, default: TaskMade()].chars += m.chars
                        if !m.isProgressNote {
                            f.made[tid, default: TaskMade()].replies += 1
                            f.made[tid, default: TaskMade()].lastReplyAt = m.at
                        }
                    case "user": f.made[tid, default: TaskMade()].chars += m.chars
                    case "artifact": madeTitles[tid, default: []].insert(m.text)
                    case "image": f.made[tid, default: TaskMade()].images += 1
                    default: break
                    }
                }
                // Partition into lead chat or task chat
                if let tid = m.taskId {
                    // The key of the chat before, when it is the same chat: most messages follow one of their own chat.
                    if tid != lastTask { lastTask = tid; lastTaskKey = "t:" + tid }
                    let key = lastTaskKey
                    f.chatMessages[key, default: []].append(m)
                    if m.role == "data" { withData.insert(key) }
                    if m.role == "artifact" {
                        let v = (chatArtifactCounts[key]?[m.text] ?? 0) + 1
                        chatArtifactCounts[key, default: [:]][m.text] = v
                        f.chatArtifactVersions[key, default: [:]][m.id] = v
                        f.artifactVersionsById[m.id] = v
                    }
                    if let thId = tasksById[tid]?.threadId {
                        f.threadMessages[thId, default: []].append(m)
                    }
                } else if let thId = m.threadId, !thId.isEmpty {
                    f.threadMessages[thId, default: []].append(m)
                } else {
                    // Lead chat: exclude hidden thread-task cards, and the worked row and notes of a turn that only
                    // started tasks; its reply stays, with the work's rows in it (CrewChat.hushed).
                    let hiddenCard = m.role == "card" && m.cardTaskId.flatMap { tasksById[$0] }?.threadId != nil
                    if !hiddenCard && !CrewChat.hushed(m) {
                        if m.projectId != lastProject { lastProject = m.projectId; lastProjectKey = "p:" + m.projectId }
                        let key = lastProjectKey
                        f.chatMessages[key, default: []].append(m)
                        if m.role == "data" { withData.insert(key) }
                        if m.role == "artifact" {
                            let v = (chatArtifactCounts[key]?[m.text] ?? 0) + 1
                            chatArtifactCounts[key, default: [:]][m.text] = v
                            f.chatArtifactVersions[key, default: [:]][m.id] = v
                            f.artifactVersionsById[m.id] = v
                        }
                        if m.role == "form" && m.form?.status == "open" {
                            f.openFormProjects.insert(m.projectId)
                            f.asksByProject[m.projectId, default: []].insert(m.id)
                        }
                        if let blk = m.blocked {
                            f.blockedByProject[m.projectId] = blk
                            f.asksByProject[m.projectId, default: []].insert("blocked:\(blk.agent):\(blk.why):\(blk.why == "error" ? blk.error ?? "" : "")")
                        }
                    }
                }
                if Apps.isApp(m) && (m.groupId ?? "").isEmpty && !(m.attachments ?? []).isEmpty {
                    f.appMessagesByProject[m.projectId, default: []].append(m)
                }
            }
            // What a turn changed in the live data is one line.
            for key in withData { f.chatMessages[key] = DataLines.fold(f.chatMessages[key] ?? []) }
            for (tid, titles) in madeTitles { f.made[tid, default: TaskMade()].artifacts = titles.count }

            // A bot's chat works like a group: work hangs under the message of yours that asked for it, so its card leaves the list.
            for p in snap.projects {
                let key = "p:" + p.id
                guard let msgs = f.chatMessages[key] else { continue }
                let bt = BotThreads.layout(msgs, tasks: ownTasksByProject[p.id] ?? [])
                guard !bt.under.isEmpty else { continue }
                f.chatThreads[key] = bt.under
                if !bt.sent.isEmpty { f.chatSent[key] = bt.sent }
                f.chatMessages[key] = msgs.filter { !bt.hidden.contains($0.id) }
            }
            // A plain chat (a bot with no repo, CrewChat.chatShape) has no task to open: what its work made (pages,
            // images, forms) goes in the chat itself, by time, as a group thread shows its tasks' work. Only this
            // pass puts them in: such a message is never a plain change (`plain`), so `patched` never meets one.
            for p in snap.projects where CrewChat.chatShape(p) == .plain {
                let tasks = ownTasksByProject[p.id] ?? []
                // Tasks that made nothing (most) aren't read: TaskMade says which did. Forms are few and kept by id.
                let formTasks = Set(f.forms.values.compactMap(\.taskId))
                let makers = tasks.filter { t in (f.made[t.id].map { $0.artifacts > 0 || $0.images > 0 } ?? false) || formTasks.contains(t.id) }
                guard !makers.isEmpty else { continue }
                let extras = CrewChat.plainExtras(makers) { f.chatMessages["t:" + $0] ?? [] }
                guard !extras.isEmpty else { continue }
                f.chatMessages["p:" + p.id] = CrewChat.withExtras(f.chatMessages["p:" + p.id] ?? [], extras)
            }
            return f
        }
    }

    /// Computes all per-chat, per-project, per-group, and per-thread indexes in a single pass.
    /// Safe to run on any background thread.
    /// One thread's look alone, for the moment it is first opened: the same as compute gives for it, without working
    /// out everything else (which took 13 ms on a busy Mac's state, as the thread slid in).
    nonisolated static func look(of id: String, in snap: Snapshot) -> ThreadLook? {
        guard let th = snap.threads.first(where: { $0.id == id }), let g = snap.groups.first(where: { $0.id == th.groupId }) else { return nil }
        let tasks = Groups.tasks(th, snap.tasks)
        let ids = Set(tasks.map(\.id))
        let messages = snap.messages.filter { m in
            if let t = m.taskId { return ids.contains(t) }
            return m.threadId == id
        }
        return ThreadLook.make(th, group: g, messages: messages, tasks: tasks, prs: Groups.prs(th, tasks: tasks, prs: snap.prs),
                               members: Groups.members(g, snap.projects),
                               bots: Groups.botsIn(th, messages: messages, tasks: tasks, projects: snap.projects))
    }

    /// `looks`: the threads and chats to work out the screen of (ThreadLook, ChatLook), the ones you have opened.
    /// `old`: the index before this one. A chat or thread whose messages are the same keeps the very list it had, so
    /// telling that it didn't change (here and on the main thread) is one look, not a read of every message; and an
    /// open chat is laid out again only from the turn that changed (ChatLook.make(…from:)).
    nonisolated static func compute(_ snap: Snapshot, looks: Set<String> = [], reusing old: Computed? = nil) -> Computed {
        let projectsById = Dictionary(snap.projects.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let groupsById = Dictionary(snap.groups.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let tasksById = Dictionary(snap.tasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let ownTasks = snap.tasks.filter { $0.threadId == nil }
        var ownTasksByProject: [String: [AgentTask]] = [:]
        var allTasksByProject: [String: [AgentTask]] = [:]
        var tasksByThread: [String: [AgentTask]] = [:]
        for t in snap.tasks {
            allTasksByProject[t.projectId, default: []].append(t)
            if let thId = t.threadId {
                tasksByThread[thId, default: []].append(t)
            } else {
                ownTasksByProject[t.projectId, default: []].append(t)
            }
        }

        // What the messages give (Facts): from the index before with this change put in when the change is a plain one
        // (a reply growing, a step, a new message), otherwise from one pass over every message.
        var facts: Facts
        if let old, let quick = Facts.patched(old, snap, tasksById: tasksById) {
            facts = quick
        } else {
            facts = Facts.scan(snap, tasksById: tasksById, ownTasksByProject: ownTasksByProject)
            if let old {
                for (key, msgs) in facts.chatMessages { if let was = old.chatMessages[key], Facts.same(was, msgs) { facts.chatMessages[key] = was } }
            }
        }
        let chatMessages = facts.chatMessages
        let threadMessages = facts.threadMessages
        let chatArtifactVersions = facts.chatArtifactVersions
        let artifactVersionsById = facts.artifactVersionsById
        let openFormProjects = facts.openFormProjects
        let blockedByProject = facts.blockedByProject
        let appMessagesByProject = facts.appMessagesByProject
        let made = facts.made
        let appMessages = facts.appMessages
        let artifactCount = facts.artifactCount
        let forms = facts.forms
        let chatThreads = facts.chatThreads
        let chatSent = facts.chatSent

        // Pull requests by task: its own and the ones it pushed to, open ones first, closed ones left out.
        var prsByTask: [String: [PullRequest]] = [:]
        for pr in snap.prs where pr.state != "closed" {
            prsByTask[pr.taskId, default: []].append(pr)
            for also in pr.alsoTasks ?? [] where also != pr.taskId { prsByTask[also, default: []].append(pr) }
        }
        func sorted(_ prs: [PullRequest]) -> [PullRequest] {
            prs.sorted { a, b in a.isOpen != b.isOpen ? a.isOpen : (a.number ?? 0) < (b.number ?? 0) }
        }
        var taskData: [String: Computed.TaskData] = [:]
        for t in snap.tasks {
            taskData[t.id] = Computed.TaskData(task: t, made: made[t.id] ?? TaskMade(), prs: sorted(prsByTask[t.id] ?? []), new: Unread.new(t, chatMessages["t:" + t.id] ?? []))
        }

        // The chats you have opened, laid out as their screens draw them.
        var chatLooks: [String: ChatLook] = [:]
        var lookBusy: [String: Bool] = [:]
        var looksKept = Set<String>()
        for key in looks where ChatLook.isChat(key) {
            let id = String(key.dropFirst(2))
            // A chat whose task or bot is gone has no look: its screen says it was removed.
            guard key.hasPrefix("t:") ? tasksById[id] != nil : projectsById[id] != nil else { continue }
            let busy = ChatLook.busy(key, task: tasksById[id], project: projectsById[id])
            let under = key.hasPrefix("p:") ? chatThreads[key] ?? [:] : nil
            let msgs = chatMessages[key] ?? []
            // A bot's own chat lays out its work, news and routine runs from its tasks too (CrewChat).
            let crewTasks = key.hasPrefix("p:") ? ownTasksByProject[id] ?? [] : nil
            let shape = CrewChat.chatShape(projectsById[id])
            lookBusy[key] = busy
            // Nothing it is made from changed: the look before, as it is. Its tasks can change without its messages
            // (a routine run gone quiet, a question answered), so the bot chat's layout is worked out again.
            if let old, let look = old.chatLooks[key], old.lookBusy[key] == busy, let was = old.chatMessages[key], Facts.sameList(was, msgs),
               (key.hasPrefix("p:") ? old.chatThreads[key] ?? [:] : nil) == under {
                let crew = crewTasks.map { ChatLook.crew(msgs, look: look, tasks: $0, under: under ?? [:], shape: shape, before: ChatLook.Before(raw: msgs, look: look, threadsUnder: under, differs: msgs.count)) }
                if crew == look.crew {
                    chatLooks[key] = look
                    looksKept.insert(key)
                } else {
                    var changed = look
                    changed.crew = crew
                    chatLooks[key] = changed
                }
                continue
            }
            var before: ChatLook.Before?
            if let old, let look = old.chatLooks[key], let raw = old.chatMessages[key] {
                before = ChatLook.Before(raw: raw, look: look, threadsUnder: key.hasPrefix("p:") ? old.chatThreads[key] ?? [:] : nil, differs: facts.changedFrom[key])
            }
            chatLooks[key] = ChatLook.make(msgs, busy: busy, threadsUnder: under, tasks: crewTasks, shape: shape, from: before)
        }

        // Project summaries
        var projectData: [String: Computed.ProjectData] = [:]
        var catchUp: [CatchUp.Item] = []
        var appIconsByKey: [String: String] = [:]
        for p in snap.projects {
            let pOwnTasks = ownTasksByProject[p.id] ?? []
            let pAllTasks = allTasksByProject[p.id] ?? []
            let leadMsgs = chatMessages["p:" + p.id] ?? []
            // Counted again only when the chat or when you last saw it changed.
            let leadUnread: Int
            // A chat that changed shape (CrewChat.chatShape) counts what its work said differently: counted afresh.
            let plainChat = CrewChat.chatShape(p) == .plain
            let sameShape = old?.projects[p.id].map { (CrewChat.chatShape($0.project) == .plain) == plainChat } ?? false
            if sameShape, let was = old?.projects[p.id], was.project.seenAt == p.seenAt, let list = old?.chatMessages["p:" + p.id], Facts.sameList(list, leadMsgs) {
                leadUnread = was.leadUnread
            } else if sameShape, let was = old?.projects[p.id], was.project.seenAt == p.seenAt, let list = old?.chatMessages["p:" + p.id],
                      let from = facts.changedFrom["p:" + p.id], from <= list.count, from <= leadMsgs.count {
                // The same up to `from`: only the ends are counted, the old one taken off and the new one put on.
                let after = Unread.speaker(p, leadMsgs, before: from)
                leadUnread = was.leadUnread - Unread.lead(p, list[from...], after: after) + Unread.lead(p, leadMsgs[from...], after: after)
            } else {
                leadUnread = Unread.lead(p, leadMsgs)
            }
            // A plain chat has no task to open: what its work said counted above, as a reply.
            let taskUnread = plainChat ? 0 : pOwnTasks.reduce(0) { $0 + (taskData[$1.id]?.new ?? 0) }
            let busy = p.leadBusy || pAllTasks.contains { $0.busy || $0.status == "working" }
            let blocked = blockedByProject[p.id]
            let asking = pOwnTasks.filter { TaskSections.needsNow($0) }
            let itself = openFormProjects.contains(p.id) || blocked != nil
            let needs = !asking.isEmpty || itself
            let listed = plainChat ? 0 : asking.reduce(0) { $0 + (taskData[$1.id]?.new ?? 0) }
            if needs || leadUnread + taskUnread > 0 {
                catchUp += CatchUp.items(of: p, tasks: pOwnTasks, new: { taskData[$0]?.new ?? 0 }, leadUnread: leadUnread, itself: itself, asks: itself ? facts.asksByProject[p.id] ?? [] : [], lastAt: leadMsgs.last?.at ?? p.lastActivity)
            }
            let apps = Apps.of(p.id, in: appMessagesByProject[p.id] ?? [])
            var icons: [String: String] = [:]
            for a in apps {
                icons[a.title] = a.icon
                appIconsByKey["\(p.id)\u{0000}\(a.title)"] = a.icon
            }
            projectData[p.id] = Computed.ProjectData(
                project: p,
                ownTasks: pOwnTasks,
                leadUnread: leadUnread,
                totalUnread: leadUnread + taskUnread,
                busy: busy,
                needs: needs,
                row: SideNews(needs: itself, new: leadUnread + taskUnread - listed),
                asks: asking.max { $0.lastReply < $1.lastReply }.map { asked($0.question?.text, or: $0.title) },
                blocked: blocked,
                handoff: pAllTasks.first { $0.question?.kind == "computer" },
                apps: apps,
                appIcons: icons
            )
        }

        // Thread summaries
        var threadsByGroup: [String: [GroupThread]] = [:]
        var threadData: [String: Computed.ThreadData] = [:]
        for th in snap.threads {
            threadsByGroup[th.groupId, default: []].append(th)
            var thMsgs = threadMessages[th.id] ?? []
            if let was = old?.threads[th.id]?.messages, was == thMsgs { thMsgs = was }
            let thTasks = tasksByThread[th.id] ?? []
            let unread = Groups.unread(th, thMsgs)
            var seenPrs = Set<String>()
            var thPrs: [PullRequest] = []
            for t in thTasks { for pr in prsByTask[t.id] ?? [] where seenPrs.insert(pr.id).inserted { thPrs.append(pr) } }
            var botIds: [String] = []
            for m in thMsgs where m.threadId == th.id { if let b = m.botId, !botIds.contains(b) { botIds.append(b) } }
            let byAge = thTasks.sorted { $0.createdAt < $1.createdAt }
            for t in byAge where !botIds.contains(t.projectId) { botIds.append(t.projectId) }
            let prs = sorted(thPrs)
            var look: ThreadLook?
            if looks.contains(th.id), let g = groupsById[th.groupId] {
                look = ThreadLook.make(th, group: g, messages: thMsgs, tasks: byAge, prs: prs,
                                       members: g.members.compactMap { projectsById[$0] }, bots: botIds.compactMap { projectsById[$0] })
            }
            threadData[th.id] = Computed.ThreadData(thread: th, tasks: byAge, messages: thMsgs, unread: unread, prs: prs, botIds: botIds, look: look)
        }

        // Group summaries
        var groupData: [String: Computed.GroupData] = [:]
        for g in snap.groups {
            let gThreads = threadsByGroup[g.id] ?? []
            var unread = 0
            var needs = false
            var asks: String?
            var working = false
            for th in gThreads {
                let td = threadData[th.id]
                unread += td?.unread ?? 0
                let st = Groups.status(th, td?.tasks ?? [])
                if let item = CatchUp.item(of: th, tasks: td?.tasks ?? [], unread: td?.unread ?? 0, status: st, lastAt: td?.messages.last?.at ?? th.createdAt) { catchUp.append(item) }
                if st == "needs" {
                    needs = true
                    asks = asks ?? asked(th.question?.text, or: th.title)
                }
                if st == "working" { working = true }
            }
            let posts = Groups.posts(g, threads: gThreads).map { Post(id: $0.id, createdAt: $0.createdAt) }
            groupData[g.id] = Computed.GroupData(group: g, unread: unread, needs: needs, asks: asks, working: working, posts: posts)
        }

        let needsYou = snap.tasks.filter { $0.status == "needs" && $0.question != nil }.sorted { $0.updatedAt > $1.updatedAt }
        let workingCount = ownTasks.filter { $0.status == "working" }.count + snap.projects.filter(\.leadBusy).count
        let readyCount = ownTasks.filter { $0.status == "ready" }.count

        var out = Computed(
            tasks: taskData,
            appMessages: appMessages,
            artifactCount: artifactCount,
            forms: forms,
            firstReady: snap.tasks.filter { $0.status == "ready" }.min { $0.createdAt < $1.createdAt }?.id,
            firstAsk: snap.tasks.filter { $0.status == "needs" && $0.question?.kind == "permission" }.min { $0.createdAt < $1.createdAt }?.id,
            chatMessages: chatMessages,
            chatThreads: chatThreads,
            chatSent: chatSent,
            chatLooks: chatLooks,
            chatArtifactVersions: chatArtifactVersions,
            artifactVersionsById: artifactVersionsById,
            appIconsByKey: appIconsByKey,
            projects: projectData,
            groups: groupData,
            threads: threadData,
            needsYou: needsYou,
            workingCount: workingCount,
            readyCount: readyCount,
            ownTasks: ownTasks,
            crew: snap.projects.map(BotFace.init),
            board: TaskSheetLook.entries(ownTasks),
            searchRev: searchRev(snap, ownTasks: ownTasks, said: facts.said)
        )
        for p in snap.projects where p.hiddenFromSidebar != true {
            guard let d = projectData[p.id], d.needs || d.totalUnread > 0 else { continue }
            out.waiting[p.id] = SideNews(needs: d.needs, new: d.totalUnread)
        }
        for (id, d) in groupData where d.needs || d.unread > 0 { out.waiting[id] = SideNews(needs: d.needs, new: d.unread) }
        out.catchUp = CatchUp.ordered(catchUp)
        out.facts = facts
        out.lookBusy = lookBusy
        out.looksKept = looksKept
        out.keptFrom = old?.facts.rev ?? 0
        return out
    }

    /// A question on one line, or the name of what asks when it has no words of its own.
    private nonisolated static func asked(_ question: String?, or title: String) -> String {
        let words = ReplyWords.line(question ?? "")
        return words.isEmpty ? title : words
    }

    /// Which parts of a new index differ from the one before it, found off the main thread (StateIndex.touched), so
    /// the main thread only looks at those. Comparing every chat, task and thread there took 2 to 3 ms of every
    /// update (11 ms in a debug build), whatever had changed.
    struct Touched: Sendable {
        /// The index it was compared with: `generation` then. Applied only while that is still the one in place.
        var base: Int
        var tasks: Set<String> = []
        var chats: Set<String> = []
        /// The chats whose look differs: the main thread takes those as they are, without comparing every row again.
        var looks: Set<String> = []
        var projects: Set<String> = []
        var groups: Set<String> = []
        var threads: Set<String> = []
        /// Something that was there is gone (a task, chat, bot, group or thread).
        var gone = false
        /// The counts and lists that aren't per chat or task.
        var globals = false
    }

    /// The index applied last, and how many have been: what the next one is compared with.
    @ObservationIgnored private(set) var last: Computed?
    @ObservationIgnored private(set) var generation = 0

    nonisolated static func touched(from old: Computed, to new: Computed, base: Int) -> Touched {
        var t = Touched(base: base)
        for (id, data) in new.tasks where old.tasks[id] != data { t.tasks.insert(id) }
        for (key, msgs) in new.chatMessages
        where !Facts.same(old.chatMessages[key] ?? [], msgs) || old.chatMessages[key] == nil || old.chatArtifactVersions[key] != new.chatArtifactVersions[key] || old.chatThreads[key] != new.chatThreads[key] || old.chatSent[key] != new.chatSent[key] {
            t.chats.insert(key)
        }
        // A look taken over from `old` as it was is the same without comparing its rows.
        for (key, look) in new.chatLooks where !(new.looksKept.contains(key) && new.keptFrom == old.facts.rev && old.chatLooks[key] != nil) && old.chatLooks[key] != look {
            t.chats.insert(key)
            t.looks.insert(key)
        }
        for (id, data) in new.projects where old.projects[id] != data { t.projects.insert(id) }
        for (id, data) in new.groups where old.groups[id] != data { t.groups.insert(id) }
        for (id, data) in new.threads where old.threads[id] != data { t.threads.insert(id) }
        t.gone = old.tasks.keys.contains { new.tasks[$0] == nil } || old.chatMessages.keys.contains { new.chatMessages[$0] == nil }
            || old.projects.keys.contains { new.projects[$0] == nil } || old.groups.keys.contains { new.groups[$0] == nil }
            || old.threads.keys.contains { new.threads[$0] == nil }
        t.globals = old.waiting != new.waiting || old.catchUp != new.catchUp || old.needsYou != new.needsYou || old.workingCount != new.workingCount || old.readyCount != new.readyCount
            || old.ownTasks != new.ownTasks || old.crew != new.crew || old.board != new.board || old.searchRev != new.searchRev || old.appMessages != new.appMessages || old.artifactCount != new.artifactCount
            || old.forms != new.forms || old.firstReady != new.firstReady || old.firstAsk != new.firstAsk
            || old.artifactVersionsById != new.artifactVersionsById || old.appIconsByKey != new.appIconsByKey
        return t
    }

    /// Applies a precomputed index on the main thread, mutating ONLY the `@Observable` properties that actually changed.
    /// With `touched` (and nothing applied since it was worked out), only the parts it names are looked at.
    func apply(_ c: Computed, touched given: Touched? = nil) {
        let only = given.flatMap { $0.base == generation ? $0 : nil }
        // The index before is let go off the main thread: freeing a long chat's lists here took as long as the chat.
        // A moment later, so whoever still holds it for this update (AppStore.fetchState) has let go first, and the
        // last hold, the one that frees it, is this one.
        if let old = last { DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.5) { _ = old } }
        last = c
        generation += 1
        if only?.globals ?? true { applyGlobals(c) }
        let gone = only?.gone ?? true

        for (id, data) in c.tasks where only?.tasks.contains(id) ?? true {
            let slice = task(id)
            if slice.task != data.task { slice.task = data.task }
            let steady = data.task.steady
            if slice.steady != steady { slice.steady = steady }
            let mark = TaskSections.mark(data.task)
            if slice.mark != mark { slice.mark = mark }
            if slice.made != data.made { slice.made = data.made }
            if slice.prs != data.prs { slice.prs = data.prs }
            if slice.new != data.new { slice.new = data.new }
        }
        if gone {
            for (id, slice) in tasks where c.tasks[id] == nil {
                if slice.task != nil { slice.task = nil }
                if slice.steady != nil { slice.steady = nil }
                if slice.new != 0 { slice.new = 0 }
            }
        }

        // Update only existing or newly populated chat slices
        for (key, msgs) in c.chatMessages where only?.chats.contains(key) ?? true {
            let slice = chat(key)
            if !Facts.same(slice.messages, msgs) { slice.messages = msgs }
            let vers = c.chatArtifactVersions[key] ?? [:]
            if slice.artifactVersions != vers { slice.artifactVersions = vers }
            let under = c.chatThreads[key] ?? [:]
            if slice.threadsUnder != under { slice.threadsUnder = under }
            let sent = c.chatSent[key] ?? [:]
            if slice.threadsSent != sent { slice.threadsSent = sent }
        }
        for (key, look) in c.chatLooks where only?.chats.contains(key) ?? true {
            // Found to differ off the main thread: taken as it is. Comparing a long chat's rows, notes and marks
            // here again held the main thread for as long as the chat was (half a second at 100,000 messages).
            // One that doesn't differ is already in place (unless the chat has none yet).
            if let only {
                if only.looks.contains(key) || chat(key).look == nil { chat(key).set(look) }
            } else {
                chat(key).take(look)
            }
        }
        if gone {
            for (key, slice) in chats where c.chatMessages[key] == nil {
                if c.chatLooks[key] == nil { slice.dropLook() }
                if !slice.messages.isEmpty { slice.messages = [] }
                if !slice.artifactVersions.isEmpty { slice.artifactVersions = [:] }
                if !slice.threadsUnder.isEmpty { slice.threadsUnder = [:] }
                if !slice.threadsSent.isEmpty { slice.threadsSent = [:] }
            }
        }

        // Update project slices
        for (id, data) in c.projects where only?.projects.contains(id) ?? true {
            let slice = project(id)
            if slice.project != data.project { slice.project = data.project }
            let face = BotFace(data.project)
            if slice.face != face { slice.face = face }
            if slice.ownTasks != data.ownTasks { slice.ownTasks = data.ownTasks }
            let statuses = data.ownTasks.map(\.status)
            if slice.ownStatuses != statuses { slice.ownStatuses = statuses }
            if slice.leadUnread != data.leadUnread { slice.leadUnread = data.leadUnread }
            if slice.totalUnread != data.totalUnread { slice.totalUnread = data.totalUnread }
            let plain = CrewChat.chatShape(data.project) == .plain
            if slice.plain != plain { slice.plain = plain }
            if slice.busy != data.busy { slice.busy = data.busy }
            if slice.needs != data.needs { slice.needs = data.needs }
            if slice.row != data.row { slice.row = data.row }
            if slice.asks != data.asks { slice.asks = data.asks }
            if slice.blocked != data.blocked { slice.blocked = data.blocked }
            if slice.handoff != data.handoff { slice.handoff = data.handoff }
            if slice.apps != data.apps { slice.apps = data.apps }
            if slice.appIcons != data.appIcons { slice.appIcons = data.appIcons }
        }
        if gone {
            for (id, slice) in projects where c.projects[id] == nil {
                if slice.project != nil { slice.project = nil }
                if slice.face != nil { slice.face = nil }
            }
        }

        // Update group slices
        for (id, data) in c.groups where only?.groups.contains(id) ?? true {
            let slice = group(id)
            if slice.group != data.group { slice.group = data.group }
            if slice.unread != data.unread { slice.unread = data.unread }
            if slice.needs != data.needs { slice.needs = data.needs }
            if slice.asks != data.asks { slice.asks = data.asks }
            if slice.working != data.working { slice.working = data.working }
            if slice.posts != data.posts { slice.posts = data.posts }
        }
        if gone {
            for (id, slice) in groups where c.groups[id] == nil {
                if slice.group != nil { slice.group = nil }
            }
        }

        // Update thread slices
        for (id, data) in c.threads where only?.threads.contains(id) ?? true {
            let slice = thread(id)
            if slice.thread != data.thread { slice.thread = data.thread }
            if slice.tasks != data.tasks { slice.tasks = data.tasks }
            if slice.messages != data.messages { slice.messages = data.messages }
            if slice.unread != data.unread { slice.unread = data.unread }
            if slice.prs != data.prs { slice.prs = data.prs }
            if slice.botIds != data.botIds { slice.botIds = data.botIds }
            if let look = data.look, slice.look != look { slice.look = look }
        }
        if gone {
            for (id, slice) in threads where c.threads[id] == nil {
                if slice.thread != nil { slice.thread = nil }
                if slice.look != nil { slice.look = nil }
            }
        }
    }

    private func applyGlobals(_ c: Computed) {
        artifactVersionsById = c.artifactVersionsById
        appIconsByKey = c.appIconsByKey

        if waiting != c.waiting { waiting = c.waiting }
        if catchUp != c.catchUp { catchUp = c.catchUp }
        if needsYou != c.needsYou { needsYou = c.needsYou }
        if workingCount != c.workingCount { workingCount = c.workingCount }
        if readyCount != c.readyCount { readyCount = c.readyCount }
        if ownTasks != c.ownTasks { ownTasks = c.ownTasks }
        if crew != c.crew { crew = c.crew }
        if board != c.board { board = c.board }
        if searchRev != c.searchRev { searchRev = c.searchRev }
        if appMessages != c.appMessages { appMessages = c.appMessages }
        if artifactCount != c.artifactCount { artifactCount = c.artifactCount }
        if forms != c.forms { forms = c.forms }
        if firstReady != c.firstReady { firstReady = c.firstReady }
        if firstAsk != c.firstAsk { firstAsk = c.firstAsk }
    }

    func clear() {
        // Signed out: nothing opened before is watched any more, and no look of it is kept.
        for key in watchedChats { watching.remove(key) }
        watchedChats = []
        apply(Self.compute(Snapshot()))
        for slice in chats.values { slice.dropLook() }
    }
}
