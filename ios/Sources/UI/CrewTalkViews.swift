import SwiftUI

/// One bot asked another a question (ask_crew), or handed it work (hand_to_crew), as the Mac's CrewTalkCard. In the
/// asking chat it reads "Asked Job Searcher" or "Handed to Job Applier" on a card; in the other bot's chat "Trip
/// Planner asked a question" or "Job Searcher handed work", quietly in the middle. A tap opens the ask and the answer
/// or result. A hand-off waiting for your OK in a bot chat has Send it and Not now on it (in a task, its question asks).
@MainActor
struct CrewTalkCard: View {
    @Environment(AppStore.self) private var store
    let message: Message
    let talk: CrewTalk
    @State private var open = false
    @State private var sending: Bool?

    private var at: Double { message.at }

    var body: some View {
        let asker = talk.side == "asker"
        let quiet = !asker && !open
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    HStack(spacing: -6) {
                        face(talk.fromId, 20)
                        face(talk.toId, 20)
                    }
                    title(asker)
                        .font(.footnote)
                        .foregroundStyle(Theme.ink2)
                        .lineLimit(1)
                    if !quiet { Spacer(minLength: 4) }
                    HStack(spacing: 5) {
                        Circle().fill(dotColour).frame(width: 7, height: 7)
                            .opacity(talk.state == "asking" || talk.state == "working" ? 0.6 : 1)
                        Text(stateWord).font(.caption).foregroundStyle(Theme.ink3)
                    }
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.ink3)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(open ? "Hides the talk" : talk.isHand ? "Shows the work and the result" : "Shows the question and the answer")
            if asker, talk.isHand, talk.state == "done", !open, let result = talk.answer, !result.isEmpty {
                Text(result.replacingOccurrences(of: "\n", with: " "))
                    .font(.footnote)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 9)
            }
            if talk.waitsForYou && message.taskId == nil {
                HStack(spacing: 8) {
                    decide("Send it", send: true)
                    decide("Not now", send: false)
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 10)
                .disabled(sending != nil)
            }
            if open {
                Divider().overlay(Theme.line)
                VStack(alignment: .leading, spacing: 10) {
                    line(talk.fromId, talk.fromName, talk.ask)
                    if let answer = talk.answer {
                        line(talk.toId, talk.toName, answer)
                    } else {
                        Text(waitLine)
                            .font(.footnote)
                            .foregroundStyle(Theme.ink3)
                    }
                }
                .padding(12)
            }
        }
        .background(quiet ? Color.clear : Theme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .frame(maxWidth: quiet ? nil : .infinity, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: quiet ? .center : .leading)
    }

    private func title(_ asker: Bool) -> Text {
        let to = Text(talk.toName).fontWeight(.semibold).foregroundStyle(Theme.ink)
        let from = Text(talk.fromName).fontWeight(.semibold).foregroundStyle(Theme.ink)
        if talk.isHand { return asker ? Text("Handed to ") + to : from + Text(" handed work") }
        return asker ? Text("Asked ") + to : from + Text(" asked a question")
    }

    private func decide(_ title: String, send: Bool) -> some View {
        Button {
            sending = send
            Task { @MainActor in
                await store.answerHand(message, send: send)
                sending = nil
            }
        } label: {
            if sending == send { ProgressView().tint(send ? Theme.onInk : Theme.ink) } else { Text(title) }
        }
        .buttonStyle(InkButton(quiet: !send, wide: false))
    }

    /// The card's state in a few words, the same as the Mac's.
    private var stateWord: String {
        switch talk.state {
        case "asking": return "asking…"
        case "failed": return talk.isHand ? "didn't finish" : "no answer"
        case "waiting": return "waiting for you"
        case "sent": return "sent"
        case "working": return "working…"
        case "declined": return "not sent"
        default:
            let word = talk.state == "done" ? "done" : "answered"
            guard let done = talk.doneAt else { return word }
            let s = max(1, Int(((done - at) / 1000).rounded()))
            return word + " · " + (s < 60 ? "\(s)s" : "\(Int((Double(s) / 60).rounded()))m")
        }
    }

    private var waitLine: String {
        guard talk.isHand else { return talk.state == "asking" ? "\(talk.toName) is looking…" : "\(talk.toName) couldn't answer." }
        switch talk.state {
        case "waiting": return "Waits for your OK before it goes to \(talk.toName)."
        case "declined": return "You said not now."
        case "failed": return "\(talk.toName) couldn't finish it."
        default: return "\(talk.toName) is on it. The result comes back to \(talk.fromName)."
        }
    }

    /// Yellow only while it waits for you.
    private var dotColour: Color {
        switch talk.state {
        case "asking", "sent", "working": return Theme.work
        case "waiting": return Theme.signal
        case "failed", "declined": return Theme.ink3
        default: return Theme.add
        }
    }

    @ViewBuilder
    private func face(_ id: String, _ size: CGFloat) -> some View {
        if let p = store.project(id) {
            AvatarView(id: p.avatarId, accessory: p.avatarAccessoryId, size: size)
        } else {
            Circle().fill(Theme.hover).frame(width: size, height: size)
        }
    }

    private func line(_ id: String, _ name: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            face(id, 20)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink)
                Text(text).font(.footnote).foregroundStyle(Theme.ink2).textSelection(.enabled)
            }
        }
    }
}
