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
        var messages: [Message] = []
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

        /// No longer watched, or the chat is gone.
        func dropLook() {
            if look != nil { look = nil }
            if ends != nil { ends = nil }
        }
    }

    /// Precomputed summary for one bot/project (used by Home's `ProjectRow`, `ProjectView`, `ProjectPills`).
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
        var busy: Bool = false
        var needs: Bool = false
        var blocked: AgentBlock?
        /// A task of its (in its own chat or a group thread) that handed you its sandbox screen, for a sign-in.
        var handoff: AgentTask?
        var unseenNotes: Int = 0
        var apps: [Apps.BotApp] = []
        var appIcons: [String: String] = [:]
    }

    /// Precomputed summary for one group (used by Home's `GroupRow`).
    @MainActor
    @Observable
    final class GroupSlice {
        var group: ChatGroup?
        var unread: Int = 0
        var needs: Bool = false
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
        var made = TaskMade()
        /// Its pull requests, open ones first, closed ones left out.
        var prs: [PullRequest] = []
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

    /// Global counts for Home's hero and Tasks tab badge.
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
            var blocked: AgentBlock?
            var handoff: AgentTask? = nil
            var unseenNotes: Int
            var apps: [Apps.BotApp]
            var appIcons: [String: String]
        }

        struct GroupData: Equatable, Sendable {
            var group: ChatGroup
            var unread: Int
            var needs: Bool
            var working: Bool
            var posts: [Post]
        }

        struct TaskData: Equatable, Sendable {
            var task: AgentTask
            var made: TaskMade
            var prs: [PullRequest]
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
        var needsYou: [AgentTask]
        var workingCount: Int
        var readyCount: Int
        var ownTasks: [AgentTask]
        var crew: [BotFace] = []
        var board: [TaskSheetLook.Entry] = []
        var searchRev = 0
    }

    /// What Search reads, folded into one number (StateIndex.searchRev). Message texts by length: a reply streams in
    /// longer, and reading every text again on every update would cost as much as searching.
    nonisolated static func searchRev(_ snap: Snapshot, ownTasks: [AgentTask]) -> Int {
        var h = Hasher()
        for p in snap.projects.sorted(by: { $0.lastActivity > $1.lastActivity }) { h.combine(p.id); h.combine(p.name); h.combine(p.job) }
        for t in ownTasks { h.combine(t.id); h.combine(t.title); h.combine(t.projectId) }
        for m in snap.messages where m.role == "user" || m.role == "assistant" {
            h.combine(m.id); h.combine(m.text.utf8.count); h.combine(m.progress); h.combine(m.taskId); h.combine(m.projectId)
        }
        return h.finalize()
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
    nonisolated static func compute(_ snap: Snapshot, looks: Set<String> = []) -> Computed {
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

        // Single pass over all messages to partition into lead chats, task chats, thread chats,
        // artifact versions, open forms, blocked cards, and Apps.
        var chatMessages: [String: [Message]] = [:]
        var threadMessages: [String: [Message]] = [:]
        var chatArtifactCounts: [String: [String: Int]] = [:]
        var chatArtifactVersions: [String: [String: Int]] = [:]
        var artifactVersionsById: [String: Int] = [:]
        var openFormProjects = Set<String>()
        var blockedByProject: [String: AgentBlock] = [:]
        var appMessagesByProject: [String: [Message]] = [:]
        var made: [String: TaskMade] = [:]
        var madeTitles: [String: Set<String>] = [:]
        var appMessages: [Message] = []
        var artifactCount = 0
        var forms: [String: Message] = [:]

        for m in snap.messages {
            if m.role == "form" { forms[m.id] = m }
            if m.role == "artifact" {
                artifactCount += 1
                if Apps.isApp(m) { appMessages.append(m) }
            }
            if let tid = m.taskId {
                switch m.role {
                case "assistant":
                    made[tid, default: TaskMade()].chars += m.text.count
                    if !m.isProgressNote {
                        made[tid, default: TaskMade()].replies += 1
                        made[tid, default: TaskMade()].lastReplyAt = m.at
                    }
                case "user": made[tid, default: TaskMade()].chars += m.text.count
                case "artifact": madeTitles[tid, default: []].insert(m.text)
                case "image": made[tid, default: TaskMade()].images += 1
                default: break
                }
            }
            // Partition into lead chat or task chat
            if let tid = m.taskId {
                let key = "t:" + tid
                chatMessages[key, default: []].append(m)
                if m.role == "artifact" {
                    let v = (chatArtifactCounts[key]?[m.text] ?? 0) + 1
                    chatArtifactCounts[key, default: [:]][m.text] = v
                    chatArtifactVersions[key, default: [:]][m.id] = v
                    artifactVersionsById[m.id] = v
                }
                if let thId = tasksById[tid]?.threadId {
                    threadMessages[thId, default: []].append(m)
                }
            } else if let thId = m.threadId, !thId.isEmpty {
                threadMessages[thId, default: []].append(m)
            } else {
                // Lead chat: exclude hidden thread-task cards, and a turn that only started tasks (their cards say so).
                let hiddenCard = m.role == "card" && m.cardTaskId.flatMap { tasksById[$0] }?.threadId != nil
                if !hiddenCard && m.quiet != true {
                    let key = "p:" + m.projectId
                    chatMessages[key, default: []].append(m)
                    if m.role == "artifact" {
                        let v = (chatArtifactCounts[key]?[m.text] ?? 0) + 1
                        chatArtifactCounts[key, default: [:]][m.text] = v
                        chatArtifactVersions[key, default: [:]][m.id] = v
                        artifactVersionsById[m.id] = v
                    }
                    if m.role == "form" && m.form?.status == "open" {
                        openFormProjects.insert(m.projectId)
                    }
                    if let blk = m.blocked {
                        blockedByProject[m.projectId] = blk
                    }
                }
            }
            if Apps.isApp(m) && (m.groupId ?? "").isEmpty && !(m.attachments ?? []).isEmpty {
                appMessagesByProject[m.projectId, default: []].append(m)
            }
        }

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
            var m = made[t.id] ?? TaskMade()
            m.artifacts = madeTitles[t.id]?.count ?? 0
            taskData[t.id] = Computed.TaskData(task: t, made: m, prs: sorted(prsByTask[t.id] ?? []))
        }

        // A bot's chat works like a group: work hangs under the message of yours that asked for it, so its card leaves the list.
        var chatThreads: [String: [String: [String]]] = [:]
        var chatSent: [String: [String: String]] = [:]
        for p in snap.projects {
            let key = "p:" + p.id
            guard let msgs = chatMessages[key] else { continue }
            let bt = BotThreads.layout(msgs, tasks: ownTasksByProject[p.id] ?? [])
            guard !bt.under.isEmpty else { continue }
            chatThreads[key] = bt.under
            if !bt.sent.isEmpty { chatSent[key] = bt.sent }
            chatMessages[key] = msgs.filter { !bt.hidden.contains($0.id) }
        }

        // The chats you have opened, laid out as their screens draw them.
        var chatLooks: [String: ChatLook] = [:]
        for key in looks where ChatLook.isChat(key) {
            let id = String(key.dropFirst(2))
            // A chat whose task or bot is gone has no look: its screen says it was removed.
            guard key.hasPrefix("t:") ? tasksById[id] != nil : projectsById[id] != nil else { continue }
            let busy = ChatLook.busy(key, task: tasksById[id], project: projectsById[id])
            chatLooks[key] = ChatLook.make(chatMessages[key] ?? [], busy: busy, threadsUnder: key.hasPrefix("p:") ? chatThreads[key] ?? [:] : nil)
        }

        // Unseen notes by project (matches MemorySummary)
        var unseenNotesByProject: [String: Int] = [:]
        for n in snap.notes where n.unseen == true {
            unseenNotesByProject[n.projectId, default: 0] += 1
        }

        // Project summaries
        var projectData: [String: Computed.ProjectData] = [:]
        var appIconsByKey: [String: String] = [:]
        for p in snap.projects {
            let pOwnTasks = ownTasksByProject[p.id] ?? []
            let pAllTasks = allTasksByProject[p.id] ?? []
            let leadMsgs = chatMessages["p:" + p.id] ?? []
            let leadUnread = Unread.lead(p, leadMsgs)
            let taskUnread = pOwnTasks.filter { Unread.task($0) }.count
            let busy = p.leadBusy || pAllTasks.contains { $0.busy || $0.status == "working" }
            let blocked = blockedByProject[p.id]
            let needs = pOwnTasks.contains { $0.status == "needs" }
                || openFormProjects.contains(p.id)
                || blocked != nil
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
                blocked: blocked,
                handoff: pAllTasks.first { $0.question?.kind == "computer" },
                unseenNotes: unseenNotesByProject[p.id] ?? 0,
                apps: apps,
                appIcons: icons
            )
        }

        // Thread summaries
        var threadsByGroup: [String: [GroupThread]] = [:]
        var threadData: [String: Computed.ThreadData] = [:]
        for th in snap.threads {
            threadsByGroup[th.groupId, default: []].append(th)
            let thMsgs = threadMessages[th.id] ?? []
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
            var working = false
            for th in gThreads {
                let td = threadData[th.id]
                unread += td?.unread ?? 0
                let st = Groups.status(th, td?.tasks ?? [])
                if st == "needs" { needs = true }
                if st == "working" { working = true }
            }
            let posts = Groups.posts(g, threads: gThreads).map { Post(id: $0.id, createdAt: $0.createdAt) }
            groupData[g.id] = Computed.GroupData(group: g, unread: unread, needs: needs, working: working, posts: posts)
        }

        let needsYou = snap.tasks.filter { $0.status == "needs" && $0.question != nil }.sorted { $0.updatedAt > $1.updatedAt }
        let workingCount = ownTasks.filter { $0.status == "working" }.count + snap.projects.filter(\.leadBusy).count
        let readyCount = ownTasks.filter { $0.status == "ready" }.count

        return Computed(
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
            searchRev: searchRev(snap, ownTasks: ownTasks)
        )
    }

    /// Which parts of a new index differ from the one before it, found off the main thread (StateIndex.touched), so
    /// the main thread only looks at those. Comparing every chat, task and thread there took 2 to 3 ms of every
    /// update (11 ms in a debug build), whatever had changed.
    struct Touched: Sendable {
        /// The index it was compared with: `generation` then. Applied only while that is still the one in place.
        var base: Int
        var tasks: Set<String> = []
        var chats: Set<String> = []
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
        where old.chatMessages[key] != msgs || old.chatArtifactVersions[key] != new.chatArtifactVersions[key] || old.chatThreads[key] != new.chatThreads[key] || old.chatSent[key] != new.chatSent[key] {
            t.chats.insert(key)
        }
        for (key, look) in new.chatLooks where old.chatLooks[key] != look { t.chats.insert(key) }
        for (id, data) in new.projects where old.projects[id] != data { t.projects.insert(id) }
        for (id, data) in new.groups where old.groups[id] != data { t.groups.insert(id) }
        for (id, data) in new.threads where old.threads[id] != data { t.threads.insert(id) }
        t.gone = old.tasks.keys.contains { new.tasks[$0] == nil } || old.chatMessages.keys.contains { new.chatMessages[$0] == nil }
            || old.projects.keys.contains { new.projects[$0] == nil } || old.groups.keys.contains { new.groups[$0] == nil }
            || old.threads.keys.contains { new.threads[$0] == nil }
        t.globals = old.needsYou != new.needsYou || old.workingCount != new.workingCount || old.readyCount != new.readyCount
            || old.ownTasks != new.ownTasks || old.crew != new.crew || old.board != new.board || old.searchRev != new.searchRev || old.appMessages != new.appMessages || old.artifactCount != new.artifactCount
            || old.forms != new.forms || old.firstReady != new.firstReady || old.firstAsk != new.firstAsk
            || old.artifactVersionsById != new.artifactVersionsById || old.appIconsByKey != new.appIconsByKey
        return t
    }

    /// Applies a precomputed index on the main thread, mutating ONLY the `@Observable` properties that actually changed.
    /// With `touched` (and nothing applied since it was worked out), only the parts it names are looked at.
    func apply(_ c: Computed, touched given: Touched? = nil) {
        let only = given.flatMap { $0.base == generation ? $0 : nil }
        last = c
        generation += 1
        if only?.globals ?? true { applyGlobals(c) }
        let gone = only?.gone ?? true

        for (id, data) in c.tasks where only?.tasks.contains(id) ?? true {
            let slice = task(id)
            if slice.task != data.task { slice.task = data.task }
            let steady = data.task.steady
            if slice.steady != steady { slice.steady = steady }
            if slice.made != data.made { slice.made = data.made }
            if slice.prs != data.prs { slice.prs = data.prs }
        }
        if gone {
            for (id, slice) in tasks where c.tasks[id] == nil {
                if slice.task != nil { slice.task = nil }
                if slice.steady != nil { slice.steady = nil }
            }
        }

        // Update only existing or newly populated chat slices
        for (key, msgs) in c.chatMessages where only?.chats.contains(key) ?? true {
            let slice = chat(key)
            if slice.messages != msgs { slice.messages = msgs }
            let vers = c.chatArtifactVersions[key] ?? [:]
            if slice.artifactVersions != vers { slice.artifactVersions = vers }
            let under = c.chatThreads[key] ?? [:]
            if slice.threadsUnder != under { slice.threadsUnder = under }
            let sent = c.chatSent[key] ?? [:]
            if slice.threadsSent != sent { slice.threadsSent = sent }
        }
        for (key, look) in c.chatLooks where only?.chats.contains(key) ?? true {
            chat(key).take(look)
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
            if slice.busy != data.busy { slice.busy = data.busy }
            if slice.needs != data.needs { slice.needs = data.needs }
            if slice.blocked != data.blocked { slice.blocked = data.blocked }
            if slice.handoff != data.handoff { slice.handoff = data.handoff }
            if slice.unseenNotes != data.unseenNotes { slice.unseenNotes = data.unseenNotes }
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
