import SwiftUI
import UIKit
import XCTest
@testable import Surfers

/// The chat stays where you scrolled to while tasks report back at the end, and follows the end while you are there.
/// The real MessageList in a window, scrolled the way a finger leaves it.
@MainActor
final class ChatScrollTests: XCTestCase {
    @Observable final class Feed {
        var messages: [Message] = []
        var busy = false
    }

    private struct Host: View {
        let feed: Feed
        let store: AppStore
        var body: some View { MessageList(messages: feed.messages, working: feed.busy ? "Thinking" : nil, busy: feed.busy).environment(store) }
    }

    private var count = 0
    private func messages(_ n: Int, role: String = "assistant", progress: Bool = false) throws -> [Message] {
        let list: [[String: Any]] = (0..<n).map { _ in
            count += 1
            var m: [String: Any] = ["id": "m\(count)", "projectId": "p", "role": role, "at": Double(count),
                    "text": "Reply \(count). A few plain sentences, long enough to wrap over two or three lines on a phone, as replies do."]
            if progress { m["progress"] = true }
            return m
        }
        return try JSONDecoder().decode([Message].self, from: JSONSerialization.data(withJSONObject: list))
    }

    private func scrollView(in view: UIView) -> UIScrollView? {
        if let s = view as? UIScrollView { return s }
        for sub in view.subviews { if let s = scrollView(in: sub) { return s } }
        return nil
    }

    private func settle(_ seconds: Double = 0.8) async throws { try await Task.sleep(for: .seconds(seconds)) }

    private func endOffset(_ s: UIScrollView) -> CGFloat { s.contentSize.height - s.bounds.height + s.adjustedContentInset.bottom }

    /// At the end: the last message in view. Scrolling to the end leaves the list's 16 pt bottom padding below.
    private func assertAtEnd(_ s: UIScrollView, _ what: String, line: UInt = #line) {
        XCTAssertLessThanOrEqual(endOffset(s) - s.contentOffset.y, 18, what, line: line)
    }

    /// Up the way a finger does, half a screen at a time, until the end is `distance` below. The rows on the way are
    /// drawn as they come into view, and the older part's guessed heights settle, so the gap is measured each step.
    private func scrollUp(_ s: UIScrollView, until distance: CGFloat) async throws {
        for _ in 0..<60 where endOffset(s) - s.contentOffset.y < distance && s.contentOffset.y > 0 {
            s.setContentOffset(CGPoint(x: 0, y: max(0, s.contentOffset.y - 350)), animated: false)
            try await settle(0.05)
        }
        try await settle(0.4)
    }

    private func open() async throws -> (Feed, UIScrollView, UIWindow) {
        let feed = Feed()
        feed.messages = try messages(40)
        // A window on the test host's scene, or SwiftUI never lays it out.
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene, "the test host has a scene")
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        window.rootViewController = UIHostingController(rootView: Host(feed: feed, store: AppStore()))
        window.makeKeyAndVisible()
        try await settle()
        let s = try XCTUnwrap(scrollView(in: window), "the chat has a scroll view")
        XCTAssertFalse(s.scrollsToTop, "tapping near top bar buttons must not yank chat to the top")
        assertAtEnd(s, "opens at the end")
        return (feed, s, window)
    }

    func testReadingFurtherUpStaysPutWhileMessagesArrive() async throws {
        let (feed, s, window) = try await open()
        try await scrollUp(s, until: 2500)
        let before = s.contentOffset.y
        for _ in 0..<3 {
            feed.messages += try messages(2)
            try await settle(0.5)
        }
        XCTAssertEqual(s.contentOffset.y, before, accuracy: 2, "new messages at the end leave you where you were reading")
        XCTAssertGreaterThan(endOffset(s) - s.contentOffset.y, 500, "not pulled to the end")
        // Your own message goes back to the end. The chat is drawn afresh there, so its scroll view is a new one.
        feed.messages += try messages(1, role: "user")
        try await settle()
        assertAtEnd(try XCTUnwrap(scrollView(in: window)), "sending goes to the end")
        window.isHidden = true
    }

    func testFollowsTheEndWhileThere() async throws {
        let (feed, s, window) = try await open()
        for _ in 0..<3 {
            feed.messages += try messages(2)
            try await settle(0.6)
            assertAtEnd(s, "the newest message stays in view")
        }
        window.isHidden = true
    }

    /// Progress notes arriving while a turn runs: hidden as bubbles, the live line changes in place, nothing jumps.
    func testProgressNotesNeverMoveTheChat() async throws {
        let (feed, s, window) = try await open()
        feed.messages += try messages(1, role: "user")
        feed.busy = true
        try await settle()
        assertAtEnd(s, "at the end with the working line")
        let size = s.contentSize.height
        for _ in 0..<3 {
            feed.messages += try messages(1, progress: true)
            try await settle(0.5)
            assertAtEnd(s, "a new note keeps the end in view")
        }
        // A few points of give, as text settles.
        // A note drawn as a bubble would add 40 or more.
        XCTAssertEqual(s.contentSize.height, size, accuracy: 6, "notes don't add height: the live line is one line")
        s.setContentOffset(CGPoint(x: 0, y: endOffset(s) / 2), animated: false)
        try await settle(0.4)
        let before = s.contentOffset.y
        for _ in 0..<3 {
            feed.messages += try messages(1, progress: true)
            try await settle(0.5)
        }
        XCTAssertEqual(s.contentOffset.y, before, accuracy: 2, "scrolled up, notes leave you where you were reading")
        window.isHidden = true
    }

    func testOpensCleanlyAboveBottomSafeAreaInset() async throws {
        let feed = Feed()
        feed.messages = try messages(40)
        let store = AppStore()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        // Simulates ProjectView's floating Board pill + Composer (~116pt tall).
        let root = NavigationStack {
            Host(feed: feed, store: store)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    Color.clear.frame(height: 116)
                }
        }
        window.rootViewController = UIHostingController(rootView: root)
        window.makeKeyAndVisible()
        try await settle(0.9)
        let s = try XCTUnwrap(scrollView(in: window))
        XCTAssertGreaterThanOrEqual(s.adjustedContentInset.bottom, 100, "bottom inset includes floating pills and composer")
        assertAtEnd(s, "initial load clears the bottom safeAreaInset so the last reply sits above the Board pill")
        window.isHidden = true
    }

    func testFollowRule() {
        XCTAssertTrue(ChatFollow.follows(atEnd: true, newest: "assistant"))
        XCTAssertFalse(ChatFollow.follows(atEnd: false, newest: "card"))
        XCTAssertTrue(ChatFollow.follows(atEnd: false, newest: "user"))
        XCTAssertTrue(ChatFollow.atEnd(endY: 690, height: 700))
        XCTAssertFalse(ChatFollow.atEnd(endY: 900, height: 700))
        // Jump-down button hysteresis: appears past 240pt, hides once back within 120pt.
        XCTAssertFalse(ChatFollow.isAway(gap: 200, was: false))
        XCTAssertTrue(ChatFollow.isAway(gap: 260, was: false))
        XCTAssertTrue(ChatFollow.isAway(gap: 150, was: true))
        XCTAssertFalse(ChatFollow.isAway(gap: 100, was: true))
        // ChatPlace gap accounts for visibleHeight above bottom safeAreaInset.
        let place = ChatPlace(y: 1300, height: 2000, visibleHeight: 560)
        XCTAssertEqual(place.maxY, 1440)
        XCTAssertEqual(place.gap, 140)
    }

    /// Numbers measured on an iPhone 17 Pro, iOS 26.2, right after a chat opened: the content end sat under the
    /// composer. The end is measured against the height between the insets, not the whole scroll view.
    func testEndClearsTheDock() {
        // 874 pt screen, 116 pt bar on top, 92 pt pills + composer below: 666 pt between them.
        let opened = ChatPlace(offset: 2081.67, insetTop: 116, height: 3013.67, container: 666)
        XCTAssertEqual(opened.maxY, 2347.67, accuracy: 0.01)
        XCTAssertEqual(opened.gap, 150, accuracy: 0.01, "the last 150 pt are under the dock, so it still has to move")
        let atEnd = ChatPlace(offset: 2231.67, insetTop: 116, height: 3013.67, container: 666)
        XCTAssertEqual(atEnd.gap, 0, accuracy: 0.01)
        // A short chat: nothing to scroll.
        XCTAssertEqual(ChatPlace(offset: -116, insetTop: 116, height: 300, container: 666).gap, 0)
    }

    func testMessageTimestampFormat() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .current
        let now = cal.date(from: DateComponents(year: 2026, month: 11, day: 24, hour: 14, minute: 30))!
        let today = cal.date(from: DateComponents(year: 2026, month: 11, day: 24, hour: 8, minute: 41))!
        let yesterday = cal.date(from: DateComponents(year: 2026, month: 11, day: 23, hour: 20, minute: 15))!
        let todayStr = Stamp.message(today.timeIntervalSince1970 * 1000, now: now)
        let oldStr = Stamp.message(yesterday.timeIntervalSince1970 * 1000, now: now)
        XCTAssertFalse(todayStr.contains(","), "today shows time only: \(todayStr)")
        XCTAssertTrue(oldStr.contains(","), "older days include date and time: \(oldStr)")
    }
}
