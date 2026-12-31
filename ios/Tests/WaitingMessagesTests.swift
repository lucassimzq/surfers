import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// What you send while the computer is asleep: it stands in its chat as an outline, in any kind of chat, and goes once
/// when that wakes.
@MainActor
final class WaitingMessagesTests: XCTestCase {
    private let bot = "p_ed10208894b1"

    override func tearDown() async throws { MacAPI.fake = nil }

    private func item(_ text: String = "Hello") -> OfflineOutboxItem {
        OfflineOutboxItem(id: UUID().uuidString, projectId: "p", taskId: nil, text: text, createdAt: 0)
    }

    private func decode<T: Decodable>(_ json: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }

    func testEachChatHasItsOwn() {
        var i = item()
        XCTAssertEqual([i.key, i.call.path], ["p:p", "/api/projects/p/messages"])
        i.taskId = "t"
        XCTAssertEqual([i.key, i.call.path], ["t:t", "/api/tasks/t/messages"])
        i = OfflineOutboxItem(id: "a", projectId: "g", taskId: nil, text: "Hello", createdAt: 0, groupId: "g")
        XCTAssertEqual([i.key, i.call.path], ["g:g", "/api/groups/g/messages"])
        i.threadId = "th"
        XCTAssertEqual([i.key, i.call.path], ["th:th", "/api/threads/th/messages"])
    }

    /// Kept by a version before groups could wait.
    func testAnOldOneStillReads() throws {
        let i: OfflineOutboxItem = try decode(#"{"id":"a","projectId":"p","text":"Hello","createdAt":1}"#)
        XCTAssertEqual(i.key, "p:p")
        XCTAssertNil(i.models)
    }

    func testTheyWaitInTheirChatsAndGoOnceInOrder() async throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "forms-state", withExtension: "json"))
        let mac = FakeMac(try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]))
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        let store = AppStore()
        defer { store.forgetAccount() }
        store.outbox = []
        store.setReachForTests(.live)
        await store.refresh()
        store.setReachForTests(.down)
        let project = try XCTUnwrap(store.project(bot))
        let group: ChatGroup = try decode(#"{"id":"g_1","name":"Weekend away","members":["\#(bot)"],"createdAt":1}"#)
        let thread: GroupThread = try decode(#"{"id":"th_1","groupId":"g_1","title":"Kyoto","createdAt":1,"lastActivity":1}"#)
        let sent = await store.message(project: project, "One")
        XCTAssertTrue(sent)
        let posted = await store.post(in: group, "Two", models: [bot: ModelPick(agent: "claude", model: "opus")])
        XCTAssertEqual(posted, "", "taken, with no thread to open yet")
        let replied = await store.reply(in: thread, "Three")
        XCTAssertTrue(replied)
        XCTAssertEqual(["p:" + bot, "g:g_1", "th:th_1"].map { store.waiting(in: $0).map(\.text) }, [["One"], ["Two"], ["Three"]])
        XCTAssertEqual(AppStore().outbox.map(\.text), ["One", "Two", "Three"], "kept when the app is closed")
        let keys = store.outbox.map(\.id)

        store.setReachForTests(.live)
        await store.flushOutbox()
        XCTAssertTrue(store.outbox.isEmpty)
        XCTAssertTrue(["p:" + bot, "g:g_1", "th:th_1"].allSatisfy { store.waiting(in: $0).isEmpty && store.sending(in: $0).isEmpty }, "the Mac's own copies show now")
        let calls = ["/api/projects/\(bot)/messages", "/api/groups/g_1/messages", "/api/threads/th_1/messages"].map { mac.called("POST", $0) }
        XCTAssertEqual(calls.map(\.count), [1, 1, 1])
        XCTAssertEqual(calls.map { $0.first?["idempotencyKey"] as? String }, keys, "the key it waited with, so the Mac takes it once")
        XCTAssertNotNil((calls[1].first?["models"] as? [String: Any])?[bot], "and the model you picked")
    }

    func testOneThatCannotGoYetWaitsOn() async throws {
        let mac = FakeMac(["projects": []])
        mac.refuse = ["/messages": 503]
        MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
        let store = AppStore()
        defer { store.forgetAccount() }
        store.outbox = []
        store.enqueueOffline(projectId: "p", taskId: nil, text: "One")
        store.enqueueOffline(projectId: "p", taskId: nil, text: "Two")
        store.setReachForTests(.live)
        await store.flushOutbox()
        XCTAssertEqual(store.waiting(in: "p:p").map(\.text), ["One", "Two"], "both, in their order, as outlines again")
        XCTAssertEqual(mac.called("POST", "/messages").count, 1, "the second doesn't overtake the first")
    }

    /// It fills in where it stands: the outline has the exact size of the bubble it becomes.
    func testTheOutlineIsTheBubblesSize() throws {
        let store = AppStore()
        let long = "Use the green from the logo for the basket button, and make it a little taller on small phones"
        for text in ["Hello", long] {
            let m = try XCTUnwrap(AppStore.sendingMessage(id: "s", text, files: [], in: "p:p", owner: nil))
            let fit = CGSize(width: 360, height: CGFloat.greatestFiniteMagnitude)
            let bubble = UIHostingController(rootView: MessageRow(message: m).environment(store)).sizeThatFits(in: fit)
            let outline = UIHostingController(rootView: WaitingBubble(item: item(text)).environment(store)).sizeThatFits(in: fit)
            XCTAssertEqual(outline.height, bubble.height, accuracy: 0.5, text)
        }
    }

    func testTheCatSleepsWithTheMac() throws {
        func eyes(_ asleep: Bool) throws -> Int {
            let r = ImageRenderer(content: AvatarView(id: "orange-tabby", size: 100, blink: false, asleep: asleep).environment(\.colorScheme, .light))
            r.scale = 2
            let image = try XCTUnwrap(r.cgImage)
            var px = [UInt8](repeating: 0, count: image.width * image.height * 4)
            let c = CGContext(data: &px, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            c.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            var dark = 0
            for i in stride(from: 0, to: px.count, by: 4) where px[i + 3] > 200 && px[i] < 60 && px[i + 1] < 60 && px[i + 2] < 60 { dark += 1 }
            return dark
        }
        let open = try eyes(false)
        XCTAssertGreaterThan(open, 200)
        XCTAssertLessThan(try eyes(true), open / 3, "closed to a line")
    }
}
