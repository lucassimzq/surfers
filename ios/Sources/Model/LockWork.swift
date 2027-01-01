import Foundation

/// The work a chat is waiting for, as the Lock Screen shows it (ExtensionShared/WorkActivity.swift).
struct LockWork: Equatable {
    /// As the Mac names the chat: "task:<id>", "lead:<project>" or "thread:<id>".
    let key: String
    let title: String
    var crew = ""
    let face: String
    /// When it started, in ms.
    let since: Double
    var now = WorkActivity.ContentState()

    /// "step 2 of 3" from the plan of a running turn, as the Mac counts it (stepsOf in app/src/server/live-work.ts).
    /// Groups the app made by itself are not steps.
    static func state(_ run: Run?) -> WorkActivity.ContentState {
        let plan = run?.live == true ? run!.phases.filter { $0.auto != true } : []
        guard !plan.isEmpty, plan.count <= 99 else { return .init() }
        let done = plan.filter { $0.state == "done" }.count
        let at = plan.firstIndex { $0.state == "live" }.map { $0 + 1 } ?? min(done + 1, plan.count)
        return .init(step: at, of: plan.count)
    }

    /// A crew member's own chat waits on you with something it asked since then: a form, a sign-in or a choice.
    static func asks(_ chat: [Message], since: Double) -> Bool {
        let new = chat.suffix(400).filter { $0.at >= since }
        if new.contains(where: { ($0.role == "form" && $0.form?.status == "open") || $0.blocked?.why == "signin" }) { return true }
        guard let open = ChoiceCards.open(in: chat) else { return false }
        return new.contains { $0.id == open }
    }

    /// The turn running in a chat. It is always among the newest messages.
    static func running(_ messages: [Message], where mine: (Message) -> Bool = { _ in true }) -> Run? {
        messages.suffix(400).last { $0.run?.live == true && mine($0) }?.run
    }
}

private extension AgentTask {
    /// It waits on you. One you stopped yourself has that status too, and is over (workLook).
    var waitsOnYou: Bool { status == "needs" && !(question?.kind == "error" && question?.text == "You stopped this task.") }
}

extension AppStore {
    /// The work to show when you leave the app: what the chat in front waits for, or the chat you wrote in last.
    var workToShow: LockWork? {
        if let id = openThread, let work = lockWork("thread:" + id) { return work }
        if let chat = onScreen, let work = lockWork(chat: chat) { return work }
        return lastAsked.flatMap { lockWork($0) }
    }

    /// In a chat of the phone's ("p:<project or group>" or "t:<task>"): the newest thing worked on there.
    private func lockWork(chat: String) -> LockWork? {
        let id = String(chat.dropFirst(2))
        if chat.hasPrefix("t:") { return lockWork("task:" + id) }
        if group(id) != nil {
            let threads = live.threads.filter { $0.groupId == id }.sorted { $0.lastActivity > $1.lastActivity }
            return threads.lazy.compactMap { self.lockWork("thread:" + $0.id) }.first
        }
        // The crew member itself first. With nothing to say, the task it works on, by the task's own name.
        if let lead = lockWork("lead:" + id) { return lead }
        let tasks = index.project(id).ownTasks.filter { $0.status == "working" }.sorted { $0.createdAt > $1.createdAt }
        return tasks.lazy.compactMap { self.lockWork("task:" + $0.id) }.first
    }

    /// The work behind a key, or nil when nothing goes on there. Something that waits on you still goes on.
    /// `since`: it is on the Lock Screen already, from then on. It stays for as long as the Mac would say so (workLook in
    /// app/src/server/live-work.ts).
    func lockWork(_ key: String, since: Double? = nil) -> LockWork? {
        let id = String(key.drop { $0 != ":" }.dropFirst())
        switch key.prefix(while: { $0 != ":" }) {
        case "task":
            guard let t = task(id), let p = project(t.projectId) else { return nil }
            // A crew member with no repo is one conversation: its tasks have no names anyone has seen.
            if CrewChat.plainTask(t, p) { return lockWork("lead:" + p.id, since: since) }
            guard t.waitsOnYou || t.status == "working" || t.busy || t.appStep != nil else { return nil }
            let run = LockWork.running(index.chat("t:" + id).messages)
            return LockWork(key: key, title: t.title, crew: p.name, face: p.avatarId, since: run?.startedAt ?? t.createdAt,
                            now: t.status == "needs" ? .init(state: "needs") : LockWork.state(run))
        case "thread":
            guard let th = thread(id), let g = group(th.groupId) else { return nil }
            let slice = index.thread(id)
            let status = Groups.status(th, slice.tasks)
            guard status == "needs" || status == "working" else { return nil }
            let run = LockWork.running(slice.messages)
            let bot = (slice.tasks.last { $0.status == status } ?? slice.tasks.last)?.projectId ?? g.members.first
            var now = LockWork.state(run)
            if let plan = th.plan, !plan.isEmpty { now = .init(step: min(plan.filter { $0.state == "done" }.count + 1, plan.count), of: plan.count) }
            return LockWork(key: key, title: th.title, crew: g.name, face: bot.flatMap { project($0)?.avatarId } ?? Avatars.ids[0],
                            since: run?.startedAt ?? th.lastActivity, now: status == "needs" ? .init(state: "needs") : now)
        case "lead":
            guard let p = project(id) else { return nil }
            let chat = index.chat("p:" + id).messages
            let tasks = index.project(id).ownTasks
            let own = tasks.last { $0.status == "working" && CrewChat.plainTask($0, p) }
            func look(_ run: Run?, at: Double?) -> LockWork {
                LockWork(key: key, title: p.name, face: p.avatarId, since: run?.startedAt ?? at ?? Date().timeIntervalSince1970 * 1000, now: LockWork.state(run))
            }
            if p.leadBusy { return look(LockWork.running(chat) { $0.taskId == nil }, at: nil) }
            guard let since else {
                if let own { return look(LockWork.running(index.chat("t:" + own.id).messages), at: own.createdAt) }
                // What you asked for went on as a task: that one, by its own name.
                guard let asked = chat.last(where: { $0.role == "user" })?.at, let t = tasks.last(where: { $0.status == "working" && $0.createdAt >= asked }), !CrewChat.plainTask(t, p) else { return nil }
                return lockWork("task:" + t.id)
            }
            let asks = LockWork.asks(chat, since: since) || tasks.contains { $0.waitsOnYou && ($0.createdAt >= since || (CrewChat.plainTask($0, p) && $0.updatedAt >= since)) }
            if asks { return LockWork(key: key, title: p.name, face: p.avatarId, since: since, now: .init(state: "needs")) }
            guard let t = own ?? tasks.last(where: { ($0.status == "working" || $0.busy || $0.appStep != nil) && $0.createdAt >= since }) else { return nil }
            return look(LockWork.running(index.chat("t:" + t.id).messages), at: t.createdAt)
        default:
            return nil
        }
    }
}
