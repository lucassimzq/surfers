import XCTest
@testable import Surfers

/// A bot's chat works like a group: work hangs under the message of yours that asked for it, as on the Mac
/// (app/src/shared/bot-threads.ts).
@MainActor
final class BotThreadsTests: XCTestCase {
    private let json = #"""
    {
      "projects": [{"id":"p","kind":"bot","name":"Dev","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}],
      "tasks": [
        {"id":"t1","projectId":"p","title":"One","brief":"","model":"","effort":"medium","status":"working","busy":true,"line":"","createdAt":1,"updatedAt":1,"fromMessageId":"u1"},
        {"id":"t2","projectId":"p","title":"Two","brief":"","model":"","effort":"medium","status":"ready","busy":false,"line":"","createdAt":2,"updatedAt":2},
        {"id":"t3","projectId":"p","title":"Routine","brief":"","model":"","effort":"medium","status":"ready","busy":false,"line":"","createdAt":3,"updatedAt":3,"routineId":"r"}
      ],
      "messages": [
        {"id":"u1","projectId":"p","role":"user","text":"hi","at":1},
        {"id":"a1","projectId":"p","role":"assistant","text":"hello","at":2},
        {"id":"u2","projectId":"p","role":"user","text":"fix it","at":3},
        {"id":"c1","projectId":"p","role":"card","text":"","cardTaskId":"t1","at":4},
        {"id":"c2","projectId":"p","role":"card","text":"","cardTaskId":"t2","at":5},
        {"id":"c3","projectId":"p","role":"card","text":"","cardTaskId":"t3","at":6}
      ]
    }
    """#

    func testHangsWorkUnderTheMessageThatAskedForIt() throws {
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        let out = BotThreads.layout(snap.messages, tasks: snap.tasks)
        XCTAssertEqual(out.under["u1"], ["t1"])
        XCTAssertEqual(out.under["u2"], ["t2"])
        // A routine's task keeps its card: no message of yours asked for it.
        XCTAssertEqual(out.hidden, ["c1", "c2"])
        XCTAssertEqual(BotThreads.askedBy(snap.messages, "a1")?.id, "u1")
        XCTAssertEqual(BotThreads.askedBy(snap.messages, "u2")?.id, "u2")
        XCTAssertNil(BotThreads.askedBy(snap.messages, "nope"))
    }

    func testHangsATaskTheLeadMessagedUnderYourMessageTagged() throws {
        let more = #"""
        {
          "projects": [{"id":"p","kind":"bot","name":"Dev","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}],
          "tasks": [
            {"id":"t1","projectId":"p","title":"One","brief":"","model":"","effort":"medium","status":"working","busy":true,"line":"","createdAt":1,"updatedAt":1,"fromMessageId":"u1"}
          ],
          "messages": [
            {"id":"u1","projectId":"p","role":"user","text":"start it","at":1},
            {"id":"c1","projectId":"p","role":"card","text":"","cardTaskId":"t1","at":2},
            {"id":"u2","projectId":"p","role":"user","text":"more on that","at":3},
            {"id":"c2","projectId":"p","role":"card","text":"","cardTaskId":"t1","cardSent":"reopened","cardFrom":"u2","at":4},
            {"id":"c3","projectId":"p","role":"card","text":"","cardTaskId":"t1","cardSent":"sent","cardFrom":"u1","at":5},
            {"id":"c4","projectId":"p","role":"card","text":"","cardTaskId":"t1","cardSent":"sent","at":6}
          ]
        }
        """#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(more.utf8))
        let out = BotThreads.layout(snap.messages, tasks: snap.tasks)
        XCTAssertEqual(out.under["u1"], ["t1"])
        XCTAssertEqual(out.under["u2"], ["t1"])
        XCTAssertEqual(out.sent[BotThreads.sentKey("u2", "t1")], "reopened")
        XCTAssertNil(out.sent[BotThreads.sentKey("u1", "t1")])
        // A hand-off with no message of yours keeps its tagged card.
        XCTAssertEqual(out.hidden, ["c1", "c2", "c3"])
    }

    func testTheChatSliceLeavesHostedCardsOut() throws {
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        let idx = StateIndex()
        idx.apply(StateIndex.compute(snap))
        let chat = idx.chat("p:p")
        XCTAssertEqual(chat.messages.map(\.id), ["u1", "a1", "u2", "c3"])
        XCTAssertEqual(chat.threadsUnder, ["u1": ["t1"], "u2": ["t2"]])
    }
}
