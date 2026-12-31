import UIKit
import XCTest
@testable import Surfers

/// The state fixture is a real answer from the Mac app's `GET /api/state`, made with its fake engine.
final class ModelTests: XCTestCase {
    private func fixture() throws -> Snapshot {
        let url = try XCTUnwrap(Bundle(for: ModelTests.self).url(forResource: "state", withExtension: "json"))
        return try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
    }

    func testReadsCommitsAs() throws {
        let full = #"{"setting":{"use":"custom","name":"Kay Lee","email":"kay@example.com"},"git":{"name":"","email":""},"github":{"name":"Kay","email":"1+kay@users.noreply.github.com"},"current":{"name":"Kay Lee","email":"kay@example.com","from":"custom"},"warn":"GitHub refused a push","hint":"x"}"#
        let v = try JSONDecoder().decode(CommitAsView.self, from: Data(full.utf8))
        XCTAssertEqual(v.setting.use, "custom")
        XCTAssertEqual(v.current.email, "kay@example.com")
        XCTAssertEqual(v.github?.email, "1+kay@users.noreply.github.com")
        XCTAssertEqual(v.warn, "GitHub refused a push")
        // Not signed in to GitHub, nothing to warn about.
        let plain = #"{"setting":{"use":"git"},"git":{"name":"Sam","email":"sam@example.com"},"current":{"name":"Sam","email":"sam@example.com","from":"git"}}"#
        let p = try JSONDecoder().decode(CommitAsView.self, from: Data(plain.utf8))
        XCTAssertNil(p.github)
        XCTAssertNil(p.warn)
        XCTAssertNil(p.setting.name)
    }

    func testReadsPlanUsage() throws {
        let soon = Date().timeIntervalSince1970 * 1000 + 3_600_000
        let json = #"{"projects":[],"usage":{"claude":{"session":{"pct":92,"resetsAt":\#(soon)},"week":{"pct":61},"warnUntil":\#(soon),"checkedAt":1},"codex":{"session":{"pct":20},"week":{"pct":70},"limitedUntil":\#(soon)}}}"#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        let claude = try XCTUnwrap(snap.usage["claude"])
        XCTAssertEqual(claude.state(), .warning)
        XCTAssertEqual(claude.fullest()?.pct, 92)
        XCTAssertEqual(claude.state(Date().addingTimeInterval(7200)), .ok)
        // The ring shows the fuller window: ChatGPT's week here.
        let codex = try XCTUnwrap(snap.usage["codex"])
        XCTAssertEqual(codex.fullest()?.pct, 70)
        XCTAssertEqual(codex.state(), .limited)
        XCTAssertTrue(try fixture().usage.isEmpty)
        XCTAssertEqual(Words.left(Date().timeIntervalSince1970 * 1000 + 130 * 60_000), "2h 10m")
    }

    func testReadsTheMacAppsState() throws {
        let snap = try fixture()
        XCTAssertEqual(snap.projects.map(\.name), ["Job scout", "KL transit"])
        XCTAssertEqual(snap.projects.map(\.kind), ["bot", "project"])
        XCTAssertEqual(snap.tasks.count, 2)
        XCTAssertEqual(Set(snap.messages.map(\.role)), ["user", "card", "assistant", "run", "saved"])
    }

    func testReadsQuestionsAndRuns() throws {
        let snap = try fixture()
        let permission = try XCTUnwrap(snap.tasks.compactMap(\.question).first { $0.kind == "permission" })
        XCTAssertEqual(permission.options, ["Allow", "Always allow npm test", "Deny"])
        XCTAssertEqual(permission.detail, "npm test")
        let run = try XCTUnwrap(snap.messages.compactMap(\.run).first { $0.live })
        XCTAssertEqual(run.phases.map(\.state), ["live", "todo", "todo"])
    }

    func testReadsWhatSettingsNeed() throws {
        let snap = try fixture()
        let bot = try XCTUnwrap(snap.projects.first { $0.kind == "bot" })
        XCTAssertEqual(bot.model, "claude-opus-5-5")
        XCTAssertEqual(bot.effort, "medium")
        XCTAssertEqual(bot.folders, [])
        XCTAssertEqual(snap.prs, [])
    }

    func testReadsAFolderListFromTheMac() throws {
        let inside = """
        {"path": "/Users/me/code", "name": "code", "parent": "/Users/me", "isGit": false,
         "folders": [{"name": "kl-app", "path": "/Users/me/code/kl-app", "isGit": true}]}
        """
        let list = try JSONDecoder().decode(FolderList.self, from: Data(inside.utf8))
        XCTAssertEqual(list.folders, [Folder(path: "/Users/me/code/kl-app", name: "kl-app", isGit: true)])
        let top = """
        {"path": "/Users/me", "name": "Home", "parent": null, "isGit": false, "folders": []}
        """
        let home = try JSONDecoder().decode(FolderList.self, from: Data(top.utf8))
        XCTAssertNil(home.parent)
    }

    func testQueryEscapesEverything() {
        XCTAssertEqual(MacAPI.query(["path": "/Users/me/c++ & more"]), "path=%2FUsers%2Fme%2Fc%2B%2B%20%26%20more")
    }

    @MainActor
    func testSettingsSendOnlyWhatChanged() {
        let project = Project(id: "p", kind: nil, name: "P", job: nil, face: "k", leadBusy: false, leadStep: nil, lastActivity: 0, lastLine: "", seenAt: nil, computer: "local:a")
        let start = ProjectSettings.Draft(project)
        var draft = start
        XCTAssertTrue(draft.changes(from: start).isEmpty)
        draft.name = "  Q "
        draft.computer = ""
        draft.effort = "high"
        let changes = draft.changes(from: start)
        XCTAssertEqual(Set(changes.keys), ["name", "computer", "effort"])
        XCTAssertEqual(changes["name"] as? String, "Q")
        XCTAssertEqual(changes["computer"] as? String, "")
    }

    /// The expected answers come from the Mac app's own suggestAvatar (app/src/shared/avatars.ts).
    func testAvatarGuessMatchesTheMac() {
        XCTAssertEqual(
            ["KL transit", "Job search", "Inbox digest", "Portfolio redesign", "Fix the API", "Birthday trip", "UI kit", "Zzz", "Morning brief", "Price watch", "Gym log"].map(Avatars.suggest),
            ["maine-coon", "silver-tabby", "siamese", "calico", "british-shorthair", "maine-coon", "calico", "maine-coon", "orange-tabby", "tuxedo", "snow-white"]
        )
        XCTAssertEqual(Avatars.ids.count, 12)
        XCTAssertEqual(Avatars.ids.first, "british-shorthair")
        XCTAssertEqual(Avatars.appFace, "british-shorthair")
        XCTAssertEqual(Avatars.accessoryIds.count, 13)
        XCTAssertEqual(Avatars.accessoryIds.first, "none")
        for face in Avatars.all { XCTAssertTrue(Avatars.isAccessory(face.defaultAccessory), face.id) }
    }

    /// A project without one of the 12 (an older Mac's shape) gets the same face as on the Mac's avatarOf.
    func testProjectAvatarFallsBackLikeTheMac() {
        var project = Project(id: "p_2ef50f53b05d", kind: nil, name: "P", job: nil, face: "k", leadBusy: false, leadStep: nil, lastActivity: 0, lastLine: "", seenAt: nil, computer: nil)
        XCTAssertEqual(project.avatarId, "bombay")
        XCTAssertEqual(project.avatarAccessoryId, "none")
        project.avatar = "penguin"
        XCTAssertEqual(project.avatarId, "bombay")
        project.avatar = "tuxedo"
        XCTAssertEqual(project.avatarId, "tuxedo")
        XCTAssertEqual(project.avatarAccessoryId, "none")
        project.avatarAccessory = "hibiscus"
        XCTAssertEqual(project.avatarAccessoryId, "hibiscus")
        project.avatarAccessory = "none"
        XCTAssertEqual(project.avatarAccessoryId, "none")
        project.avatarAccessory = "unknown"
        XCTAssertEqual(project.avatarAccessoryId, "none")
        XCTAssertEqual(Avatars.fromId("p_abc"), "orange-tabby")
        XCTAssertEqual(Avatars.fromId("x"), "british-shorthair")
        XCTAssertEqual(project.avatarMood, "idle")
    }

    func testReadsMemoryLinesAndNewNotes() throws {
        let json = #"{"projects":[],"tasks":[],"prs":[],"notes":[{"id":"n_1","projectId":"p","text":"Use pnpm","source":"From chat, 20 Nov","status":"kept","at":1,"unseen":true,"was":"Use npm","changedAt":1}],"messages":[{"id":"m_1","projectId":"p","role":"memory","text":"","memory":{"kind":"updated","noteId":"n_1","text":"Use pnpm","was":"Use npm"},"at":2}]}"#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snap.notes[0].unseen, true)
        XCTAssertNil(snap.notes[0].recentlyReplaced) // changed long ago
        // A memory line, from a Mac that still sends them, is in no chat.
        XCTAssertNil(StateIndex.compute(snap).chatMessages["p:p"])
    }

    /// A turn's data changes are one line on the first of them, a pull request's line reads with its parts, and lines the
    /// Mac no longer writes are in no chat.
    func testQuieterChats() throws {
        func data(_ id: String, _ what: String, _ undone: Bool = false) -> String {
            #"{"id":"\#(id)","projectId":"p","taskId":"t","role":"data","text":"","at":1,"dataChange":{"entryId":"e","collection":"\#(what)","summary":"s","rev":1,"undone":\#(undone)}}"#
        }
        let rows = [
            #"{"id":"old","projectId":"p","taskId":"t","role":"system","text":"Interjected mid-turn.","quiet":true,"at":1}"#,
            ##"{"id":"pr","projectId":"p","taskId":"t","role":"system","text":"#42 needs you. Tests fail.","pr":{"id":"r","head":"#42 needs you.","more":"Tests fail. Twice.","needs":true},"at":1}"##,
            data("a", "launch"), #"{"id":"s","projectId":"p","taskId":"t","role":"assistant","text":"Next.","at":1}"#, data("b", "launch"),
            #"{"id":"u","projectId":"p","taskId":"t","role":"user","text":"More","at":1}"#, data("c", "posts", true),
        ]
        let task = #"{"id":"t","projectId":"p","title":"T","brief":"b","model":"m","effort":"medium","status":"ready","busy":false,"line":"","branch":"b","createdAt":1,"updatedAt":1,"steps":[],"worktrees":[]}"#
        let json = #"{"projects":[],"tasks":[\#(task)],"prs":[],"notes":[],"messages":[\#(rows.joined(separator: ","))]}"#
        let chat = try XCTUnwrap(StateIndex.compute(JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))).chatMessages["t:t"])
        XCTAssertEqual(chat.map(\.id), ["pr", "a", "s", "u", "c"])
        XCTAssertEqual(chat[0].pr?.more, "Tests fail. Twice.")
        XCTAssertEqual(chat[1].changes?.map(\.id), ["a", "b"])
        XCTAssertEqual(DataLines.title(chat[1].changes ?? []), "Updated launch, 2 changes")
        XCTAssertEqual(DataLines.title(chat[4].changes ?? []), "Undid 1 change to posts")
    }

    func testReadsRecentMemoryChanges() throws {
        let json = #"{"changes":[{"id":"mc_1","projectId":"p","kind":"updated","noteId":"n_1","text":"Use pnpm","was":"Use npm","path":"tools.md","from":"From Fix login, 3 Dec","at":1,"canUndo":true,"canEdit":true},{"id":"mc_2","projectId":"shared","kind":"removed","noteId":"n_2","text":"Old","path":"you.md","shared":true,"undone":true,"from":"You","at":1,"canUndo":false,"canEdit":false}]}"#
        let list = try JSONDecoder().decode(MemoryChanged.self, from: Data(json.utf8)).changes
        XCTAssertTrue(list[0].line.hasPrefix("Changed in tools.md · Fix login · "), list[0].line)
        XCTAssertTrue(list[1].line.hasPrefix("Undone · Removed from shared you.md · You · "), list[1].line)
    }

    func testGroupAppsBelongToTheGroupAndCrewAppsAreShared() throws {
        let page = #""attachments":[{"id":"f","name":"a.html","size":1,"mime":"text/html"}]"#
        let json = """
        {"projects":[],"tasks":[],"prs":[],"notes":[],
         "groups":[{"id":"g1","name":"Launch","members":["dev","social"],"dataRev":3}],
         "messages":[
          {"id":"m1","projectId":"dev","role":"artifact","text":"Job tracker","at":1,\(page),"artifact":{"app":true,"icon":"💼"}},
          {"id":"m2","projectId":"social","taskId":"t1","role":"artifact","text":"Post calendar","at":2,\(page),"artifact":{"app":true,"groupId":"g1","icon":"🗓️"}},
          {"id":"m3","projectId":"dev","taskId":"t2","role":"artifact","text":"Post calendar","at":3,\(page),"artifact":{"app":true,"groupId":"g1"}},
          {"id":"d1","projectId":"social","taskId":"t1","role":"data","text":"","at":4,"dataChange":{"entryId":"e","collection":"posts","summary":"+1","rev":1,"store":"g1"}}
         ]}
        """
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        let group = try XCTUnwrap(snap.groups.first)
        XCTAssertEqual(group.dataRev, 3)
        let m2 = snap.messages[1], m3 = snap.messages[2]
        XCTAssertEqual(Apps.owner(m2), "g1")
        XCTAssertEqual(Apps.owner(snap.messages[0]), "dev")
        // Another crew member's update is the next version of the same group App, keeping its icon.
        XCTAssertEqual(Apps.version(of: m3, in: snap.messages), 2)
        XCTAssertEqual(Apps.newest(of: m2, in: snap.messages)?.id, "m3")
        XCTAssertEqual(Apps.icon(of: m3, in: snap.messages), "🗓️")
        // Group Apps stay off the bots' own lists; the thread's pill shows the group's, then the crew's.
        XCTAssertEqual(Apps.of("social", in: snap.messages).map(\.title), [])
        XCTAssertEqual(Apps.of("dev", in: snap.messages).map(\.title), ["Job tracker"])
        let pill = Apps.inGroup(group, in: snap.messages)
        XCTAssertEqual(pill.own.map(\.title), ["Post calendar"])
        XCTAssertEqual(pill.crew.map(\.botId), ["dev"])
        XCTAssertEqual(snap.messages[3].dataChange?.store, "g1")
    }

    func testStateFromAMacWithResultsStillReads() throws {
        // Results were replaced by Apps; an older Mac still sends lists, items and "saved" cards, which are ignored.
        let old = #"{"projects":[],"tasks":[],"messages":[{"id":"s","projectId":"p","role":"saved","text":"","at":1,"saved":{"listId":"l","added":1,"updated":0,"titles":[]}}],"prs":[],"notes":[],"lists":[{"id":"l"}],"items":[{"id":"i"}]}"#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(old.utf8))
        XCTAssertEqual(snap.messages.map(\.role), ["saved"])
    }

    func testUnreadCountsRepliesOncePerTurn() {
        func message(_ role: String, _ at: Double) -> Message {
            Message(id: "\(at)", projectId: "p", taskId: nil, role: role, text: "", cardTaskId: nil, run: nil, attachments: nil, at: at)
        }
        let project = Project(id: "p", kind: nil, name: "P", job: nil, face: "k", leadBusy: false, leadStep: nil, lastActivity: 0, lastLine: "", seenAt: 10, computer: nil)
        // Two text blocks of one reply after you looked, then another reply after your message.
        let messages = [message("assistant", 5), message("user", 11), message("assistant", 12), message("assistant", 13), message("user", 14), message("assistant", 15)]
        XCTAssertEqual(Unread.lead(project, messages), 2)
        // A turn that only started tasks is quiet: its "I started a task" line never counts.
        var quiet = message("assistant", 16)
        quiet.quiet = true
        XCTAssertEqual(Unread.lead(project, messages + [message("user", 15.5), quiet]), 2)
    }

    /// How much is new in a job (Unread.new), as the Mac's taskNew: test/unread.test.ts has the same cases.
    func testAJobCountsEveryReplySinceYouLastOpenedIt() throws {
        func job(_ status: String, _ more: String = "") throws -> AgentTask {
            try JSONDecoder().decode(AgentTask.self, from: Data(#"{"id":"t","projectId":"p","title":"t","brief":"","model":"","effort":"medium","status":"\#(status)","line":"","createdAt":1,"updatedAt":1,"seenAt":10\#(more)}"#.utf8))
        }
        func message(_ role: String, _ at: Double, _ more: String = "") throws -> Message {
            try JSONDecoder().decode(Message.self, from: Data(#"{"id":"m\#(at)","projectId":"p","taskId":"t","role":"\#(role)","text":"x","at":\#(at)\#(more)}"#.utf8))
        }
        let msgs = try [message("assistant", 5), message("user", 11), message("assistant", 12), message("assistant", 13), message("user", 14), message("assistant", 15, #","progress":true"#), message("assistant", 16)]
        XCTAssertEqual(try Unread.new(job("working", #","busy":false"#), msgs), 2)
        XCTAssertEqual(try Unread.new(job("done", #","busy":false"#), msgs), 0)
        // A reply that made it Ready is the same news, and a Ready mark with no reply still counts as one.
        XCTAssertEqual(try Unread.new(job("ready", #","busy":false,"readyAt":20"#), [message("assistant", 19)]), 1)
        XCTAssertEqual(try Unread.new(job("ready", #","busy":false,"readyAt":20"#), []), 1)
        // The index counts the same, on the job and on its project.
        var snap = try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects":[{"id":"p","name":"P","face":"k","leadBusy":false,"lastActivity":1,"lastLine":"","folders":[{"path":"/r","name":"r","isGit":true}]}],"tasks":[],"messages":[]}"#.utf8))
        snap.tasks = [try job("working", #","busy":false"#)]
        snap.messages = msgs
        XCTAssertEqual(StateIndex.compute(snap).tasks["t"]?.new, 2)
        XCTAssertEqual(StateIndex.compute(snap).projects["p"]?.totalUnread, 2)
        XCTAssertEqual(Unread.project(snap.projects[0], snap), 2)
    }

    /// A turn that only started tasks keeps its reply (the bot answering you, with the work in it, CrewChat), but its
    /// worked row stays out.
    func testQuietTurnKeepsItsReplyInTheBotChat() throws {
        let json = #"{"projects":[{"id":"p","name":"P","face":"k","leadBusy":false,"lastActivity":0,"lastLine":""}],"tasks":[],"messages":[{"id":"u","projectId":"p","role":"user","text":"mock it","at":1},{"id":"r","projectId":"p","role":"run","text":"","at":2,"quiet":true},{"id":"a","projectId":"p","role":"assistant","text":"I started a task.","at":3,"quiet":true},{"id":"b","projectId":"p","role":"assistant","text":"Hi","at":4}],"prs":[],"notes":[]}"#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snap.messages.filter { $0.quiet == true }.map(\.id), ["r", "a"])
        let c = StateIndex.compute(snap, looks: [])
        XCTAssertEqual(c.chatMessages["p:p"]?.map(\.id), ["u", "a", "b"])
    }

    func testDurationWords() {
        XCTAssertEqual(Words.duration(ms: 38_000), "38s")
        XCTAssertEqual(Words.duration(ms: 112_000), "1m 52s")
    }

    func testLinksGetShortNamesAndBareAddressesBecomeLinks() {
        XCTAssertEqual(Links.short("https://github.com/frogasia/ilmu-api-platform/pull/5632"), "ilmu-api-platform #5632")
        XCTAssertEqual(Links.short("https://gitlab.com/group/sub/web/-/merge_requests/17"), "web !17")
        XCTAssertEqual(Links.short("https://bitbucket.org/team/api/pull-requests/3"), "api #3")
        XCTAssertNil(Links.short("https://github.com/me/app"))
        XCTAssertEqual(Links.linkify("Opened https://github.com/me/app/pull/9."), "Opened [app #9](https://github.com/me/app/pull/9).")
        XCTAssertEqual(Links.linkify("See https://docs.stripe.com/payments"), "See [https://docs.stripe.com/payments](https://docs.stripe.com/payments)")
        XCTAssertEqual(Links.linkify("[here](https://x.com/a) and `https://y.com`"), "[here](https://x.com/a) and `https://y.com`")
    }

    func testWhyACallFailedNamesTheCause() {
        XCTAssertTrue(MacAPI.why(URLError(.cannotConnectToHost)).hasPrefix("Can't reach your \(Desktop.word)."))
        XCTAssertEqual(MacAPI.why(RelayError.macOffline), "Your \(Desktop.word) is asleep or the app is closed there.")
        XCTAssertEqual(MacAPI.why(APIError(status: 403, message: "Not yours")), "Not yours")
    }

    // MARK: Forms

    /// forms-state.json is a real `GET /api/state` from the Mac app's fake engine, with one sent and one open form.
    func testReadsForms() throws {
        let url = try XCTUnwrap(Bundle(for: ModelTests.self).url(forResource: "forms-state", withExtension: "json"))
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
        let forms = snap.messages.compactMap(\.form)
        XCTAssertEqual(forms.map(\.status), ["sent", "open"])
        let open = try XCTUnwrap(forms.last)
        XCTAssertEqual(open.spec.sections.map(\.title), ["Contact and identity", "Pay and timing", "Preferences", "Content"])
        XCTAssertEqual(open.spec.questions.count, 13)
        let task = try XCTUnwrap(snap.tasks.first)
        XCTAssertEqual(task.question?.kind, "form")
        XCTAssertEqual(task.question?.formId, snap.messages.last { $0.role == "form" }?.id)

        let sent = try XCTUnwrap(forms.first)
        let q = { (id: String) in sent.spec.questions.first { $0.id == id }! }
        XCTAssertEqual(Forms.text(q("name"), sent.answers?["name"]), "Tan Wei Ming, preferred name Alex (kept your guess)")
        XCTAssertEqual(Forms.text(q("nzd"), sent.answers?["nzd"]), "NZD 150K to 190K per year")
        XCTAssertEqual(Forms.text(q("notice"), sent.answers?["notice"]), "2 months")
        XCTAssertEqual(Forms.text(q("current"), sent.answers?["current"]), "prefer not to say")
    }

    func testCountsFormAnswersLikeTheMac() throws {
        let url = try XCTUnwrap(Bundle(for: ModelTests.self).url(forResource: "forms-state", withExtension: "json"))
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
        let spec = try XCTUnwrap(snap.messages.compactMap(\.form).last).spec
        let q = { (id: String) in spec.questions.first { $0.id == id }! }
        // An untouched guess counts; an empty field doesn't.
        XCTAssertTrue(Forms.answered(q("name"), Forms.draft(of: q("name"), in: [:])))
        XCTAssertEqual(Forms.draft(of: q("name"), in: [:]).guess, true)
        XCTAssertFalse(Forms.answered(q("phone"), Forms.draft(of: q("phone"), in: [:])))
        XCTAssertTrue(Forms.answered(q("nzd"), FormDraftAnswer(value: .object(["min": .string("150k")]))))
        XCTAssertFalse(Forms.answered(q("nzd"), FormDraftAnswer(value: .object(["max": .string("190000")]))))
        XCTAssertTrue(Forms.answered(q("phone"), FormDraftAnswer(status: "skipped")))
        // "Prefer not to say" only where the agent offered it.
        XCTAssertTrue(Forms.answered(q("pronouns"), FormDraftAnswer(status: "prefer_not")))
        XCTAssertFalse(Forms.answered(q("phone"), FormDraftAnswer(status: "prefer_not")))
        // What goes to the Mac is plain JSON.
        let body = FormDraftAnswer(value: .object(["min": .string("1")]), guess: true).json
        XCTAssertEqual(body["guess"] as? Bool, true)
        XCTAssertEqual((body["value"] as? [String: Any])?["min"] as? String, "1")
    }

    func testKnowsWhenTheChatAlreadyShowsWork() throws {
        func msgs(_ json: String) throws -> [Message] { try JSONDecoder().decode([Message].self, from: Data(json.utf8)) }
        let live = #"{"id":"r","projectId":"p","role":"run","text":"","at":1,"run":{"live":true,"startedAt":1,"phases":[{"title":"Looked around","state":"live","steps":["Read a"]}]}}"#
        let line = #"{"id":"a","projectId":"p","role":"assistant","text":"First I'll check.","at":2}"#
        XCTAssertTrue(try msgs("[\(live)]").runShowsAtEnd)
        // The agent wrote a line after its last step: the run no longer shows at the bottom.
        XCTAssertFalse(try msgs("[\(live),\(line)]").runShowsAtEnd)
        let cut = #"[{"id":"r","projectId":"p","role":"run","text":"","at":1,"run":{"live":false,"cut":"closed","startedAt":1,"endedAt":5,"phases":[]}},{"id":"s","projectId":"p","role":"system","text":"The app was closed before this finished.","resume":true,"at":6}]"#
        let m = try msgs(cut)
        XCTAssertEqual(m[0].run?.cut, "closed")
        XCTAssertEqual(m[1].resume, true)
        XCTAssertFalse(m.runShowsAtEnd)
    }

    /// Only somebody speaking after the live run takes its place at the end of the chat. Same list as the Mac's
    /// QUIET_ROLES (app/src/shared/run-at-end.ts).
    func testQuietMessagesAfterALiveRunLeaveItAtTheEnd() throws {
        func msgs(_ json: String) throws -> [Message] { try JSONDecoder().decode([Message].self, from: Data(json.utf8)) }
        func run(live: Bool) -> String {
            #"{"id":"r","projectId":"p","role":"run","text":"","at":1,"run":{"live":\#(live),"startedAt":1,"phases":[{"title":"Looked around","state":"\#(live ? "live" : "done")","steps":["Read a"]}]}}"#
        }
        func after(_ role: String, id: String = "x") -> String { #"{"id":"\#(id)","projectId":"p","role":"\#(role)","text":"x","at":2}"# }
        XCTAssertEqual(RunAtEnd.quietRoles, ["card", "image", "form", "artifact", "memory", "routine", "data", "access", "talk"])
        for role in RunAtEnd.quietRoles.sorted() {
            XCTAssertTrue(try msgs("[\(run(live: true)),\(after(role))]").runShowsAtEnd, "\(role) after a live run")
            XCTAssertFalse(try msgs("[\(run(live: false)),\(after(role))]").runShowsAtEnd, "\(role) after an ended run")
        }
        // Several of them in a row, as a working agent makes them.
        XCTAssertTrue(try msgs("[\(run(live: true)),\(after("talk", id: "a")),\(after("memory", id: "b")),\(after("artifact", id: "c")),\(after("card", id: "d"))]").runShowsAtEnd)
        for role in ["assistant", "user", "system"] {
            XCTAssertFalse(try msgs("[\(run(live: true)),\(after(role))]").runShowsAtEnd, "\(role) after a live run")
            XCTAssertFalse(try msgs("[\(run(live: true)),\(after(role, id: "a")),\(after("memory", id: "b"))]").runShowsAtEnd, "\(role), then a quiet line")
        }
        XCTAssertFalse(try msgs("[\(run(live: false))]").runShowsAtEnd, "an ended run")
        XCTAssertFalse(try msgs("[\(after("memory"))]").runShowsAtEnd, "no run at all")
    }

    /// A real answer from the Mac app's `GET /api/agents` (fake engine, ChatGPT on an API key and set as the default).
    func testReadsMainAgents() throws {
        let url = try XCTUnwrap(Bundle(for: ModelTests.self).url(forResource: "agents", withExtension: "json"))
        let v = try JSONDecoder().decode(AgentsView.self, from: Data(contentsOf: url))
        XCTAssertEqual(v.default, "codex")
        // Older Macs only list 4 agents; choices follows what the Mac sent.
        XCTAssertEqual(v.choices.map(\.id), ["claude", "codex", "grok", "gemini"])
        XCTAssertEqual(v.info("codex")?.ready, true)
        XCTAssertEqual(v.info("gemini")?.tone, "need")
        XCTAssertEqual(v.models("gemini").first?.efforts, [])
        XCTAssertEqual(Words.model("gpt-6.2-sol", agent: "codex", in: v.models("codex")), "GPT-6.2 Sol")
        // Unknown agents aren't in an older Mac's response, and have no built-in fallback list.
        XCTAssertEqual(v.models("antigravity"), [])
    }

    func testAntigravityAndNeutralFallback() throws {
        XCTAssertEqual(Words.agent("antigravity"), "Antigravity")
        XCTAssertEqual(Words.agent(nil), "Claude")
        XCTAssertEqual(Words.agent(""), "Claude")
        XCTAssertEqual(Words.agent("future-ai"), "Future-ai")

        XCTAssertEqual(AgentMark.asset(for: "antigravity"), "agent-antigravity")
        XCTAssertEqual(AgentMark.asset(for: nil), "agent-claude")
        XCTAssertEqual(AgentMark.asset(for: "claude"), "agent-claude")
        XCTAssertEqual(AgentMark.asset(for: "codex"), "agent-openai")
        XCTAssertEqual(AgentMark.asset(for: "grok"), "agent-grok")
        XCTAssertEqual(AgentMark.asset(for: "gemini"), "agent-gemini")
        // Unknown future agents use a neutral icon, never Claude's.
        XCTAssertNil(AgentMark.asset(for: "future-ai"))
    }

    func testMatchesMacModelListAndFiltersOlderModels() throws {
        let json = #"""
        {
          "default": "antigravity",
          "agents": [
            {
              "id": "claude",
              "installed": true, "plan": true, "key": false, "ready": true,
              "line": "Connected", "tone": "ok", "modelsFrom": "agent",
              "models": [
                {"id": "claude-opus-4-8", "label": "Opus 4.8", "efforts": ["low", "medium", "high"], "isDefault": true},
                {"id": "claude-sonnet-4-5-20250929", "label": "Sonnet 4.5", "efforts": ["low", "medium"], "older": true}
              ]
            },
            {
              "id": "antigravity",
              "installed": true, "plan": true, "key": false, "ready": true,
              "line": "Connected · your Google AI plan through Antigravity CLI", "tone": "ok", "modelsFrom": "agent",
              "modelsChecking": false,
              "models": [
                {"id": "gemini-4-neon", "label": "Gemini 4 Neon", "efforts": [], "isDefault": true},
                {"id": "claude-opus-5-5", "label": "Opus 5.5", "efforts": []}
              ]
            },
            {
              "id": "grok",
              "installed": true, "plan": false, "key": false, "ready": false,
              "line": "Not connected", "tone": "", "modelsFrom": "none",
              "models": []
            }
          ]
        }
        """#
        let v = try JSONDecoder().decode(AgentsView.self, from: Data(json.utf8))
        XCTAssertEqual(v.choices.map(\.id), ["claude", "antigravity", "grok"])
        // Menus leave out `older: true` models, matching Mac's menuModels().
        XCTAssertEqual(v.menuModels("claude").map(\.id), ["claude-opus-4-8"])
        XCTAssertEqual(v.models("claude").map(\.id), ["claude-opus-4-8", "claude-sonnet-4-5-20250929"])
        XCTAssertEqual(v.menuModels("antigravity").map(\.id), ["gemini-4-neon", "claude-opus-5-5"])
        // Empty list stays empty: no built-in fallback models.
        XCTAssertEqual(v.menuModels("grok"), [])
        // Default model and label helpers match Mac.
        XCTAssertEqual(Words.defaultModel(in: v.models("antigravity"))?.id, "gemini-4-neon")
        XCTAssertEqual(Words.defaultEntry(in: v.models("antigravity")), "Default (Gemini 4 Neon)")
        XCTAssertEqual(Words.defaultEntry(in: []), "Its default")
        XCTAssertEqual(Words.model("", agent: "antigravity", in: v.models("antigravity")), "Gemini 4 Neon")
        XCTAssertEqual(Words.model("", agent: "grok", in: []), "Default model")
        XCTAssertEqual(Words.model("claude-opus-4-8", agent: "claude", in: []), "Opus 4.8")
        // Lenient fields tolerate wrong types from a future Mac without failing decode.
        let weird = #"{"default":"claude","agents":[{"id":"claude","installed":true,"plan":true,"key":false,"ready":true,"line":"ok","tone":"ok","modelsFrom":"agent","modelsChecking":"yes","modelsError":123,"models":[{"id":"m","label":"M","efforts":[],"older":"nope","isDefault":1}]}]}"#
        let vw = try JSONDecoder().decode(AgentsView.self, from: Data(weird.utf8))
        XCTAssertNil(vw.info("claude")?.modelsChecking)
        XCTAssertNil(vw.info("claude")?.modelsError)
        XCTAssertNil(vw.models("claude").first?.older)
        XCTAssertNil(vw.models("claude").first?.isDefault)
    }

    func testPicksTheNearestEffortAModelHas() {
        let grok = AgentModel(id: "grok-4.6", label: "Grok 4.6", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium")
        let gemini = AgentModel(id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", efforts: [])
        XCTAssertEqual(Words.pickEffort(grok, "max"), "xhigh")
        XCTAssertEqual(Words.pickEffort(grok, "high"), "high")
        XCTAssertEqual(Words.pickEffort(gemini, "max"), "max")
    }

    /// A message held for an AI, its card, and tips seen, as the Mac's fake engine sent them.
    func testReadsWaitingMessagesAndTips() throws {
        let json = #"""
        {"projects": [], "settings": {"tipsSeen": ["memory"]}, "messages": [
          {"projectId": "p_1", "role": "user", "text": "Now add a test", "id": "m_1", "at": 1795071502877, "waiting": true},
          {"projectId": "p_1", "role": "system", "text": "Gemini hit its usage limit.", "blocked": {"agent": "gemini", "why": "limit", "resetAt": 1795078702999}, "id": "m_2", "at": 1795071503000}
        ]}
        """#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snap.tipsSeen, ["memory"])
        XCTAssertEqual(snap.messages.first?.waiting, true)
        XCTAssertEqual(snap.messages.last?.blocked, AgentBlock(agent: "gemini", why: "limit", resetAt: 1795078702999))
        // Older Macs send no settings at all.
        XCTAssertEqual(try JSONDecoder().decode(Snapshot.self, from: Data(#"{"projects": []}"#.utf8)).tipsSeen, [])
    }

    // Search finds the same things as ⌘K on the Mac: names, task titles and what was said, every word typed.
    func testSearchFindsNamesTasksAndMessages() throws {
        let snap = try fixture()
        XCTAssertTrue(Search.find("   ", in: snap).isEmpty)
        XCTAssertEqual(Search.find("job", in: snap).projects.map(\.name), ["Job scout"])
        XCTAssertEqual(Search.find("map legend", in: snap).tasks.map(\.title), ["Fix the map legend, it needs the shell"])
        let fares = Search.find("RINGGIT fares", in: snap).messages
        XCTAssertEqual(fares.map(\.message.text), ["Saved to memory: \"Fares are in ringgit\". The owner can see or delete it under Memory.", "remember that fares are in ringgit"])
        XCTAssertEqual(fares.first?.project?.name, "KL transit")
        XCTAssertNil(fares.first?.task)
        XCTAssertTrue(Search.find("made up", in: snap).messages.allSatisfy { $0.message.role == "assistant" || $0.message.role == "user" })
    }

    func testSearchSnippetIsPlainAndStartsAtAWord() {
        XCTAssertEqual(Search.plain("This is **made up**.\n\n- one"), "This is made up. - one")
        let long = String(repeating: "word ", count: 20) + "needle here"
        let s = Search.snippet(long, ["needle"])
        XCTAssertTrue(s.hasPrefix("…word"))
        XCTAssertTrue(s.contains("needle here"))
    }

    /// A long message's snippet is cut from a window around the match (P09), and reads as it did from the whole text.
    func testSearchSnippetOfALongMessageComesFromAWindow() {
        let para = "Some **bold** words and `code` in a [link](https://x.y) that wraps on.\n\n"
        for at in [0, 3, 20, 60] {
            let long = String(repeating: para, count: at) + "the needle sits here, " + String(repeating: para, count: 40)
            XCTAssertNotNil(Search.bounds(long, ["needle"]), "long enough to cut")
            let whole: String = {
                let flat = Search.plain(long)
                let first = flat.range(of: "needle", options: .caseInsensitive)!.lowerBound
                var start = flat.index(first, offsetBy: -36, limitedBy: flat.startIndex) ?? flat.startIndex
                if start > flat.startIndex, let space = flat[start...].firstIndex(of: " "), space < first { start = flat.index(after: space) }
                let end = flat.index(start, offsetBy: 160, limitedBy: flat.endIndex) ?? flat.endIndex
                return (start > flat.startIndex ? "…" : "") + String(flat[start..<end])
            }()
            XCTAssertEqual(Search.snippet(long, ["needle"]), whole, "needle after \(at) paragraphs")
        }
        XCTAssertNil(Search.bounds("short needle", ["needle"]))
    }

    /// workflows-state.json is a real `GET /api/state` from the Mac app's fake engine: two workflows (the first sent
    /// the old way, with proof ticks the Mac folded into the descriptions), one task that went through every step,
    /// and one stuck on its screenshots step.
    func testReadsWorkflowsAndTaskSteps() throws {
        let url = try XCTUnwrap(Bundle(for: ModelTests.self).url(forResource: "workflows-state", withExtension: "json"))
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
        XCTAssertEqual(snap.workflows.map(\.name), ["Ship a change", "Fix a bug"])
        XCTAssertEqual(snap.defaultWorkflow, snap.workflows.first?.id)
        XCTAssertEqual(snap.workflows[0].steps[2].text, "Start it with make dev, open what changed, and try it like a user would. Proof: screenshots.")
        XCTAssertNil(snap.workflows[1].steps[0].text)
        let done = try XCTUnwrap(snap.tasks.first { $0.status == "ready" }?.workflow)
        XCTAssertTrue(done.steps.allSatisfy { $0.state == "done" })
        XCTAssertNil(done.line)
        XCTAssertEqual(done.steps[2].shots?.count, 2)
        XCTAssertEqual(done.steps[3].note?.contains("make test"), true)
        XCTAssertEqual(done.steps[4].link, "https://example.com/fake/pull/1")
        let stuck = try XCTUnwrap(snap.tasks.first { $0.status == "needs" })
        XCTAssertEqual(stuck.question?.step, true)
        XCTAssertEqual(stuck.question?.options, ["Try again", "Skip this step"])
        XCTAssertEqual(stuck.workflow?.line, "Step 3 of 5 · Check it running")
    }

    func testStepJSONIsNameAndDescription() {
        XCTAssertEqual(WorkflowStep(id: "ws-1", title: "Ship", text: "").json.keys.sorted(), ["id", "title"])
        XCTAssertEqual(WorkflowStep(id: "ws-2", title: "Test", text: "Run make test").json["text"] as? String, "Run make test")
    }

    func testWorkDotsRiseAndRest() {
        XCTAssertEqual(WorkDots.lift(0), 0, accuracy: 0.001)
        XCTAssertEqual(WorkDots.lift(0.36), 1, accuracy: 0.001)
        XCTAssertEqual(WorkDots.lift(0.72), 0, accuracy: 0.001)
        XCTAssertEqual(WorkDots.lift(1.0), 0, accuracy: 0.001)
        XCTAssertEqual(WorkDots.lift(1.2 + 0.36), 1, accuracy: 0.001)
        XCTAssertEqual(WorkDots.lift(-0.84), 1, accuracy: 0.001)
    }

    /// A pull request that is open with checks passing, with `extra` (like `,"checks":"fail"`) replacing those fields.
    private func pr(_ extra: String = "") throws -> PullRequest {
        var fields: [String: Any] = ["id": "pr_1", "taskId": "t", "folderName": "app", "url": "https://github.com/me/app/pull/7", "state": "open", "checks": "pass"]
        let over = try JSONSerialization.jsonObject(with: Data(("{" + extra.dropFirst() + "}").utf8)) as? [String: Any] ?? [:]
        fields.merge(over) { _, new in new }
        return try JSONDecoder().decode(PullRequest.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    func testPrsPillToneGoesRedThenAmberThenGreenThenPurple() throws {
        let ready = try pr(), wait = try pr(#","checks":"pending""#), fail = try pr(#","checks":"fail""#)
        let merged = try pr(#","state":"merged""#), draft = try pr(#","draft":true"#), closed = try pr(#","state":"closed""#)
        XCTAssertEqual(PullRequest.pillTone([ready, wait, fail, merged]), "fail")
        XCTAssertEqual(PullRequest.pillTone([ready, wait, merged]), "wait")
        XCTAssertEqual(PullRequest.pillTone([ready, ready, draft]), "ready")
        XCTAssertEqual(PullRequest.pillTone([ready, merged]), "ready")
        XCTAssertEqual(PullRequest.pillTone([merged, merged, closed]), "merged")
        XCTAssertNil(PullRequest.pillTone([draft, closed]))
        XCTAssertNil(PullRequest.pillTone([]))
    }

    func testQueuedPromptsAndMessageDeliveryDecodeSafely() throws {
        let json = """
        {
          "projects": [], "tasks": [], "prs": [], "notes": [],
          "messages": [
            {"id":"m1","projectId":"p1","role":"user","text":"Hi","delivery":"read","at":1},
            {"id":"m2","projectId":"p1","role":"user","text":"Next","delivery":"queued","at":2},
            {"id":"m3","projectId":"p1","role":"user","text":"Legacy","at":3}
          ],
          "queued": [
            {"id":"qp_1","projectId":"p1","taskId":"t1","text":"Follow up","kind":"next","paused":true,"createdAt":10}
          ]
        }
        """
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        // The Mac still sends delivery for older phones; this phone ignores it.
        XCTAssertEqual(snap.messages.map(\.text), ["Hi", "Next", "Legacy"])
        XCTAssertEqual(snap.queued.count, 1)
        XCTAssertEqual(snap.queued[0].text, "Follow up")
        XCTAssertEqual(snap.queued[0].paused, true)

        // Older Mac without queued or delivery still decodes cleanly.
        let older = #"{"projects":[],"tasks":[],"messages":[],"prs":[],"notes":[]}"#
        let snapOld = try JSONDecoder().decode(Snapshot.self, from: Data(older.utf8))
        XCTAssertEqual(snapOld.queued, [])
    }

    func testRunHealthAndErrorBlockDecodeSafely() throws {
        let json = """
        {
          "projects": [
            {"id":"p1","name":"P","face":"k","leadBusy":true,"leadHealth":{"phase":"retrying","since":100,"attempt":1,"maxAttempts":3,"retryAt":5000,"reason":"529 Overloaded"},"lastActivity":1,"lastLine":""}
          ],
          "tasks": [
            {"id":"t1","projectId":"p1","title":"T","brief":"B","model":"m","effort":"medium","status":"working","busy":true,"liveHealth":{"phase":"stalled","since":100,"lastEventAt":200},"line":"","createdAt":1,"updatedAt":1}
          ],
          "messages": [
            {"id":"m1","projectId":"p1","role":"system","text":"Stopped","blocked":{"agent":"claude","why":"error","error":"503 Service Unavailable"},"at":1}
          ],
          "prs": [], "notes": []
        }
        """
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snap.projects[0].leadHealth?.phase, "retrying")
        XCTAssertEqual(snap.projects[0].leadHealth?.attempt, 1)
        XCTAssertEqual(snap.tasks[0].liveHealth?.phase, "stalled")
        XCTAssertEqual(snap.messages[0].blocked?.why, "error")
        XCTAssertEqual(snap.messages[0].blocked?.error, "503 Service Unavailable")
    }

    @MainActor
    func testOfflineOutboxPersistsEditsAndCancels() {
        let key = "surfers.offlineOutbox"
        UserDefaults.standard.removeObject(forKey: key)
        defer { UserDefaults.standard.removeObject(forKey: key) }

        let store = AppStore()
        store.enqueueOffline(projectId: "p1", taskId: nil, text: "Check build on wake")
        store.enqueueOffline(projectId: "p1", taskId: "t1", text: "Fix typo")
        XCTAssertEqual(store.outboxItems(projectId: "p1").count, 1)
        XCTAssertEqual(store.outboxItems(projectId: "p1", taskId: "t1").count, 1)

        let firstId = store.outbox[0].id
        store.editOutbox(firstId, text: "Check CI on wake")
        XCTAssertEqual(store.outbox[0].text, "Check CI on wake")

        // Survives a fresh AppStore launch from UserDefaults.
        let reloaded = AppStore()
        XCTAssertEqual(reloaded.outbox.count, 2)
        XCTAssertEqual(reloaded.outbox[0].text, "Check CI on wake")

        reloaded.cancelOutbox(firstId)
        XCTAssertEqual(reloaded.outbox.count, 1)
    }

    func testLegacyDefaultsMoveToTheirSurfersNames() throws {
        let suite = "LegacyDefaultsTests-\(UUID().uuidString)"
        let d = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { d.removePersistentDomain(forName: suite) }
        d.set(Data("old outbox".utf8), forKey: "ao.offlineOutbox")
        d.set(["t_1"], forKey: "ao.foldedBriefs")
        d.set(["t_old"], forKey: "ao.openBriefs")
        d.set(["t_new"], forKey: "surfers.openBriefs")

        LegacyDefaults.migrate(d)

        XCTAssertEqual(d.data(forKey: "surfers.offlineOutbox"), Data("old outbox".utf8), "copied")
        XCTAssertEqual(d.stringArray(forKey: "surfers.foldedBriefs"), ["t_1"], "copied")
        XCTAssertEqual(d.stringArray(forKey: "surfers.openBriefs"), ["t_new"], "an existing new value is kept")
        for old in ["ao.offlineOutbox", "ao.foldedBriefs", "ao.openBriefs"] {
            XCTAssertNil(d.object(forKey: old), "\(old) removed")
        }
        // Running again changes nothing.
        LegacyDefaults.migrate(d)
        XCTAssertEqual(d.stringArray(forKey: "surfers.foldedBriefs"), ["t_1"])
    }

    func testBackgroundJobsDecodeSafely() throws {
        let json = """
        {
          "projects": [], "tasks": [], "messages": [], "prs": [], "notes": [],
          "jobs": [
            {"id":"job_1","projectId":"p1","taskId":"t1","label":"Test suite","command":"npm test","status":"running","startedAt":1000,"tail":"3 passed"}
          ]
        }
        """
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snap.jobs.count, 1)
        XCTAssertEqual(snap.jobs[0].label, "Test suite")
        XCTAssertEqual(snap.jobs[0].tail, "3 passed")
    }

    /// A running job that printed nothing for ten minutes says so on its pill; a finished one never does.
    func testARunningJobSaysHowLongItHasBeenQuiet() throws {
        func job(_ extra: String) throws -> BackgroundJob {
            try JSONDecoder().decode(BackgroundJob.self, from: Data("{\"id\":\"j\",\"projectId\":\"p\",\"taskId\":\"t\",\"label\":\"Wait for CI\",\"command\":\"x\",\"startedAt\":0\(extra)}".utf8))
        }
        let min: Double = 60_000
        let running = try job(",\"status\":\"running\",\"lastOutputAt\":\(5 * min)")
        XCTAssertEqual(running.quietMs(now: 14 * min), 0)
        XCTAssertEqual(running.quietMs(now: 15 * min), 10 * min)
        XCTAssertEqual(BackgroundJob.quietWords(running.quietMs(now: 17 * min)), "12m")
        XCTAssertEqual(BackgroundJob.quietWords(75 * min), "1h 15m")
        // An older Mac sends no lastOutputAt: counted from its start.
        XCTAssertEqual(try job(",\"status\":\"running\"").quietMs(now: 11 * min), 11 * min)
        XCTAssertEqual(try job(",\"status\":\"done\",\"endedAt\":\(min)").quietMs(now: 60 * min), 0)
    }

    /// The model picker's line under an AI's models never sticks: asking, then why it failed with Try again, the
    /// same as ModelsStatus on the Mac; and Claude's stand-in names ("known") read as a normal list.
    func testModelPickerSaysWhenItCouldNotGetTheModels() throws {
        func info(_ extra: String, models: String = "[]", from: String = "none") throws -> AgentInfo {
            let json = #"{"id":"claude","installed":true,"plan":true,"key":false,"ready":true,"line":"","tone":"ok","models":"# + models + #","modelsFrom":""# + from + #"""# + extra + "}"
            return try JSONDecoder().decode(AgentInfo.self, from: Data(json.utf8))
        }
        let known = #"[{"id":"claude-opus-5-5","label":"Opus 5.5","efforts":[],"isDefault":true},{"id":"claude-fable-5-2","label":"Fable 5.2","efforts":[]}]"#
        XCTAssertEqual(Words.modelsStatus(try info(#","modelsChecking":true"#), none: true)?.text, "Asking for its models…")
        let failed = Words.modelsStatus(try info(#","modelsError":"offline""#), none: true)
        XCTAssertEqual(failed?.text, "Couldn't get its models")
        XCTAssertEqual(failed?.retry, true)
        let k = try info(#","modelsError":"offline""#, models: known, from: "known")
        XCTAssertEqual(Words.menuModels(k.models).map(\.label), ["Opus 5.5", "Fable 5.2"])
        XCTAssertEqual(Words.modelsStatus(k, none: false)?.text, "Couldn't reach Claude Code")
        XCTAssertEqual(Words.model("claude-opus-5-5", agent: "claude", in: k.models), "Opus 5.5")
        XCTAssertNil(Words.modelsStatus(try info("", models: known, from: "agent"), none: false))
    }
}
