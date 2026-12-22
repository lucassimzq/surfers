import SwiftUI
import XCTest
@testable import Surfers

/// A bot's own chat reads like a friend talking: its work in its reply, its news, routine runs as its own messages and
/// one digest a day for quiet ones, as on the Mac (app/src/shared/crew-chat.ts).
@MainActor
final class CrewChatTests: XCTestCase {
    private let day = 86_400_000.0
    private let json = #"""
    {
      "projects": [{"id":"p","kind":"bot","name":"Job Searcher","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}],
      "tasks": [
        {"id":"t1","projectId":"p","title":"Apply to 6 jobs","brief":"","model":"","effort":"medium","status":"working","busy":true,"line":"","createdAt":1,"updatedAt":1,"fromMessageId":"u1"},
        {"id":"t2","projectId":"p","title":"Tracker cleanup","brief":"","model":"","effort":"medium","status":"needs","busy":false,"line":"","createdAt":2,"updatedAt":2,"fromMessageId":"u1","question":{"id":"q1","kind":"question","text":"Delete them?","options":["Yes","No"]}},
        {"id":"t3","projectId":"p","title":"Search LinkedIn","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"","createdAt":3,"updatedAt":3,"fromMessageId":"u2"},
        {"id":"r1","projectId":"p","title":"Daily email check","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"","createdAt":4,"updatedAt":4,"routineId":"rt","quiet":true},
        {"id":"r2","projectId":"p","title":"Daily email check","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"","createdAt":5,"updatedAt":5,"routineId":"rt","quiet":true},
        {"id":"r3","projectId":"p","title":"Daily email check","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"Riot Games said no.","createdAt":6,"updatedAt":6,"routineId":"rt"},
        {"id":"r4","projectId":"p","title":"Daily email check","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"","createdAt":7,"updatedAt":7,"routineId":"rt","quiet":true}
      ],
      "messages": [
        {"id":"u1","projectId":"p","role":"user","text":"apply and clean up","at":1000},
        {"id":"q0","projectId":"p","role":"run","text":"","quiet":true,"at":1001},
        {"id":"k1","projectId":"p","role":"card","text":"","cardTaskId":"t1","at":1001},
        {"id":"k2","projectId":"p","role":"card","text":"","cardTaskId":"t2","at":1001},
        {"id":"a1","projectId":"p","role":"assistant","text":"On it: two tasks.","quiet":true,"at":1002},
        {"id":"n1","projectId":"p","role":"assistant","text":"Delete them?","fromTask":{"id":"t2","title":"Tracker cleanup"},"news":{"kind":"ask","ask":"q1"},"at":1003},
        {"id":"n0","projectId":"p","role":"assistant","text":"Old question","fromTask":{"id":"t2","title":"Tracker cleanup"},"news":{"kind":"ask","ask":"q0"},"at":1004},
        {"id":"u2","projectId":"p","role":"user","text":"search linkedin","at":2000},
        {"id":"k3","projectId":"p","role":"card","text":"","cardTaskId":"t3","at":2001},
        {"id":"c1","projectId":"p","role":"card","text":"","cardTaskId":"r1","at":DAY1A},
        {"id":"c2","projectId":"p","role":"card","text":"","cardTaskId":"r2","at":DAY1B},
        {"id":"c3","projectId":"p","role":"card","text":"","cardTaskId":"r3","at":DAY1C},
        {"id":"c4","projectId":"p","role":"card","text":"","cardTaskId":"r4","at":DAY2}
      ]
    }
    """#

    private func snap() throws -> Snapshot {
        // Times well apart on this device's own clock: two quiet runs one day, a loud one, a quiet one the next day.
        let base = (Date().timeIntervalSince1970 * 1000 / day).rounded(.down) * day - 10 * day
        let noon = base + day / 2
        let text = json.replacingOccurrences(of: "DAY1A", with: "\(Int(noon))").replacingOccurrences(of: "DAY1B", with: "\(Int(noon + 3_600_000))")
            .replacingOccurrences(of: "DAY1C", with: "\(Int(noon + 7_200_000))").replacingOccurrences(of: "DAY2", with: "\(Int(noon + day))")
        return try JSONDecoder().decode(Snapshot.self, from: Data(text.utf8))
    }

    /// The chat as the index keeps it: cards hanging under your messages and hushed rows left out.
    private func chat(_ s: Snapshot) -> (msgs: [Message], under: [String: [String]]) {
        let bt = BotThreads.layout(s.messages, tasks: s.tasks)
        return (s.messages.filter { !bt.hidden.contains($0.id) && !CrewChat.hushed($0) }, bt.under)
    }

    func testWorkSitsInTheReplyThatAnsweredYou() throws {
        let s = try snap()
        let (msgs, under) = chat(s)
        // The quiet turn keeps its reply, without its worked row.
        XCTAssertTrue(msgs.contains { $0.id == "a1" })
        XCTAssertFalse(msgs.contains { $0.id == "q0" })
        let out = CrewChat.layout(msgs, tasks: s.tasks, under: under)
        XCTAssertEqual(out.rows["a1"], ["t1", "t2"])
        XCTAssertEqual(out.hosts["a1"], "u1")
        // Nothing answered "search linkedin": its work gets a bubble of its own.
        XCTAssertEqual(out.loose["u2"], ["t3"])
        XCTAssertNil(out.rows["n1"])
    }

    func testOnlyTheNewestAskThatStillMatchesIsLive() throws {
        let s = try snap()
        let (msgs, under) = chat(s)
        // n0 came later but asks a question the task no longer waits on: the newest ask decides, so nothing is live.
        let out = CrewChat.layout(msgs, tasks: s.tasks, under: under)
        XCTAssertNil(out.asking["t2"])
        // Without the stale one, n1 still asks.
        let fresh = CrewChat.layout(msgs.filter { $0.id != "n0" }, tasks: s.tasks, under: under)
        XCTAssertEqual(fresh.asking["t2"], "n1")
        XCTAssertTrue(CrewChat.stillAsks(msgs.first { $0.id == "n1" }!, s.tasks.first { $0.id == "t2" }))
    }

    func testQuietRoutineRunsInARowFoldIntoOneDigest() throws {
        let s = try snap()
        let (msgs, under) = chat(s)
        let out = CrewChat.layout(msgs, tasks: s.tasks, under: under)
        XCTAssertEqual(out.folded, ["c1", "c2", "c4"])
        // The row's last quiet run carries its digest; the loud run speaks for itself and ends the row before it.
        XCTAssertEqual(out.digest["c2"], ["r1", "r2"])
        XCTAssertEqual(out.digest["c4"], ["r4"])
        XCTAssertEqual(out.runCards, ["c3"])
        let runs = ["r1", "r2"].compactMap { id in s.tasks.first { $0.id == id } }
        XCTAssertEqual(CrewChat.digestLine(runs), "Daily email check ran 2 times, nothing new.")
        XCTAssertEqual(CrewChat.digestLine(Array(runs.prefix(1))), "Daily email check: nothing new.")
        XCTAssertEqual(CrewChat.runSaid(s.tasks.first { $0.id == "r3" }!), "Riot Games said no.")
        // Once a day for several days says so.
        XCTAssertEqual(CrewChat.digestLine(runs, day: { String($0) }), "Daily email check: nothing new for 2 days.")
    }

    /// Quiet runs fold whatever the day, as long as nothing else is said between them: a run that found something ends
    /// the row, the app's own quiet rows (memory, data, a quiet turn's run) don't. As the Mac's crew-chat.test.ts.
    func testARowOfQuietRunsCarriesOnAcrossDays() throws {
        func task(_ id: String, quiet: Bool) -> String {
            #"{"id":"\#(id)","projectId":"p","title":"Daily email check","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"","createdAt":1,"updatedAt":1,"routineId":"r","quiet":\#(quiet)}"#
        }
        func card(_ id: String, _ task: String, _ at: Int) -> String {
            #"{"id":"\#(id)","projectId":"p","role":"card","text":"","cardTaskId":"\#(task)","at":\#(at)}"#
        }
        let msgs = [card("c1", "q1", 10), card("c2", "news", 20), card("c3", "q2", 30), #"{"id":"h","projectId":"p","role":"run","text":"","quiet":true,"at":100}"#,
                    #"{"id":"m","projectId":"p","role":"memory","text":"","at":150}"#, card("c4", "q3", 200 + Int(day))]
        let json = #"{"projects":[{"id":"p","kind":"bot","name":"Mail","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}],"tasks":["#
            + [task("q1", quiet: true), task("news", quiet: false), task("q2", quiet: true), task("q3", quiet: true)].joined(separator: ",") + #"],"messages":["# + msgs.joined(separator: ",") + "]}"
        let s = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        let out = CrewChat.layout(s.messages, tasks: s.tasks, under: [:])
        XCTAssertEqual(out.folded, ["c1", "c3", "c4"])
        XCTAssertEqual(out.digest["c1"], ["q1"])
        XCTAssertEqual(out.digest["c4"], ["q2", "q3"])
        XCTAssertEqual(out.runCards, ["c2"])
        XCTAssertEqual(out.digest.count, 2)
        // Something said in between ends the row there.
        var said = s.messages
        said.insert(try JSONDecoder().decode(Message.self, from: Data(#"{"id":"a","projectId":"p","role":"assistant","text":"Hi","at":160}"#.utf8)), at: 5)
        let broken = CrewChat.layout(said, tasks: s.tasks, under: [:])
        XCTAssertEqual(broken.digest["c3"], ["q2"])
        XCTAssertEqual(broken.digest["c4"], ["q3"])
    }

    func testTheFaceGoesOnTheFirstThingTheBotSaysAfterYou() throws {
        let s = try snap()
        let (msgs, under) = chat(s)
        let look = ChatLook.make(msgs, busy: false, threadsUnder: under, tasks: s.tasks)
        let heads = look.crew?.heads ?? []
        // After "apply and clean up": the reply, not the news under it.
        XCTAssertTrue(heads.contains("a1"))
        XCTAssertFalse(heads.contains("n1"))
        // After "search linkedin": its own work bubble.
        XCTAssertTrue(heads.contains("work-u2"))
        // A time line starts a new burst: each day's digest and the loud run after a gap carry the face.
        XCTAssertTrue(heads.contains("c2"))
        XCTAssertFalse(heads.contains("c1"))
        XCTAssertTrue(heads.contains("c3"))
        XCTAssertTrue(heads.contains("c4"))
    }

    /// The face's centre sits on a one-line bubble's middle (8pt padding, a callout line, 8pt padding), at 3x.
    func testFaceCentresOnAOneLineBubble() {
        let bubble = UIHostingController(rootView: Text("On it.").font(.callout).padding(.vertical, 8)).sizeThatFits(in: CGSize(width: 300, height: 400))
        XCTAssertEqual(bubble.height * 3, (16 + UIFont.preferredFont(forTextStyle: .callout).lineHeight) * 3, accuracy: 1)
        XCTAssertEqual((CrewFace.top + CrewFace.size / 2) * 3, bubble.height / 2 * 3, accuracy: 0.5)
    }

    /// A work row's status icon sits in a square as tall as its title line, so it centres on the title exactly.
    func testWorkRowIconCentresOnItsTitle() {
        let title = UIHostingController(rootView: Text("Apply to 6 jobs").font(.subheadline.weight(.semibold)).frame(minHeight: 20)).sizeThatFits(in: CGSize(width: 300, height: 400))
        // The title's line fits the 20pt square: both centre on the same line.
        XCTAssertEqual(title.height, 20, accuracy: 0.01)
    }

    /// Reading on from the last message of yours (a long chat's next change) gives what reading the whole chat gives,
    /// for every cut of the chat, and starts again from the top when the tasks changed.
    func testReadingOnFromYourLastMessageMatchesReadingItAll() throws {
        let s = try snap()
        let (msgs, under) = chat(s)
        for n in 1..<msgs.count {
            let head = Array(msgs[..<n])
            let before = CrewChat.look(head, rows: head, stamps: [], tasks: s.tasks, under: under)
            let on = CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under, before: before, same: n)
            let whole = CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under)
            XCTAssertEqual(on, whole, "cut at \(n)")
        }
        let changed = Array(s.tasks.dropFirst())
        let before = CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under)
        XCTAssertEqual(CrewChat.look(msgs, rows: msgs, stamps: [], tasks: changed, under: under, before: before, same: msgs.count),
                       CrewChat.look(msgs, rows: msgs, stamps: [], tasks: changed, under: under))
    }

    func testNewsNeverCountsAsUnread() throws {
        let s = try snap()
        var p = s.projects[0]
        p.seenAt = 0
        XCTAssertEqual(Unread.lead(p, s.messages.filter { $0.news != nil }), 0)
    }
}

/// One crew, two chat shapes: a bot with no repo has a plain chat (just replies, its work a quiet line, what the work
/// says and makes in the chat itself, no task to open); a bot with a repo keeps tasks. As on the Mac
/// (app/src/shared/crew-chat.ts, 'one crew, two chat shapes' in app/test/crew-chat.test.ts).
@MainActor
final class PlainChatTests: XCTestCase {
    private let json = #"""
    {
      "projects": [
        {"id":"p","kind":"bot","name":"Movie","face":"k","leadBusy":false,"lastActivity":1,"lastLine":"","seenAt":0,"folders":[{"path":"/notes","name":"notes","isGit":false,"canChange":true}]},
        {"id":"w","kind":"bot","name":"Dev","face":"k","leadBusy":false,"lastActivity":1,"lastLine":"","seenAt":0,"folders":[{"path":"/notes","name":"notes","isGit":false},{"path":"/r","name":"r","isGit":true}]},
        {"id":"n","kind":"bot","name":"New","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}
      ],
      "tasks": [
        {"id":"t1","projectId":"p","title":"Find Saturday seats","brief":"","model":"","effort":"medium","status":"ready","busy":false,"line":"","createdAt":1,"updatedAt":1,"fromMessageId":"u","readyAt":45,"seenAt":0,
         "nextSteps":[{"label":"Mark it done"},{"label":"Book the IMAX one"},{"label":"Mark as resolved"}]},
        {"id":"th","projectId":"p","title":"Group part","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"","createdAt":2,"updatedAt":2,"fromMessageId":"u","threadId":"thread"},
        {"id":"rt","projectId":"p","title":"Daily deals","brief":"","model":"","effort":"medium","status":"done","busy":false,"line":"","createdAt":3,"updatedAt":3,"routineId":"r"},
        {"id":"lo","projectId":"p","title":"Loose card","brief":"","model":"","effort":"medium","status":"working","busy":true,"line":"","createdAt":4,"updatedAt":4},
        {"id":"w1","projectId":"w","title":"Fix rounding","brief":"","model":"","effort":"medium","status":"ready","busy":false,"line":"","createdAt":5,"updatedAt":5,"fromMessageId":"wu","readyAt":45,"seenAt":0}
      ],
      "messages": [
        {"id":"u","projectId":"p","role":"user","text":"find seats","at":10},
        {"id":"gp","projectId":"p","taskId":"th","role":"artifact","text":"Group page","attachments":[{"id":"f0","name":"g.html"}],"at":15},
        {"id":"a","projectId":"p","role":"assistant","text":"On it.","at":20},
        {"id":"x1","projectId":"p","taskId":"t1","role":"assistant","text":"Checking…","progress":true,"at":25},
        {"id":"page","projectId":"p","taskId":"t1","role":"artifact","text":"Seats","attachments":[{"id":"f1","name":"seats.html"}],"at":30},
        {"id":"empty","projectId":"p","taskId":"t1","role":"artifact","text":"No file","at":31},
        {"id":"x2","projectId":"p","taskId":"t1","role":"assistant","text":"Two options.","at":35},
        {"id":"said","projectId":"p","role":"assistant","text":"Two options.","fromTask":{"id":"t1","title":"Find Saturday seats"},"news":{"kind":"said"},"at":40},
        {"id":"form","projectId":"p","taskId":"t1","role":"form","text":"","at":50},
        {"id":"ask","projectId":"p","role":"assistant","text":"Which one?","fromTask":{"id":"t1","title":"Find Saturday seats"},"news":{"kind":"ask","ask":"q1"},"at":60},
        {"id":"wu","projectId":"w","role":"user","text":"fix it","at":10},
        {"id":"wpage","projectId":"w","taskId":"w1","role":"artifact","text":"Report","attachments":[{"id":"f2","name":"r.html"}],"at":30},
        {"id":"wdone","projectId":"w","role":"assistant","text":"Fixed.","fromTask":{"id":"w1","title":"Fix rounding"},"news":{"kind":"done"},"at":40}
      ]
    }
    """#

    private func snap() throws -> Snapshot { try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8)) }
    private func project(_ s: Snapshot, _ id: String) -> Project { s.projects.first { $0.id == id }! }
    private func task(_ s: Snapshot, _ id: String) -> AgentTask { s.tasks.first { $0.id == id }! }

    func testAChatIsPlainUntilTheBotHasARepo() throws {
        let s = try snap()
        // A plain folder it may change is not a repo; no folders at all (a new bot, an older Mac) is plain too.
        XCTAssertEqual(CrewChat.chatShape(project(s, "p")), .plain)
        XCTAssertEqual(CrewChat.chatShape(project(s, "w")), .work)
        XCTAssertEqual(CrewChat.chatShape(project(s, "n")), .plain)
        XCTAssertEqual(CrewChat.chatShape(nil as Project?), .plain)
    }

    func testAPlainBotsWorkStaysInItsChatButNotGroupWorkOrALooseCard() throws {
        let s = try snap()
        let plain = project(s, "p")
        XCTAssertTrue(CrewChat.plainTask(task(s, "t1"), plain))
        XCTAssertTrue(CrewChat.plainTask(task(s, "rt"), plain))
        XCTAssertFalse(CrewChat.plainTask(task(s, "th"), plain))
        XCTAssertFalse(CrewChat.plainTask(task(s, "lo"), plain))
        XCTAssertFalse(CrewChat.plainTask(task(s, "w1"), project(s, "w")))
        XCTAssertFalse(CrewChat.plainTask(nil, plain))
    }

    func testWhatTheWorkMadeGoesInTheChatByTime() throws {
        let s = try snap()
        let own = s.messages.filter { $0.projectId == "p" && $0.taskId == nil }
        let extras = CrewChat.plainExtras(s.tasks.filter { $0.projectId == "p" }) { id in s.messages.filter { $0.taskId == id } }
        // The page with its file and the form; not the page without a file, a progress note, or a group thread's page.
        XCTAssertEqual(extras.map(\.id), ["page", "form"])
        XCTAssertEqual(CrewChat.withExtras(own, extras).map(\.id), ["u", "a", "page", "said", "form", "ask"])
        XCTAssertEqual(CrewChat.withExtras(own, []).map(\.id), own.map(\.id))
    }

    func testTheIndexPutsThemInAPlainChatOnly() throws {
        let s = try snap()
        let c = StateIndex.compute(s)
        XCTAssertEqual(c.chatMessages["p:p"]?.map(\.id), ["u", "a", "page", "said", "form", "ask"])
        // A bot with a repo keeps its chat as it was: what its task made stays in the task.
        XCTAssertEqual(c.chatMessages["p:w"]?.map(\.id), ["wu", "wdone"])
        // The task's own chat still holds it.
        XCTAssertTrue(c.chatMessages["t:t1"]?.contains { $0.id == "page" } ?? false)
    }

    func testWhatTheWorkSaidCountsAsUnreadInAPlainChatOnly() throws {
        let s = try snap()
        let said = s.messages.first { $0.id == "said" }!
        XCTAssertTrue(CrewChat.plainSaid(said))
        XCTAssertFalse(CrewChat.plainSaid(s.messages.first { $0.id == "ask" }!))
        XCTAssertFalse(CrewChat.plainSaid(s.messages.first { $0.id == "a" }!))
        // Plain: the reply counts, the Ready task nobody can open doesn't. Work: the other way round.
        // On its own (without the bot's "On it." before it) what the work said is still one unread reply; a question
        // never is, it has its yellow dot.
        XCTAssertEqual(Unread.lead(project(s, "p"), s.messages.filter { $0.id == "u" || $0.id == "said" }), 1)
        XCTAssertEqual(Unread.lead(project(s, "p"), s.messages.filter { $0.id == "u" || $0.id == "ask" }), 0)
        XCTAssertEqual(Unread.lead(project(s, "p"), s.messages), 1)
        XCTAssertEqual(Unread.project(project(s, "p"), s), 1)
        XCTAssertEqual(Unread.lead(project(s, "w"), s.messages), 0)
        XCTAssertEqual(Unread.project(project(s, "w"), s), 1)
        let c = StateIndex.compute(s)
        XCTAssertEqual(c.projects["p"]?.leadUnread, 1)
        XCTAssertEqual(c.projects["p"]?.totalUnread, 1)
        XCTAssertEqual(c.projects["w"]?.leadUnread, 0)
        XCTAssertEqual(c.projects["w"]?.totalUnread, 1)
    }

    /// The owner's sticky "1" (2026-12-08): in a plain chat, a reply that came after one you read is new, and opening
    /// the chat sees its Ready task, which has no page of its own to open.
    func testAPlainChatsWordsAfterAReplyYouReadCountAndOpeningItSeesItsTask() throws {
        let s = try snap()
        var p = project(s, "p")
        // You read "On it." (20); what the work said (40) came in after, with nothing of yours between.
        p.seenAt = 25
        let mine = s.messages.filter { $0.id == "u" || $0.id == "a" || $0.id == "said" }
        XCTAssertEqual(Unread.lead(p, mine), 1)
        // The index counts it the same way, whole and from a change at the end.
        var seen = s
        seen.projects[0] = p
        XCTAssertEqual(StateIndex.compute(seen).projects["p"]?.leadUnread, 1)
        XCTAssertEqual(Unread.speaker(p, mine, before: 2), "seen")
        XCTAssertEqual(Unread.lead(p, mine[2...], after: Unread.speaker(p, mine, before: 2)), 1)
        // One reply in several blocks still counts once.
        p.seenAt = 0
        XCTAssertEqual(Unread.lead(p, mine), 1)
        // Its Ready task (t1) is seen with the chat; a bot with a repo keeps its task to open.
        let own = s.ownTasks
        XCTAssertTrue(Unread.chatSeesTasks(project(s, "p"), own))
        XCTAssertFalse(Unread.chatSeesTasks(project(s, "w"), own))
    }

    func testItsNewestWordOffersTheNextStepsMinusTheOnesThatNeedATask() throws {
        let s = try snap()
        let own = s.messages.filter { $0.projectId == "p" && $0.taskId == nil }
        let out = CrewChat.layout(own, tasks: s.tasks.filter { $0.projectId == "p" && $0.threadId == nil }, under: ["u": ["t1"]])
        XCTAssertEqual(out.latestDone["t1"], "said")
        XCTAssertEqual(CrewChat.plainSteps(task(s, "t1").nextSteps).map(\.label), ["Book the IMAX one"])
        XCTAssertEqual(CrewChat.plainSteps(nil), [])
    }

    func testARoutineRunIsShownByItsLastWords() throws {
        let s = try snap()
        XCTAssertEqual(CrewChat.lastSaid(s.messages.filter { $0.taskId == "t1" }), "Two options.")
        XCTAssertEqual(CrewChat.lastSaid([]), "")
    }

    func testAPlainLineSaysWhatTheWorkDoesNow() throws {
        let s = try snap()
        XCTAssertEqual(PlainRow.line(task(s, "t1")), "Find Saturday seats")
        XCTAssertEqual(PlainRow.line(task(s, "lo")), "Starting")
    }
}

/// A work chat (a bot with a repo) carries only high-level information (owner's pick 2026-12-21): the news between two
/// messages of yours folds into one updates card, one line per job at its latest state, as on the Mac.
@MainActor
final class CrewUpdatesTests: XCTestCase {
    private func news(_ id: String, _ task: String, _ kind: String, _ at: Int, ask: String? = nil) -> String {
        let a = ask.map { #","ask":"\#($0)""# } ?? ""
        return #"{"id":"\#(id)","projectId":"p","role":"assistant","text":"\#(id) text","fromTask":{"id":"\#(task)","title":"\#(task)"},"news":{"kind":"\#(kind)"\#(a)},"at":\#(at)}"#
    }

    /// `first`: what the first job is at, waiting on your pick of options it showed unless told otherwise.
    private func snap(first: String = "needs") throws -> Snapshot {
        func task(_ id: String, _ status: String) -> String {
            #"{"id":"\#(id)","projectId":"p","title":"\#(id)","brief":"","model":"","effort":"medium","status":"\#(status)","busy":false,"line":"","createdAt":1,"updatedAt":1,"fromMessageId":"u1"}"#
        }
        let msgs = [
            #"{"id":"u1","projectId":"p","role":"user","text":"go","at":1}"#, #"{"id":"a1","projectId":"p","role":"assistant","text":"On it.","at":2}"#,
            news("n1", "t1", "ask", 3, ask: "pick"), news("n2", "t2", "done", 4), news("n3", "t1", "ask", 5, ask: "pick"), news("n4", "t3", "done", 6),
            #"{"id":"u2","projectId":"p","role":"user","text":"and this","at":7}"#, news("n5", "t2", "done", 8),
        ]
        let json = #"{"projects":[{"id":"p","kind":"bot","name":"Builder","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}],"tasks":["#
            + [task("t1", first), task("t2", "ready"), task("t3", "done")].joined(separator: ",") + #"],"messages":["# + msgs.joined(separator: ",") + "]}"
        return try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
    }

    func testAWorkChatsNewsBetweenYourMessagesFoldsIntoOneCardALineAJob() throws {
        let s = try snap()
        let msgs = s.messages
        let under = BotThreads.layout(msgs, tasks: s.tasks).under
        let out = CrewChat.layout(msgs, tasks: s.tasks, under: under)
        // Every news message folds; each burst draws once, where its newest news is.
        XCTAssertEqual(out.newsFolded, ["n1", "n2", "n3", "n4", "n5"])
        XCTAssertEqual(Set(out.updates.keys), ["n4", "n5"])
        // What waits on you first, then ready, then over; a job is one line, with its newest words and its live ask.
        let first = try XCTUnwrap(out.updates["n4"])
        XCTAssertEqual(first.map(\.task), ["t1", "t2", "t3"])
        XCTAssertEqual(first[0], CrewChat.UpdateLine(task: "t1", at: 5, text: "n3 text", ask: "n3"))
        XCTAssertNil(first[1].ask)
        XCTAssertEqual(CrewChat.updatesTitle(first), "Updates · 3 jobs")
        // Your next message starts a fresh card.
        XCTAssertEqual(out.updates["n5"]?.map(\.task), ["t2"])
        XCTAssertEqual(CrewChat.updatesTitle(out.updates["n5"]!), "Updates · 1 job")
        // The face goes on the first thing said after you: the card when it is, never news folded into it.
        XCTAssertEqual(CrewChat.heads(msgs, layout: out, stamps: []), ["a1", "n5"])
        XCTAssertEqual(CrewChat.heads(msgs.filter { $0.id != "a1" }, layout: out, stamps: []), ["n4", "n5"])
        // A plain chat keeps its news as the bot's own words.
        let plain = CrewChat.layout(msgs, tasks: s.tasks, under: under, shape: .plain)
        XCTAssertEqual(plain.updates.count + plain.newsFolded.count, 0)
        // Once the job no longer waits on its question, its line says what it asked without asking.
        let answered = try snap(first: "working").tasks
        XCTAssertNil(CrewChat.layout(msgs, tasks: answered, under: under).updates["n4"]?.first { $0.task == "t1" }?.ask)
    }

    /// A job whose own row sits right above, under the message that began the burst, isn't said twice (as on the Mac).
    func testTheUpdatesCardLeavesOutAJobShownRightAboveIt() throws {
        let s = try snap()
        let msgs = s.messages
        let out = CrewChat.layout(msgs, tasks: s.tasks, under: ["u1": ["t1", "t2"]])
        XCTAssertEqual(out.updates["n4"]?.map(\.task), ["t3"])
        XCTAssertEqual(out.newsFolded, ["n1", "n2", "n3", "n4", "n5"])
        // You wrote again since: its row is further up now, so the card says it.
        XCTAssertEqual(out.updates["n5"]?.map(\.task), ["t2"])
        // Nothing left to say: no card.
        XCTAssertNil(CrewChat.layout(msgs, tasks: s.tasks, under: ["u1": ["t1", "t2", "t3"]]).updates["n4"])
    }

    /// Reading on from your last message gives the cards and faces reading the whole chat gives, in either shape, and
    /// reads again from the top when the shape changed.
    func testReadingOnKeepsTheCardsOfReadingItAll() throws {
        let s = try snap()
        let msgs = s.messages
        let under = BotThreads.layout(msgs, tasks: s.tasks).under
        for shape in [CrewChat.Shape.work, .plain] {
            for n in 1..<msgs.count {
                let head = Array(msgs[..<n])
                let before = CrewChat.look(head, rows: head, stamps: [], tasks: s.tasks, under: under, shape: shape)
                let on = CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under, shape: shape, before: before, same: n)
                XCTAssertEqual(on, CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under, shape: shape), "\(shape) cut at \(n)")
            }
        }
        let plain = CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under, shape: .plain)
        XCTAssertEqual(CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under, shape: .work, before: plain, same: msgs.count),
                       CrewChat.look(msgs, rows: msgs, stamps: [], tasks: s.tasks, under: under, shape: .work))
    }
}
