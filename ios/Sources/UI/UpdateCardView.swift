import SwiftUI

/// The update card on top of Home (owner's pick 2026-12-24), the Mac's card above your name (update-card.tsx). The Mac
/// does the updating, so its words come from there too.
@MainActor
struct UpdateCardView: View {
    @Environment(AppStore.self) private var store
    let card: UpdateCard
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                lead
                Text(card.headline(on: Desktop.word))
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(card.tone == "bad" ? Theme.del : Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let note = card.note { Text(note).font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true) }
            if let items = card.items { ForEach(items) { row($0) } }
            if let sub = card.sub { Text(sub).font(.footnote).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true) }
            if card.kind == "updating", let p = card.progress {
                ProgressView(value: min(100, max(0, p)), total: 100).tint(Theme.ink).accessibilityLabel(card.title)
            }
            if card.act != nil || card.alt != nil || card.later == true || card.close != nil {
                HStack(spacing: 8) {
                    if card.later == true { Button("Later", action: later).buttonStyle(InkButton(quiet: true, wide: true)) }
                    if let close = card.close {
                        Button(close) { go { try await $0.send("POST", "/api/updates/close") } }.buttonStyle(InkButton(quiet: true, wide: true))
                    }
                    if let alt = card.alt {
                        Button(alt) { go { try await $0.send("POST", "/api/updates/install", body: ["anyway": true]) } }.buttonStyle(InkButton(quiet: true, wide: true))
                    }
                    if let act = card.act { UpdateButton(label: act).buttonStyle(InkButton(wide: true)) }
                }
                .disabled(busy)
                .padding(.top, 2)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.panel, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Updates")
    }

    @ViewBuilder private var lead: some View {
        if card.tone == "need" {
            NeedsDot()
        } else if card.tone == "ok" {
            CentredSymbol("checkmark", size: 14, weight: .semibold).foregroundStyle(Theme.add).accessibilityHidden(true)
        } else if card.spins {
            ProgressView().controlSize(.small)
        } else if let icon = card.icon {
            mark(icon)
        }
    }

    @ViewBuilder private func mark(_ id: String) -> some View {
        if id == "surfers" { LogoMark(size: 18) } else { AgentMark(id: id, size: 18) }
    }

    private func row(_ x: UpdateCard.Item) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            mark(x.id).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 4 }
            VStack(alignment: .leading, spacing: 2) {
                Text([x.name, x.version].compactMap { $0 }.joined(separator: " ")).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                if let notes = x.notes { Text(notes).font(.footnote).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true) }
            }
            Spacer(minLength: 0)
            if x.state == "done" {
                CentredSymbol("checkmark", size: 13, weight: .semibold).foregroundStyle(Theme.add).accessibilityLabel("Updated")
            } else if x.state == "now" {
                ProgressView().controlSize(.small).accessibilityLabel("Updating")
            }
        }
    }

    private func later() {
        go { try await $0.send("POST", "/api/updates/later") } then: {
            store.say("Put off. It’s still in Settings on your \(Desktop.word)") {
                go { try await $0.send("POST", "/api/updates/undo-later") }
            }
        }
    }

    private func go(_ work: @escaping (MacAPI) async throws -> Void, then: (@MainActor () -> Void)? = nil) {
        guard !busy else { return }
        busy = true
        Task { @MainActor in
            let ok = await store.run(work)
            busy = false
            if ok { then?() }
        }
    }
}

/// Updates on the Mac: the card's main button, and the one in a chat whose AI is too old to run.
@MainActor
struct UpdateButton: View {
    @Environment(AppStore.self) private var store
    let label: String
    @State private var busy = false

    var body: some View {
        Button(label) {
            guard !busy else { return }
            busy = true
            Task { @MainActor in
                await store.run { try await $0.send("POST", "/api/updates/install") }
                busy = false
            }
        }
        .disabled(busy)
    }
}
