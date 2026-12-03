import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// The phone stays smooth while bots work: an update about one bot must not redraw screens that show something else.
/// It was choppy because screens read the whole of the Mac's state, so every step of every bot redrew the screen you
/// were on (a group thread froze about 36 ms per update, measured 2026-11-27).
///
/// Set SURFERS_STATE to a copy of the Mac's state.json (TEST_RUNNER_SURFERS_STATE=… with xcodebuild) to time your
/// own data in testTimesYourOwnState.
@MainActor
final class StaySmoothTests: XCTestCase {
    // MARK: A small Mac: bot A with a task and a group thread, bot B working on something else.

    private static let base: [String: Any] = [
        "projects": [
            ["id": "p_a", "kind": "bot", "name": "Designer", "face": "k", "leadBusy": false, "lastActivity": 1.0, "lastLine": ""],
            ["id": "p_b", "kind": "bot", "name": "Builder", "face": "k", "leadBusy": false, "lastActivity": 1.0, "lastLine": ""],
        ],
        "tasks": [
            task("t_a", "p_a", status: "ready"),
            task("t_b", "p_b", status: "working", line: "Starting"),
            task("t_th", "p_a", status: "ready", thread: "th_1"),
        ],
        "messages": [
            ["id": "m1", "projectId": "p_a", "role": "user", "text": "Design the page", "at": 10.0],
            ["id": "m2", "projectId": "p_a", "role": "card", "text": "Task", "cardTaskId": "t_a", "at": 11.0],
            ["id": "m3", "projectId": "p_a", "role": "assistant", "text": "Started a task for it.", "at": 12.0],
            ["id": "m4", "projectId": "p_a", "taskId": "t_a", "role": "user", "text": "Design the page", "at": 13.0],
            ["id": "m5", "projectId": "p_a", "taskId": "t_a", "role": "assistant", "text": "**Done.** The page is ready.", "at": 14.0],
            ["id": "m6", "projectId": "p_b", "taskId": "t_b", "role": "run", "text": "", "at": 15.0, "run": run(0)],
            ["id": "m7", "projectId": "g_1", "groupId": "g_1", "threadId": "th_1", "role": "user", "text": "Launch it @Designer", "at": 16.0],
            ["id": "m8", "projectId": "g_1", "groupId": "g_1", "threadId": "th_1", "botId": "p_a", "role": "assistant", "text": "On it. Here is the plan.", "at": 17.0],
            ["id": "m9", "projectId": "g_1", "groupId": "g_1", "threadId": "th_1", "botId": "p_a", "role": "assistant", "text": "All done.", "at": 18.0],
        ],
        "groups": [["id": "g_1", "name": "Launch team", "members": ["p_a"], "createdAt": 1.0, "lastActivity": 18.0, "lastLine": "All done."]],
        "threads": [["id": "th_1", "groupId": "g_1", "title": "Launch it", "createdAt": 16.0, "lastActivity": 18.0, "lastLine": "All done.", "coordSessionId": "c1", "summarized": true]],
    ]

    private static func task(_ id: String, _ project: String, status: String, line: String = "", thread: String? = nil) -> [String: Any] {
        var t: [String: Any] = ["id": id, "projectId": project, "title": "Task \(id)", "brief": "", "model": "", "effort": "medium", "status": status,
                                "busy": status == "working", "line": line, "createdAt": 5.0, "updatedAt": 5.0]
        if let thread { t["threadId"] = thread }
        return t
    }

    private static func run(_ steps: Int) -> [String: Any] {
        ["live": true, "startedAt": 15.0, "phases": [["title": "Working", "state": "live", "steps": (0...steps).map { "Read file \($0).swift" }]]]
    }

    private func snapshot(_ raw: [String: Any]) throws -> Snapshot {
        try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: raw))
    }

    /// The same Mac a moment later: only bot B's task took another step (its line and its run).
    private func afterStepOfB(_ n: Int) throws -> Snapshot {
        var raw = Self.base
        var tasks = raw["tasks"] as! [[String: Any]]
        tasks[1]["line"] = "Reading file \(n).swift"
        raw["tasks"] = tasks
        var msgs = raw["messages"] as! [[String: Any]]
        msgs[5]["run"] = Self.run(n)
        raw["messages"] = msgs
        return try snapshot(raw)
    }

    private func window<V: View>(_ view: V, _ store: AppStore) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        w.rootViewController = UIHostingController(rootView: view.environment(store))
        w.makeKeyAndVisible()
        w.layoutIfNeeded()
        return w
    }

    /// Draws the screen, lets it settle, then counts what draws again over five steps of bot B.
    private func redraws<V: View>(_ view: V) async throws -> [String: Int] {
        let store = AppStore()
        store.preview(try snapshot(Self.base))
        Redraws.on = true
        defer { Redraws.on = false }
        let w = try window(view, store)
        try await Task.sleep(for: .seconds(1.2))
        // Settled first: on a slow Mac the chat's look (worked out off the main thread) and its rows land well after
        // 1.2 s, and counting then measured the first drawing, not the steps.
        let settled = await Wait.quiet(30, still: 0.8) { Redraws.counts }
        XCTAssertTrue(settled, "the screen never stopped drawing: \(Redraws.counts)")
        XCTAssertFalse(Redraws.counts.isEmpty, "the screen drew")
        Redraws.reset()
        for n in 1...5 {
            store.preview(try afterStepOfB(n))
            w.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(60))
        }
        // Whatever the steps draw counts, however late it lands.
        await Wait.quiet(10, still: 0.5) { Redraws.counts }
        w.isHidden = true
        return Redraws.counts
    }

    func testAnotherBotsStepLeavesATaskChatAlone() async throws {
        let drawn = try await redraws(NavigationStack { TaskView(id: "t_a") })
        XCTAssertEqual(drawn, [:], "bot B's steps redrew bot A's task chat")
    }

    func testAnotherBotsStepLeavesABotChatAlone() async throws {
        let drawn = try await redraws(NavigationStack { ProjectView(id: "p_a") })
        XCTAssertEqual(drawn, [:], "bot B's steps redrew bot A's chat")
    }

    func testAnotherBotsStepLeavesAGroupThreadAlone() async throws {
        let drawn = try await redraws(NavigationStack { ThreadView(id: "th_1") })
        XCTAssertEqual(drawn, [:], "bot B's steps redrew a thread it isn't in")
    }

    func testAnotherBotsStepLeavesAGroupAlone() async throws {
        let drawn = try await redraws(NavigationStack { GroupView(id: "g_1") })
        XCTAssertEqual(drawn, [:], "bot B's steps redrew a group it isn't working in")
    }

    // MARK: A busier Mac: bot A's lead at work in a chat of 12 replies, a sibling task of A's, bot B's lead at work too.

    private static var crew: [String: Any] {
        var raw = base
        var projects = raw["projects"] as! [[String: Any]]
        projects[0]["leadBusy"] = true
        projects[0]["leadStep"] = "Reading"
        projects[1]["leadBusy"] = true
        projects[1]["leadStep"] = "Reading"
        raw["projects"] = projects
        var tasks = raw["tasks"] as! [[String: Any]]
        // Bot B's task changed last, so its steps keep its place on the board (a step moves a task up by its last change).
        tasks[1]["updatedAt"] = 50.0
        tasks.append(task("t_a2", "p_a", status: "working", line: "Starting"))
        raw["tasks"] = tasks
        var msgs = raw["messages"] as! [[String: Any]]
        for i in 0..<12 {
            msgs.append(["id": "r\(i)", "projectId": "p_a", "role": i % 2 == 0 ? "user" : "assistant", "text": "Reply \(i) about the page", "at": 20.0 + Double(i)])
        }
        msgs.append(["id": "lead_run", "projectId": "p_a", "role": "run", "text": "", "at": 40.0, "run": run(0)])
        msgs.append(["id": "a2_run", "projectId": "p_a", "taskId": "t_a2", "role": "run", "text": "", "at": 41.0, "run": run(0)])
        msgs.append(["id": "b_lead", "projectId": "p_b", "role": "user", "text": "Build it", "at": 42.0])
        raw["messages"] = msgs
        return raw
    }

    /// The busier Mac a moment later, after step `n` of: bot A's lead, bot B's lead, or A's sibling task t_a2.
    private enum Stepper { case leadOfA, leadOfB, sibling, taskOfB }

    private func crew(after step: Stepper, _ n: Int) throws -> Snapshot {
        var raw = Self.crew
        var projects = raw["projects"] as! [[String: Any]]
        var tasks = raw["tasks"] as! [[String: Any]]
        var msgs = raw["messages"] as! [[String: Any]]
        func runOf(_ id: String) -> Int { msgs.firstIndex { $0["id"] as? String == id }! }
        switch step {
        case .leadOfA:
            projects[0]["leadStep"] = "Reading file \(n).swift"
            msgs[runOf("lead_run")]["run"] = Self.run(n)
        case .leadOfB:
            projects[1]["leadStep"] = "Reading file \(n).swift"
            projects[1]["lastLine"] = "Building part \(n)"
            projects[1]["lastActivity"] = 100.0 + Double(n)
        case .sibling:
            let i = tasks.firstIndex { $0["id"] as? String == "t_a2" }!
            tasks[i]["line"] = "Reading file \(n).swift"
            tasks[i]["updatedAt"] = 100.0 + Double(n)
            msgs[runOf("a2_run")]["run"] = Self.run(n)
        case .taskOfB:
            tasks[1]["line"] = "Reading file \(n).swift"
            tasks[1]["updatedAt"] = 100.0 + Double(n)
            msgs[runOf("m6")]["run"] = Self.run(n)
        }
        raw["projects"] = projects
        raw["tasks"] = tasks
        raw["messages"] = msgs
        return try snapshot(raw)
    }

    /// Draws the screen on the busier Mac, lets it settle, then counts what draws again over five steps.
    private func redraws<V: View>(_ view: V, on step: Stepper) async throws -> [String: Int] {
        let store = AppStore()
        store.preview(try snapshot(Self.crew))
        Redraws.on = true
        defer { Redraws.on = false }
        let w = try window(view, store)
        try await Task.sleep(for: .seconds(1.2))
        // Settled first: on a slow Mac the chat's look (worked out off the main thread) and its rows land well after
        // 1.2 s, and counting then measured the first drawing, not the steps.
        let settled = await Wait.quiet(30, still: 0.8) { Redraws.counts }
        XCTAssertTrue(settled, "the screen never stopped drawing: \(Redraws.counts)")
        XCTAssertFalse(Redraws.counts.isEmpty, "the screen drew")
        Redraws.reset()
        for n in 1...5 {
            store.preview(try crew(after: step, n))
            w.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(60))
        }
        // Whatever the steps draw counts, however late it lands.
        await Wait.quiet(10, still: 0.5) { Redraws.counts }
        w.isHidden = true
        print("SMOOTH redraws, \(String(describing: V.self).prefix(60)) on \(step): \(Redraws.counts.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", "))")
        return Redraws.counts
    }

    /// The bot's own lead at work: each step draws the run row, not every reply in the chat (P02), and the chat's
    /// layout is worked out off the main thread (P03).
    func testALeadStepDrawsOnlyItsRunRow() async throws {
        let drawn = try await redraws(NavigationStack { ProjectView(id: "p_a") }, on: .leadOfA)
        XCTAssertLessThanOrEqual(drawn["MessageRow"] ?? 0, 5, "replies drew again on the lead's steps: \(drawn)")
        XCTAssertEqual(drawn["ChatLayoutOnMain"] ?? 0, 0, "the chat was laid out on the main thread: \(drawn)")
    }

    /// Marking a chat, group or thread seen asks the index's counts (P12): they agree with counting every message.
    func testSeenUsesTheIndexCounts() throws {
        for seenAt in [0.0, 15.0, 100.0] {
            var raw = Self.crew
            var projects = raw["projects"] as! [[String: Any]]
            projects[0]["seenAt"] = seenAt
            raw["projects"] = projects
            var groups = raw["groups"] as! [[String: Any]]
            groups[0]["seenAt"] = seenAt
            raw["groups"] = groups
            var threads = raw["threads"] as! [[String: Any]]
            threads[0]["seenAt"] = seenAt
            raw["threads"] = threads
            let snap = try snapshot(raw)
            let store = AppStore()
            store.preview(snap)
            XCTAssertEqual(store.index.project("p_a").leadUnread > 0, Unread.lead(snap.projects[0], snap.messages) > 0, "bot, seen at \(seenAt)")
            XCTAssertEqual(store.index.group("g_1").unread, Groups.unread(snap.groups[0], threads: snap.threads, messages: snap.messages), "group, seen at \(seenAt)")
            XCTAssertEqual(store.index.thread("th_1").unread, Groups.unread(snap.threads[0], snap.messages), "thread, seen at \(seenAt)")
        }
    }

    /// Worked out once for the chat, "can start a thread" is what each row used to work out alone.
    func testThreadableMatchesTheRuleEachRowUsed() throws {
        var raw = Self.crew
        var tasks = raw["tasks"] as! [[String: Any]]
        var t = Self.task("t_r", "p_a", status: "ready")
        t["fromMessageId"] = "r4"
        tasks.append(t)
        raw["tasks"] = tasks
        var msgs = raw["messages"] as! [[String: Any]]
        msgs.append(["id": "c_r", "projectId": "p_a", "role": "card", "text": "Task", "cardTaskId": "t_r", "at": 24.5])
        raw["messages"] = msgs
        let store = AppStore()
        store.preview(try snapshot(raw))
        let slice = store.index.chat("p:p_a")
        XCTAssertEqual(slice.threadsUnder["r4"], ["t_r"])
        let old = Set(slice.messages.filter { m in
            guard m.role == "user" || m.role == "assistant", let from = BotThreads.askedBy(slice.messages, m.id) else { return false }
            return slice.threadsUnder[from.id] == nil
        }.map(\.id))
        let now = BotThreads.threadable(slice.messages, under: slice.threadsUnder)
        XCTAssertEqual(now, old)
        XCTAssertFalse(now.contains("r4"), "r4 already has a thread")
        XCTAssertFalse(now.contains("r5"), "r5 answers r4")
        XCTAssertTrue(now.contains("r6"))
    }

    /// A chat's look from the index is the layout the chat used to work out on the main thread, for the chats opened.
    func testAChatsLookMatchesTheLayoutItReplaces() throws {
        let snap = try crew(after: .sibling, 3)
        let c = StateIndex.compute(snap, looks: ["t:t_a2", "p:p_a", "th_1"])
        XCTAssertNil(StateIndex.compute(snap).chatLooks["t:t_a2"], "only for chats you opened")
        let task = try XCTUnwrap(c.chatLooks["t:t_a2"])
        XCTAssertEqual(task, ChatLook.make(c.chatMessages["t:t_a2"] ?? [], busy: true))
        XCTAssertTrue(task.runAtEnd)
        let raw = c.chatMessages["p:p_a"] ?? []
        let bot = try XCTUnwrap(c.chatLooks["p:p_a"])
        let folded = ProgressNotes.layout(raw, busy: true)
        let rows = ChatTurns.arrange(folded.shown)
        XCTAssertEqual(bot.rows, rows)
        XCTAssertEqual(bot.stamps, Set(rows.indices.filter { Stamp.before(rows, $0) != nil }.map { rows[$0].id }))
        XCTAssertEqual(bot.heads, Feed.heads(rows, stamps: Set(rows.indices.filter { Stamp.before(rows, $0) != nil })))
        XCTAssertEqual(bot.openCard, ChoiceCards.open(in: rows))
        XCTAssertEqual(bot.latest, "r11", "the last thing said is a reply")
        XCTAssertEqual(bot.lastReply, "r11")
        XCTAssertEqual(bot.threadable, BotThreads.threadable(raw, under: c.chatThreads["p:p_a"] ?? [:]))
        XCTAssertNotNil(c.threads["th_1"]?.look, "threads in the same list still get theirs")
    }

    /// Review of P03: a chat opened while an update was worked out without it still gets that update's messages.
    func testAChatOpenedMidUpdateCatchesUp() async throws {
        let store = AppStore()
        store.preview(try snapshot(Self.crew))
        let next = try crew(after: .sibling, 4)
        let computed = StateIndex.compute(next)  // worked out before the chat was opened: no look for it
        _ = store.chatLook("t:t_a2")
        try await Task.sleep(for: .milliseconds(300))
        store.show(next, computed)
        try await Task.sleep(for: .milliseconds(300))
        let run = store.index.chat("t:t_a2").look?.rows.last { $0.role == "run" }?.run
        XCTAssertEqual(run?.phases.last?.steps.count, 5, "the look has the update's run, not the one before")
    }

    /// Review of P03: only the last few chats opened are laid out with each update; a gone one keeps no look.
    func testOnlyTheLastFewChatsAreWatched() throws {
        let store = AppStore()
        store.preview(try snapshot(Self.crew))
        let keys = (0..<(StateIndex.chatsKept + 1)).map { "t:x\($0)" }
        for k in keys { store.index.watch(chat: k) }
        XCTAssertFalse(store.index.watching.contains(keys[0]), "the one opened longest ago is let go")
        XCTAssertTrue(store.index.watching.contains(keys.last!))
        store.index.watch(chat: "t:t_a2")
        store.preview(try snapshot(Self.crew))
        XCTAssertNotNil(store.index.chat("t:t_a2").look)
        XCTAssertNil(store.index.chat(keys.last!).look, "no task, no look")
        store.index.clear()
        XCTAssertNil(store.index.chat("t:t_a2").look, "cleared on sign-out")
        XCTAssertTrue(store.index.watchedChats.isEmpty)
    }

    /// A working task's own steps: only its run row draws, and the layout comes from the index (P03).
    func testATaskStepDrawsOnlyItsRunRow() async throws {
        let drawn = try await redraws(NavigationStack { TaskView(id: "t_a2") }, on: .sibling)
        XCTAssertLessThanOrEqual(drawn["MessageRow"] ?? 0, 5, "rows drew again on the task's steps: \(drawn)")
        XCTAssertNil(drawn["TaskView"], "the screen around the chat drew again: \(drawn)")
        XCTAssertEqual(drawn["ChatLayoutOnMain"] ?? 0, 0, "the chat was laid out on the main thread: \(drawn)")
    }

    /// Another bot's lead at work leaves a bot's chat and a task chat alone (P04).
    func testAnotherBotsLeadStepLeavesChatsAlone() async throws {
        let bot = try await redraws(NavigationStack { ProjectView(id: "p_a") }, on: .leadOfB)
        XCTAssertEqual(bot, [:], "bot B's lead redrew bot A's chat")
        let task = try await redraws(NavigationStack { TaskView(id: "t_a") }, on: .leadOfB)
        XCTAssertEqual(task, [:], "bot B's lead redrew bot A's task chat")
    }

    /// A sibling task at work leaves a task chat alone (P04).
    func testASiblingTasksStepLeavesATaskChatAlone() async throws {
        let drawn = try await redraws(NavigationStack { TaskView(id: "t_a") }, on: .sibling)
        XCTAssertEqual(drawn, [:], "task t_a2's steps redrew task t_a")
    }

    /// Home and its Tasks board stay still while a task steps without changing status (P14).
    func testATaskStepLeavesHomeAlone() async throws {
        let home = try await redraws(HomeView(), on: .taskOfB)
        XCTAssertEqual(home, [:], "a task's step redrew Home")
        let board = try await redraws(NavigationStack { GlobalBoardView(filter: .constant(nil)) { _ in } }, on: .taskOfB)
        XCTAssertEqual(board, [:], "a task's step redrew the Tasks board")
    }

    /// The board's list places tasks as the tasks themselves did, and a step leaves it as it was (P14).
    func testTheBoardsListMatchesTheTasks() throws {
        let store = AppStore()
        store.preview(try snapshot(Self.crew))
        let tasks = store.index.ownTasks
        let board = store.index.board
        XCTAssertEqual(TaskSheetLook.groups(board), TaskSheetLook.groups(tasks))
        XCTAssertEqual(TaskSheetLook.resolved(board), TaskSheetLook.resolved(tasks))
        XCTAssertEqual(TaskSheetLook.openCount(board), TaskSheetLook.openCount(tasks))
        XCTAssertEqual(TaskSheetLook.counts(statuses: store.index.project("p_a").ownStatuses), TaskSheetLook.counts(store.index.project("p_a").ownTasks))
        var told = false
        withObservationTracking { _ = store.index.board; _ = store.index.project("p_b").ownStatuses } onChange: { told = true }
        store.preview(try crew(after: .taskOfB, 1))
        XCTAssertFalse(told, "a step that changes no status left the board's list alone")
    }

    /// An open Search runs again when what it reads changes, not on a task's step (P09).
    func testSearchRunsAgainOnlyWhenWhatItReadsChanges() throws {
        let store = AppStore()
        store.preview(try snapshot(Self.crew))
        let rev = store.index.searchRev
        store.preview(try crew(after: .taskOfB, 2))
        store.preview(try crew(after: .sibling, 2))
        XCTAssertEqual(store.index.searchRev, rev, "steps change nothing Search reads")
        var raw = Self.crew
        var msgs = raw["messages"] as! [[String: Any]]
        msgs[4]["text"] = "**Done.** The page is ready, and more."
        raw["messages"] = msgs
        store.preview(try snapshot(raw))
        XCTAssertNotEqual(store.index.searchRev, rev, "a reply that grew can match now")
    }

    /// The board still moves a task when its status changes.
    func testTheBoardTakesAStatusChange() async throws {
        let store = AppStore()
        store.preview(try snapshot(Self.crew))
        Redraws.on = true
        defer { Redraws.on = false }
        let w = try window(NavigationStack { GlobalBoardView(filter: .constant(nil)) { _ in } }, store)
        try await Task.sleep(for: .seconds(1.2))
        Redraws.reset()
        var raw = Self.crew
        var tasks = raw["tasks"] as! [[String: Any]]
        tasks[1]["status"] = "ready"
        tasks[1]["busy"] = false
        raw["tasks"] = tasks
        store.preview(try snapshot(raw))
        w.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(200))
        w.isHidden = true
        XCTAssertGreaterThanOrEqual(Redraws.counts["GlobalBoardView"] ?? 0, 1, "the board took the new status")
    }

    /// A long thread opens with its latest page drawn, not every reply (P11).
    func testALongThreadOpensWithItsLatestPage() async throws {
        var raw = Self.base
        var msgs = raw["messages"] as! [[String: Any]]
        for i in 0..<80 {
            msgs.append(["id": "x\(i)", "projectId": "g_1", "groupId": "g_1", "threadId": "th_1", "botId": "p_a", "role": "assistant", "text": "Reply \(i). " + String(repeating: "A line of words that wraps on a phone. ", count: 6), "at": 20.0 + Double(i)])
        }
        raw["messages"] = msgs
        let store = AppStore()
        store.preview(try snapshot(raw))
        Redraws.on = true
        defer { Redraws.on = false }
        Redraws.reset()
        let w = try window(NavigationStack { ThreadView(id: "th_1") }, store)
        try await Task.sleep(for: .seconds(1.2))
        w.isHidden = true
        let rows = Redraws.counts.keys.filter { $0.hasPrefix("ThreadRow#") }.count
        print("SMOOTH long thread of 83 opened drawing \(rows) different rows")
        XCTAssertGreaterThan(rows, 0)
        // The latest page, and older ones only while the top of what's drawn is within a screen or so (ChatWindow.ahead).
        XCTAssertLessThanOrEqual(rows, ChatWindow.most * 3, "drew more than the pages near the end")
        XCTAssertLessThan(rows, 83, "drew the whole thread")
    }

    /// A new reply in a thread draws its own row, not the replies already there.
    func testANewThreadReplyDrawsOnlyItsOwnRow() async throws {
        let store = AppStore()
        store.preview(try snapshot(Self.base))
        Redraws.on = true
        defer { Redraws.on = false }
        let w = try window(NavigationStack { ThreadView(id: "th_1") }, store)
        try await Task.sleep(for: .seconds(1.2))
        Redraws.reset()
        var raw = Self.base
        var msgs = raw["messages"] as! [[String: Any]]
        msgs.append(["id": "m10", "projectId": "g_1", "groupId": "g_1", "threadId": "th_1", "botId": "p_a", "role": "assistant", "text": "One more thing.", "at": 19.0])
        raw["messages"] = msgs
        store.preview(try snapshot(raw))
        w.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(300))
        w.isHidden = true
        XCTAssertGreaterThanOrEqual(Redraws.counts["ThreadView"] ?? 0, 1, "the thread took the new reply")
        // The new row, and the reply before it (it stops being its bot's latest). The first two stay as drawn.
        XCTAssertLessThanOrEqual(Redraws.counts["ThreadRow"] ?? 0, 2, "replies already there drew again: \(Redraws.counts)")
    }

    // MARK: What the store tells

    /// Reading one task, bot, thread or chat is told only about that one.
    func testReadingOneThingIsToldOnlyAboutThatThing() throws {
        let store = AppStore()
        store.preview(try snapshot(Self.base))
        func told(_ read: () -> Void) throws -> Bool {
            var fired = false
            withObservationTracking(read) { fired = true }
            store.preview(try afterStepOfB(7))
            store.preview(try snapshot(Self.base))
            return fired
        }
        XCTAssertFalse(try told { _ = store.task("t_a") }, "task A was told about task B")
        XCTAssertFalse(try told { _ = store.project("p_a") })
        XCTAssertFalse(try told { _ = store.thread("th_1"); _ = store.group("g_1") })
        XCTAssertFalse(try told { _ = store.index.chat("t:t_a").messages; _ = store.index.chat("p:p_a").messages })
        XCTAssertFalse(try told { _ = store.index.thread("th_1").messages; _ = store.index.task("t_a").made })
        XCTAssertFalse(try told { _ = store.live.projects; _ = store.live.prs; _ = store.live.notes; _ = store.live.threads; _ = store.sideRows })
        XCTAssertFalse(try told { _ = store.loaded; _ = store.keptAt; _ = store.reach })
        XCTAssertTrue(try told { _ = store.task("t_b") }, "task B is told about its own step")
        XCTAssertTrue(try told { _ = store.index.chat("t:t_b").messages })
        XCTAssertTrue(try told { _ = store.everything }, "Search reads everything")
    }

    /// What the cards read from the index matches the rules they used on the whole state.
    func testTaskAndThreadPartsMatchTheWholeState() throws {
        var raw = Self.base
        raw["prs"] = [
            ["id": "pr1", "taskId": "t_th", "folderName": "app", "number": 2, "url": "https://x/2", "state": "merged"],
            ["id": "pr2", "taskId": "t_a", "alsoTasks": ["t_th"], "folderName": "app", "number": 1, "url": "https://x/1", "state": "open"],
            ["id": "pr3", "taskId": "t_th", "folderName": "app", "number": 3, "url": "https://x/3", "state": "closed"],
        ]
        let snap = try snapshot(raw)
        let store = AppStore()
        store.preview(snap)
        let th = try XCTUnwrap(snap.threads.first)
        XCTAssertEqual(store.index.thread("th_1").prs.map(\.id), Groups.prs(th, tasks: snap.tasks, prs: snap.prs).map(\.id))
        XCTAssertEqual(store.index.thread("th_1").prs.map(\.id), ["pr2", "pr1"], "open first, closed left out")
        XCTAssertEqual(store.bots(in: "th_1").map(\.id), Groups.botsIn(th, messages: snap.messages, tasks: snap.tasks, projects: snap.projects).map(\.id))
        XCTAssertEqual(store.prs(of: "t_a").map(\.id), ["pr2"])
        let made = store.index.task("t_a").made
        XCTAssertEqual(made.replies, 1)
        XCTAssertEqual(made.lastReplyAt, 14)
        XCTAssertEqual(made.chars, "Design the page".count + "**Done.** The page is ready.".count)
        XCTAssertEqual(store.index.group("g_1").posts.map(\.id), ["th_1"])
        // A thread's look is the same whether it is worked out alone, as it first opens, or with everything else.
        let alone = try XCTUnwrap(StateIndex.look(of: "th_1", in: snap))
        XCTAssertEqual(alone, StateIndex.compute(snap, looks: ["th_1"]).threads["th_1"]?.look)
        XCTAssertEqual(alone.msgs.map(\.id), ["m7", "m8", "m9"])
        XCTAssertEqual(alone.mentionNames, ["Designer"])
        XCTAssertNil(StateIndex.compute(snap).threads["th_1"]?.look, "only for threads you opened")
        XCTAssertEqual(store.members(snap.groups[0]).map(\.id), ["p_a"])
    }

    /// Looking only at the parts found changed off the main thread ends in the same place as looking at everything.
    func testApplyingOnlyWhatChangedMatchesApplyingEverything() throws {
        let a = try snapshot(Self.base)
        var raw = Self.base
        var msgs = raw["messages"] as! [[String: Any]]
        msgs.append(["id": "m10", "projectId": "g_1", "groupId": "g_1", "threadId": "th_1", "botId": "p_a", "role": "assistant", "text": "One more thing.", "at": 19.0])
        msgs.removeAll { $0["id"] as? String == "m5" }
        raw["messages"] = msgs
        var tasks = raw["tasks"] as! [[String: Any]]
        tasks.remove(at: 1)
        raw["tasks"] = tasks
        let b = try snapshot(raw)
        let whole = AppStore(), part = AppStore()
        whole.preview(a)
        whole.preview(b)
        part.preview(a)
        let next = StateIndex.compute(b)
        let touched = StateIndex.touched(from: try XCTUnwrap(part.index.last), to: next, base: part.index.generation)
        XCTAssertEqual(touched.threads, ["th_1"])
        XCTAssertEqual(touched.chats, ["t:t_a"])
        XCTAssertTrue(touched.gone, "task B and its chat are gone")
        part.show(b, next, touched: touched)
        for key in ["p:p_a", "t:t_a", "t:t_b"] {
            XCTAssertEqual(part.index.chat(key).messages, whole.index.chat(key).messages, key)
        }
        XCTAssertEqual(part.index.thread("th_1").messages, whole.index.thread("th_1").messages)
        XCTAssertEqual(part.index.thread("th_1").messages.last?.id, "m10")
        XCTAssertNil(part.task("t_b"))
        XCTAssertEqual(part.index.ownTasks, whole.index.ownTasks)
        XCTAssertEqual(part.index.task("t_a").made, whole.index.task("t_a").made)
        // Worked out against an index that is no longer the one in place: everything is looked at instead.
        let stale = StateIndex.Touched(base: part.index.generation - 1)
        part.show(a, StateIndex.compute(a), touched: stale)
        XCTAssertNotNil(part.task("t_b"), "a stale list of changes is not trusted")
    }

    // MARK: The rule in the code

    /// No screen reads the whole state: `store.snap` isn't watched (a screen that read it would never update), and
    /// `store.everything` redraws on every update, so it is for Search alone.
    func testNoScreenReadsTheWholeState() throws {
        let ui = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Sources/UI")
        let files = try FileManager.default.contentsOfDirectory(at: ui, includingPropertiesForKeys: nil).filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 20, "found the screens' source")
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
            XCTAssertFalse(text.contains("store.snap"), "\(file.lastPathComponent) reads store.snap: read store.index or store.live instead")
            if file.lastPathComponent != "SearchView.swift" {
                XCTAssertFalse(text.contains("store.everything"), "\(file.lastPathComponent) reads store.everything, which redraws on every update")
            }
        }
    }

    // MARK: Your own data

    private final class Gaps: NSObject {
        private var link: CADisplayLink?
        private var last: CFTimeInterval = 0
        private(set) var all: [Double] = []
        func start() {
            link = CADisplayLink(target: self, selector: #selector(tick))
            link?.add(to: .main, forMode: .common)
        }
        @objc private func tick(_ l: CADisplayLink) {
            if last > 0 { all.append((l.timestamp - last) * 1000) }
            last = l.timestamp
        }
        func stop() { link?.invalidate() }
        var line: String {
            let s = all.sorted()
            guard !s.isEmpty else { return "no frames" }
            return "frames \(s.count), p95 \(Int(s[min(s.count - 1, s.count * 95 / 100)])) ms, worst \(Int(s.last!)) ms, over 25 ms: \(s.filter { $0 > 25 }.count)"
        }
    }

    /// Times each screen on a copy of the Mac's state.json: what one update costs the main thread, and the frames
    /// dropped at ten updates a second, for a bot elsewhere and for the screen's own bot. Prints lines starting SMOOTH.
    func testTimesYourOwnState() async throws {
        guard let path = ProcessInfo.processInfo.environment["SURFERS_STATE"], !path.isEmpty else {
            throw XCTSkip("set TEST_RUNNER_SURFERS_STATE to a copy of the Mac's state.json")
        }
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        let snap = try JSONDecoder().decode(Snapshot.self, from: data)
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let first = StateIndex.compute(snap)
        var perTask: [String: Int] = [:], perLead: [String: Int] = [:]
        for m in snap.messages {
            if let t = m.taskId { perTask[t, default: 0] += 1 } else if (m.threadId ?? "").isEmpty { perLead[m.projectId, default: 0] += 1 }
        }
        let own = Set(snap.tasks.filter { $0.threadId == nil }.map(\.id))
        let task = try XCTUnwrap(perTask.filter { own.contains($0.key) }.max { $0.value < $1.value }?.key)
        let project = try XCTUnwrap(perLead.max { $0.value < $1.value }?.key)
        let thread = try XCTUnwrap(first.threads.max { $0.value.messages.count < $1.value.messages.count })
        let taskProject = snap.tasks.first { $0.id == task }?.projectId
        let other = try XCTUnwrap(snap.tasks.first { $0.projectId != project && $0.projectId != taskProject && $0.threadId != thread.key && $0.id != task }?.id)
        print("SMOOTH \(data.count / 1024) KB, \(snap.messages.count) messages, \(snap.tasks.count) tasks")

        func time<V: View>(_ name: String, ticking: String, _ view: V) async throws {
            let tasks = try XCTUnwrap(raw["tasks"] as? [[String: Any]])
            var t = try XCTUnwrap(tasks.first { $0["id"] as? String == ticking })
            var runMsg = (raw["messages"] as? [[String: Any]])?.last { $0["taskId"] as? String == ticking && $0["role"] as? String == "run" }
            let long = ProcessInfo.processInfo.environment["SURFERS_LONG"] == name
            let deltas: [StateDeltaResponse] = try (0..<(long ? 600 : 55)).map { i in
                t["line"] = "Reading file \(i).swift"
                var cols: [String: Any] = ["tasks": ["upsert": [t]]]
                if var m = runMsg, var run = m["run"] as? [String: Any], var phases = run["phases"] as? [[String: Any]], !phases.isEmpty {
                    phases[phases.count - 1]["steps"] = (phases[phases.count - 1]["steps"] as? [Any] ?? []) + ["Read file \(i).swift"]
                    run["phases"] = phases
                    m["run"] = run
                    runMsg = m
                    cols["messages"] = ["upsert": [m]]
                }
                let body: [String: Any] = ["full": false, "cursor": "e:\(i + 1)", "collections": cols]
                return try JSONDecoder().decode(StateDeltaResponse.self, from: JSONSerialization.data(withJSONObject: body))
            }
            let store = AppStore()
            store.show(snap, first)
            let w = try window(view, store)
            try await Task.sleep(for: .seconds(2.5))
            var cur = snap
            var main: [Double] = []
            Redraws.on = true
            Redraws.reset()
            defer { Redraws.on = false }
            for i in 0..<(long ? 570 : 25) {
                let next = cur.applying(deltas[i])
                let computed = StateIndex.compute(next, looks: store.index.watching)
                let touched = store.index.last.map { StateIndex.touched(from: $0, to: computed, base: store.index.generation) }
                let at = CACurrentMediaTime()
                store.show(next, computed, touched: touched)
                w.layoutIfNeeded()
                CATransaction.flush()
                main.append((CACurrentMediaTime() - at) * 1000)
                cur = next
                try await Task.sleep(for: .milliseconds(long ? 5 : 60))
            }
            let drawn = Redraws.counts.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", ")
            print("SMOOTH [\(name)] drew again over 25 updates: \(drawn.isEmpty ? "nothing" : drawn)")
            let gaps = Gaps()
            gaps.start()
            for i in (long ? 570 : 25)..<(long ? 600 : 55) {
                let base = cur
                let d = deltas[i]
                let looks = store.index.watching
                let before = store.index.last
                let generation = store.index.generation
                let out = await Task.detached(priority: .userInitiated) { () -> (Snapshot, StateIndex.Computed, StateIndex.Touched?) in
                    let n = base.applying(d)
                    let c = StateIndex.compute(n, looks: looks)
                    return (n, c, before.map { StateIndex.touched(from: $0, to: c, base: generation) })
                }.value
                store.show(out.0, out.1, touched: out.2)
                cur = out.0
                try await Task.sleep(for: .milliseconds(100))
            }
            gaps.stop()
            w.isHidden = true
            main.sort()
            print(String(format: "SMOOTH [%@] main thread per update: median %.1f ms, worst %.1f ms; at 10 updates a second: %@", name, main[main.count / 2], main.last ?? 0, gaps.line))
        }

        func ms(_ work: () -> Void) -> String {
            let at = CACurrentMediaTime()
            for _ in 0..<10 { work() }
            return String(format: "%.2f ms", (CACurrentMediaTime() - at) * 100)
        }
        let chat = first.chatMessages["t:" + task] ?? []
        print("SMOOTH parts, task chat of \(chat.count): notes \(ms { _ = ProgressNotes.layout(chat, busy: true) }), arrange \(ms { _ = ChatTurns.arrange(chat) }), stamps \(ms { _ = Set(chat.indices.filter { Stamp.before(chat, $0) != nil }) }), heads \(ms { _ = Feed.heads(chat, stamps: []) }), next \(ms { _ = NextCard.place(chat) }), choice \(ms { _ = ChoiceCards.open(in: chat) })")
        let tm = thread.value.messages.filter { !$0.isProgressNote }
        let tt = thread.value.tasks
        let th = thread.value.thread
        print("SMOOTH parts, thread of \(tm.count): layout \(ms { _ = Groups.layout(th, messages: tm, tasks: tt) }), next \(ms { _ = Groups.next(th, messages: tm, tasks: tt, bots: snap.projects) }), status \(ms { _ = Groups.status(th, tt) }), filter \(ms { _ = thread.value.messages.filter { !$0.isProgressNote } }), compute index \(ms { _ = StateIndex.compute(snap) }), apply same index \(ms { AppStore().index.apply(first) })")
        if let only = ProcessInfo.processInfo.environment["SURFERS_LONG"], !only.isEmpty {
            if only.hasPrefix("group"), let mine = thread.value.tasks.last?.id { try await time(only, ticking: mine, NavigationStack { ThreadView(id: thread.key) }) }
            if only.hasPrefix("task") { try await time(only, ticking: task, NavigationStack { TaskView(id: task) }) }
            return
        }
        try await time("task chat, another bot working", ticking: other, NavigationStack { TaskView(id: task) })
        try await time("task chat, its own bot working", ticking: task, NavigationStack { TaskView(id: task) })
        try await time("bot chat, another bot working", ticking: other, NavigationStack { ProjectView(id: project) })
        try await time("group thread, another bot working", ticking: other, NavigationStack { ThreadView(id: thread.key) })
        if let mine = thread.value.tasks.last?.id {
            try await time("group thread, its own bot working", ticking: mine, NavigationStack { ThreadView(id: thread.key) })
        }
        try await time("home, another bot working", ticking: other, HomeView())
    }
}
