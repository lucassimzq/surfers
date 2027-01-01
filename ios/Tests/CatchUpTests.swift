import XCTest
@testable import Surfers

/// Catch up's rules with no view: what goes into it and in what order, what a card shows, and one time through.
@MainActor
final class CatchUpTests: XCTestCase {
    /// Today: a question left alone for two months no longer counts as waiting (TaskSections.needsNow).
    private let now = Date().timeIntervalSince1970 * 1000

    private func bot(_ id: String, git: Bool = true, more: String = "") throws -> Project {
        let folders = git ? #"[{"path":"/code/\#(id)","name":"\#(id)","isGit":true}]"# : "[]"
        return try JSONDecoder().decode(Project.self, from: Data(#"{"id":"\#(id)","name":"\#(id)","face":"a","lastActivity":\#(now),"lastLine":"","leadBusy":false,"folders":\#(folders),"seenAt":\#(now - 90_000)\#(more)}"#.utf8))
    }

    private func job(_ id: String, _ status: String, ago: Double = 60_000, more: String = "") throws -> AgentTask {
        try JSONDecoder().decode(AgentTask.self, from: Data(#"{"id":"\#(id)","projectId":"dev","title":"\#(id)","brief":"","model":"","effort":"medium","status":"\#(status)","busy":false,"line":"","createdAt":\#(now - ago),"updatedAt":\#(now - ago),"seenAt":\#(now - 120_000)\#(more)}"#.utf8))
    }

    private func said(_ id: String, _ role: String = "assistant", _ text: String = "Hello", at: Double, more: String = "") throws -> Message {
        try JSONDecoder().decode(Message.self, from: Data(#"{"id":"\#(id)","projectId":"dev","role":"\#(role)","text":"\#(text)","at":\#(at)\#(more)}"#.utf8))
    }

    private var readied: String { #","readyAt":\#(now - 30_000)"# }
    private let question = #","question":{"id":"q","kind":"question","text":"Which?","options":["A","B"]}"#

    func testWhatWaitsForYouComesFirstThenReadyThenSaid() throws {
        let items = CatchUp.items(of: try bot("dev"), tasks: [
            try job("talk", "working", ago: 1_000), try job("ready", "ready", ago: 30_000, more: readied), try job("ask", "needs", ago: 50_000, more: question),
            try job("seen", "ready", ago: 40_000), try job("ask2", "needs", ago: 9_000, more: question),
        ], new: { $0 == "seen" ? 0 : 1 }, leadUnread: 2, itself: false, lastAt: now)
        XCTAssertEqual(CatchUp.ordered(items).map(\.id), ["t:ask2", "t:ask", "t:ready", "p:dev", "t:talk"])
        XCTAssertEqual(CatchUp.ordered(items).map(\.kind), [.asks, .asks, .ready, .said, .said])
    }

    func testAQuestionYouHaveSeenStillWaits() throws {
        let items = CatchUp.items(of: try bot("dev"), tasks: [try job("ask", "needs", more: question)], new: { _ in 0 }, leadUnread: 0, itself: false, lastAt: now)
        XCTAssertEqual(items.map(\.id), ["t:ask"])
    }

    /// A chat with no repo has no tasks to open: only its questions stand on their own, the rest is a reply in the chat.
    func testAPlainChatsWorkIsAReplyInTheChat() throws {
        let items = CatchUp.items(of: try bot("dev", git: false), tasks: [try job("ready", "ready", more: readied), try job("ask", "needs", more: question)], new: { _ in 1 }, leadUnread: 1, itself: false, lastAt: now)
        XCTAssertEqual(items.map(\.id), ["t:ask", "p:dev"])
    }

    func testACrewThatIsOnlyInAGroupHasNothingOfItsOwn() throws {
        XCTAssertTrue(CatchUp.items(of: try bot("dev", more: #","hiddenFromSidebar":true"#), tasks: [try job("ready", "ready", more: readied)], new: { _ in 1 }, leadUnread: 1, itself: false, lastAt: now).isEmpty)
    }

    func testAThreadIsThereWhileItIsNewOrWaits() {
        let th = GroupThread(id: "a", groupId: "g", seenAt: 5)
        XCTAssertNil(CatchUp.item(of: th, unread: 0, status: "working", lastAt: 9))
        XCTAssertEqual(CatchUp.item(of: th, unread: 2, status: "working", lastAt: 9)?.kind, .said)
        XCTAssertEqual(CatchUp.item(of: th, unread: 0, status: "needs", lastAt: 9)?.kind, .asks)
        XCTAssertEqual(CatchUp.item(of: th, tasks: [(try? job("a", "needs", more: question)), (try? job("b", "working"))].compactMap { $0 }, unread: 0, status: "needs", lastAt: 9)?.asks, ["q"])
    }

    /// The number beside the two lines is how many cards there are to go through, without the chat you are in.
    func testTheNumberIsTheNumberOfCards() throws {
        let items = CatchUp.items(of: try bot("dev"), tasks: [try job("ready", "ready", more: readied)], new: { _ in 7 }, leadUnread: 3, itself: false, lastAt: now)
        XCTAssertEqual(CatchUp.news(items, than: "other"), SideNews(new: 2))
        XCTAssertFalse(CatchUp.news(items, than: "dev").shows)
        let ask = CatchUp.items(of: try bot("dev"), tasks: [try job("ask", "needs", more: question)], new: { _ in 0 }, leadUnread: 0, itself: false, lastAt: now)
        XCTAssertTrue(CatchUp.news(ask, than: nil).needs)
    }

    // MARK: A card

    func testACardShowsWhatCameSinceYouLooked() throws {
        let all = [try said("old", at: 10), try said("you", "user", "Do it", at: 20), try said("run", "run", "", at: 25), try said("new", at: 30), try said("page", "artifact", "Plan", at: 31)]
        XCTAssertEqual(CatchUp.messages(all, since: 22, opened: 100).map(\.id), ["new", "page"])
        XCTAssertEqual(CatchUp.asked(all, before: all[3]), "Do it")
    }

    func testAQuestionYouHaveSeenKeepsTheLastThingSaid() throws {
        let all = [try said("old", at: 10), try said("last", at: 20), try said("note", "assistant", "Looking", at: 21, more: #","progress":true"#)]
        XCTAssertEqual(CatchUp.messages(all, since: 50, opened: 100).map(\.id), ["last"])
    }

    /// What you write in the card stands in it. What you wrote before you opened it is what the card is about, not in it.
    func testYourAnswerJoinsTheCard() throws {
        let all = [try said("before", "user", "Do it", at: 40), try said("new", at: 60), try said("answer", "user", "Yes", at: 120), try said("after", at: 130)]
        XCTAssertEqual(CatchUp.messages(all, since: 30, opened: 100).map(\.id), ["new", "answer", "after"])
    }

    func testACardIsShort() throws {
        let all = try (1...40).map { try said("m\($0)", at: Double($0)) }
        let shown = CatchUp.messages(all, since: 0, opened: 100)
        XCTAssertEqual(shown.count, CatchUp.shown)
        XCTAssertEqual(shown.last?.id, "m40")
    }

    // MARK: One time through

    func testWhatComesInMeanwhileJoinsAtTheEnd() throws {
        func item(_ id: String, _ kind: CatchUp.Kind, _ at: Double) -> CatchUp.Item { .init(place: .task(id), kind: kind, chat: "dev", at: at, since: 0) }
        var run = CatchUp.Run([item("a", .ready, 10), item("b", .said, 5)], opened: 100)
        run.at = 1
        // Seen meanwhile, so the Mac no longer lists it: it stays, and the one in front doesn't move.
        run.take([item("c", .asks, 120), item("b", .said, 5), item("late", .said, 50)])
        XCTAssertEqual(run.items.map(\.id), ["t:a", "t:b", "t:c"], "one that was left out because it was the chat you are in stays out until it has news")
        XCTAssertEqual(run.current?.id, "t:b")
        XCTAssertFalse(run.ended)
        run.at = 3
        XCTAssertTrue(run.ended)
        XCTAssertNil(run.current)
    }

    /// Allow, and the next permission is asked for right away: "That's everything" would leave it waiting.
    func testSomethingElseAskedComesOnceMore() {
        func asks(_ id: String, _ q: String, at: Double = 10) -> CatchUp.Item { .init(place: .task(id), kind: .asks, chat: "dev", at: at, since: 0, asks: [q]) }
        func reply(_ id: String) -> CatchUp.Item { .init(place: .task(id), kind: .said, chat: "dev", at: 5, since: 0) }
        var run = CatchUp.Run([asks("a", "q1"), reply("b")], opened: 100, left: [asks("here", "q0")])
        run.take([asks("a", "q1"), reply("b"), asks("here", "q0")])
        XCTAssertEqual(run.items.map(\.id), ["t:a", "t:b"], "what the chat you are in asked is known")
        // Asked while it is in front: its card shows it.
        run.take([asks("a", "q2"), reply("b")])
        XCTAssertEqual(run.items.count, 2)
        run.at = 1
        // Passed over and still waiting: you know.
        run.take([asks("a", "q2")])
        XCTAssertEqual(run.items.count, 2)
        // Something else, though its last words are older than this run. And one that starts to ask only now.
        run.take([asks("a", "q3"), asks("c", "q9")])
        XCTAssertEqual(run.items.map(\.id), ["t:a", "t:b", "t:a#1", "t:c"])
        run.take([asks("a", "q4"), asks("c", "q9")])
        XCTAssertEqual(run.items.count, 4, "still to come: its card will have what it asks by then")
        XCTAssertEqual(run.items[2].place.key, "t:a", "the same chat and draft")
        run.at = 4
        XCTAssertTrue(run.ended)
        run.take([asks("here", "q5")])
        XCTAssertEqual(run.current?.place.key, "t:here")
    }

    /// Each time you write to a crew member whose sign-in expired, the Mac puts a new card for it in place of the last.
    func testTheSameBlockIsNoNewQuestion() throws {
        func asks(_ message: String, _ why: String, error: String? = nil) throws -> Set<String> {
            var state = SideShotsTests.state()
            state["messages"] = [["id": message, "projectId": "p_cards", "role": "assistant", "text": "", "at": now, "blocked": ["agent": "claude", "why": why, "error": error].compactMapValues { $0 }]]
            let store = AppStore()
            store.preview(BigChat.snapshot(state))
            return try XCTUnwrap(store.index.catchUp.first { $0.place == .chat("p_cards") }).asks
        }
        XCTAssertFalse(try asks("m1", "signin").isEmpty)
        XCTAssertEqual(try asks("m1", "signin"), try asks("m2", "signin"))
        XCTAssertNotEqual(try asks("m1", "signin"), try asks("m2", "limit"))
        XCTAssertNotEqual(try asks("m1", "error", error: "Overloaded"), try asks("m2", "error", error: "Out of disk"))
    }

    func testTheIndexHasThemInOrder() throws {
        let store = AppStore()
        store.preview(BigChat.snapshot(SideShotsTests.state()))
        let items = store.index.catchUp
        XCTAssertFalse(items.isEmpty)
        XCTAssertEqual(items, CatchUp.ordered(items))
        XCTAssertEqual(Set(items.map(\.id)).count, items.count, "one card each")
        // It is there exactly while a mark is.
        XCTAssertEqual(Set(items.map(\.chat)), Set(store.index.waiting.filter { $0.value.shows }.keys))
    }

    // MARK: The wait in a button

    func testTheRingTurnsClosesAndTicks() {
        let start = WaitMark.look(now: 10, born: 10, done: nil, calm: false), half = WaitMark.look(now: 10 + WaitMark.turn / 2, born: 10, done: nil, calm: false)
        XCTAssertEqual(start.from, 0, accuracy: 0.001)
        XCTAssertEqual(half.from, 0.5, accuracy: 0.001)
        XCTAssertEqual(half.tick, 0)
        // It closes from where it was, so it never jumps.
        let closing = WaitMark.look(now: 11, born: 10, done: 11, calm: false)
        XCTAssertEqual(closing.from, WaitMark.look(now: 11, born: 10, done: nil, calm: false).from, accuracy: 0.001)
        XCTAssertEqual(closing.long, WaitMark.part, accuracy: 0.001)
        let end = WaitMark.look(now: 20, born: 10, done: 11, calm: false)
        XCTAssertEqual(end.long, 1)
        XCTAssertEqual(end.tick, 1)
        let still = WaitMark.look(now: 10.4, born: 10, done: nil, calm: true)
        XCTAssertEqual(still.from, 0, "with Reduce Motion it stands still")
    }
}
