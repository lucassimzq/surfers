import SwiftUI
import XCTest
@testable import Surfers

/// One thing becomes the next in a chat (WorkPill.swift): the message box your bubble, the working line the reply.
@MainActor
final class ChatFlowTests: XCTestCase {
    override func tearDown() async throws { MacAPI.fake = nil }

    func testTheSpringStartsAtTheBoxAndEndsInPlace() {
        XCTAssertEqual(Motion.left(0), 1)
        XCTAssertLessThan(Motion.left(Motion.flowSeconds), 0.02)
        var last = 1.0
        for i in 1...60 {
            let now = Motion.left(Double(i) / 100)
            XCTAssertLessThan(now, last, "never goes back")
            XCTAssertGreaterThan(now, 0, "never past its place")
            last = now
        }
    }

    func testOnlyTheMessageThatLeftTheBoxStartsAsTheBox() {
        let box = CGRect(x: 12, y: 700, width: 370, height: 44)
        Lifts.shared.leave("Fix the map", from: box)
        XCTAssertNil(Lifts.shared.lift(of: "Another message"))
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        XCTAssertEqual(Lifts.shared.lift(of: "Fix the map\n")?.from, box, "the Mac's copy of it goes on from there")
        Lifts.shared.leave("Fix the map", from: .zero)
        XCTAssertNil(Lifts.shared.lift(of: "Fix the map"), "the box isn't on screen")
    }

    private func message(_ id: String, _ role: String = "assistant") throws -> Message {
        try JSONDecoder().decode(Message.self, from: JSONSerialization.data(withJSONObject: ["id": id, "projectId": "p", "role": role, "text": id, "at": 1.0]))
    }

    func testOnlyRepliesThatComeInFrontOfYouGrow() async throws {
        let seen = Arrivals()
        var rows = try [message("a"), message("b", "user")]
        seen.look(at: rows)
        rows.append(try message("early"))
        seen.look(at: rows)
        XCTAssertFalse(seen.grows(rows[0]), "it was there when the chat opened")
        XCTAssertFalse(seen.grows(rows[2]), "the chat catching up")
        try await Task.sleep(for: .seconds(ChatWindow.settle + 0.2))
        rows.append(try message("c", "user"))
        rows.append(try message("d"))
        seen.look(at: rows)
        XCTAssertTrue(seen.grows(rows[4]))
        XCTAssertFalse(seen.grows(rows[3]), "yours comes from the box")
        seen.front = false
        rows.append(try message("e"))
        seen.look(at: rows)
        seen.front = true
        seen.look(at: rows)
        XCTAssertFalse(seen.grows(rows[5]), "it came while you were elsewhere")
        XCTAssertTrue(seen.grows(rows[4]), "still the same reply")
    }

    /// Only with TEST_RUNNER_SURFERS_SHOTS=<folder>: sends a message and gets a reply, for a recording of the
    /// simulator while <folder>/flow.ready is there.
    func testFlowFilm() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.dark, .light] {
            let mac = FakeMac(BigChat.state(messages: 24))
            mac.deltaDelay = 0.05
            MacAPI.fake = { m, p, b, t in try await mac.handle(m, p, b, t) }
            let store = AppStore()
            store.setReachForTests(.live)
            await store.refresh()
            mac.onChanged = { Task { @MainActor in store.macSaidForTests("changed") } }
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
            w.makeKeyAndVisible()
            func box(_ v: UIView) -> PasteTextView? { (v as? PasteTextView) ?? v.subviews.lazy.compactMap(box).first }
            _ = await Wait.until { box(w) != nil }
            try await Task.sleep(for: .seconds(3))
            let v = try XCTUnwrap(box(w))
            let film = URL(fileURLWithPath: dir).appendingPathComponent("flow-\(style == .dark ? "dark" : "light").ready")
            try Data().write(to: film)
            try await Task.sleep(for: .seconds(2.5))
            func busy(_ step: String?) {
                mac.change { s in
                    var ps = s["projects"] as! [[String: Any]]
                    ps[0]["leadBusy"] = step != nil
                    ps[0]["leadStep"] = step ?? ""
                    s["projects"] = ps
                }
            }
            func say(_ text: String) {
                mac.change { s in
                    var ps = s["projects"] as! [[String: Any]]
                    ps[0]["leadBusy"] = false
                    s["projects"] = ps
                    var ms = s["messages"] as! [[String: Any]]
                    ms.append(["id": "m_new\(ms.count)", "projectId": BigChat.bot, "role": "assistant", "text": text, "at": Date().timeIntervalSince1970 * 1000])
                    s["messages"] = ms
                }
            }
            for (text, reply) in [("Plan my Penang trip", "It is three days, two nights.\n\nDay one is George Town on foot, day two the hill and the beaches, and day three is for food before the train home at four."), ("Thanks", "Any time.")] {
                v.insertText(text)
                try await Task.sleep(for: .seconds(1))
                // What Send does (Composer.fire).
                let r = v.convert(v.bounds, to: nil)
                Lifts.shared.leave(text, from: CGRect(x: 12, y: r.midY - 22, width: w.bounds.width - 24, height: 44))
                let shown = store.beginSending(text, files: [], in: BigChat.chat)
                store.drafts[BigChat.chat] = nil
                _ = await store.message(project: store.project(BigChat.bot)!, text)
                if let shown { await store.sent(shown) }
                busy("Thinking")
                try await Task.sleep(for: .seconds(1.2))
                busy("Looking at trains and hotels")
                try await Task.sleep(for: .seconds(1.2))
                say(reply)
                try await Task.sleep(for: .seconds(1.5))
            }
            try? FileManager.default.removeItem(at: film)
            try await Task.sleep(for: .seconds(1))
            w.isHidden = true
        }
    }

    /// The same for the task list: one task gets ready, then one is resolved, while <folder>/tasks.ready is there.
    func testTasksFilm() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        func state(_ status: [String]) -> [String: Any] {
            let names = ["Fix the map", "Offline routes", "New icons", "Sign-in page"]
            return ["projects": [["id": "p_a", "kind": "bot", "name": "Builder", "face": "k", "leadBusy": false, "lastActivity": 1.0, "lastLine": ""]],
                    "messages": [],
                    "tasks": zip(names, status).enumerated().map { i, t in
                        ["id": "t_\(i)", "projectId": "p_a", "title": t.0, "brief": "", "model": "", "effort": "medium", "status": t.1, "busy": false, "line": "",
                         "createdAt": Date().timeIntervalSince1970 * 1000 - Double(i) * 1000, "updatedAt": Date().timeIntervalSince1970 * 1000 - Double(i) * 1000] as [String: Any]
                    }]
        }
        func snap(_ status: [String]) throws -> Snapshot { try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: state(status))) }
        let store = AppStore()
        store.preview(try snap(["working", "working", "ready", "ready"]))
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.overrideUserInterfaceStyle = .dark
        w.rootViewController = UIHostingController(rootView: TaskSheet(projectId: "p_a", pick: { _ in }, close: {}).environment(store))
        w.makeKeyAndVisible()
        try await Task.sleep(for: .seconds(1.5))
        let film = URL(fileURLWithPath: dir).appendingPathComponent("tasks.ready")
        try Data().write(to: film)
        try await Task.sleep(for: .seconds(2.5))
        store.preview(try snap(["working", "ready", "ready", "ready"]))
        try await Task.sleep(for: .seconds(1.5))
        store.preview(try snap(["working", "ready", "done", "ready"]))
        try await Task.sleep(for: .seconds(1.5))
        try? FileManager.default.removeItem(at: film)
        try await Task.sleep(for: .seconds(1))
        w.isHidden = true
    }
}
