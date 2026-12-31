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

    /// Ten chats, "c0" the latest, all from today unless `ago` says otherwise, and one pin.
    private func classic(ago: (Int) -> Double = { Double($0) * 60_000 }, waits: Set<String> = [], open: String? = nil, restOut: Bool = false, appsOut: Bool = false) throws -> [String] {
        // Noon, so "today" is the same day in every time zone the tests run in.
        let noon = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: Date(timeIntervalSince1970: now / 1000))!.timeIntervalSince1970 * 1000
        var bots = try (0..<10).map { try bot("c\($0)", git: $0 % 2 == 0, at: noon - ago($0)) }
        bots.append(try bot("pin", at: 1, pinned: 5))
        let apps = Apps.all(in: [try app("a1", "Watchlist", bot: "c1", at: 1), try app("a2", "Budget", bot: "c2", at: 2)])
        return SideList.classic(rows: SideOrder.latestFirst(projects: bots, groups: []), apps: apps, waits: { waits.contains($0.id) }, open: open, restOut: restOut, appsOut: appsOut, now: noon).map(\.id)
    }

    func testClassicIsYourPinsAndTheLatestChats() throws {
        // A busy day: six at most, crew and projects together.
        XCTAssertEqual(try classic(), ["pin", "gap:0", "c0", "c1", "c2", "c3", "c4", "c5", "gap:1", "rest", "apps"])
        // A quiet one: always three, however old.
        let old: (Int) -> Double = { Double($0 + 2) * 86_400_000 }
        XCTAssertEqual(try classic(ago: old), ["pin", "gap:0", "c0", "c1", "c2", "gap:1", "rest", "apps"])
        // What waits for you is never behind the line, and the chat you are in isn't either.
        XCTAssertEqual(try classic(ago: old, waits: ["c8"], open: "c5"), ["pin", "gap:0", "c0", "c1", "c2", "c5", "c8", "gap:1", "rest", "apps"])
        // With the rest out, the open chat stays where you tapped it, and every chat is there once.
        let out = try classic(ago: old, waits: ["c8"], open: "c5", restOut: true, appsOut: true)
        XCTAssertEqual(out, ["pin", "gap:0", "c0", "c1", "c2", "c8", "gap:1", "rest", "c3", "c4", "c5", "c6", "c7", "c9", "apps", "app:c2:Budget", "app:c1:Watchlist"])
        XCTAssertEqual(Set(out).count, out.count, "one id each, so rows glide when they move")
        XCTAssertEqual(SideList.classic(rows: [], apps: [], waits: { _ in false }, open: nil, restOut: false, appsOut: false), [])
        // Nothing left out and nothing pinned: just the chats, with no air above them.
        XCTAssertEqual(SideList.classic(rows: [.bot(try bot("a"))], apps: [], waits: { _ in false }, open: "a", restOut: false, appsOut: false).map(\.id), ["a"])
    }

    func testWhatStandsUnderAName() {
        func words(_ blocked: String? = nil, _ asks: String? = nil, _ last: String, _ about: String? = nil) -> String {
            SideList.words(blocked: blocked, asks: asks, last: last, about: about)
        }
        XCTAssertEqual(words("Connect an AI", "Sat or Sun?", "Done"), "Connect an AI")
        XCTAssertEqual(words(nil, "Sat or Sun?", "Done"), "Sat or Sun?")
        XCTAssertEqual(words(nil, nil, "**Done.** Three rooms\nleft"), "Done. Three rooms left", "plain words on one line")
        // The server's words for a chat with nothing in it say nothing: what it is for does.
        XCTAssertEqual(words(nil, nil, "Nothing running", "Plans your trips"), "Plans your trips")
        XCTAssertEqual(words(nil, nil, "No threads yet"), "")
    }

    /// A row in Classic says what its task or thread asks, the last one first, or its name when it has no words.
    func testARowKnowsWhatItIsAsked() throws {
        let store = AppStore()
        store.preview(BigChat.snapshot(SideShotsTests.state()))
        XCTAssertEqual(store.index.project("p_surfers").asks, "Messages too, or only names?")
        XCTAssertEqual(store.index.project("p_lantern").asks, "Epson or Star?")
        XCTAssertNil(store.index.project("p_harbour").asks)
        let rows = Dictionary(uniqueKeysWithValues: store.sideRows.map { ($0.id, $0) })
        XCTAssertEqual(store.says(try XCTUnwrap(rows["p_lantern"])), "Epson or Star?")
        XCTAssertEqual(store.says(try XCTUnwrap(rows["p_harbour"])), "Map zoom is on its way")
        XCTAssertEqual(store.says(try XCTUnwrap(rows["g_trip"])), "Planner: flights are booked")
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
        XCTAssertEqual(SideLook.foot(.compact) + SideLook.circle / 2, SideLook.side + SideLook.face / 2)
        XCTAssertEqual(SideLook.foot(.classic) + SideLook.circle / 2, SideLook.side + SideLook.bigFace / 2)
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
