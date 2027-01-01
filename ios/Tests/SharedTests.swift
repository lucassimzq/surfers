import XCTest
@testable import Surfers

/// What the app shares with its widget and its Share extension: the counts (Glance), and what you shared from other
/// apps, kept until the app sends it (ShareInbox, AppStore.sendShared).
@MainActor
final class SharedTests: XCTestCase {
    private var base: URL!
    private let bot = "p_ed10208894b1"

    override func setUp() async throws {
        base = FileManager.default.temporaryDirectory.appendingPathComponent("shared-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        MacAPI.fake = nil
        try? FileManager.default.removeItem(at: base)
    }

    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle(for: SharedTests.self).url(forResource: "forms-state", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func start(_ mac: FakeMac) async -> AppStore {
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        let store = AppStore()
        store.setReachForTests(.live)
        await store.refresh()
        return store
    }

    // MARK: The widget's numbers

    func testTheWidgetLineReadsLikeHome() {
        XCTAssertEqual(Glance(needs: 2, working: 3).line, "2 need you · 3 working")
        XCTAssertEqual(Glance(needs: 1, working: 0, ready: 1).line, "1 needs you · 1 ready")
        XCTAssertEqual(Glance(working: 1).line, "1 working")
        XCTAssertEqual(Glance().line, "All clear")
        XCTAssertFalse(Glance(needs: 4, working: 5, ready: 6).line.contains("—"))
    }

    func testTheGlanceIsKeptAndClearedInTheSharedFolder() {
        let g = Glance(needs: 1, working: 2, ready: 3, rows: [.init(id: "p", name: "Atlas", group: false), .init(id: "g", name: "Launch crew", group: true, members: 3)])
        XCTAssertNil(Glance.load(from: base))
        XCTAssertTrue(g.save(to: base))
        XCTAssertEqual(Glance.load(from: base), g)
        // A file from before faces were kept still reads.
        let old = try? JSONDecoder().decode(Glance.self, from: Data(#"{"needs":0,"working":0,"ready":0,"rows":[{"id":"p","name":"Atlas","group":false}]}"#.utf8))
        XCTAssertEqual(old?.rows.first?.faces, nil)
        XCTAssertEqual(old?.rows.first?.name, "Atlas")
        Glance.clear(in: base)
        XCTAssertNil(Glance.load(from: base), "gone on sign-out")
        XCTAssertFalse(g.save(to: nil), "no shared folder, nothing written")
        XCTAssertNil(Glance.load(from: nil))
    }

    func testTheWidgetIsRedrawnOnlyWhenACountMoves() {
        let a = Glance(needs: 1, working: 2, ready: 0, rows: [.init(id: "p", name: "Atlas", group: false)])
        var renamed = a
        renamed.rows = [.init(id: "p", name: "Atlas the second", group: false)]
        XCTAssertTrue(renamed.sameCounts(as: a), "a new name is for the Share extension; the widget shows no names")
        XCTAssertFalse(Glance(needs: 2, working: 2).sameCounts(as: a))
        XCTAssertFalse(a.sameCounts(as: nil))
    }

    func testTheStoreSaysWhoYouCanShareTo() async throws {
        var state = try fixture()
        // The chat's own form waits for you: no task asks it, and the yellow mark still counts it.
        var msgs = try XCTUnwrap(state["messages"] as? [[String: Any]])
        let i = try XCTUnwrap(msgs.firstIndex { $0["role"] as? String == "form" && $0["taskId"] == nil })
        var form = try XCTUnwrap(msgs[i]["form"] as? [String: Any])
        form["status"] = "open"
        form["sentAt"] = nil
        msgs[i]["form"] = form
        state["messages"] = msgs
        let store = await start(FakeMac(state))
        let g = store.glance()
        XCTAssertEqual(g.rows.map(\.id), store.sideRows.map(\.id), "your order on Home")
        XCTAssertTrue(g.rows.contains { $0.id == bot && !$0.group })
        // Each one's face goes along, for the Share sheet: a real cat id, never empty.
        for row in g.rows { XCTAssertFalse((row.faces ?? []).isEmpty && !row.group, row.name) }
        for id in g.rows.flatMap({ $0.faces ?? [] }) { XCTAssertTrue(Avatars.isFace(id), id) }
        XCTAssertEqual(g.needs, store.index.catchUp.filter { $0.kind == .asks }.count, "everything the yellow mark stands for")
        XCTAssertEqual(g.needs, 1, "the chat's own form counts, though no task asks it; a task's question from weeks ago doesn't, as in the sidebar")
        XCTAssertEqual(g.working, store.index.workingCount)
        XCTAssertEqual(g.ready, store.index.readyCount)
        store.saveGlance(to: base)
        XCTAssertEqual(store.lastGlance, g)
    }

    func testTheWidgetLeadsToCatchUp() throws {
        XCTAssertTrue(CatchUpLink.opens(try XCTUnwrap(CatchUpLink.url)))
        XCTAssertFalse(CatchUpLink.opens(try XCTUnwrap(URL(string: "surfers://join?code=abc"))))
        XCTAssertNil(JoinLink.code(from: try XCTUnwrap(CatchUpLink.url)), "and is no invitation")
    }

    // MARK: Shared from another app

    func testTheMessageIsYourNoteThenTextThenLinks() {
        XCTAssertEqual(ShareInbox.text(note: " Look at this ", texts: ["quoted"], links: ["https://example.com/a"]), "Look at this\n\nquoted\n\nhttps://example.com/a")
        XCTAssertEqual(ShareInbox.text(note: "", links: ["https://example.com"]), "https://example.com")
        XCTAssertEqual(ShareInbox.text(note: "  "), "")
    }

    func testFilesWithTheSameNameAreKeptApart() {
        XCTAssertEqual(ShareInbox.storedName("a.png", taken: []), "a.png")
        XCTAssertEqual(ShareInbox.storedName("a.png", taken: ["a.png"]), "a 2.png")
        XCTAssertEqual(ShareInbox.storedName("a.png", taken: ["a.png", "a 2.png"]), "a 3.png")
        XCTAssertEqual(ShareInbox.storedName("notes", taken: ["notes"]), "notes 2")
        XCTAssertEqual(ShareInbox.storedName("x/y:z.txt", taken: []), "x-y-z.txt", "never a path")
        XCTAssertEqual(ShareInbox.storedName("", taken: []), "file")
    }

    func testWhatYouShareIsKeptUntilRemoved() throws {
        XCTAssertTrue(ShareInbox.all(base: base).isEmpty)
        let png = Data([0x89, 0x50, 0x4E, 0x47])
        let first = try XCTUnwrap(ShareInbox.add(target: "p", group: false, targetName: "Atlas", text: "One", files: [("a.png", "image/png", png), ("a.png", "image/png", png)], id: "s1", at: 1, base: base))
        let second = try XCTUnwrap(ShareInbox.add(target: "g", group: true, targetName: "Launch crew", text: "Two", files: [], id: "s2", at: 2, base: base))
        XCTAssertEqual(ShareInbox.all(base: base), [first, second], "oldest first")
        XCTAssertEqual(first.files.map(\.stored), ["a.png", "a 2.png"])
        XCTAssertEqual(ShareInbox.data(of: first.files[1], in: first, base: base), png)
        ShareInbox.remove("s1", base: base)
        XCTAssertEqual(ShareInbox.all(base: base).map(\.id), ["s2"])
        ShareInbox.clear(base: base)
        XCTAssertTrue(ShareInbox.all(base: base).isEmpty, "gone on sign-out")
    }

    func testNothingAndTooBigAreNotKept() {
        XCTAssertNil(ShareInbox.add(target: "p", group: false, targetName: "Atlas", text: "", files: [], base: base), "nothing to send")
        XCTAssertNil(ShareInbox.add(target: "p", group: false, targetName: "Atlas", text: "Hi", files: [], base: nil), "no shared folder")
        let big = Data(count: ShareInbox.maxFile + 1)
        let kept = ShareInbox.add(target: "p", group: false, targetName: "Atlas", text: "With a big one", files: [("big.bin", "application/octet-stream", big)], base: base)
        XCTAssertEqual(kept?.files, [], "over the limit: the note still goes, the file is left out")
        let many = (0..<12).map { (name: "f\($0).txt", mime: "text/plain", data: Data("x".utf8)) }
        XCTAssertEqual(ShareInbox.add(target: "p", group: false, targetName: "Atlas", text: "", files: many, base: base)?.files.count, ShareInbox.maxFiles)
    }

    func testTheAppSendsWhatYouSharedWhenItOpens() async throws {
        let mac = FakeMac(try fixture())
        let store = await start(mac)
        ShareInbox.add(target: bot, group: false, targetName: "Bot", text: "From Safari\n\nhttps://example.com", files: [("shot.png", "image/png", Data([1, 2, 3]))], id: "share-1", at: 1, base: base)
        await store.sendShared(base: base, wait: 2)
        XCTAssertEqual(mac.called("POST", "/api/projects/\(bot)/uploads").count, 1, "the file goes up as one attached with + does")
        let sent = try XCTUnwrap(mac.called("POST", "/api/projects/\(bot)/messages").last)
        XCTAssertEqual(sent["text"] as? String, "From Safari\n\nhttps://example.com")
        XCTAssertEqual(sent["idempotencyKey"] as? String, "share-1", "a second try can't land twice")
        XCTAssertEqual((sent["attachments"] as? [[String: Any]])?.count, 1)
        XCTAssertTrue(ShareInbox.all(base: base).isEmpty, "sent, so no longer waiting")
        XCTAssertEqual(store.notice, "Sent what you shared to Bot")
    }

    func testSharedToAGroupStartsAThread() async throws {
        var state = try fixture()
        state["groups"] = [["id": "g_1", "name": "Launch crew", "members": [bot]]]
        let mac = FakeMac(state)
        let store = await start(mac)
        XCTAssertNotNil(store.group("g_1"))
        ShareInbox.add(target: "g_1", group: true, targetName: "Launch crew", text: "For everyone", files: [], id: "share-2", at: 1, base: base)
        await store.sendShared(base: base, wait: 2)
        XCTAssertEqual(mac.called("POST", "/api/groups/g_1/messages").last?["text"] as? String, "For everyone")
        XCTAssertTrue(ShareInbox.all(base: base).isEmpty)
    }

    func testWhatCannotGoYetStaysForNextTime() async throws {
        let mac = FakeMac(try fixture())
        let store = await start(mac)
        ShareInbox.add(target: bot, group: false, targetName: "Bot", text: "Later", files: [], id: "share-3", at: 1, base: base)
        // The Mac is asleep: nothing is sent and it is still there.
        store.setReachForTests(.down)
        await store.sendShared(base: base, wait: 0.3)
        XCTAssertTrue(mac.called("POST", "/api/projects/\(bot)/messages").isEmpty)
        XCTAssertEqual(ShareInbox.all(base: base).map(\.id), ["share-3"])
        XCTAssertNotNil(store.notice, "says it waits for the Mac")
        // The Mac refuses the file: the item stays too.
        store.setReachForTests(.live)
        mac.refuse["/uploads"] = 500
        ShareInbox.add(target: bot, group: false, targetName: "Bot", text: "With a file", files: [("a.txt", "text/plain", Data("a".utf8))], id: "share-4", at: 2, base: base)
        await store.sendShared(base: base, wait: 2)
        XCTAssertEqual(ShareInbox.all(base: base).map(\.id), ["share-4"], "the note went, the one whose file failed waits")
    }

    func testSharedToSomeoneDeletedIsDropped() async throws {
        let store = await start(FakeMac(try fixture()))
        ShareInbox.add(target: "p_gone", group: false, targetName: "Old bot", text: "Hello", files: [], id: "share-5", at: 1, base: base)
        await store.sendShared(base: base, wait: 2)
        XCTAssertTrue(ShareInbox.all(base: base).isEmpty)
        XCTAssertEqual(store.notice, "Old bot is gone, so what you shared wasn't sent")
    }
}
