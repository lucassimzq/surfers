import UIKit
@testable import Surfers
import XCTest

/// Waits for what a test checks to be true, instead of sleeping a fixed time that a slow Mac outruns. GitHub's Intel
/// Macs took several times longer than an Apple-chip Mac to open a chat, so fixed sleeps measured a chat still opening.
@MainActor
enum Wait {
    /// Polls until `done` is true, up to `timeout` seconds. Returns whether it came true.
    @discardableResult
    static func until(_ timeout: TimeInterval = 20, every: Duration = .milliseconds(50), _ done: () -> Bool) async -> Bool {
        let start = CACurrentMediaTime()
        while !done() {
            if CACurrentMediaTime() - start > timeout { return false }
            try? await Task.sleep(for: every)
        }
        return true
    }

    /// Polls until `value` stays the same for `still` seconds, up to `timeout`. For a screen to finish settling: a
    /// slow machine keeps laying out (pages, heights, redraws) long after a fast one is done.
    @discardableResult
    static func quiet<T: Equatable>(_ timeout: TimeInterval = 20, still: TimeInterval = 0.5, _ value: () -> T) async -> Bool {
        let start = CACurrentMediaTime()
        var last = value()
        var since = CACurrentMediaTime()
        while CACurrentMediaTime() - since < still {
            if CACurrentMediaTime() - start > timeout { return false }
            try? await Task.sleep(for: .milliseconds(50))
            let now = value()
            if now != last {
                last = now
                since = CACurrentMediaTime()
            }
        }
        return true
    }

    /// A scroll view's size and place, for quiet(): unchanged once nothing moves it or goes in.
    static func place(_ s: UIScrollView) -> [CGFloat] {
        [s.contentSize.height, s.contentOffset.y, s.adjustedContentInset.top, s.adjustedContentInset.bottom]
    }
}

extension Wait {
    /// The chat's scroll view once it is the real chat. A long chat first shows a placeholder scroll view (a spinner
    /// and a 1 pt line) while its replies are read off the main thread; on a slow Mac a test that took the first scroll
    /// view it found kept measuring that placeholder after the chat replaced it (its height stayed 1).
    static func chat(in w: UIWindow, tallerThan least: CGFloat = 50, timeout: TimeInterval = 30) async -> UIScrollView? {
        func find(_ v: UIView) -> UIScrollView? { (v as? UIScrollView) ?? v.subviews.lazy.compactMap(find).first }
        // The whole app has the sidebar's list under the chat: the chat is what is on the stack.
        func stack(_ vc: UIViewController?) -> UIView? {
            guard let vc else { return nil }
            return (vc as? UINavigationController)?.view ?? vc.children.lazy.compactMap(stack).first
        }
        var found: UIScrollView?
        await until(timeout) {
            found = find(stack(w.rootViewController) ?? w).flatMap { $0.contentSize.height > least ? $0 : nil }
            return found != nil
        }
        return found
    }

    /// Until nothing goes in or moves the chat: no older page on its way, and the same size and place for a moment.
    /// A finger on the chat stops a page from going in; a scroll by code doesn't, so on a slow Mac a page asked for by
    /// one step went in during the next step and read as a jump. A page is read off the main thread before it goes
    /// in, and nothing moves meanwhile, so being still isn't enough: no page may be on its way either.
    static func settled(_ s: UIScrollView, _ timeout: TimeInterval = 20) async -> Bool {
        let start = CACurrentMediaTime()
        while CACurrentMediaTime() - start < timeout {
            let still = await quiet(timeout, still: 0.4) { place(s) + [CGFloat(OlderPages.loading)] }
            if still, OlderPages.loading == 0 { return true }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return false
    }
}
