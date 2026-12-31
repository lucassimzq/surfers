import SwiftUI
import UIKit

/// How the message box lays out its words: beside the buttons while they fit on one line, else over the whole width of
/// the box with the buttons in a row of their own underneath (as on the Mac). Worked out before anything is drawn, so
/// the words, the box and the buttons go to their new places in one movement.
struct ComposerShape: Equatable {
    /// The words have the full width and the buttons sit under them.
    var wide = false
    /// The size the words are laid out at. Set at once, never part-way: the movement slides the words, it doesn't
    /// wrap them again on every frame.
    var text = CGSize.zero

    /// From the box's edge to the words when they have the full width: level with the left end of the "+".
    static let side: CGFloat = 16
    /// From "+" to the words on one line.
    static let gap: CGFloat = 2
    /// How far the buttons' row reaches up into the space under the words. Only empty tap room overlaps.
    static let tuck: CGFloat = 6
    /// Shortening the words brings one line back only with this much room to spare, so typing and deleting at the
    /// edge doesn't flip the box back and forth. More than the 32pt Stop takes beside Send, so a bot that finishes
    /// while you type doesn't move your words either.
    static let slack: CGFloat = 40

    /// The box grows and shrinks with this. No bounce: the box holds what you are reading and typing.
    static let motion = Animation.smooth(duration: 0.25)

    /// Six lines, then it scrolls. Fewer with little height (a phone on its side) and with very large text, where six
    /// would push the chat off the screen.
    static func most(line: CGFloat, short: Bool) -> CGFloat {
        let room: CGFloat = short ? 80 : 200
        return max(2, min(short ? 3 : 6, (room / max(line, 1)).rounded(.down)))
    }
}

/// Works out the box's shape from the words, on a text view of its own so the one you type in (its selection,
/// dictation, autocorrect) is never touched. Remembers whether the box is wide now, for ComposerShape.slack.
@MainActor
final class ComposerSizer {
    struct Ask: Equatable {
        var chat: String
        var text: String
        var names: [String]
        /// The box, and what's left for the words beside the buttons.
        var box: CGFloat
        var beside: CGFloat
        var short: Bool
        /// Text size: the same words are taller and wrap sooner.
        var type: DynamicTypeSize
        /// It listens: its controls have the row under the words, however few those are.
        var talking = false
    }

    /// The last box's width, so a chat that opens with a long draft is right from its first frame.
    static var lastBox: CGFloat = 0
    static func guess() -> CGFloat {
        if lastBox > 0 { return lastBox }
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return max(0, (scene?.windows.first?.bounds.width ?? 393) - 24)
    }

    /// The view you type in, to start typing from a tap elsewhere in the box.
    weak var typeHere: UIView?

    private lazy var twin: PasteTextView = {
        let v = PasteTextView()
        ComposerText.dress(v)
        return v
    }()
    private var asked: Ask?
    private var shape = ComposerShape()

    func shape(_ ask: Ask) -> ComposerShape {
        if asked == ask { return shape }
        // The spare room only counts while you type in the same box: another chat or a turned phone starts afresh.
        let wasWide = shape.wide && asked?.chat == ask.chat && asked?.box == ask.box
        // Another text size while the app is open: with no words of its own, the twin would measure the old one.
        if asked?.type != ask.type { ComposerText.dress(twin) }
        twin.attributedText = ComposerText.painted(ask.text, names: ask.names)
        let line = UIFont.preferredFont(forTextStyle: .body).lineHeight
        let one = line * 1.5 + ComposerText.inset * 2
        let wide = ask.talking || !ask.text.isEmpty && height(max(1, ask.beside - (wasWide ? ComposerShape.slack : 0))) > one
        let width = max(1, wide ? ask.box - ComposerShape.side * 2 : ask.beside)
        let most = ceil(line * ComposerShape.most(line: line, short: ask.short)) + ComposerText.inset * 2
        shape = ComposerShape(wide: wide, text: CGSize(width: width, height: min(height(width), most)))
        asked = ask
        return shape
    }

    private func height(_ width: CGFloat) -> CGFloat {
        twin.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
    }
}

/// Places "+", the words and Send (and between the buttons, while it listens, how loud it is), always the same views, so the keyboard, the caret and an open menu stay as
/// they are while the box changes shape. The buttons keep their place in the box's bottom corners.
struct ComposerLayout: Layout {
    let shape: ComposerShape

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let row = max(RoundIcon.target, subviews[0].sizeThatFits(.unspecified).height, subviews[2].sizeThatFits(.unspecified).height)
        let height = shape.wide ? shape.text.height - ComposerShape.tuck + row : max(row, shape.text.height)
        return CGSize(width: proposal.replacingUnspecifiedDimensions().width, height: height)
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let lead = subviews[0].sizeThatFits(.unspecified), trail = subviews[2].sizeThatFits(.unspecified)
        // Beside one line the buttons are level with it, which only shows with very large text.
        let middle = shape.wide ? b.maxY - max(lead.height, trail.height) / 2 : b.midY
        subviews[0].place(at: CGPoint(x: b.minX, y: middle), anchor: .leading, proposal: .unspecified)
        subviews[2].place(at: CGPoint(x: b.maxX, y: middle), anchor: .trailing, proposal: .unspecified)
        let x = shape.wide || lead.width == 0 ? ComposerShape.side : lead.width + ComposerShape.gap
        let y = shape.wide ? 0 : (b.height - shape.text.height) / 2
        subviews[1].place(at: CGPoint(x: b.minX + x, y: b.minY + y), anchor: .topLeading, proposal: ProposedViewSize(shape.text))
        if subviews.count > 3 {
            let from = b.minX + lead.width, room = b.width - lead.width - trail.width
            // Too little room with very large text: out of the way, not over the buttons.
            let size = subviews[3].sizeThatFits(.unspecified)
            subviews[3].place(at: CGPoint(x: size.width <= room ? from : b.minX - 1000, y: middle), anchor: .leading, proposal: .unspecified)
        }
    }
}

/// Set on a change to the words that also changes the message box's shape, so all of the dock over the keyboard (the
/// queue, the fade behind it) moves with the box. The chat behind isn't animated: it keeps its own place.
private struct BoxMoves: TransactionKey { static let defaultValue = false }

extension Transaction {
    var boxMoves: Bool {
        get { self[BoxMoves.self] }
        set { self[BoxMoves.self] = newValue }
    }
}

extension View {
    /// Moves with the message box in this dock when it changes shape. Not with Reduce Motion.
    func movesWithBox() -> some View { modifier(MovesWithBox()) }
}

private struct MovesWithBox: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var calm

    func body(content: Content) -> some View {
        content.transaction { if $0.boxMoves { $0.animation = calm ? nil : ComposerShape.motion } }
    }
}
