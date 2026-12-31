import SwiftUI

// The app's waits, Surfers style, as on the Mac (app/src/ui/surf.tsx there).
//
// surfRefresh: pull to refresh with the app's face paddling on its board over a rolling wave, instead of the grey
// system spinner. Release past the line to refresh; the face keeps paddling until the Mac answers.
// Both stand still with Reduce Motion.

extension Theme {
    static let sea = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: 0x58A6D6) : UIColor(hex: 0x2F8FCB) })
    static let seaDeep = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: 0x2A5F8A) : UIColor(hex: 0x7CC3EA) })
    /// The board: the Mac's motto orange.
    static let board = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: 0xFF8A4F) : UIColor(hex: 0xC2501A) })
}

/// How far you pull before letting go refreshes, and how tall the wave stays while it does.
enum SurfPull {
    static let line: CGFloat = 72
    static let height: CGFloat = 68
    /// The face paddles at least this long, so a quick answer doesn't just flicker.
    static let least: Duration = .milliseconds(700)
}

extension View {
    /// Pull to refresh with the paddling face, on a ScrollView. iOS 17 keeps the system spinner (it can't read the pull).
    @ViewBuilder
    func surfRefresh(_ action: @escaping @Sendable () async -> Void) -> some View {
        if #available(iOS 18.0, *) {
            modifier(SurfRefresh(action: action))
        } else {
            refreshable { await action() }
        }
    }
}

@available(iOS 18.0, *)
private struct SurfRefresh: ViewModifier {
    let action: @Sendable () async -> Void
    @State private var pull: CGFloat = 0
    @State private var dragging = false
    @State private var refreshing = false

    func body(content: Content) -> some View {
        content
            // Room for the wave while it refreshes, so the list sits under it instead of bouncing back over it.
            .contentMargins(.top, refreshing ? SurfPull.height : 0, for: .scrollContent)
            .onScrollGeometryChange(for: CGFloat.self, of: { -($0.contentOffset.y + $0.contentInsets.top) }) { _, new in
                pull = max(0, new)
            }
            .onScrollPhaseChange { _, phase in
                let was = dragging
                dragging = phase == .interacting
                if was && !dragging && pull >= SurfPull.line && !refreshing { start() }
            }
            .overlay(alignment: .top) {
                SurfHeader(progress: refreshing ? 1 : min(1, pull / SurfPull.line), paddling: refreshing)
                    .frame(height: refreshing ? SurfPull.height : min(pull, SurfPull.height * 1.4))
                    .clipped()
                    .allowsHitTesting(false)
                    .opacity(refreshing || pull > 4 ? 1 : 0)
            }
            .sensoryFeedback(.impact(weight: .light), trigger: pull >= SurfPull.line && dragging)
            .animation(.snappy, value: refreshing)
            .accessibilityAction(named: "Refresh") { start() }
    }

    private func start() {
        refreshing = true
        Task { @MainActor in
            let clock = ContinuousClock()
            let began = clock.now
            await action()
            let left = SurfPull.least - (clock.now - began)
            if left > .zero { try? await Task.sleep(for: left) }
            refreshing = false
        }
    }
}

/// The face on its board over a rolling wave. Progress grows it in as you pull; paddling rocks it while it refreshes.
struct SurfHeader: View {
    var progress: CGFloat
    var paddling: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        TimelineView(.animation(paused: still || (!paddling && progress <= 0))) { tl in
            let t = tl.date.timeIntervalSinceReferenceDate
            ZStack(alignment: .bottom) {
                SurfWave(phase: still ? 0 : t * 1.6, height: 7, crest: 60)
                    .fill(Theme.seaDeep)
                    .frame(height: 16)
                SurfWave(phase: still ? 0 : -t * 2.4, height: 6, crest: 46)
                    .fill(Theme.sea.opacity(0.85))
                    .frame(height: 12)
                rider(t)
                    .padding(.bottom, 6)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .accessibilityHidden(true)
    }

    private func rider(_ t: Double) -> some View {
        let rock = paddling && !still ? sin(t * 9) * 10 : Double(progress - 1) * 8
        let bob = paddling && !still ? sin(t * 4.5) * 2 : 0
        return VStack(spacing: -4) {
            AppAvatar(size: 32)
            Capsule().fill(Theme.board).frame(width: 46, height: 6)
        }
        .rotationEffect(.degrees(rock), anchor: .bottom)
        .offset(y: bob)
        .scaleEffect(0.6 + 0.4 * progress, anchor: .bottom)
        .opacity(Double(min(1, progress * 1.5)))
    }
}

/// A sine wave filled down to the bottom of its frame.
struct SurfWave: Shape {
    var phase: Double
    var height: CGFloat
    var crest: CGFloat

    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: 0, y: r.maxY))
        var x: CGFloat = 0
        while x <= r.width + 4 {
            let y = r.minY + height / 2 * (1 - CGFloat(sin(Double(x / crest) * .pi * 2 + phase)))
            p.addLine(to: CGPoint(x: x, y: y))
            x += 4
        }
        p.addLine(to: CGPoint(x: r.width, y: r.maxY))
        p.closeSubpath()
        return p
    }
}
