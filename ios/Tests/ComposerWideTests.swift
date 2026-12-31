import SwiftUI
import XCTest
@testable import Surfers

/// The message box gives long words its full width, with the buttons in a row under them (ComposerShape).
@MainActor
final class ComposerWideTests: XCTestCase {
    private func ask(_ text: String, box: CGFloat = 369, stop: Bool = false, chat: String = "a", short: Bool = false) -> ComposerSizer.Ask {
        .init(chat: chat, text: text, names: [], box: box, beside: box - 46 - (stop ? 76 : 44), short: short, type: .large)
    }

    /// The longest run of letters that stays beside the buttons, typed one at a time.
    private func lastNarrow(_ sizer: ComposerSizer) -> Int {
        for n in 1..<200 where sizer.shape(ask(String(repeating: "n", count: n))).wide { return n - 1 }
        return 0
    }

    func testOneLineSitsBesideTheButtonsAndMoreTakesTheFullWidth() {
        let sizer = ComposerSizer()
        XCTAssertFalse(sizer.shape(ask("")).wide)
        let one = sizer.shape(ask("Hello"))
        XCTAssertFalse(one.wide)
        XCTAssertEqual(one.text.width, 369 - 90)
        let two = sizer.shape(ask("Hello\nthere"))
        XCTAssertTrue(two.wide, "a line break is a second line")
        XCTAssertEqual(two.text.width, 369 - 32)
        XCTAssertGreaterThan(two.text.height, one.text.height + 15)
        XCTAssertFalse(sizer.shape(ask("")).wide, "sent: one line again")
    }

    func testTheWordThatMakesItWideStaysOnItsLine() {
        let sizer = ComposerSizer()
        let n = lastNarrow(sizer)
        let before = sizer.shape(ask(String(repeating: "n", count: n)))
        let after = sizer.shape(ask(String(repeating: "n", count: n + 1)))
        XCTAssertTrue(after.wide)
        XCTAssertEqual(after.text.height, before.text.height, "nothing wraps again as the box changes")
    }

    func testTypingAndDeletingAtTheEdgeDoesNotFlipIt() {
        let sizer = ComposerSizer()
        let n = lastNarrow(sizer)
        XCTAssertTrue(sizer.shape(ask(String(repeating: "n", count: n + 1))).wide)
        for i in 0..<6 {
            XCTAssertTrue(sizer.shape(ask(String(repeating: "n", count: n - i % 3))).wide, "a few letters either way")
        }
        XCTAssertFalse(sizer.shape(ask(String(repeating: "n", count: n - 8))).wide, "clearly shorter: one line again")
        // Stop going away beside Send gives back 32 points, which isn't enough to flip it.
        let long = String(repeating: "n", count: n - 2)
        XCTAssertTrue(sizer.shape(ask(long, stop: true)).wide)
        XCTAssertTrue(sizer.shape(ask(long)).wide)
        // Another chat's draft starts afresh.
        XCTAssertFalse(sizer.shape(ask(long, chat: "b")).wide)
    }

    func testLongWordsStopGrowingAndScroll() {
        let sizer = ComposerSizer()
        let long = String(repeating: "many words ", count: 80)
        let line = UIFont.preferredFont(forTextStyle: .body).lineHeight
        XCTAssertEqual(sizer.shape(ask(long)).text.height, ceil(line * 6) + 22)
        XCTAssertEqual(sizer.shape(ask(long, box: 700, short: true)).text.height, ceil(line * 3) + 22, "a phone on its side")
        XCTAssertEqual(ComposerShape.most(line: 62, short: false), 3, "the largest text sizes")
        XCTAssertEqual(ComposerShape.most(line: 62, short: true), 2)
    }

    /// Letters that come faster than the box is drawn, as when a chat is busy: each one was handed to the draft while
    /// the drawing of the one before still waited, and that drawing took it out again.
    func testNoLetterIsLostWhenTypingOutrunsTheDrawing() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        let store = AppStore()
        store.drafts[BigChat.chat] = nil
        store.preview(BigChat.snapshot(BigChat.state(messages: 6, busy: false)))
        w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: BigChat.bot) }.environment(store))
        w.makeKeyAndVisible()
        defer { w.isHidden = true; store.drafts[BigChat.chat] = nil }
        func find(_ v: UIView) -> PasteTextView? { (v as? PasteTextView) ?? v.subviews.lazy.compactMap(find).first }
        _ = await Wait.until { find(w) != nil }
        let v = try XCTUnwrap(find(w))
        v.becomeFirstResponder()
        let words = "Still on for tonight or tomorrow, two of us"
        for (i, c) in words.enumerated() {
            v.insertText(String(c))
            if i % 7 == 6 { try await Task.sleep(for: .milliseconds(20)) }
        }
        XCTAssertEqual(v.text, words)
        XCTAssertEqual(store.drafts[BigChat.chat], words)
        XCTAssertTrue(find(w) === v && v.isFirstResponder, "the same box, still typed in, though the chat came in meanwhile")
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(v.text, words, "and it stays")
        store.drafts[BigChat.chat] = nil
        _ = await Wait.until { v.text.isEmpty }
        XCTAssertEqual(v.text, "", "emptied from outside, as Send does")
    }

    /// The real box in a window: same text view, still being typed in, with the words where they should be.
    func testTheRealBoxKeepsTheKeyboardAndCaret() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = CGRect(x: 0, y: 0, width: 393, height: 600)
        let store = AppStore()
        store.drafts["wide"] = nil
        defer { store.drafts["wide"] = nil; w.isHidden = true }
        let box = Composer(placeholder: "Message", draftKey: "wide", projectId: "p", send: { _, _ in true })
        w.rootViewController = UIHostingController(rootView: VStack { Spacer(); box }
            // The Duo keeps room at its side, which would make the box narrower.
            .ignoresSafeArea(.container, edges: .horizontal).environment(store))
        w.makeKeyAndVisible()
        func find(_ v: UIView) -> PasteTextView? { (v as? PasteTextView) ?? v.subviews.lazy.compactMap(find).first }
        let there = await Wait.until { find(w) != nil && find(w)!.bounds.width > 0 }
        XCTAssertTrue(there)
        let v = try XCTUnwrap(find(w))
        func place() -> CGRect { v.convert(v.bounds, to: w) }
        v.becomeFirstResponder()
        v.insertText("Hello")
        await Wait.quiet { place() }
        XCTAssertEqual(place().minX, 12 + 46, accuracy: 0.01)
        XCTAssertEqual(place().width, 369 - 90, accuracy: 0.01)
        let bottom = place().maxY
        v.insertText(" there, this goes on for long enough to need a few lines of its own in the message box, all of it")
        v.selectedRange = NSRange(location: 3, length: 4)
        await Wait.quiet { place() }
        XCTAssertTrue(find(w) === v, "the same text view")
        XCTAssertTrue(v.isFirstResponder)
        XCTAssertEqual(v.selectedRange, NSRange(location: 3, length: 4))
        XCTAssertEqual(place().minX, 12 + 16, accuracy: 0.01)
        XCTAssertEqual(place().width, 369 - 32, accuracy: 0.01)
        XCTAssertEqual(v.contentOffset.y, 0)
        XCTAssertLessThan(place().maxY, bottom - 30, "the buttons' row is under the words")
        // Past the tallest: scrolls, with the caret's line in view.
        v.selectedRange = NSRange(location: (v.text as NSString).length, length: 0)
        v.insertText(String(repeating: " and more", count: 60))
        await Wait.quiet { v.contentOffset }
        let caret = v.caretRect(for: v.endOfDocument)
        XCTAssertGreaterThan(v.contentOffset.y, 50)
        XCTAssertEqual(v.contentOffset.y + v.bounds.height - caret.maxY, 11, accuracy: 2, "the usual space under the last line")
        store.drafts["wide"] = nil
        await Wait.quiet { place() }
        XCTAssertEqual(place().minX, 12 + 46, accuracy: 0.01)
        XCTAssertTrue(v.isFirstResponder)
    }
}
