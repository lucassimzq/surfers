import SwiftUI
import UIKit

/// The microphone beside Send. A tap starts, a hold talks while you hold. The button stays where it is until the finger
/// is up, filled, so letting go is always heard.
struct TalkButton: View {
    let box: () -> Talk.Box
    @GestureState private var down = false

    var body: some View {
        let talk = Talk.shared
        RoundIcon(systemName: "mic", fill: talk.held ? Theme.ink : .clear, tint: talk.held ? Theme.onInk : Theme.ink2)
            .gesture(DragGesture(minimumDistance: 0).updating($down) { _, now, _ in now = true })
            .onChange(of: down) { if down { talk.press(box()) } else { talk.held = false } }
            .accessibilityElement()
            .accessibilityLabel("Talk")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { talk.start(box()) }
    }
}

/// Pause or Go on, and Done, in the microphone's place while the box listens.
struct TalkControls: View {
    let box: () -> Talk.Box

    var body: some View {
        let talk = Talk.shared
        HStack(spacing: 0) {
            if talk.phase == .paused {
                Button { talk.start(box()) } label: { RoundIcon(systemName: "mic", fill: .clear, tint: Theme.ink2) }
                    .accessibilityLabel("Go on")
            } else {
                Button { talk.pause() } label: { RoundIcon(systemName: "pause", fill: .clear, tint: Theme.ink2) }
                    .disabled(talk.phase != .on)
                    .accessibilityLabel("Pause")
            }
            Button { talk.done() } label: {
                Text("Done").font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink)
                    .padding(.horizontal, 12)
                    .frame(height: RoundIcon.face)
                    .background(Theme.hover, in: Capsule())
                    .frame(height: RoundIcon.target)
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .fixedSize()
    }
}

struct TalkCancel: View {
    var body: some View {
        Button { Talk.shared.cancel() } label: { RoundIcon(systemName: "xmark", fill: .clear, tint: Theme.ink2) }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel")
            .accessibilityHint("Takes out what you said")
    }
}

/// How far the bars are out of the microphone: 0 all in it, 1 each in its place.
private struct TalkOut: EnvironmentKey { static let defaultValue: Double = 1 }

extension EnvironmentValues {
    var talkOut: Double {
        get { self[TalkOut.self] }
        set { self[TalkOut.self] = newValue }
    }
}

/// How loud it is, and for how long. Its own view: only this draws again with every sound. The bars stream out of the
/// microphone as it starts and go back into it when you stop, the one nearest to it last out and first in.
struct TalkBar: View {
    /// From the bars' left end to the middle of the microphone.
    var mic: CGFloat = 0
    @Environment(\.talkOut) private var out

    static let step: CGFloat = 4

    /// Where bar `i` is, from its own place, with the bars `out` of the microphone.
    static func shift(_ i: Int, out: Double, mic: CGFloat) -> CGFloat {
        (mic - CGFloat(i) * step - 1) * (1 - way(i, out: out))
    }

    static func way(_ i: Int, out: Double) -> Double {
        let late = 0.3 * Double(i) / Double(max(1, Talk.bars - 1))
        return min(1, max(0, (out - late) / 0.7))
    }

    var body: some View {
        let talk = Talk.shared
        let on = talk.phase == .on
        HStack(spacing: 10) {
            HStack(spacing: Self.step - 2) {
                ForEach(Array(talk.levels.enumerated()), id: \.offset) { i, v in
                    Capsule().frame(width: 2, height: max(2, 20 * CGFloat(v)))
                        .offset(x: Self.shift(i, out: out, mic: mic))
                        .opacity(min(1, Self.way(i, out: out) * 5))
                }
            }
            .frame(height: 20)
            .foregroundStyle(on ? Theme.ink : Theme.ink4)
            .animation(.linear(duration: 0.08), value: talk.levels)
            .accessibilityHidden(true)
            Text(verbatim: String(format: "%d:%02d", talk.seconds / 60, talk.seconds % 60))
                .font(.footnote.monospacedDigit())
                .foregroundStyle(Theme.ink2)
                .opacity(max(0, out * 2 - 1))
                .accessibilityLabel(talk.phase == .paused ? "Paused" : "Listening")
        }
        .fixedSize()
        .frame(height: RoundIcon.target)
    }
}

/// The bars' way out of the microphone and back, for a transition.
struct TalkOutOf: ViewModifier, Animatable {
    var out: Double

    nonisolated var animatableData: Double {
        get { out }
        set { out = newValue }
    }

    func body(content: Content) -> some View { content.environment(\.talkOut, out) }

    static func transition(_ calm: Bool) -> AnyTransition {
        calm ? .opacity : .modifier(active: TalkOutOf(out: 0), identity: TalkOutOf(out: 1))
    }
}

/// One line over the box when something stands between you and talking.
struct TalkNote: View {
    let note: Talk.Note
    let again: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            words.font(.subheadline).foregroundStyle(Theme.ink2).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            switch note {
            case .notAllowed:
                close
                pill("Open Settings", strong: true) {
                    Talk.shared.closeNote()
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
            case .noMicrophone:
                close
                pill("Try again", strong: true, again)
            case .language(_, let pct):
                ProgressView(value: Double(pct), total: 100).tint(Theme.ink2).frame(width: 64)
                pill("Cancel") { Talk.shared.closeNote() }
            case .languageReady: EmptyView()
            }
        }
        .padding(.leading, 16).padding(.trailing, 8).padding(.vertical, 8)
        .frame(minHeight: 44)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    private var close: some View {
        Button { Talk.shared.closeNote() } label: { RoundIcon(systemName: "xmark", fill: .clear, tint: Theme.ink2) }
            .buttonStyle(.plain)
            .frame(width: 32, height: 28)
            .accessibilityLabel("Not now")
    }

    private var words: Text {
        switch note {
        case .notAllowed: Text("The microphone is off for Surfers.")
        case .noMicrophone: Text("No microphone found.")
        case .language(let name, _): Text("Getting \(name) ready").foregroundStyle(Theme.ink).fontWeight(.medium) + Text(", once, from Apple.")
        case .languageReady(let name): Text("\(name) is ready. Tap the microphone to talk.")
        }
    }

    private func pill(_ title: String, strong: Bool = false, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(strong ? Theme.onInk : Theme.ink)
                .padding(.horizontal, 12).frame(height: 28)
                .background(strong ? Theme.ink : Theme.hover, in: Capsule())
                .padding(.vertical, 8).contentShape(Rectangle()).padding(.vertical, -8)
        }
        .buttonStyle(.plain)
        .fixedSize()
    }
}

/// Whether the box can be seen: on screen, with nothing over it.
extension Talk {
    static func shows(_ v: UIView?) -> Bool {
        guard let v, let w = v.window, UIApplication.shared.applicationState != .background else { return false }
        var top = w.rootViewController
        // An alert or a menu is small and goes away; a sheet hides the box.
        while let next = top?.presentedViewController, !next.isBeingDismissed {
            if !(next is UIAlertController), next.modalPresentationStyle != .popover, next.modalPresentationStyle != .custom { return false }
            top = next
        }
        let at = v.convert(v.bounds, to: w)
        return w.bounds.contains(CGPoint(x: at.midX, y: min(at.midY, w.bounds.maxY - 1)))
    }
}
