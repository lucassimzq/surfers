import XCTest
@testable import Surfers

/// The sidebar's rules with no view: what its list shows, which chats the quick switch offers, where the app opens,
/// and when a swipe opens or closes it.
@MainActor
final class SideTests: XCTestCase {
    private let now: Double = 100 * 86_400_000

    private func bot(_ id: String, git: Bool = false, at: Double = 0, pinned: Double? = nil) throws -> Project {
        let folders = git ? #"[{"path":"/code/\#(id)","name":"\#(id)","isGit":true}]"# : "[]"
        let pin = pinned.map { #","pinnedAt":\#($0)"# } ?? ""
        return try JSONDecoder().decode(Project.self, from: Data(#"{"id":"\#(id)","name":"\#(id)","face":"a","lastActivity":\#(at),"lastLine":"","leadBusy":false,"folders":\#(folders)\#(pin)}"#.utf8))
    }

    private func job(_ id: String, _ status: String, project: String, ago: Double = 60_000) throws -> AgentTask {
        try JSONDecoder().decode(AgentTask.self, from: Data(#"{"id":"\#(id)","projectId":"\#(project)","title":"\#(id)","brief":"","model":"","effort":"medium","status":"\#(status)","busy":false,"line":"","createdAt":\#(now - ago),"updatedAt":\#(now - ago)}"#.utf8))
    }

    private func app(_ id: String, _ title: String, bot: String, at: Double) throws -> Message {
        try JSONDecoder().decode(Message.self, from: Data(#"{"id":"\#(id)","projectId":"\#(bot)","role":"artifact","text":"\#(title)","at":\#(at),"artifact":{"app":true},"attachments":[{"id":"f_\#(id)","name":"a.html","size":1}]}"#.utf8))
    }

    private func list(open: String?, folded: Set<SideList.Section> = [], needs: Set<String> = []) throws -> [SideList.Item] {
        let rows = SideOrder.latestFirst(projects: [
            try bot("movie", at: 10), try bot("dev", git: true, at: 40), try bot("web", git: true, at: 20), try bot("pin", at: 1, pinned: 5),
        ], groups: [ChatGroup(id: "trip", name: "trip", lastActivity: 30)])
        let tasks: [String: [AgentTask]] = [
            "dev": [try job("d-work", "working", project: "dev"), try job("d-ready", "ready", project: "dev"), try job("d-needs", "needs", project: "dev"),
                    try job("d-old", "ready", project: "dev", ago: 30 * 86_400_000), try job("d-done", "done", project: "dev")],
            "web": [try job("w-needs", "needs", project: "web"), try job("w-work", "working", project: "web")],
        ]
        let apps = Apps.all(in: [try app("a1", "Watchlist", bot: "movie", at: 1), try app("a2", "Watchlist", bot: "pin", at: 2)])
        return SideList.items(rows: rows, apps: apps, tasks: { tasks[$0] ?? [] }, needs: { needs.contains($0.id) }, open: open, folded: folded, now: now)
    }

    func testTheListIsPinnedCrewsProjectsApps() throws {
        XCTAssertEqual(try list(open: "movie").map(\.id), [
            "head:pinned", "pin", "head:crews", "trip", "movie",
            // Any other project shows only what needs you.
            "head:projects", "dev", "task:d-needs", "web", "task:w-needs",
            "head:apps", "app:pin:Watchlist", "app:movie:Watchlist",
        ])
        // The one you are in shows everything still going, what needs you first, and the way to the rest.
        let open = try list(open: "dev")
        XCTAssertEqual(open.map(\.id), [
            "head:pinned", "pin", "head:crews", "trip", "movie",
            "head:projects", "dev", "task:d-needs", "task:d-ready", "task:d-work", "more:dev", "web", "task:w-needs",
            "head:apps", "app:pin:Watchlist", "app:movie:Watchlist",
        ])
        XCTAssertTrue(open.contains(.more(project: "dev", count: 5)))
        XCTAssertEqual(Set(open.map(\.id)).count, open.count, "one id each, so rows glide when they move")
    }

    func testAFoldedSectionCarriesWhatNeedsYou() throws {
        let items = try list(open: "movie", folded: [.projects, .apps, .pinned], needs: ["dev"])
        XCTAssertEqual(items.map(\.id), ["head:pinned", "pin", "head:crews", "trip", "movie", "head:projects", "head:apps"])
        XCTAssertTrue(items.contains(.head(.projects, folded: true, needs: true)))
        XCTAssertTrue(items.contains(.head(.crews, folded: false, needs: false)))
        XCTAssertTrue(items.contains(.head(.pinned, folded: false, needs: false)), "Pinned never folds")
        XCTAssertEqual(SideList.folded(SideList.raw([.projects, .apps])), [.projects, .apps])
        XCTAssertEqual(SideList.folded("nonsense,crews"), [.crews])
    }

    func testAnEmptyListHasNoHeadings() {
        XCTAssertEqual(SideList.items(rows: [], apps: [], tasks: { _ in [] }, needs: { _ in false }, open: nil, folded: []), [])
    }

    func testTheQuickSwitchOffersWhereYouWere() throws {
        let rows: [SideRow] = [.bot(try bot("a", at: 5)), .bot(try bot("b", at: 9)), .bot(try bot("c", at: 7)), .bot(try bot("d", at: 1))]
        var recent = RecentChats.add("a", to: [])
        recent = RecentChats.add("d", to: recent)
        recent = RecentChats.add("a", to: recent)
        XCTAssertEqual(recent, ["a", "d"])
        // Where you were first, then whoever worked last; never where you are.
        XCTAssertEqual(RecentChats.menu(recent, rows: rows, open: "a").map(\.id), ["d", "b", "c"])
        XCTAssertEqual(RecentChats.menu(["gone", "c"], rows: rows, open: nil).map(\.id), ["c", "b", "a", "d"])
        for i in 0..<20 { recent = RecentChats.add("x\(i)", to: recent) }
        XCTAssertEqual(recent.count, RecentChats.kept)
    }

    func testTheAppOpensInTheChatYouWereInLast() throws {
        let rows: [SideRow] = [.bot(try bot("a", at: 5)), .bot(try bot("b", at: 9))]
        XCTAssertEqual(RecentChats.first(["gone", "a"], rows: rows)?.id, "a")
        XCTAssertEqual(RecentChats.first([], rows: rows)?.id, "b", "the first time: whoever worked last")
        XCTAssertNil(RecentChats.first(["a"], rows: []))
    }

    func testASwipeOpensAndCloses() {
        XCTAssertTrue(SideSwipe.begins(dx: 10, dy: 2, open: false))
        XCTAssertFalse(SideSwipe.begins(dx: 10, dy: 9, open: false), "scrolling")
        XCTAssertFalse(SideSwipe.begins(dx: -10, dy: 0, open: false), "nothing to the right of a chat")
        XCTAssertTrue(SideSwipe.begins(dx: -10, dy: 0, open: true))
        // Let go slowly, the nearer side wins; flicked, the finger's direction does.
        XCTAssertTrue(SideSwipe.opens(x: 170, speed: 0, width: 320))
        XCTAssertFalse(SideSwipe.opens(x: 150, speed: 0, width: 320))
        XCTAssertTrue(SideSwipe.opens(x: 40, speed: 600, width: 320))
        XCTAssertFalse(SideSwipe.opens(x: 300, speed: -600, width: 320))
        // Under the finger up to the open place, then it gives way less and less.
        XCTAssertEqual(SideSwipe.place(-20, width: 320), 0)
        XCTAssertEqual(SideSwipe.place(200, width: 320), 200)
        XCTAssertEqual(SideSwipe.place(480, width: 320), 350)
        XCTAssertLessThan(SideSwipe.place(4000, width: 320), 380)
    }

    func testSizesLineUp() {
        // Your face at the foot has its middle under the rows' faces.
        XCTAssertEqual(SideLook.foot + SideLook.circle / 2, SideLook.side + SideLook.face / 2)
        XCTAssertEqual(SideLook.width(420), 320)
        XCTAssertEqual(SideLook.width(375), 283, "a small phone keeps some of the chat in view")
    }

    /// The task's screen reads a copy without the reply time (AgentTask.steady); its title turned grey, as if idle.
    func testATaskThatNeedsYouKeepsItsMarkInItsTitle() throws {
        let ms = Date().timeIntervalSince1970 * 1000
        var state = SideShotsTests.state(now: ms)
        state["messages"] = []
        let store = AppStore()
        store.preview(BigChat.snapshot(state))
        XCTAssertEqual(store.index.task("t_search").mark, .needs)
        XCTAssertEqual(store.index.task("t_ship").mark, .failed)
        XCTAssertEqual(store.index.task("t_win").mark, .waiting)
    }

    /// A project's tasks that need you say so on their own lines, so its row says only the rest.
    func testAProjectsRowLeavesItsTasksToTheirLines() throws {
        let store = AppStore()
        store.preview(BigChat.snapshot(SideShotsTests.state()))
        let lantern = store.index.project("p_lantern"), harbour = store.index.project("p_harbour")
        XCTAssertTrue(lantern.needs)
        XCTAssertFalse(lantern.row.needs)
        XCTAssertEqual(harbour.row, SideNews(new: 1))
        // The button counts every other chat, whatever its rows show.
        XCTAssertTrue(store.newsElsewhere(than: "p_surfers").needs)
        XCTAssertEqual(store.newsElsewhere(than: "p_lantern").new, store.index.waiting.filter { $0.key != "p_lantern" }.values.reduce(0) { $0 + $1.new })
    }

    func testTheCornerSaysOneThing() {
        XCTAssertFalse(SideNews().shows)
        XCTAssertEqual(SideNews(needs: true, new: 3).spoken, "a chat needs you, 3 new")
    }
}
