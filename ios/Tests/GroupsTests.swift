import XCTest
@testable import Surfers

/// Group chats and access cards: reading them from a newer Mac (and not breaking on an older one), and the rules
/// ported from the Mac's app/src/shared/groups.ts.
final class GroupsTests: XCTestCase {
    private func decode(_ json: String) throws -> Snapshot {
        try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
    }

    private func task(_ id: String, thread: String?, status: String, busy: Bool = false, at: Double = 1) throws -> AgentTask {
        let threadPart = thread.map { #","threadId":"\#($0)""# } ?? ""
        let json = #"{"id":"\#(id)","projectId":"p_a","title":"T","brief":"","model":"","effort":"medium","status":"\#(status)","busy":\#(busy),"line":"","createdAt":\#(at),"updatedAt":\#(at)\#(threadPart)}"#
        return try JSONDecoder().decode(AgentTask.self, from: Data(json.utf8))
    }

    private let newer = #"""
    {
      "projects": [
        {"id":"p_a","kind":"bot","name":"Designer","face":"k","leadBusy":false,"lastActivity":1,"lastLine":"","folders":[
          {"path":"/Users/me/Finance","name":"Finance","isGit":false,"canChange":true},
          {"path":"/Users/me/code/app","name":"app","isGit":true}
        ]},
        {"id":"p_b","kind":"project","name":"Surfers dev","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}
      ],
      "tasks": [
        {"id":"t_1","projectId":"p_b","title":"Build it","brief":"","model":"","effort":"medium","status":"working","busy":true,"line":"Editing","createdAt":5,"updatedAt":5,"threadId":"th_1","planItemId":"s2"}
      ],
      "messages": [
        {"id":"m_1","projectId":"g_1","groupId":"g_1","threadId":"th_1","role":"user","text":"Launch the page @Designer","at":10},
        {"id":"m_2","projectId":"g_1","groupId":"g_1","threadId":"th_1","role":"card","text":"plan","at":11},
        {"id":"m_3","projectId":"g_1","groupId":"g_1","threadId":"th_1","botId":"p_a","role":"assistant","text":"On it.","at":12},
        {"id":"m_4","projectId":"p_a","role":"access","text":"","access":{"kind":"folder","why":"To read the books","status":"open"},"at":13},
        {"id":"m_5","projectId":"p_a","role":"access","text":"","access":{"kind":"app","why":"x","app":"Google Sheets","status":"given","given":"Google Sheets"},"at":14},
        {"id":"m_6","projectId":"p_a","role":"access","text":"","access":"not an object","at":15}
      ],
      "groups": [
        {"id":"g_1","name":"Launch team","about":"Ship it","members":["p_a","p_b","p_gone"],"createdAt":1,"lastActivity":12,"lastLine":"On it.","seenAt":11},
        {"name":"no id, skipped"}
      ],
      "threads": [
        {"id":"th_1","groupId":"g_1","title":"Launch the page","createdAt":10,"lastActivity":12,"lastLine":"On it.","seenAt":10,
         "plan":[{"id":"s1","botId":"p_a","text":"Design it","state":"done"},{"id":"s2","botId":"p_b","text":"Build it","after":["s1"],"taskId":"t_1","state":"live"}],
         "steps":2,"stepLimit":8,"coordSessionId":"c1"}
      ]
    }
    """#

    // Search finds groups by name, and what was said in a group's feed and its threads; each opens at the match.
    @MainActor
    func testSearchFindsGroupsAndTheirMessages() throws {
        let snap = try decode(newer)
        XCTAssertEqual(Search.find("launch team", in: snap).groups.map(\.id), ["g_1"])
        XCTAssertEqual(Search.find("ship", in: snap).groups.map(\.id), ["g_1"], "by what it is for too")
        let post = try XCTUnwrap(Search.find("launch the page", in: snap).messages.first)
        XCTAssertEqual(post.message.id, "m_1")
        XCTAssertTrue(post.isPost)
        XCTAssertEqual(SearchSheet.place(post), "Launch team")
        XCTAssertEqual(SearchSheet.route(post).0, .group("g_1"))
        XCTAssertEqual(SearchSheet.route(post).1, "th_1", "the feed opens at the post")
        let reply = try XCTUnwrap(Search.find("on it", in: snap).messages.first)
        XCTAssertEqual(reply.message.id, "m_3")
        XCTAssertFalse(reply.isPost)
        XCTAssertEqual(reply.project?.name, "Designer")
        XCTAssertEqual(SearchSheet.place(reply), "Launch team · Launch the page")
        XCTAssertEqual(SearchSheet.route(reply).0, .thread("th_1"))
        XCTAssertEqual(SearchSheet.route(reply).1, "m_3", "the thread opens at the reply")
        XCTAssertTrue(Search.find("plan", in: snap).messages.isEmpty, "a plan card isn't something said")
    }

    func testReadsGroupsThreadsAndAccessFromANewerMac() throws {
        let snap = try decode(newer)
        XCTAssertEqual(snap.groups.map(\.id), ["g_1"], "a group that doesn't read is left out, not the snapshot")
        XCTAssertEqual(snap.threads.first?.plan?.map(\.id), ["s1", "s2"])
        XCTAssertEqual(snap.threads.first?.stepLimit, 8)
        XCTAssertEqual(snap.tasks.first?.threadId, "th_1")
        XCTAssertEqual(snap.tasks.first?.planItemId, "s2")
        XCTAssertEqual(snap.messages.count, 6, "a wrong-shaped access field drops only that field")
        XCTAssertEqual(snap.messages[0].groupId, "g_1")
        XCTAssertEqual(snap.messages[2].botId, "p_a")
        XCTAssertEqual(snap.messages[3].access, AccessAsk(kind: "folder", why: "To read the books"))
        XCTAssertEqual(snap.messages[4].access?.given, "Google Sheets")
        XCTAssertNil(snap.messages[5].access)
        let folders = try XCTUnwrap(snap.projects.first?.folders)
        XCTAssertEqual(folders.map(\.canChange), [true, nil])
        // Old "project" kinds read the same as bots; members that are gone are left out.
        XCTAssertEqual(Groups.members(snap.groups[0], snap.projects).map(\.name), ["Designer", "Surfers dev"])
    }

    func testAnOlderMacWithoutGroupsStillReads() throws {
        let url = try XCTUnwrap(Bundle(for: GroupsTests.self).url(forResource: "state", withExtension: "json"))
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
        XCTAssertTrue(snap.groups.isEmpty)
        XCTAssertTrue(snap.threads.isEmpty)
        XCTAssertFalse(snap.messages.isEmpty)
        XCTAssertTrue(snap.messages.allSatisfy { $0.groupId == nil && $0.threadId == nil && $0.access == nil })
        XCTAssertTrue(snap.projects.flatMap { $0.folders ?? [] }.allSatisfy { $0.canChange == nil })
        // Bad shapes for the new lists are ignored too.
        let odd = try decode(#"{"projects":[],"groups":{"x":1},"threads":"no"}"#)
        XCTAssertTrue(odd.groups.isEmpty && odd.threads.isEmpty)
    }

    func testThreadStatusFollowsItsTasks() throws {
        var th = GroupThread(id: "th", groupId: "g", coordSessionId: "c")
        XCTAssertEqual(Groups.status(th, []), "done", "planned, nothing to do")
        XCTAssertEqual(Groups.status(GroupThread(id: "th", groupId: "g"), []), "working", "the group hasn't started planning yet")
        XCTAssertEqual(Groups.status(th, [try task("a", thread: "th", status: "ready")]), "ready")
        XCTAssertEqual(Groups.status(th, [try task("a", thread: "th", status: "ready"), try task("b", thread: "th", status: "working")]), "working")
        XCTAssertEqual(Groups.status(th, [try task("a", thread: "th", status: "working"), try task("b", thread: "th", status: "needs")]), "needs")
        XCTAssertEqual(Groups.status(th, [try task("a", thread: "other", status: "needs")]), "done", "other threads' tasks don't count")
        XCTAssertEqual(Groups.status(th, [try task("a", thread: "th", status: "done", busy: true)]), "working")
        th.plan = [PlanItem(id: "s", botId: "p", text: "x", state: "todo")]
        XCTAssertEqual(Groups.status(th, []), "working", "a step still to do")
        th.stopped = true
        XCTAssertEqual(Groups.status(th, []), "done", "stopped by you")
        th.question = ThreadQuestion(text: "Keep going?", options: [Groups.moreSteps, Groups.stopSteps])
        XCTAssertEqual(Groups.status(th, []), "needs")
        th.question = nil
        th.coordBusy = true
        XCTAssertEqual(Groups.status(th, []), "working")
    }

    func testGroupNeedsAndUnread() throws {
        let snap = try decode(newer)
        let g = snap.groups[0]
        XCTAssertFalse(Groups.needs(g, threads: snap.threads, tasks: snap.tasks))
        // The plan card and the reply came after you last looked (10); your own message never counts.
        XCTAssertEqual(Groups.unread(g, threads: snap.threads, messages: snap.messages), 2)
        var seen = snap.threads[0]
        seen.seenAt = 12
        XCTAssertEqual(Groups.unread(seen, snap.messages), 0)
        XCTAssertEqual(Groups.botsIn(snap.threads[0], messages: snap.messages, tasks: snap.tasks, projects: snap.projects).map(\.id), ["p_a", "p_b"])
        XCTAssertEqual(Groups.cardLine(snap.threads[0], snap.messages), "1 reply · 1 of 2 done · 2 new")
        let plan = try XCTUnwrap(snap.threads[0].plan)
        XCTAssertNil(Groups.planNote(plan[1], plan: plan, task: snap.tasks.first, projects: snap.projects))
        let waiting = PlanItem(id: "s3", botId: "p_a", text: "Write", after: ["s2", "nope"], state: "todo")
        XCTAssertEqual(Groups.planNote(waiting, plan: plan, task: nil, projects: snap.projects), "after Surfers dev, another step")
        let asking = try task("q", thread: "th_1", status: "needs")
        XCTAssertEqual(Groups.planNote(plan[1], plan: plan, task: asking, projects: snap.projects), "waiting on you")
        XCTAssertTrue(Groups.needs(g, threads: snap.threads, tasks: snap.tasks + [asking]))
    }

    func testMentionsMatchNamesLikeTheMac() {
        let bots: [(id: String, name: String)] = [("dev", "Surfers dev"), ("ops", "Surfers dev ops"), ("d", "Designer")]
        XCTAssertEqual(Groups.mentions("@Surfers dev can you fix it", names: bots), ["dev"])
        XCTAssertEqual(Groups.mentions("@surfers-dev and @designer please", names: bots), ["dev", "d"])
        XCTAssertEqual(Groups.mentions("@Surfers dev ops first, then @Surfers dev", names: bots), ["ops", "dev"], "the longest name wins")
        XCTAssertEqual(Groups.mentions("@Designers aren't a bot", names: bots), [], "a longer word isn't the name")
        XCTAssertEqual(Groups.mentions("@Designer\u{00A0}draw it, @Designer again", names: bots), ["d"], "each bot once")
        XCTAssertEqual(Groups.mentions("no mentions", names: bots), [])
        XCTAssertEqual(Groups.mentions("write to me@designer.com, @Surfers dev", names: bots), ["dev"], "an email isn't a mention")
    }

    func testAskOneBotChipPutsTheNameInTheBox() {
        XCTAssertEqual(Groups.mention("Designer", into: ""), "@Designer\u{00A0}")
        XCTAssertEqual(Groups.mention("Designer", into: "   "), "@Designer\u{00A0}")
        XCTAssertEqual(Groups.mention("Surfers dev", into: "Hey  \n"), "Hey @Surfers dev\u{00A0}")
        let draft = Groups.mention("Surfers dev", into: "Hey")
        XCTAssertEqual(Groups.mentions(draft + "ship it", names: [("dev", "Surfers dev")]), ["dev"])
    }

    func testAccessCardWords() {
        let servers = [McpServer(id: "m1", name: "Google Sheets MCP"), McpServer(id: "m2", name: "Linear")]
        XCTAssertEqual(AccessWords.server(for: "Google Sheets", in: servers)?.id, "m1")
        XCTAssertEqual(AccessWords.server(for: "linear app", in: servers)?.id, "m2")
        XCTAssertNil(AccessWords.server(for: "Notion", in: servers))
        XCTAssertNil(AccessWords.server(for: "", in: servers), "no app named matches nothing")
        XCTAssertEqual(AccessWords.short("/Users/me/Documents/Finance"), "~/Documents/Finance")
        XCTAssertEqual(AccessWords.title(AccessAsk(kind: "folder"), bot: "Books"), "Books would like to use a folder on your \(Desktop.word)")
        XCTAssertEqual(AccessWords.title(AccessAsk(kind: "app", app: "Gmail"), bot: "Books"), "Connect Gmail")
        XCTAssertEqual(AccessWords.what(AccessAsk(kind: "images")), "making images")
    }
    // MARK: - A thread's hidden tasks, laid out in the thread (the Mac's threadLayout / threadNext)

    private func msgs(_ json: String) throws -> [Message] {
        try JSONDecoder().decode([Message].self, from: Data(json.utf8))
    }

    private func botTask(_ id: String, bot: String, thread: String = "th", status: String = "working", busy: Bool = false, readyAt: Double? = nil, steps: [String] = [], at: Double = 1) throws -> AgentTask {
        let ready = readyAt.map { #","readyAt":\#($0)"# } ?? ""
        let next = steps.isEmpty ? "" : #","nextSteps":["# + steps.map { #"{"label":"\#($0)"}"# }.joined(separator: ",") + "]"
        let json = #"{"id":"\#(id)","projectId":"\#(bot)","title":"T","brief":"","model":"","effort":"medium","status":"\#(status)","busy":\#(busy),"line":"","createdAt":\#(at),"updatedAt":\#(at),"threadId":"\#(thread)"\#(ready)\#(next)}"#
        return try JSONDecoder().decode(AgentTask.self, from: Data(json.utf8))
    }

    private let th = GroupThread(id: "th", groupId: "g", coordSessionId: "c")

    func testAChoiceCardTakesTapsUntilYouAnswerOrANewerCardReplacesIt() throws {
        let card = #"Two ways.\n\n> [!CHOOSE] Which way?\n> - A · Clean cut\n> - B · Keep old items"#
        let open = try msgs(#"""
        [
          {"id":"u1","projectId":"g","threadId":"th","role":"user","text":"@Dev replace Results","at":10},
          {"id":"c1","projectId":"g","threadId":"th","role":"assistant","botId":"a","text":"\#(card)","at":11},
          {"id":"o1","projectId":"g","threadId":"th","role":"assistant","botId":"b","text":"Posted the tweet.","at":12}
        ]
        """#)
        XCTAssertTrue(Groups.choiceOpen(open[1], in: open), "another bot talking doesn't close it")
        XCTAssertFalse(Groups.choiceOpen(open[2], in: open), "a reply with no card has nothing to pick")
        let answered = open + (try msgs(#"[{"id":"u2","projectId":"g","threadId":"th","role":"user","text":"@Dev A · Clean cut","at":13}]"#))
        XCTAssertFalse(Groups.choiceOpen(answered[1], in: answered), "you answered")
        let more = open + (try msgs(#"[{"id":"c2","projectId":"g","threadId":"th","role":"assistant","botId":"a","text":"Going with A.","at":13}]"#))
        XCTAssertTrue(Groups.choiceOpen(more[1], in: more), "what its bot says after it doesn't lock an unanswered card")
        let newer = open + (try msgs(#"[{"id":"c2","projectId":"g","threadId":"th","role":"assistant","botId":"a","text":"> [!choice] Or these?\n> - X\n> - Y","at":13}]"#))
        XCTAssertFalse(Groups.choiceOpen(newer[1], in: newer), "a newer card from its bot replaces it")
        XCTAssertTrue(Groups.choiceOpen(newer[3], in: newer))
        // A task or lead chat: the newest unanswered card is the open one, whatever was said after it.
        XCTAssertEqual(ChoiceCards.open(in: more), "c1")
        XCTAssertEqual(ChoiceCards.open(in: newer), "c2")
        XCTAssertNil(ChoiceCards.open(in: answered))
    }

    func testThreadLayoutPutsWhatATaskMadeUnderItsBotsNextReply() throws {
        let tasks = [try botTask("ta", bot: "a"), try botTask("tb", bot: "b"), try botTask("tx", bot: "a", thread: "other")]
        let all = try msgs(#"""
        [
          {"id":"u1","projectId":"g","threadId":"th","role":"user","text":"Launch it","at":10},
          {"id":"card","projectId":"g","threadId":"th","role":"card","text":"","cardTaskId":"ta","at":11},
          {"id":"plan","projectId":"g","threadId":"th","role":"card","text":"plan","at":11},
          {"id":"art1","projectId":"a","taskId":"ta","role":"artifact","text":"Pricing","attachments":[{"id":"f1","name":"p.html"}],"at":12},
          {"id":"noFile","projectId":"a","taskId":"ta","role":"artifact","text":"Empty","at":12},
          {"id":"said","projectId":"a","taskId":"ta","role":"assistant","text":"task chat","at":12},
          {"id":"r1","projectId":"g","threadId":"th","botId":"a","role":"assistant","text":"Made a page","at":13},
          {"id":"img","projectId":"b","taskId":"tb","role":"image","text":"a logo","attachments":[{"id":"f2","name":"l.png"}],"at":14},
          {"id":"rb","projectId":"g","threadId":"th","botId":"b","role":"assistant","text":"Logo coming","at":13.5},
          {"id":"form","projectId":"a","taskId":"ta","role":"form","text":"","at":15},
          {"id":"elsewhere","projectId":"a","taskId":"tx","role":"artifact","text":"X","attachments":[{"id":"f3","name":"x.html"}],"at":12}
        ]
        """#)
        let l = Groups.layout(th, messages: all, tasks: tasks)
        XCTAssertEqual(l.items.map(\.id), ["u1", "plan", "r1", "rb"], "the old task card is left out, the plan card stays")
        XCTAssertEqual(l.under["r1"]?.map(\.id), ["art1"], "under the bot's first reply at or after it; no file, no card; task chat text stays hidden")
        XCTAssertNil(l.under["rb"], "b's picture came after its last reply")
        XCTAssertEqual(l.tail.map(\.botId), ["b", "a"], "tail extras by bot, in the order they came")
        XCTAssertEqual(l.tail.first { $0.botId == "a" }?.msgs.map(\.id), ["form"])
        XCTAssertEqual(l.tail.first { $0.botId == "b" }?.msgs.map(\.id), ["img"])
        XCTAssertEqual(Groups.made(l).map(\.id), ["art1", "img"])
        XCTAssertEqual(Groups.madeSummary(Groups.made(l), prs: 1), "1 page · 1 picture · 1 PR")
        XCTAssertEqual(Groups.madeSummary([], prs: 0), "")
    }

    func testThreadLayoutKeepsOnlyTheNewestOfAnArtifactShownAgainUnderTheSameReply() throws {
        let tasks = [try botTask("ta", bot: "a")]
        let all = try msgs(#"""
        [
          {"id":"v1","projectId":"a","taskId":"ta","role":"artifact","text":"Pricing","attachments":[{"id":"f1","name":"p.html"}],"at":1},
          {"id":"r1","projectId":"g","threadId":"th","botId":"a","role":"assistant","text":"First","at":2},
          {"id":"v2","projectId":"a","taskId":"ta","role":"artifact","text":"Pricing","attachments":[{"id":"f2","name":"p.html"}],"at":3},
          {"id":"v3","projectId":"a","taskId":"ta","role":"artifact","text":"Pricing","attachments":[{"id":"f3","name":"p.html"}],"at":4},
          {"id":"other","projectId":"a","taskId":"ta","role":"artifact","text":"Docs","attachments":[{"id":"f4","name":"d.md"}],"at":4.5},
          {"id":"r2","projectId":"g","threadId":"th","botId":"a","role":"assistant","text":"Updated","at":5}
        ]
        """#)
        let l = Groups.layout(th, messages: all, tasks: tasks)
        XCTAssertEqual(l.under["r1"]?.map(\.id), ["v1"], "under an earlier reply it stays")
        XCTAssertEqual(l.under["r2"]?.map(\.id), ["v3", "other"], "v2 and v3 under the same reply: only the newest")
        XCTAssertEqual(l.older, ["v1", "v2"])
        XCTAssertEqual(l.version["v1"], 1)
        XCTAssertEqual(l.version["v3"], 3)
        XCTAssertEqual(l.version["other"], 1)
        XCTAssertEqual(Groups.made(l).map(\.id), ["v3", "other"])
    }

    func testThreadNextStepsOpenClosedAndPicked() throws {
        let bots: [(id: String, name: String)] = [("a", "Surfers Dev"), ("b", "Designer")]
        let base = #"""
          {"id":"u1","projectId":"g","threadId":"th","role":"user","text":"Fix it","at":1},
          {"id":"r1","projectId":"g","threadId":"th","botId":"a","role":"assistant","text":"Fixed","at":5},
          {"id":"r2","projectId":"g","threadId":"th","botId":"a","role":"assistant","text":"  ","at":6}
        """#
        let ready = try botTask("ta", bot: "a", status: "ready", readyAt: 4, steps: ["Merge PR #4", "Open pull request"])
        let none = try botTask("tb", bot: "b", status: "ready", readyAt: 4)

        let open = Groups.next(th, messages: try msgs("[" + base + "]"), tasks: [ready, none], bots: bots)
        XCTAssertEqual(open.count, 1, "a task with no steps has none")
        XCTAssertEqual(open[0].replyId, "r1", "under the bot's last reply with words")
        XCTAssertTrue(open[0].open)
        XCTAssertEqual(open[0].picked, -1)

        let busy = Groups.next(th, messages: try msgs("[" + base + "]"), tasks: [try botTask("ta", bot: "a", status: "ready", busy: true, readyAt: 4, steps: ["Merge PR #4"])], bots: bots)
        XCTAssertFalse(busy[0].open, "not while it works")
        let working = Groups.next(th, messages: try msgs("[" + base + "]"), tasks: [try botTask("ta", bot: "a", status: "working", readyAt: 4, steps: ["Merge PR #4"])], bots: bots)
        XCTAssertFalse(working[0].open)

        let picked = Groups.next(th, messages: try msgs("[" + base + #", {"id":"u2","projectId":"g","threadId":"th","role":"user","text":"@surfers dev  open Pull request ","at":7}, {"id":"r3","projectId":"g","threadId":"th","botId":"a","role":"assistant","text":"Opened","at":8}]"#), tasks: [ready], bots: bots)
        XCTAssertFalse(picked[0].open, "you wrote in the thread")
        XCTAssertEqual(picked[0].picked, 1, "\"@Bot Label\" counts as picking Label")
        XCTAssertEqual(picked[0].replyId, "r1", "the reply before your message, not after")

        let typed = Groups.next(th, messages: try msgs("[" + base + #", {"id":"u2","projectId":"g","threadId":"th","role":"user","text":"something else","at":7}]"#), tasks: [ready], bots: bots)
        XCTAssertFalse(typed[0].open)
        XCTAssertEqual(typed[0].picked, -1)

        let noReply = Groups.next(th, messages: try msgs(#"[{"id":"u1","projectId":"g","threadId":"th","role":"user","text":"Fix it","at":1}]"#), tasks: [ready], bots: bots)
        XCTAssertEqual(noReply[0].replyId, "", "finished without a reply in the thread: at the end")

        XCTAssertEqual(Groups.stepMessage("Surfers Dev", "Merge PR #4"), "@Surfers Dev Merge PR #4")
        let sent = Groups.next(th, messages: try msgs("[" + base + #", {"id":"u2","projectId":"g","threadId":"th","role":"user","text":"\#(Groups.stepMessage("Surfers Dev", "Merge PR #4"))","at":7}]"#), tasks: [ready], bots: bots)
        XCTAssertEqual(sent[0].picked, 0, "a tapped step reads back as picked")
    }

    func testThreadPrsProgressAndHiddenTasks() throws {
        let ta = try botTask("ta", bot: "a")
        var tb = try botTask("tb", bot: "b")
        tb.checklist = [ChecklistItem(text: "x", done: true), ChecklistItem(text: "y", done: false)]
        var snap = try decode(#"""
        {"prs":[
          {"id":"1","taskId":"ta","folderName":"app","number":1,"url":"https://x/1","state":"open"},
          {"id":"2","taskId":"t_other","alsoTasks":["tb"],"folderName":"app","number":2,"url":"https://x/2","state":"merged"},
          {"id":"3","taskId":"ta","folderName":"app","number":3,"url":"https://x/3","state":"closed"},
          {"id":"4","taskId":"t_other","folderName":"app","number":4,"url":"https://x/4","state":"open"}
        ]}
        """#)
        let own = try task("mine", thread: nil, status: "ready")
        snap.tasks = [ta, tb, own]
        XCTAssertEqual(Groups.prs(th, tasks: snap.tasks, prs: snap.prs).map(\.id), ["1", "2"], "its tasks' own and pushed-to PRs, open first, closed left out")
        XCTAssertEqual(Groups.progress(th, snap.tasks)?.done, 1)
        XCTAssertEqual(Groups.progress(th, snap.tasks)?.total, 2)
        XCTAssertNil(Groups.progress(th, [ta]))
        XCTAssertEqual(snap.ownTasks.map(\.id), ["mine"], "a bot's part of a thread is hidden from boards and counts")
    }

    func testThreadTasksDontCountOnTheBotsRow() throws {
        // A bot with a repo: its own Ready task counts (in a plain chat, with no repo, what the work said counts instead).
        var snap = try decode(#"{"projects":[{"id":"p_a","name":"A","face":"k","leadBusy":false,"lastActivity":1,"lastLine":"","folders":[{"path":"/r","name":"r","isGit":true}]}]}"#)
        var hidden = try task("t1", thread: "th", status: "ready")
        hidden.readyAt = 5
        hidden.seenAt = 1
        var own = try task("t2", thread: nil, status: "ready")
        own.readyAt = 5
        own.seenAt = 1
        snap.tasks = [hidden]
        XCTAssertEqual(Unread.project(snap.projects[0], snap), 0)
        snap.tasks = [hidden, own]
        XCTAssertEqual(Unread.project(snap.projects[0], snap), 1)
    }

    // MARK: - @ suggestions and tags

    func testAllWakesEveryBotLikeTheMac() {
        let bots: [(id: String, name: String)] = [("dev", "Surfers dev"), ("pm", "PM")]
        XCTAssertEqual(Groups.mentions("@all heads up", names: bots), ["dev", "pm"])
        XCTAssertEqual(Groups.mentions("@PM and @everyone", names: bots), ["pm", "dev"])
        XCTAssertEqual(Groups.mentions("@allison and me@all.com", names: bots), [], "not a longer word or an email")
        XCTAssertEqual(Groups.mentions("@all hands meet", names: bots + [("h", "All hands")]), ["h"], "a bot really called that wins")
        XCTAssertEqual(Groups.tagNames(["Dev", "PM"]), ["Dev", "PM", "all", "everyone"])
        XCTAssertEqual(Groups.tagNames(["Dev"]), ["Dev"], "no @all with one bot")
    }

    func testMentionQueryFollowsTheCaret() {
        XCTAssertEqual(Groups.mentionQuery("@", caret: 1)?.query, "")
        XCTAssertEqual(Groups.mentionQuery("Hey @Des", caret: 8)?.start, 4)
        XCTAssertEqual(Groups.mentionQuery("Hey @Des", caret: 8)?.query, "Des")
        XCTAssertEqual(Groups.mentionQuery("Hey @Surfers d", caret: 14)?.query, "Surfers d")
        XCTAssertEqual(Groups.mentionQuery("@Des and more", caret: 4)?.query, "Des", "only what's before the caret")
        XCTAssertNil(Groups.mentionQuery("me@des", caret: 6), "inside a word")
        XCTAssertNil(Groups.mentionQuery("@ des", caret: 5), "a space right after @")
        XCTAssertNil(Groups.mentionQuery("@des\nmore", caret: 9), "another line")
        XCTAssertNil(Groups.mentionQuery("no at", caret: 5))
        XCTAssertNil(Groups.mentionQuery("@des", caret: 9), "a caret past the end")
        XCTAssertEqual(Groups.mentionQuery("🙂 @D", caret: 5)?.start, 3, "UTF-16 offsets, as UITextView counts")
    }

    func testSuggestionsMatchTheStartOfAnyWord() throws {
        let snap = try decode(#"""
        {"projects":[
          {"id":"d","name":"Surfers dev","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""},
          {"id":"g","name":"Designer","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""},
          {"id":"w","name":"copy-writer","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}
        ]}
        """#)
        let bots = snap.projects
        XCTAssertEqual(Groups.suggest("", bots: bots).map(\.id), ["d", "g", "w"])
        XCTAssertEqual(Groups.suggest("de", bots: bots).map(\.id), ["d", "g"], "start of any word, any case")
        XCTAssertEqual(Groups.suggest("surfers D", bots: bots).map(\.id), ["d"])
        XCTAssertEqual(Groups.suggest("writ", bots: bots).map(\.id), ["w"], "a dash is a word break")
        XCTAssertEqual(Groups.suggest("sign", bots: bots).map(\.id), [], "not the middle of a word")
        XCTAssertEqual(Groups.suggest("Designer ", bots: bots).map(\.id), [], "a finished name hides the list")

        let filled = Groups.fillMention("Hey @des please", start: 4, caret: 8, name: "Designer")
        XCTAssertEqual(filled.text, "Hey @Designer  please")
        XCTAssertEqual(filled.caret, 14)
        XCTAssertEqual(Groups.fillMention("@", start: 0, caret: 1, name: "Surfers dev").text, "@Surfers dev ")
    }

    func testMentionSpansForTheOrangeTags() {
        let names = ["Surfers dev", "Surfers dev ops", "Designer"]
        let text = "@surfers-dev ops and @Designer, ask @you. me@designer.com @Designers"
        let spans = Groups.mentionSpans(text, names: names)
        let ns = text as NSString
        XCTAssertEqual(spans.map { ns.substring(with: $0.range) }, ["@surfers-dev ops", "@Designer", "@you"])
        XCTAssertEqual(spans.map(\.owner), [false, false, true])
        XCTAssertTrue(Groups.mentionSpans("no tags", names: names).isEmpty)
        let tagged = MentionTags.tag(AttributedString("Hi @Designer"), names: names)
        XCTAssertEqual(tagged.runs.count, 2, "the name is its own styled run")
        XCTAssertEqual(MentionTags.tag(AttributedString("Hi @Designer"), names: []).runs.count, 1, "other chats unchanged")
    }

    func testUsingTheComputerOnlyShortlyAfterAComputerStep() throws {
        func t(_ status: String, computerAt: Double?) throws -> AgentTask {
            let at = computerAt.map { #","computerAt":\#($0)"# } ?? ""
            let json = #"{"id":"t1","projectId":"p_a","title":"T","brief":"","model":"","effort":"medium","status":"\#(status)","busy":false,"line":"","createdAt":1,"updatedAt":1\#(at)}"#
            return try JSONDecoder().decode(AgentTask.self, from: Data(json.utf8))
        }
        let now: Double = 1_000_000
        XCTAssertTrue(Groups.usingComputer(try t("working", computerAt: now - 5_000), now: now))
        XCTAssertFalse(Groups.usingComputer(try t("working", computerAt: nil), now: now), "having a computer and working isn't enough")
        XCTAssertFalse(Groups.usingComputer(try t("working", computerAt: now - 90_000), now: now), "used it earlier in a long turn")
        XCTAssertFalse(Groups.usingComputer(try t("ready", computerAt: now - 1_000), now: now), "not working any more")
        XCTAssertEqual(Groups.computerExpiry([try t("working", computerAt: now - 10_000)], now: now), now + 80_000)
        XCTAssertNil(Groups.computerExpiry([try t("working", computerAt: nil)], now: now))
    }

    func testRepliesCarryTheirModelAndAThreadKnowsAPendingSwitch() throws {
        let list = try msgs(#"""
        [{"id":"a","projectId":"g","role":"assistant","text":"hi","threadId":"th","botId":"b","by":{"agent":"claude","model":"claude-opus-5-5","effort":"medium","label":"Opus 5.5"},"at":1},
         {"id":"s","projectId":"g","role":"system","text":"B switched","threadId":"th","switched":{"botId":"b","taskId":"t1","from":{"agent":"claude","model":"claude-opus-5-5"},"to":{"agent":"gemini","model":""}},"at":2},
         {"id":"old","projectId":"g","role":"assistant","text":"older Mac","threadId":"th","botId":"b","by":"nonsense","at":0}]
        """#)
        XCTAssertEqual(list[0].by?.agent, "claude")
        XCTAssertEqual(list[0].by?.label, "Opus 5.5")
        XCTAssertNil(list[2].by, "a stamp in the wrong shape is dropped, not the message")
        let task = try botTask("t1", bot: "b")
        XCTAssertEqual(Groups.openSwitch(task, in: list)?.to.agent, "gemini")
        let replied = list + (try msgs(#"[{"id":"r","projectId":"g","role":"assistant","text":"on it","threadId":"th","botId":"b","at":3}]"#))
        XCTAssertNil(Groups.openSwitch(task, in: replied), "its next reply settles the switch")
        let bot = try JSONDecoder().decode(Project.self, from: Data(#"{"id":"b","name":"B","face":"k","leadBusy":false,"lastActivity":1,"lastLine":"","agent":"codex","model":"gpt-6.2-sol","effort":"high"}"#.utf8))
        XCTAssertEqual(Groups.model(of: bot, tasks: []).agent, "codex", "no task yet: the bot's own")
        XCTAssertEqual(Groups.model(of: bot, tasks: [task]).agent, "claude", "its open task in the thread wins")
    }
}
