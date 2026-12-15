import SwiftUI

/*
 * The model each @mentioned bot will run on, over the message box of a group or a thread, as on the Mac. Only once
 * your message @mentions a bot: otherwise the phone's box has no model picker. Words in the message ("@Dev on
 * Sonnet", "both on Opus") win over a tap, and a tap over the bot's default (see ModelWords).
 */

/// One soft pill per @mentioned bot: its AI's logo, "Dev" and "Sonnet 5.5 · High". The model is grey on its default and
/// blue once you changed it (by tap or by words). A tap opens ModelTapSheet.
@MainActor
struct ModelTagsRow: View {
    @Environment(AppStore.self) private var store
    let text: String
    let bots: [Project]
    /// Each bot's model when nothing is picked: its open task in this thread, else its own.
    let defaults: [String: ModelStamp]
    let draftKey: String
    @State private var editing: Project?

    enum Kind { case def, tap, words }

    var body: some View {
        let named = Groups.mentions(text, bots: bots).compactMap { id in bots.first { $0.id == id } }.filter { defaults[$0.id] != nil }
        Group {
            if !named.isEmpty {
                let words = ModelWords.read(text, bots: bots, sources: ModelWords.sources(store.agents))
                let taps = store.modelTaps[draftKey] ?? [:]
                VStack(alignment: .leading, spacing: 4) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(named) { b in tag(b, words: words, taps: taps) }
                        }
                        .padding(.horizontal, 4)
                    }
                    .scrollClipDisabled()
                    if let hint = hint(named, words: words, taps: taps) {
                        Text(hint)
                            .font(.caption)
                            .foregroundStyle(Theme.ink3)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .padding(.horizontal, 8)
                    }
                }
            }
        }
        .sheet(item: $editing) { b in
            ModelTapSheet(bot: b, fallback: defaults[b.id] ?? ModelStamp(agent: b.agent ?? "claude", model: b.model, effort: b.effort), tap: store.modelTaps[draftKey]?[b.id]) { pick in
                var taps = store.modelTaps[draftKey] ?? [:]
                taps[b.id] = pick
                store.modelTaps[draftKey] = taps.isEmpty ? nil : taps
            }
            .notices()
        }
    }

    private func tag(_ b: Project, words: ModelWordsResult, taps: [String: ModelPick]) -> some View {
        let said = words.picks[b.id] ?? words.all
        let tap = taps[b.id]
        let kind: Kind = said != nil ? .words : tap != nil ? .tap : .def
        let stamp = said?.stamp ?? tap?.stamp ?? defaults[b.id]!
        let short = Groups.shortName(b.name, among: bots.map(\.name))
        let line = Self.line(stamp, store)
        let blue = kind != .def
        return Button { editing = b } label: {
            HStack(spacing: 5) {
                AgentMark(id: stamp.agent, size: 12)
                Text(short).fontWeight(.semibold).foregroundStyle(Theme.ink2)
                Text(line).foregroundStyle(blue ? Theme.work : Theme.ink3)
            }
            .font(.caption)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .frame(minHeight: 26)
            .background(Theme.raised, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(b.name) on \(Words.agent(stamp.agent)) \(line), \(kind == .words ? "from your message" : kind == .tap ? "picked" : "its default")")
        .accessibilityHint("Pick its model for this message")
    }

    /// "Sonnet 5.5 · High": the model, and its effort when the model has a choice of them.
    static func line(_ s: ModelStamp, _ store: AppStore) -> String {
        let name = modelLabel(s, store)
        let list = store.agents?.models(s.agent) ?? []
        let id = s.model ?? ""
        let m = id.isEmpty ? Words.defaultModel(in: list) : list.first { $0.id == id }
        guard let e = s.effort, !e.isEmpty, (m?.efforts.count ?? 0) > 1 else { return name }
        return "\(name) · \(Words.effort(e))"
    }

    /// When your words override a tap: "Your message says Sonnet 5.5, so Surfers Dev uses it."
    private func hint(_ named: [Project], words: ModelWordsResult, taps: [String: ModelPick]) -> String? {
        for b in named {
            guard let said = words.picks[b.id] ?? words.all, let tap = taps[b.id], said.agent != tap.agent || said.model != tap.model || (said.effort != nil && said.effort != tap.effort) else { continue }
            return "Your message says \(modelLabel(said.stamp, store)), so \(b.name) uses it."
        }
        return nil
    }
}

/// A bot's model for this message, from its tag: the connected AIs' models, grouped, each AI's default, the effort,
/// and "Use its default". Same as the Mac's ModelMenu with its default row.
@MainActor
struct ModelTapSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let bot: Project
    /// What it runs on without a tap.
    let fallback: ModelStamp
    let tap: ModelPick?
    let pick: (ModelPick?) -> Void

    /// The connected AIs, and the tapped one even if it isn't any more, so its check shows.
    private var shown: [AgentInfo] {
        (store.agents?.agents ?? []).filter { $0.ready || $0.id == tap?.agent }
    }

    private func resolved(_ p: ModelPick) -> AgentModel? {
        let list = store.agents?.models(p.agent) ?? []
        return p.model.isEmpty ? Words.defaultModel(in: list) : list.first { $0.id == p.model }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    row(title: "Use its default", detail: "\(Words.agent(fallback.agent)) · \(ModelTagsRow.line(fallback, store))", on: tap == nil) {
                        pick(nil)
                        dismiss()
                    }
                } header: {
                    Text("Only this thread. A model you write in the message still wins.")
                        .font(.footnote)
                        .foregroundStyle(Theme.ink3)
                        .textCase(nil)
                }
                if store.agents == nil {
                    Section {
                        Text("This \(Desktop.word)'s app doesn't list its AIs yet.").foregroundStyle(Theme.ink2)
                    }
                }
                ForEach(shown) { a in
                    Section {
                        let all = a.models
                        let menu = Words.menuModels(all)
                        row(title: Words.defaultEntry(in: all), detail: nil, on: tap?.agent == a.id && tap?.model == "") { choose(a.id, "") }
                        ForEach(menu) { m in
                            row(title: m.label, detail: nil, on: tap?.agent == a.id && tap?.model == m.id) { choose(a.id, m.id) }
                        }
                        if let tap, tap.agent == a.id, !tap.model.isEmpty, !menu.contains(where: { $0.id == tap.model }) {
                            row(title: Words.model(tap.model, agent: a.id, in: all), detail: nil, on: true) {}
                        }
                        if a.ready, let status = Words.modelsStatus(a, none: menu.isEmpty) {
                            if status.retry {
                                Button {
                                    Task { await store.refreshModels(a.id) }
                                } label: {
                                    HStack {
                                        Text(status.text).foregroundStyle(Theme.ink3)
                                        Spacer()
                                        Text("Try again")
                                    }
                                    .font(.footnote)
                                }
                            } else {
                                Text(status.text)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.ink3)
                            }
                        }
                    } header: {
                        HStack(spacing: 6) {
                            AgentMark(id: a.id, size: 14)
                            Text(Words.agent(a.id))
                        }
                    }
                }
                if let tap, let m = resolved(tap), m.efforts.count > 1 {
                    Section {
                        Picker("Effort", selection: Binding(get: { tap.effort ?? Words.pickEffort(m, fallback.effort ?? m.defaultEffort ?? Words.defaultEffort) }, set: { e in
                            pick(ModelPick(agent: tap.agent, model: tap.model, effort: e))
                        })) {
                            ForEach(Words.efforts.filter { m.efforts.contains($0.id) }) { Text($0.label).tag($0.id) }
                        }
                        .pickerStyle(.menu)
                    }
                }
                Section {
                } footer: {
                    Text(ModelPicker.connectMore)
                        .font(.footnote)
                        .foregroundStyle(Theme.ink3)
                        .frame(maxWidth: .infinity, alignment: .center)
                }
            }
            .navigationTitle("\(bot.name) in this thread")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(Theme.ink)
        .presentationDetents([.medium, .large])
        .presentationBackground(Theme.bg)
        .presentationDragIndicator(.visible)
        .task { await store.loadAgents() }
    }

    /// Picks a model for this bot: its effort is the one it had, moved to the nearest this model has.
    private func choose(_ agent: String, _ model: String) {
        let list = store.agents?.models(agent) ?? []
        let m = model.isEmpty ? Words.defaultModel(in: list) : list.first { $0.id == model }
        var effort: String?
        if let m, m.efforts.count > 1 {
            effort = Words.pickEffort(m, tap?.effort ?? fallback.effort ?? m.defaultEffort ?? Words.defaultEffort)
        }
        pick(ModelPick(agent: agent, model: model, effort: effort))
    }

    private func row(title: String, detail: String?, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(Theme.ink)
                    if let detail { Text(detail).font(.footnote).foregroundStyle(Theme.ink3) }
                }
                Spacer(minLength: 0)
                if on { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.work) }
            }
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(on ? [.isSelected] : [])
    }
}
