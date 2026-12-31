import SwiftUI
import XCTest
@testable import Surfers

/// A reply word by word (LiveReply, LiveBubble): the words the Mac sends, the pace they show at, and the message
/// taking the bubble's place.
@MainActor
final class LiveReplyTests: XCTestCase {
    private let long = "Here is a plan that keeps you out of the queues: temples before nine, the river in the afternoon, coffee in between, and one evening with nothing in it at all, which you will be glad of. "

    private func words(_ at: Int, _ add: String, saved: String? = nil, turn: String = "lt1", key: String = "lead:a") -> LiveWords {
        LiveWords(key: key, turn: turn, what: .words(at: at, add: add, saved: saved))
    }

    /// A reply being written in the chat "p:a", with what the Mac was asked.
    private func open(calm: Bool = true, now: @escaping () -> [LiveWords] = { [] }) async -> (LiveReply, () -> [String?]) {
        let live = LiveReply()
        final class Asked { var keys: [String?] = [] }
        let asked = Asked()
        live.calm = { calm }
        live.ask = { asked.keys.append($0); return now() }
        live.open("p:a", true)
        _ = await Wait.until { !asked.keys.isEmpty }
        await Task.yield()
        return (live, { asked.keys })
    }

    func testTheWordsAddUpAndShortOnesWait() async {
        let (live, asked) = await open()
        XCTAssertEqual(asked(), ["lead:a"])
        live.take(words(0, "Looking at the trains."))
        XCTAssertFalse(live.look.on, "short, on one line: it may still be a step's note")
        live.take(words(22, " " + long))
        XCTAssertTrue(live.look.on)
        XCTAssertEqual(live.shown, "Looking at the trains. " + long)
        live.take(words(0, "Another chat's words. " + long, key: "lead:b"))
        XCTAssertEqual(live.shown, "Looking at the trains. " + long)
        let at = live.shown.utf16.count
        live.take(words(at, "🌊 Done.", saved: "m1"))
        XCTAssertEqual(live.look, .init(on: true, saved: "m1"))
        XCTAssertTrue(live.shown.hasSuffix("🌊 Done."))
        live.landed("m0")
        XCTAssertTrue(live.look.on, "not that one")
        live.landed("m1")
        XCTAssertEqual(live.look, .init())
        // The next text of the same turn starts again at 0.
        live.take(words(0, "A second one.\nWith a line under it."))
        XCTAssertEqual(live.shown, "A second one.\nWith a line under it.")
    }

    func testAStepsNoteGoesAgain() async {
        let (live, _) = await open()
        live.take(words(0, long))
        XCTAssertTrue(live.look.on)
        live.take(LiveWords(key: "lead:a", turn: "lt0", what: .gone))
        XCTAssertTrue(live.look.on, "an older turn's")
        live.take(LiveWords(key: "lead:a", turn: "lt1", what: .gone))
        XCTAssertFalse(live.look.on)
    }

    func testAGapAsksForAllOfItAgainAndTheWordsOnScreenStay() async {
        var now: [LiveWords] = []
        let (live, asked) = await open(now: { now })
        live.take(words(0, long))
        now = [words(0, long + "Then the bridge.")]
        live.take(words(300, "lost its beginning"))
        live.take(words((long + "Then the bridge.").utf16.count, " And home."))
        _ = await Wait.until { live.shown.hasSuffix("home.") }
        XCTAssertEqual(live.shown, long + "Then the bridge. And home.", "what came while it was asked goes after the answer")
        XCTAssertEqual(asked().count, 2)
    }

    func testAnOlderMacIsAskedOnceUntilItConnectsAgain() async {
        let live = LiveReply()
        var asked = 0
        live.ask = { _ in asked += 1; throw APIError(status: 404, message: "Not found") }
        live.open("p:a", true)
        _ = await Wait.until { asked == 1 }
        try? await Task.sleep(for: .milliseconds(50))
        live.open("t:b", true)
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(asked, 1)
        live.again()
        _ = await Wait.until { asked == 2 }
        XCTAssertEqual(asked, 2, "it may have been updated meanwhile")
    }

    func testLeavingAChatForgetsItsWords() async {
        let (live, asked) = await open()
        live.take(words(0, long))
        live.open("t:b", true)
        XCTAssertFalse(live.look.on)
        XCTAssertEqual(live.shown, "")
        // The chat underneath says it went, after the one on top said it came.
        live.open("p:a", false)
        XCTAssertEqual(live.chat, "t:b")
        _ = await Wait.until { asked().count == 2 }
        XCTAssertEqual(asked().last, "task:b")
        live.open("t:b", false)
        _ = await Wait.until { asked().count == 3 }
        XCTAssertEqual(asked().last, .some(nil), "the Mac stops sending")
        XCTAssertNil(LiveWords.key(of: "th:x"), "a group's thread isn't written live, as on the Mac")
    }

    func testTheWordsComeInAtAnEvenPace() async {
        let (live, _) = await open(calm: false)
        live.take(words(0, long))
        var seen: [String] = []
        _ = await Wait.until(every: .milliseconds(10)) {
            if seen.last != live.shown { seen.append(live.shown) }
            return live.shown == self.long
        }
        XCTAssertEqual(live.shown, long)
        XCTAssertGreaterThan(seen.count, 6, "not all at once")
        XCTAssertGreaterThanOrEqual(seen.first { !$0.isEmpty }?.count ?? 0, 40, "the first line is full, so the bubble doesn't start small")
        for s in seen.dropLast() where !s.isEmpty { XCTAssertEqual(long.dropFirst(s.count).first, " ", "whole words: \(s)") }
    }

    func testAStepNeverCutsALetter() {
        let text = String(repeating: "京都の川沿いを歩く👩‍👩‍👧と🇯🇵、", count: 20)
        var at = 0
        while at < text.utf8.count {
            let next = LiveReply.step(text, from: at, share: 0.05)
            XCTAssertGreaterThan(next, at)
            XCTAssertNotNil(text.utf8.index(text.startIndex, offsetBy: next).samePosition(in: text))
            at = next
        }
    }

    func testHalfWrittenMarksLookRight() {
        XCTAssertEqual(LiveReply.tidy("Take the **early tr"), "Take the **early tr**")
        XCTAssertEqual(LiveReply.tidy("Take the **"), "Take the ")
        XCTAssertEqual(LiveReply.tidy("Run `make te"), "Run `make te`")
        XCTAssertEqual(LiveReply.tidy("Two things:\n- One\n-"), "Two things:\n- One\n")
        XCTAssertEqual(LiveReply.tidy("Two things:\n1. One\n2."), "Two things:\n1. One\n")
        XCTAssertEqual(LiveReply.tidy("All done.\n\n> [!NE"), "All done.\n\n")
        XCTAssertEqual(LiveReply.tidy("All done.\n\n> [!NEXT]\n> - Send it"), "All done.\n\n> [!NEXT]\n> - Send it")
        XCTAssertEqual(LiveReply.tidy("```sh\necho \"`date"), "```sh\necho \"`date", "nothing is a mark inside a code block")
        XCTAssertEqual(LiveReply.tidy("Plain words."), "Plain words.")
    }

    func testAPageComesIsWrittenAndLands() async {
        let (live, _) = await open()
        func page(_ p: LiveWords.Page?) -> LiveWords { LiveWords(key: "lead:a", turn: "lt1", what: .page(p)) }
        live.take(page(.init(title: "")))
        live.take(page(.init(title: "Kyoto", id: "abc")))
        XCTAssertEqual(live.making, .init(n: 1, title: "Kyoto", id: "abc"))
        live.take(page(nil))
        XCTAssertEqual(live.making?.written, true)
        live.take(page(.init(title: "Second")))
        XCTAssertEqual(live.making?.n, 2, "another page")
        live.pageLanded(1)
        XCTAssertNotNil(live.making)
        live.pageLanded(2)
        XCTAssertNil(live.making)
    }

    func testWhatTheMacSendsReadsRight() throws {
        func read(_ s: String) throws -> LiveWords? { LiveWords(try XCTUnwrap(JSONSerialization.jsonObject(with: Data(s.utf8)) as? [String: Any])) }
        XCTAssertEqual(try read(#"{"key":"lead:a","turn":"lt1","at":0,"add":"Hi","replacedBy":"m1"}"#), words(0, "Hi", saved: "m1"))
        XCTAssertEqual(try read(#"{"key":"lead:a","turn":"lt1","clear":true}"#)?.what, .gone)
        XCTAssertEqual(try read(#"{"key":"lead:a","turn":"lt1","page":null}"#)?.what, .page(nil))
        XCTAssertEqual(try read(#"{"key":"lead:a","turn":"lt1","page":{"title":"Kyoto","id":"x"}}"#)?.what, .page(.init(title: "Kyoto", id: "x")))
        XCTAssertNil(try read(#"{"key":"lead:a","turn":"lt1"}"#))
    }

    /// The message takes the bubble's place: to the pixel the same size, whatever is in it.
    func testTheMessageIsExactlyAsBigAsItsBubble() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let texts = [
            long,
            long + "\n\n## What changes\n\nThe trains are earlier.\n\n- **Day 1:** Arashiyama\n- Day 2: the path\n\nThat is all.",
            "Look at this.\n\n```ts\n// A code block, written line by line.\nexport function wave(height: number): string {\n  return height > 2 ? 'Paddle out' : 'Wait for the next one, it is a small day';\n}\n```\n\nThen go.",
            "A table.\n\n| Chat | Before | After |\n| --- | --- | --- |\n| 1,000 | 47 ms | 2 ms |\n\n> [!WARNING] Careful\n> It rains in March.",
        ]
        for text in texts {
            final class Sizes { var live = CGSize.zero, done = CGSize.zero }
            let sizes = Sizes()
            let w = UIWindow(windowScene: scene)
            w.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
            let view = ScrollView {
                VStack {
                    ReplyText(text: text, live: true).environment(\.grows, true).onGeometryChange(for: CGSize.self) { $0.size } action: { sizes.live = $0 }
                    ReplyText(text: text).onGeometryChange(for: CGSize.self) { $0.size } action: { sizes.done = $0 }
                }
                .padding(.horizontal, 16)
            }
            w.rootViewController = UIHostingController(rootView: view.environment(AppStore()))
            w.makeKeyAndVisible()
            await Wait.quiet { [sizes.live, sizes.done] }
            XCTAssertGreaterThan(sizes.done.height, 30)
            XCTAssertEqual(sizes.live.height, sizes.done.height, accuracy: 0.01, String(text.prefix(20)))
            w.isHidden = true
        }
    }
}
