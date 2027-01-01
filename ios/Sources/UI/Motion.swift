import SwiftUI

/// The app's speeds (owner's pick 2026-12-27, the same family as the Mac's --d and --e tokens). A tap acts at once and
/// the picture follows; only what changed moves; anything can be caught midway; it plays once. With Reduce Motion each
/// becomes a short fade.
enum Motion {
    /// One thing becoming the next, from code with no view around it (the store).
    @MainActor static func flows(_ change: () -> Void) { withAnimation(UIAccessibility.isReduceMotionEnabled ? calm : flow, change) }

    /// Something answering a finger: a press, a chevron.
    static let tap = Animation.easeOut(duration: 0.14)
    /// Something finding its new place: the highlight, a row, a number.
    static let move = Animation.spring(duration: 0.36, bounce: 0.14)
    /// A screen's worth: the sidebar.
    static let open = Spring(duration: 0.44, bounce: 0.08)
    /// Cats and status marks only: the one thing that bounces.
    static let pop = Animation.spring(duration: 0.46, bounce: 0.4)
    /// Instead of any of them, with Reduce Motion.
    static let calm = Animation.easeInOut(duration: 0.1)

    /// One thing becoming the next in a chat: the message box your bubble, the working line the reply. The Mac's own
    /// spring (MOVE in motion.tsx): fast first, soft at the end, never past its place.
    static let flowSeconds = 0.35
    static let flow = Animation.spring(duration: flowSeconds, bounce: 0)

    /// A card becoming the page it opens (the Mac's OPEN).
    static let card = Animation.spring(duration: 0.45, bounce: 0)

    /// The frost lifting off something just made (the Mac's .art-thumb.lifts).
    static let frost = Animation.easeInOut(duration: 0.7)

    /// What is left of the way on that spring, 1 to 0, after so many seconds.
    static func left(_ seconds: Double) -> Double {
        let wt = 2 * Double.pi / flowSeconds * max(0, seconds)
        return (1 + wt) * exp(-wt)
    }

    static func move(_ calm: Bool) -> Animation { calm ? Self.calm : move }
    static func pop(_ calm: Bool) -> Animation { calm ? Self.calm : pop }
}
