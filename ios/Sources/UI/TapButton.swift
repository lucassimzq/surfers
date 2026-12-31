import SwiftUI

// Tapping what the app offers (a suggestion, a choice, a pull request's Merge), as on the Mac (app/src/ui/tap.tsx): the
// button goes grey at once and fills back up over two seconds, with Undo beside it, then becomes your message. More taps
// on it do nothing, a tap on another offer of the chat switches to it, and the Mac takes each offer once by its key.

/// The keys offers are sent with: the same table as tapKey in the Mac's shared/next-steps.ts. Keep them in step.
enum TapKey {
    /// A task's next step. last: the id of your newest message in the chat it shows in.
    static func step(_ taskId: String, last: String?, _ label: String) -> String { "next:\(taskId):\(last ?? ""):\(label)" }
    /// A suggestion under one reply of a crew chat.
    static func idea(_ replyId: String, _ label: String) -> String { "next:\(replyId):\(label)" }
    /// A reply's choice card takes one answer, whichever option.
    static func pick(_ replyId: String) -> String { "pick:\(replyId)" }
    /// Something asked about a pull request: "merge", "fix", "conflicts"…
    static func pr(_ prId: String, _ what: String, last: String?) -> String { "pr:\(prId):\(what):\(last ?? "")" }
    /// Continue on a cut-off note.
    static func resume(_ noteId: String) -> String { "continue:\(noteId)" }
}

/// One offer you tapped.
struct Tap {
    /// The chat it lands in ("p:", "t:" or "th:"), or "pr:<id>" for one whose chat isn't on screen.
    let chat: String
    let key: String
    /// What the button says, which tells the offers of a chat apart.
    let label: String
    /// Your message as the chat shows it, when it differs from the label.
    var shown: String?
    /// Looked at when the wait ends: the offer no longer holds, so nothing goes.
    var stale: (@MainActor () -> Bool)?
    /// Sends it with its key. False when it didn't go (and a notice has said why).
    let send: @MainActor (_ key: String) async -> Bool
}

/// The offers waiting out their two seconds, one per chat. No UIKit and no clock of its own, so it can be tested.
struct TapHold: Equatable {
    static let seconds: TimeInterval = 2
    /// by: the button that was pressed. Only it fills and has Undo, even when another on screen offers the same.
    struct Held: Equatable { let label: String; let at: Date; var by: UUID? }
    private(set) var held: [String: Held] = [:]

    func at(_ chat: String, _ label: String) -> Date? { held[chat].flatMap { $0.label == label ? $0.at : nil } }

    /// When this very button was pressed, while its offer waits.
    func at(_ chat: String, _ label: String, by: UUID) -> Date? { held[chat].flatMap { $0.label == label && $0.by == by ? $0.at : nil } }

    /// The offer waits and no button on screen stands for it.
    func free(_ chat: String, _ label: String) -> Bool { held[chat].map { $0.label == label && $0.by == nil } ?? false }

    /// The button that was just pressed, or one that offers the same once that one has left the screen.
    mutating func claim(_ chat: String, _ label: String, by: UUID) {
        if free(chat, label) { held[chat]?.by = by }
    }

    /// The button leaves the screen. What it was pressed for still goes when its time is up.
    mutating func release(_ chat: String, by: UUID) {
        if held[chat]?.by == by { held[chat]?.by = nil }
    }

    /// Holds an offer in place of another one waiting there. False when this very one already waits: that tap is dropped.
    mutating func begin(_ chat: String, _ label: String, now: Date = Date()) -> Bool {
        guard held[chat]?.label != label else { return false }
        held[chat] = Held(label: label, at: now)
        return true
    }

    /// Takes it out: it goes now, or you undid it. False when it isn't the one waiting any more.
    @discardableResult
    mutating func end(_ chat: String, at: Date? = nil) -> Bool {
        guard let h = held[chat], at == nil || h.at == at else { return false }
        held[chat] = nil
        return true
    }
}

/// How a button that takes a Tap is drawn right now.
enum TapFace { case rest, wait, fill }

/// The pressed look: `face` drawn grey, and again in its full colours, uncovered from the left as the two seconds pass.
struct TapFill<Face: View>: View {
    @Environment(\.accessibilityReduceMotion) private var calm
    let at: Date?
    @ViewBuilder let face: (TapFace) -> Face
    @State private var part: CGFloat = 0

    var body: some View {
        if let at {
            face(.wait).overlay {
                if !calm {
                    face(.fill)
                        .mask(alignment: .leading) { GeometryReader { g in Rectangle().frame(width: g.size.width * part) } }
                        .accessibilityHidden(true)
                }
            }
            .onAppear { run(from: at) }
            .onChange(of: at) { _, at in run(from: at) }
        } else {
            face(.rest)
        }
    }

    /// From where it is, so a row that scrolls out and back in carries on.
    private func run(from at: Date) {
        let gone = min(TapHold.seconds, max(0, Date().timeIntervalSince(at)))
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) { part = gone / TapHold.seconds }
        withAnimation(.linear(duration: TapHold.seconds - gone)) { part = 1 }
    }
}

/// Undo beside a pressed button. With Reduce Motion, where nothing fills, it counts the seconds.
@MainActor
struct TapUndo: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var calm
    let chat: String
    let at: Date
    var height: CGFloat = 36
    var radius: CGFloat = 999
    var fill = Theme.raised

    var body: some View {
        Button { store.undoTap(chat) } label: {
            Group {
                if calm {
                    TimelineView(.periodic(from: at, by: 1)) { t in
                        Text("Undo · \(max(1, Int((TapHold.seconds - t.date.timeIntervalSince(at)).rounded(.up))))").monospacedDigit()
                    }
                } else {
                    Text("Undo")
                }
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.ink)
            .fixedSize()
            .padding(.horizontal, 14)
            // As tall as the button beside it, which grows when its words take two lines.
            .frame(minHeight: height, maxHeight: .infinity)
            .background(fill, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Undo, before it is sent")
    }
}

/// A button that waits with Undo beside it, then sends. `face` draws the whole button, its background too, for each look.
@MainActor
struct TapButton<Face: View>: View {
    @Environment(AppStore.self) private var store
    let chat: String
    let label: String
    var radius: CGFloat = 18
    var height: CGFloat = 36
    /// Undo's own corners and height match the button it stands beside.
    var undoFill = Theme.raised
    let tap: () -> Void
    @ViewBuilder let face: (TapFace) -> Face
    @State private var id = UUID()

    var body: some View {
        let at = store.tapAt(chat, label, by: id)
        let free = store.tapFree(chat, label)
        let going = store.picking(in: chat)
        HStack(spacing: 8) {
            Button { tap(); store.claimTap(chat, label, by: id) } label: { TapFill(at: at, face: face) }
                .buttonStyle(CardPress(radius: radius))
                .disabled(going != nil)
                .opacity(going == nil || going == label ? 1 : 0.45)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { if at != nil { store.tapFrame[chat] = $0 } }
                .accessibilityValue(at != nil ? "Sending in 2 seconds" : going == label ? "Sending" : "")
            if let at { TapUndo(chat: chat, at: at, height: height, radius: radius, fill: undoFill).transition(.opacity) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .animation(.easeOut(duration: 0.12), value: at)
        .onChange(of: free, initial: true) { _, free in if free { store.claimTap(chat, label, by: id) } }
        .onDisappear { store.releaseTap(chat, by: id) }
    }
}

/// Slides your message in from the button it was tapped on.
struct TapLand: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var calm
    /// The button's place on the screen, taken when it went. Nil for a message you typed.
    let from: CGRect?
    @State private var off: CGSize?

    func body(content: Content) -> some View {
        content
            .offset(off ?? .zero)
            .background {
                GeometryReader { g in
                    Color.clear.onAppear {
                        guard let from, !calm else { return }
                        let to = g.frame(in: .global)
                        off = CGSize(width: from.maxX - to.maxX, height: from.midY - to.midY)
                        withAnimation(.timingCurve(0.3, 0.7, 0.15, 1, duration: 0.34)) { off = .zero }
                    }
                }
            }
    }
}

/// Under a tapped message: Sending when it takes a while, then Sent for a moment. It takes no room, so nothing moves for it.
struct TapStatus: View {
    let sent: Bool
    @State private var shown = false

    var body: some View {
        HStack(spacing: 5) {
            if sent { Image(systemName: "checkmark").font(.caption2.weight(.bold)) } else { ProgressView().controlSize(.mini) }
            Text(sent ? "Sent" : "Sending")
        }
        .font(.caption)
        .foregroundStyle(Theme.ink2)
        .fixedSize()
        .opacity(shown || sent ? 1 : 0)
        .task { try? await Task.sleep(for: .milliseconds(400)); withAnimation { shown = true } }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.trailing, 4)
        .frame(height: 0, alignment: .top)
        .offset(y: -8)
        .transition(.opacity)
    }
}
