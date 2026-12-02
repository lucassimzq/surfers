import SwiftUI

/// One bot asked another a question (ask_crew), as the Mac's CrewTalkCard. In the asking chat it reads "Asked Job
/// Searcher" on a card; in the asked bot's chat "Aus Migration asked a question", quietly in the middle. A tap opens
/// the question and the answer.
@MainActor
struct CrewTalkCard: View {
    @Environment(AppStore.self) private var store
    let talk: CrewTalk
    let at: Double
    @State private var open = false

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
                    (asker ? Text("Asked ") + Text(talk.toName).fontWeight(.semibold).foregroundStyle(Theme.ink) : Text(talk.fromName).fontWeight(.semibold).foregroundStyle(Theme.ink) + Text(" asked a question"))
                        .font(.footnote)
                        .foregroundStyle(Theme.ink2)
                        .lineLimit(1)
                    if !quiet { Spacer(minLength: 4) }
                    HStack(spacing: 5) {
                        Circle().fill(dotColour).frame(width: 7, height: 7)
                            .opacity(talk.state == "asking" ? 0.6 : 1)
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
            .accessibilityHint(open ? "Hides the talk" : "Shows the question and the answer")
            if open {
                Divider().overlay(Theme.line)
                VStack(alignment: .leading, spacing: 10) {
                    line(talk.fromId, talk.fromName, talk.ask)
                    if let answer = talk.answer {
                        line(talk.toId, talk.toName, answer)
                    } else {
                        Text(talk.state == "asking" ? "\(talk.toName) is looking…" : "\(talk.toName) couldn't answer.")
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

    private var stateWord: String {
        switch talk.state {
        case "asking": return "asking…"
        case "failed": return "no answer"
        default:
            guard let done = talk.doneAt else { return "answered" }
            let s = max(1, Int(((done - at) / 1000).rounded()))
            return "answered · " + (s < 60 ? "\(s)s" : "\(Int((Double(s) / 60).rounded()))m")
        }
    }

    private var dotColour: Color {
        switch talk.state {
        case "asking": return Theme.work
        case "failed": return Theme.ink3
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
