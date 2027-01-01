import XCTest
@testable import Surfers

/// Work on the Lock Screen: which work it shows when you leave the app, what it says, and that what comes through the
/// relay is only "step 2 of 3".
@MainActor
final class LockWorkTests: XCTestCase {
    private func run(_ states: [String], live: Bool = true, auto: Bool = false, startedAt: Double = 500) -> [String: Any] {
        ["live": live, "startedAt": startedAt, "phases": states.map { ["title": "A step", "state": $0, "steps": [], "auto": auto] as [String: Any] }]
    }

    private func message(_ id: String, project: String = "shop", task: String? = nil, run: [String: Any]) -> [String: Any] {
        var m: [String: Any] = ["id": id, "projectId": project, "role": "run", "text": "", "at": 1, "run": run]
        if let task { m["taskId"] = task }
        return m
    }

    private func task(_ id: String, project: String = "shop", status: String = "working", at: Double = 100, thread: String? = nil, asked: String? = nil) -> [String: Any] {
        var t: [String: Any] = ["id": id, "projectId": project, "title": "Basket on small phones", "brief": "", "model": "", "effort": "medium", "status": status,
                                "busy": status == "working", "line": "", "createdAt": at, "updatedAt": at]
        if let thread { t["threadId"] = thread }
        if let asked { t["fromMessageId"] = asked }
        return t
    }

    /// Garden shop has a repo, Trips has none (one conversation), and both are in the group Weekend.
    private func store(busy: [String] = [], tasks: [[String: Any]] = [], messages: [[String: Any]] = [], threads: [[String: Any]] = []) -> AppStore {
        func project(_ id: String, _ name: String, _ avatar: String, repo: Bool) -> [String: Any] {
            ["id": id, "kind": "bot", "name": name, "face": "k", "avatar": avatar, "leadBusy": busy.contains(id), "lastActivity": 1, "lastLine": "", "seenAt": 9,
             "folders": repo ? [["id": "f", "name": "shop", "path": "/shop", "isGit": true]] : []]
        }
        let store = AppStore()
        store.preview(BigChat.snapshot([
            "projects": [project("shop", "Garden shop", "orange-tabby", repo: true), project("trips", "Trips", "calico", repo: false)],
            "groups": [["id": "g1", "name": "Weekend", "members": ["trips", "shop"]]],
            "threads": threads, "tasks": tasks, "messages": messages,
        ]))
        return store
    }

    // MARK: What it says

    func testTheLineSaysWhoAndHowFar() {
        let work = WorkActivity(key: "task:t1", title: "Basket on small phones", crew: "Garden shop", face: "orange-tabby", since: .now, desktop: "Mac")
        XCTAssertEqual(work.line(.init(step: 2, of: 3)), "Garden shop, step 2 of 3")
        XCTAssertEqual(work.line(.init()), "Garden shop, working")
        XCTAssertEqual(work.line(.init(state: "needs")), "Garden shop needs you")
        XCTAssertEqual(work.line(.init(state: "ready", took: 142)), "Garden shop, ready to look at")
        XCTAssertEqual(work.line(.init(state: "stopped")), "Garden shop, stopped")
        XCTAssertEqual(work.line(.init(step: 2, of: 3), stale: true), "Garden shop, no word from your Mac")
        // A newer Mac's word for something: still going, as far as this phone knows.
        XCTAssertEqual(work.line(.init(state: "checking")), "Garden shop, working")
        // Over is over, however long ago.
        XCTAssertEqual(work.line(.init(state: "done"), stale: true), "Garden shop, done")
        let chat = WorkActivity(key: "lead:trips", title: "Trips", crew: "", face: "calico", since: .now, desktop: "PC")
        XCTAssertEqual(chat.line(.init(step: 1, of: 2)), "Step 1 of 2")
        XCTAssertEqual(chat.line(.init(state: "needs")), "Needs you")
        XCTAssertEqual(chat.line(.init(state: "done")), "Answered")
        XCTAssertEqual(chat.line(.init(), stale: true), "No word from your PC")
        XCTAssertEqual([0, 9, 142, 3600, 3729].map(WorkActivity.clock), ["0:00", "0:09", "2:22", "1:00:00", "1:02:09"])
    }

    func testAPushIsReadAsTheRelaySendsIt() throws {
        func read(_ json: String) throws -> WorkActivity.ContentState { try JSONDecoder().decode(WorkActivity.ContentState.self, from: Data(json.utf8)) }
        let step = try read(#"{"state":"working","step":2,"of":3}"#)
        XCTAssertEqual(step.steps, .init(at: 2, of: 3))
        XCTAssertEqual(try XCTUnwrap(step.steps).part, 1.45 / 3, accuracy: 0.001)
        let end = try read(#"{"state":"ready","took":142}"#)
        XCTAssertTrue(end.over)
        XCTAssertNil(end.steps)
        // Numbers that make no sense draw no bar.
        XCTAssertNil(try read(#"{"state":"working","step":4,"of":3}"#).steps)
        XCTAssertNil(try read(#"{"state":"working","step":0,"of":0}"#).steps)
        XCTAssertNil(try read(#"{"state":"needs","step":1,"of":3}"#).steps)
    }

    /// The same counting as the Mac's (stepsOf, app/test/live-work.test.ts).
    func testStepsAreCountedFromThePlan() throws {
        func steps(_ r: [String: Any]) throws -> WorkActivity.Steps? { LockWork.state(try JSONDecoder().decode(Run.self, from: BigChat.json(r))).steps }
        XCTAssertEqual(try steps(run(["done", "live", "todo"])), .init(at: 2, of: 3))
        XCTAssertEqual(try steps(run(["done", "done", "done"])), .init(at: 3, of: 3))
        XCTAssertNil(try steps(run(["done", "live"], live: false)))
        XCTAssertNil(try steps(run(["done", "live"], auto: true)))
        XCTAssertNil(LockWork.state(nil).steps)
    }

    // MARK: Which work

    func testATaskInFrontIsWhatYouWaitFor() {
        let s = store(tasks: [task("t1")], messages: [message("m1", task: "t1", run: run(["done", "live", "todo"]))])
        s.onScreen = "t:t1"
        XCTAssertEqual(s.workToShow, LockWork(key: "task:t1", title: "Basket on small phones", crew: "Garden shop", face: "orange-tabby", since: 500, now: .init(step: 2, of: 3)))
        // Waiting on you is still going on. Ready and done are not.
        XCTAssertEqual(store(tasks: [task("t1", status: "needs")]).lockWork("task:t1")?.now, .init(state: "needs"))
        XCTAssertNil(store(tasks: [task("t1", status: "ready")]).lockWork("task:t1"))
        XCTAssertNil(store(tasks: [task("t1", status: "done")]).lockWork("task:t1"))
    }

    func testACrewChatShowsTheCrewMemberFirstThenItsNewestTask() {
        let tasks = [task("t1", at: 100), task("t2", at: 200)]
        let s = store(tasks: tasks)
        s.onScreen = "p:shop"
        XCTAssertEqual(s.workToShow?.key, "task:t2")
        let busy = store(busy: ["shop"], tasks: tasks, messages: [message("m1", run: run(["live", "todo"])), message("m2", task: "t1", run: run(["done", "live", "todo"]))])
        busy.onScreen = "p:shop"
        XCTAssertEqual(busy.workToShow, LockWork(key: "lead:shop", title: "Garden shop", face: "orange-tabby", since: 500, now: .init(step: 1, of: 2)))
        // Nothing going on: nothing to show.
        let quiet = store()
        quiet.onScreen = "p:shop"
        XCTAssertNil(quiet.workToShow)
    }

    /// A crew member with no repo is one conversation: its work has no name you have seen, so the chat itself shows.
    func testAPlainChatIsNamedAfterTheCrewMember() {
        let s = store(tasks: [task("t1", project: "trips", asked: "m0")], messages: [message("m1", project: "trips", task: "t1", run: run(["done", "live"]))])
        s.onScreen = "p:trips"
        XCTAssertEqual(s.workToShow, LockWork(key: "lead:trips", title: "Trips", face: "calico", since: 500, now: .init(step: 2, of: 2)))
        XCTAssertEqual(s.lockWork("task:t1")?.key, "lead:trips")
    }

    func testTheChatYouWroteInLastCountsWhenTheOneInFrontIsQuiet() {
        let s = store(tasks: [task("t1")])
        s.onScreen = "p:trips"
        XCTAssertNil(s.workToShow, "work you didn't ask about isn't put on your Lock Screen")
        s.lastAsked = "task:t1"
        XCTAssertEqual(s.workToShow?.key, "task:t1")
    }

    /// The crew member answered and went on with it as a task: that is what you wait for. Another task of its isn't.
    func testWorkItStartedForYouCounts() {
        let asked: [String: Any] = ["id": "m0", "projectId": "shop", "role": "user", "text": "Fix the basket", "at": 150]
        let s = store(tasks: [task("t1", at: 100), task("t2", at: 200)], messages: [asked, message("m2", task: "t2", run: run(["done", "live", "todo"]))])
        s.onScreen = "p:trips"
        s.lastAsked = "lead:shop"
        XCTAssertEqual(s.workToShow?.key, "task:t2")
        XCTAssertNil(store(tasks: [task("t1", at: 100)], messages: [asked]).lockWork("lead:shop"))
    }

    /// On the Lock Screen as the crew member, it stays there for as long as the Mac says so (workLook).
    func testWhatIsThereStaysWhileItGoesOn() {
        XCTAssertNotNil(store(busy: ["shop"]).lockWork("lead:shop", since: 150))
        let going = store(tasks: [task("t2", at: 200)], messages: [message("m2", task: "t2", run: run(["done", "live", "todo"]))])
        XCTAssertEqual(going.lockWork("lead:shop", since: 150)?.now, .init(step: 2, of: 3))
        XCTAssertEqual(going.lockWork("lead:shop", since: 150)?.key, "lead:shop")
        XCTAssertEqual(store(tasks: [task("t2", status: "needs", at: 200)]).lockWork("lead:shop", since: 150)?.now, .init(state: "needs"))
        XCTAssertNil(store(tasks: [task("t1", at: 100)]).lockWork("lead:shop", since: 150), "from before")
        XCTAssertNil(store(tasks: [task("t2", status: "ready", at: 200)]).lockWork("lead:shop", since: 150))
        // Stopped by you: over, as its own task and as the crew member's work.
        var stopped = task("t2", status: "needs", at: 200)
        stopped["question"] = ["id": "q", "kind": "error", "text": "You stopped this task.", "options": ["Continue"]]
        XCTAssertNil(store(tasks: [stopped]).lockWork("lead:shop", since: 150))
        XCTAssertNil(store(tasks: [stopped]).lockWork("task:t2", since: 150))
        // It asks you something itself. What it asked before this work isn't about it.
        func choice(at: Double) -> [[String: Any]] { [["id": "m3", "projectId": "shop", "role": "assistant", "text": "> [!CHOOSE] Which one?\n> - Blue\n> - Green", "at": at]] }
        XCTAssertEqual(store(messages: choice(at: 300)).lockWork("lead:shop", since: 150)?.now, .init(state: "needs"))
        XCTAssertNil(store(messages: choice(at: 100)).lockWork("lead:shop", since: 150))
    }

    func testAThreadShowsItsPlan() {
        let thread: [String: Any] = ["id": "th1", "groupId": "g1", "title": "What will Kyoto cost?", "createdAt": 1, "lastActivity": 5]
        let s = store(tasks: [task("t1", project: "trips", thread: "th1")], messages: [message("m1", project: "trips", task: "t1", run: run(["done", "live", "todo"]))], threads: [thread])
        s.onScreen = "p:g1"
        XCTAssertEqual(s.workToShow?.key, "thread:th1")
        XCTAssertEqual(s.workToShow?.title, "What will Kyoto cost?")
        XCTAssertEqual(s.workToShow?.crew, "Weekend")
        XCTAssertEqual(s.workToShow?.face, "calico")
        s.onScreen = nil
        s.openThread = "th1"
        XCTAssertEqual(s.workToShow?.key, "thread:th1")
    }

    // MARK: Where a tap goes

    func testATapOpensItsChatAndNothingElseDoes() throws {
        for key in ["task:t_0b1-c", "lead:shop", "thread:th_1"] { XCTAssertEqual(WorkLink.key(try XCTUnwrap(WorkLink.url(key))), key) }
        for bad in ["surfers://catchup", "surfers://work/project/shop", "surfers://work/task", "surfers://work/task/a%2Fb", "surfers://work/task/t1/x", "https://work/task/t1"] {
            XCTAssertNil(WorkLink.key(try XCTUnwrap(URL(string: bad))), bad)
        }
        let thread: [String: Any] = ["id": "th1", "groupId": "g1", "title": "Kyoto", "createdAt": 1, "lastActivity": 5]
        let s = store(tasks: [task("t1"), task("t2", project: "trips", asked: "m0"), task("t3", project: "trips", thread: "th1")], threads: [thread])
        XCTAssertEqual(s.path(toWork: "task:t1"), [.project("shop"), .task("t1")])
        XCTAssertEqual(s.path(toWork: "task:t2"), [.project("trips")])
        XCTAssertEqual(s.path(toWork: "task:t3"), [.group("g1"), .thread("th1")])
        XCTAssertEqual(s.path(toWork: "thread:th1"), [.group("g1"), .thread("th1")])
        XCTAssertEqual(s.path(toWork: "lead:shop"), [.project("shop")])
        for gone in ["task:none", "thread:none", "lead:none", "odd"] { XCTAssertNil(s.path(toWork: gone), gone) }
    }
}
