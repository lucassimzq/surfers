import SwiftUI
import UIKit

/// Hold a row, then drag it, without stealing the scroll from the list around it.
///
/// On iOS 18 and later SwiftUI gestures run as UIKit recognizers, and a `LongPressGesture` sequenced before a
/// `DragGesture(minimumDistance: 0)` claimed every touch that landed on a row, so Home only scrolled when the drag
/// started outside the rows. A plain `UILongPressGestureRecognizer` fails as soon as the finger moves before the hold
/// is up, which leaves the drag to the scroll view; once it fires it follows the finger like a drag.
struct HoldToDragRow: ViewModifier {
    let began: () -> Void
    /// How far the finger has moved up or down since the hold began.
    let moved: (CGFloat) -> Void
    let ended: () -> Void
    /// The system took the touch (a call, a scroll): everything slides back, nothing saves.
    let cancelled: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.gesture(HoldToDrag(began: began, moved: moved, ended: ended, cancelled: cancelled))
        } else {
            content.modifier(LegacyHoldToDrag(began: began, moved: moved, ended: ended, cancelled: cancelled))
        }
    }
}

@available(iOS 18.0, *)
struct HoldToDrag: UIGestureRecognizerRepresentable {
    /// How long to hold before the row lifts.
    static let hold: TimeInterval = 0.35
    /// How far the finger may wander during the hold before it counts as a scroll instead.
    static let slack: CGFloat = 8

    let began: () -> Void
    let moved: (CGFloat) -> Void
    let ended: () -> Void
    let cancelled: () -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var startY: CGFloat = 0
        /// Scrolling and the row's own tap keep working alongside the hold.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        Self.recognizer(delegate: context.coordinator)
    }

    /// Made here so the tests can check it gives way to a scroll.
    static func recognizer(delegate: UIGestureRecognizerDelegate) -> UILongPressGestureRecognizer {
        let g = UILongPressGestureRecognizer()
        g.minimumPressDuration = hold
        g.allowableMovement = slack
        g.delegate = delegate
        return g
    }

    func handleUIGestureRecognizerAction(_ g: UILongPressGestureRecognizer, context: Context) {
        let y = g.location(in: nil).y
        switch g.state {
        case .began:
            context.coordinator.startY = y
            began()
        case .changed:
            moved(y - context.coordinator.startY)
        case .ended:
            ended()
        case .cancelled, .failed:
            cancelled()
        default:
            break
        }
    }
}

/// iOS 17, where SwiftUI's own gestures still let the scroll view win.
private struct LegacyHoldToDrag: ViewModifier {
    let began: () -> Void
    let moved: (CGFloat) -> Void
    let ended: () -> Void
    let cancelled: () -> Void
    @GestureState private var pressing = false

    func body(content: Content) -> some View {
        content
            .simultaneousGesture(
                LongPressGesture(minimumDuration: 0.35)
                    .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .global))
                    .updating($pressing) { value, state, _ in
                        if case .second(true, _) = value { state = true }
                    }
                    .onChanged { value in
                        guard case .second(true, let d) = value else { return }
                        if d == nil { began() }
                        moved(d?.translation.height ?? 0)
                    }
                    .onEnded { _ in ended() }
            )
            .onChange(of: pressing) { _, on in
                guard !on else { return }
                DispatchQueue.main.async { cancelled() }
            }
    }
}
