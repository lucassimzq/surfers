import SwiftUI

// What a task's chat shows about where it got to, from the Mac: the steps the agent suggests next (Next), its
// "Fixed and left" list, and the quiet "Reopened" line when you wrote to a Done task.

/// Under the agent's latest reply: its next steps, each a full-width button. The first one is filled.
/// Just the buttons, no card or label around them: they read as the reply's own offer, and the chat stays calm.
/// Tapping sends its label as your message after two seconds with Undo (TapButton.swift), and they go as soon as you
/// write or the task works again.
@MainActor
struct NextStepsCard: View {
    let steps: [NextStep]
    /// The chat's key ("t:<task>").
    let chat: String
    let tap: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(steps, id: \.label) { step in
                TapButton(chat: chat, label: step.label, radius: Theme.Radius.button, height: 44, tap: { tap(step.label) }) { look in
                    face(step, look)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Next")
    }

    private func face(_ step: NextStep, _ look: TapFace) -> some View {
        let filled = look == .fill || (look == .rest && step.recommended == true)
        let ink = look == .wait ? Theme.ink2 : filled ? Theme.onInk : Theme.ink
        return HStack(spacing: 10) {
            if let symbol = NextIcon.of(step.label) {
                Image(systemName: symbol).font(.subheadline.weight(.semibold)).frame(width: 20).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(step.label).font(.subheadline.weight(.semibold))
                if let line = step.line, !line.isEmpty {
                    Text(line).font(.footnote).foregroundStyle(look == .wait ? Theme.ink2 : filled ? Theme.onInk.opacity(0.75) : Theme.ink2)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .foregroundStyle(ink)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(look == .wait ? Theme.edge : filled ? Theme.ink : Theme.hover, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
    }
}

/// The agent's "Fixed and left" list, updated in place as the Mac sends a new list. One quiet line, "2 of 3 done",
/// until you tap it open; most of the time how far along it is is all you need.
struct ChecklistCard: View {
    let items: [ChecklistItem]
    @State private var open = false

    static func summary(_ items: [ChecklistItem]) -> String {
        let done = items.filter(\.done).count
        return done == items.count ? "All \(items.count) done" : "\(done) of \(items.count) done"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                let done = items.filter(\.done).count
                HStack(spacing: 7) {
                    // How far along, at a glance: the ring fills as items are ticked, then a green check.
                    if done == items.count {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.add)
                    } else {
                        ProgressRing(part: Double(done) / Double(max(items.count, 1)), size: 15)
                    }
                    Text(Self.summary(items)).fontWeight(.medium)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(Theme.ink3)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.subheadline)
                .foregroundStyle(Theme.ink2)
                .frame(minHeight: Theme.hit)
                .contentShape(Rectangle())
                .padding(.vertical, -8)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Fixed and left, \(Self.summary(items))")
            .accessibilityHint(open ? "Hides the list" : "Shows the list")
            if open {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(item.done ? "✓" : "○")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(item.done ? Theme.add : Theme.ink3)
                        .frame(width: 14)
                        .accessibilityHidden(true)
                    Text(item.text)
                        .font(.subheadline)
                        .foregroundStyle(item.done ? Theme.ink2 : Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel((item.done ? "Fixed: " : "Left: ") + item.text)
            }
            .padding(.leading, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A quiet centred line with hairlines on each side, like the Mac's "Reopened" note.
struct HairlineNote: View {
    let text: String

    var body: some View {
        HStack(spacing: 10) {
            Theme.line.frame(height: 1)
            Text(text)
                .font(.caption)
                .foregroundStyle(Theme.ink3)
                .multilineTextAlignment(.center)
                .layoutPriority(1)
            Theme.line.frame(height: 1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 2)
    }

    /// The Mac's system line when you wrote to a Done task ("Reopened") or a merged one ("Picked up again"),
    /// maybe followed by " · new branch … from …".
    static func shows(_ message: Message) -> Bool {
        guard message.role == "system" else { return false }
        return ["Reopened", "Picked up again"].contains { message.text == $0 || message.text.hasPrefix($0 + " ") }
    }
}
