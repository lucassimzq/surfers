import SwiftUI

/// The app's speeds (owner's pick 2026-12-27, the same family as the Mac's --d and --e tokens). A tap acts at once and
/// the picture follows; only what changed moves; anything can be caught midway; it plays once. With Reduce Motion each
/// becomes a short fade.
enum Motion {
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

    static func move(_ calm: Bool) -> Animation { calm ? Self.calm : move }
    static func pop(_ calm: Bool) -> Animation { calm ? Self.calm : pop }
}
