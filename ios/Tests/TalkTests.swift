import SwiftUI
import XCTest
@testable import Surfers

/// Talk instead of type, with a stand-in for Apple's engine: no test ever opens a microphone.
@MainActor
final class TalkTests: XCTestCase {
    private final class Ears: TalkEars {
        var last = ""
        var calls: [String] = []
        func begin() async throws { calls.append("begin") }
        func end() async -> String { calls.append("end"); return last }
        func drop() async { calls.append("drop") }
    }

    private var draft = ""
    private var caret: NSRange?
    private var shows = true
    private var notices: [Notice] = []
    private var ears = Ears()
    private var words: (String, String) -> Void = { _, _ in }
    private var level: (Float) -> Void = { _ in }
    private var ended: (String) -> Void = { _ in }
    private var allow = true
    private var failure: Talk.Trouble?

    private func talk() -> Talk {
        let t = Talk()
        t.pretend(can: true)
        t.allowed = { self.allow }
        t.make = { w, l, e, _ in
            (self.words, self.level, self.ended) = (w, l, e)
            if let f = self.failure { throw f }
            self.ears = Ears()
            return self.ears
        }
        return t
    }

    private func box(_ key: String = "a") -> Talk.Box {
        Talk.Box(key: key, text: { self.draft }, put: { self.draft = $0 }, caret: { self.caret }, moveCaret: { self.caret = NSRange(location: $0, length: 0) },
                 shows: { self.shows }, names: ["Carddy", "Movie"], say: { self.notices.append($0) })
    }

    private func on(_ t: Talk) async { let ok = await Wait.until { t.phase == .on }; XCTAssertTrue(ok) }

    func testWordsComeInAtTheCaretAndSettle() async {
        draft = "Please before lunch."
        caret = NSRange(location: 7, length: 0)
        let t = talk()
        t.start(box())
        XCTAssertEqual(t.phase, .opening)
        await on(t)
        words("", "run the")
        XCTAssertEqual(draft, "Please run the before lunch.")
        XCTAssertEqual(t.quiet, NSRange(location: 7, length: 8))
        words("Run the tests in the work tree.", "")
        XCTAssertEqual(draft, "Please run the tests in the worktree before lunch.")
        XCTAssertNil(t.quiet)
        level(0.6)
        XCTAssertEqual(t.levels.last, 0.6)
        ears.last = "Run the tests in the work tree."
        await t.finish()
        XCTAssertEqual(draft, "Please run the tests in the worktree before lunch.")
        XCTAssertEqual(caret?.location, ("Please run the tests in the worktree " as NSString).length)
        XCTAssertEqual(ears.calls, ["begin", "end"])
        XCTAssertEqual(t.phase, .off)
    }

    /// From the Action button or Control Center (TalkIntent): one box takes it, soon enough, and a second press stops.
    func testAskedFromOutsideOneBoxListensAndASecondPressStops() async {
        let t = talk()
        t.want()
        XCTAssertNotNil(t.wanted)
        XCTAssertTrue(t.takeWanted())
        XCTAssertFalse(t.takeWanted(), "the box behind it doesn't start too")
        t.start(box())
        await on(t)
        t.want()
        XCTAssertNil(t.wanted, "it was listening: the press is a stop")
        let off = await Wait.until { t.phase == .off }
        XCTAssertTrue(off)
        // The app took too long to open: a microphone that opens late would only surprise you.
        t.want(now: Date().addingTimeInterval(-60))
        XCTAssertFalse(t.takeWanted())
    }

    func testPauseTypingAndGoingOn() async {
        let t = talk()
        t.start(box())
        await on(t)
        words("Check the logs", "")
        ears.last = "Check the logs"
        t.pause()
        XCTAssertEqual(t.phase, .paused)
        let closed = ears
        _ = await Wait.until { closed.calls.contains("end") && self.caret != nil }
        draft += " x"
        caret = NSRange(location: (draft as NSString).length, length: 0)
        t.start(box())
        await on(t)
        words("", "And push")
        XCTAssertEqual(draft, "Check the logs x and push")
        draft += "!"
        t.cancel()
        XCTAssertEqual(draft, " x!", "only the spoken words go")
        let dropped = await Wait.until { self.ears.calls == ["begin", "drop"] }
        XCTAssertTrue(dropped)
        notices.last?.undo?()
        XCTAssertEqual(draft, "Check the logs x and push!")
    }

    func testCancelPutsTheDraftBack() async {
        draft = "Hello"
        let t = talk()
        t.start(box())
        await on(t)
        words("", "there")
        XCTAssertEqual(draft, "Hello there")
        t.cancel()
        XCTAssertEqual(draft, "Hello")
        XCTAssertEqual(t.phase, .off)
    }

    func testAHoldTalksWhileYouHoldAndATapGoesOn() async throws {
        let t = talk()
        t.press(box())
        await on(t)
        try await Task.sleep(for: .seconds(Talk.hold + 0.1))
        t.held = false
        XCTAssertEqual(t.phase, .off)
        t.press(box())
        t.held = false
        await on(t)
        try await Task.sleep(for: .seconds(Talk.hold + 0.1))
        XCTAssertEqual(t.phase, .on)
        t.done()
    }

    func testItStopsWhenTheBoxIsLeftOrCovered() async {
        let t = talk()
        t.start(box())
        await on(t)
        words("", "half")
        ears.last = "Half a sentence."
        t.left("a", NSObject())
        XCTAssertEqual(t.phase, .on, "another box of the same chat closing late")
        t.left("a")
        XCTAssertEqual(t.phase, .off)
        _ = await Wait.until { self.draft == "Half a sentence." }
        XCTAssertEqual(draft, "Half a sentence.")
        XCTAssertEqual(notices.last?.text, "Stopped listening. Your words are in the chat you left.")
        t.start(box())
        await on(t)
        shows = false
        let off = await Wait.until { t.phase == .off }
        XCTAssertTrue(off, "a sheet over the box closes the microphone")
        shows = true
        t.start(box())
        await on(t)
        ended("quiet")
        XCTAssertEqual(t.phase, .off)
        XCTAssertEqual(notices.last?.text, "Stopped listening. It was quiet for a minute.")
    }

    func testWhatStandsInTheWaySaysSo() async {
        let t = talk()
        allow = false
        t.start(box())
        _ = await Wait.until { t.note != nil }
        XCTAssertEqual(t.note?.what, .notAllowed)
        XCTAssertEqual(t.phase, .off)
        allow = true
        failure = .noMicrophone
        t.start(box())
        XCTAssertNil(t.note)
        _ = await Wait.until { t.note != nil }
        XCTAssertEqual(t.note?.what, .noMicrophone)
        failure = .failed
        t.start(box())
        _ = await Wait.until { self.notices.last?.kind == .error }
        XCTAssertEqual(t.phase, .off)
    }

    /// The bars stream out of the microphone, and back into it: all on its middle, then each in its own place.
    func testTheBarsComeOutOfTheMicrophone() {
        let mic: CGFloat = 270, last = Talk.bars - 1
        for i in 0...last {
            XCTAssertEqual(CGFloat(i) * TalkBar.step + 1 + TalkBar.shift(i, out: 0, mic: mic), mic, accuracy: 0.01, "bar \(i) starts in it")
            XCTAssertEqual(TalkBar.shift(i, out: 1, mic: mic), 0, accuracy: 0.01, "bar \(i) ends in its place")
        }
        XCTAssertGreaterThan(TalkBar.way(0, out: 0.4), TalkBar.way(last, out: 0.4), "the far one leads, the near one is last out and first in")
    }

    /// A picture of each state, and the round buttons level with each other. TEST_RUNNER_SURFERS_SHOTS=<folder> keeps them.
    func testTheBoxWhileItListens() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"] ?? ""
        let shared = Talk.shared
        let real = (shared.make, shared.allowed)
        shared.pretend(can: true)
        shared.allowed = { true }
        shared.make = { w, l, e, _ in (self.words, self.level, self.ended) = (w, l, e); self.ears = Ears(); return self.ears }
        defer { shared.cancel(); shared.pretend(can: false); (shared.make, shared.allowed) = real }
        for style in [UIUserInterfaceStyle.light, .dark] {
            let store = AppStore()
            store.drafts[BigChat.chat] = nil
            store.preview(BigChat.snapshot(BigChat.state(messages: 12, busy: false)))
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
            w.makeKeyAndVisible()
            func find(_ v: UIView) -> PasteTextView? { (v as? PasteTextView) ?? v.subviews.lazy.compactMap(find).first }
            _ = await Wait.until { find(w) != nil }
            func shot(_ name: String) async throws {
                try await Task.sleep(for: .seconds(0.8))
                guard !dir.isEmpty else { return }
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("talk-\(style == .dark ? "dark" : "light")-\(name).png"))
            }
            let key = BigChat.chat
            let mine = Talk.Box(key: key, text: { store.drafts[key] ?? "" }, put: { store.drafts[key] = $0 }, caret: { nil }, moveCaret: { _ in }, shows: { Talk.shows(find(w)) }, names: [], say: { store.say($0) })
            try await shot("rest")
            shared.start(mine)
            await on(shared)
            words("Open a pull request for Surfers,", "then ask Codex to check the")
            for i in 0..<40 { level(0.15 + 0.8 * abs(sin(Float(i) * 1.3))) }
            try await shot("listening")
            XCTAssertEqual(shared.phase, .on, "the box counts as on screen")
            XCTAssertEqual(find(w)?.text, "Open a pull request for Surfers, then ask Codex to check the")
            ears.last = "Open a pull request for Surfers, then ask Codex to check the config."
            shared.pause()
            try await shot("paused")
            shared.done()
            try await shot("done")
            shared.allowed = { false }
            shared.start(mine)
            try await shot("not-allowed")
            shared.closeNote()
            shared.allowed = { true }
            w.isHidden = true
        }
    }
}
