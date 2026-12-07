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

    func testQuietRoutineRunsFoldIntoOneDigestADay() throws {
        let s = try snap()
        let (msgs, under) = chat(s)
        let out = CrewChat.layout(msgs, tasks: s.tasks, under: under)
        XCTAssertEqual(out.folded, ["c1", "c2", "c4"])
        // The day's last quiet run carries the day's digest; the loud run speaks for itself.
        XCTAssertEqual(out.digest["c2"], ["r1", "r2"])
        XCTAssertEqual(out.digest["c4"], ["r4"])
        XCTAssertEqual(out.runCards, ["c3"])
        let runs = ["r1", "r2"].compactMap { id in s.tasks.first { $0.id == id } }
        XCTAssertEqual(CrewChat.digestLine(runs), "Daily email check ran 2 times, nothing new.")
        XCTAssertEqual(CrewChat.digestLine(Array(runs.prefix(1))), "Daily email check: nothing new.")
        XCTAssertEqual(CrewChat.runSaid(s.tasks.first { $0.id == "r3" }!), "Riot Games said no.")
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
