import SwiftUI
import XCTest
@testable import Surfers

/// What the app sent an agent never looks like something you said (AppSent): where reports go, their words, and that
/// they don't answer a choice for you. Pictures of a task's chat with them: TEST_RUNNER_SURFERS_SHOTS=<dir>.
final class AppSentTests: XCTestCase {
    private func msg(_ o: [String: Any]) -> Message {
        let base: [String: Any] = ["projectId": "p", "taskId": "t", "text": "", "at": 1]
        return try! JSONDecoder().decode(Message.self, from: JSONSerialization.data(withJSONObject: base.merging(o) { $1 }))
    }

    private func report(_ id: String, _ state: String, run: String? = nil, ms: Double = 1000, more: [String: Any] = [:]) -> Message {
        var job: [String: Any] = ["id": "job_" + id, "label": id, "state": state, "ms": ms]
        if let run { job["runId"] = run }
        return msg(["id": id, "role": "system", "text": "\(id) \(state) after 1s.", "app": ["kind": "job", "job": job.merging(more) { $1 }]])
    }

    private func run(_ id: String) -> Message {
        msg(["id": id, "role": "run", "run": ["live": false, "startedAt": 1, "endedAt": 14001, "phases": []]])
    }

    func testWords() {
        XCTAssertEqual(report("Full check", "failed").app?.job?.title, "Full check failed")
        XCTAssertEqual(report("Full check", "stopped", more: ["byYou": true]).app?.job?.title, "You stopped Full check")
        XCTAssertEqual([400, 60_000, 252_000, 7_500_000].map(JobReport.time), ["1s", "1m", "4m 12s", "2h 5m"])
        let old = report("Full check", "passed", more: ["old": true]).app?.job
        XCTAssertEqual(old?.title, "Full check passed on older code")
        XCTAssertEqual(old?.symbol, "clock")
        let three = ["passed", "failed", "passed"].enumerated().compactMap { report("j\($0.offset)", $0.element).app?.job }
        XCTAssertEqual(JobReport.title(three), "3 jobs finished, 1 failed")
        XCTAssertEqual(JobReport.state(three), "failed")
    }

    func testReportsJoinTheirRunAndStandAloneWithoutOne() {
        let list = [report("A", "failed", run: "r"), run("r"), report("B", "stopped"), report("C", "failed", run: "gone")]
        let look = ChatLook.make(list, busy: false)
        XCTAssertEqual(look.rows.map(\.id), ["r", "B", "C"])
        XCTAssertEqual(look.jobs["r"]?.map(\.id), ["A"])
    }

    func testALongChatLaidOutFromTheChangeOnKeepsItsReports() {
        var raw: [Message] = []
        for i in 0..<30 {
            raw += [msg(["id": "u\(i)", "role": "user", "text": "Go"]), report("j\(i)", "passed", run: "r\(i)"), run("r\(i)"), msg(["id": "a\(i)", "role": "assistant", "text": "Done"])]
        }
        let was = ChatLook.make(raw, busy: false)
        let now = raw + [report("last", "failed", run: "rx"), run("rx")]
        XCTAssertEqual(ChatLook.make(now, busy: false, from: .init(raw: raw, look: was)), ChatLook.make(now, busy: false))
    }

    func testAReportDoesNotAnswerAChoiceButANoteDoes() {
        let card = msg(["id": "c", "role": "assistant", "text": "Pick.\n\n> [!CHOOSE] Which?\n> - A · One: x\n> - B · Two: y"])
        let note = msg(["id": "n", "role": "system", "text": "From AO: B", "app": ["kind": "note", "from": "AO", "words": "B"]])
        XCTAssertEqual(ChoiceCards.open(in: [card, report("A", "passed")]), "c")
        XCTAssertNil(ChoiceCards.open(in: [card, note]))
    }

    func testTheTrayLeavesReportsOut() throws {
        func queued(_ more: String) throws -> QueuedPrompt {
            try JSONDecoder().decode(QueuedPrompt.self, from: Data(#"{"id":"q","projectId":"p","text":"x","createdAt":1,\#(more)}"#.utf8))
        }
        XCTAssertTrue(try queued(#""kind":"next""#).yoursToSee)
        XCTAssertFalse(try queued(#""kind":"next","app":{"kind":"job"}"#).yoursToSee)
        XCTAssertTrue(try queued(#""kind":"scheduled","app":{"kind":"followup"}"#).yoursToSee)
    }

    @MainActor
    func testAppSentShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let rows: [Message] = [
            msg(["id": "1", "role": "assistant", "text": "The full check is running now, and I'll confirm here when it finishes."]),
            report("Full check", "failed", run: "r"), run("r"),
            msg(["id": "2", "role": "assistant", "text": "It failed because I started it from the wrong folder. It's running properly now."]),
            report("Dev server", "stopped", ms: 128_000, more: ["byYou": true]),
            msg(["id": "3", "role": "system", "app": ["kind": "note", "from": "Surfers", "words": "Also cover the iPhone share sheet, and keep the same wording as on the Mac."]]),
            msg(["id": "4", "role": "system", "app": ["kind": "followup", "words": "Check the release", "at": 1]]),
            msg(["id": "5", "role": "user", "text": "Check whether the build finished", "scheduled": ["at": 1]]),
        ]
        let look = ChatLook.make(rows, busy: false)
        for style in [UIUserInterfaceStyle.dark, .light] {
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            let view = VStack(alignment: .leading, spacing: 16) {
                ForEach(look.rows) { m in MessageRow(message: m, jobs: look.jobs[m.id] ?? []) }
                JobOutput(job: rows[1].app!.job!)
                Spacer()
            }
            .padding(16).padding(.top, 60).background(Theme.bg)
            w.rootViewController = UIHostingController(rootView: view.environment(AppStore()))
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(1))
            let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
            try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("iphone-app-sent-\(style == .dark ? "dark" : "light").png"))
            w.isHidden = true
        }
    }
}
