import SwiftUI

/// The agent's own logo, as on the Mac (Sources/Assets.xcassets/agent-*.imageset, from Lobe Icons, MIT).
/// OpenAI's, Grok's, Antigravity's, OpenCode's, OpenRouter's and Your own API's are one-colour template images and draw in ink;
/// Claude's and Gemini's keep their colours.
/// Unknown future agents show a neutral icon instead of falling back to Claude.
struct AgentMark: View {
    let id: String?
    var size: CGFloat = 22

    /// Asset name for known agents (nil/"" means Claude for older data); nil for unknown future agents.
    static func asset(for id: String?) -> String? {
        let key = (id?.isEmpty == false) ? id! : "claude"
        switch key {
        case "claude": return "agent-claude"
        case "codex": return "agent-openai"
        case "grok": return "agent-grok"
        case "gemini": return "agent-gemini"
        case "antigravity": return "agent-antigravity"
        case "opencode": return "agent-opencode"
        case "openrouter": return "agent-openrouter"
        case "custom": return "agent-custom"
        default: return nil
        }
    }

    var body: some View {
        Group {
            if let name = Self.asset(for: id) {
                Image(name)
                    .resizable()
                    .scaledToFit()
            } else {
                Image(systemName: "cpu")
                    .resizable()
                    .scaledToFit()
            }
        }
        .foregroundStyle(Theme.ink)
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Main agent, model and effort, for New project and project settings. The same as the Mac's picker:
/// tiles for each agent, only the models the Mac reports, only the efforts the model has, and what works differently.
struct AgentRows: View {
    @Environment(AppStore.self) private var store
    @Binding var agent: String
    @Binding var model: String
    @Binding var effort: String
    var footer: String = ""

    private var agentChoices: [Choice] { store.agents?.choices ?? Words.agents }
    private var list: [AgentModel] { store.agents?.models(agent) ?? [] }
    private var shown: [AgentModel] { Words.menuModels(list) }
    private var picked: AgentModel? { model.isEmpty ? Words.defaultModel(in: list) : list.first { $0.id == model } }

    var body: some View {
        Section {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(agentChoices) { a in tile(a) }
            }
            .padding(.vertical, 4)
            if let info = store.agents?.info(agent), !info.ready {
                Text(info.waiting != nil ? info.line : "\(Words.agent(agent)) isn't connected yet. Connect it on your \(Desktop.word), in Settings, Agents and models. Its crew members can't work until then.")
                    .font(.footnote)
                    .foregroundStyle(Theme.sigInk)
                    .listRowBackground(Theme.sigSoft)
            }
            Picker("Model", selection: Binding(get: { model }, set: { new in
                model = new
                let chosen = new.isEmpty ? Words.defaultModel(in: list) : list.first { $0.id == new }
                effort = Words.pickEffort(chosen, effort)
            })) {
                if model.isEmpty || shown.isEmpty {
                    Text(Words.defaultEntry(in: list)).tag("")
                }
                if !model.isEmpty && !shown.contains(where: { $0.id == model }) {
                    Text(Words.model(model, agent: agent, in: list)).tag(model)
                }
                ForEach(shown) { Text($0.label).tag($0.id) }
            }
            if let info = store.agents?.info(agent), info.ready, shown.isEmpty {
                Text(info.modelsChecking == true ? "Asking \(Words.agent(agent)) for its models…" : info.modelsError != nil ? "Couldn't get \(Words.agent(agent))'s models." : "\(Words.agent(agent)) hasn't listed its models yet.")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink3)
            }
            if let m = picked, m.efforts.count > 1 {
                Picker("Effort", selection: $effort) {
                    ForEach(Words.efforts.filter { m.efforts.contains($0.id) }) { Text($0.label).tag($0.id) }
                    if !m.efforts.contains(effort) { Text(Words.effort(effort)).tag(effort) }
                }
            } else {
                LabeledContent("Effort", value: "\(Words.agent(agent)) picks its own")
            }
            if let notes = Words.agentNotes[agent], !notes.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(notes, id: \.self) { n in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(n.mark).foregroundStyle(Theme.ink3).frame(width: 14)
                            Text(n.text)
                        }
                    }
                }
                .font(.footnote)
                .foregroundStyle(Theme.ink2)
                .accessibilityElement(children: .combine)
            }
        } header: {
            FormHead("Runs on", trailing: "The chat and its tasks")
        } footer: {
            if !footer.isEmpty { Text(footer) }
        }
        .listRowBackground(Theme.raised)
    }

    private func tile(_ a: Choice) -> some View {
        let on = agent == a.id
        let info = store.agents?.info(a.id)
        let state = info.map { $0.ready ? "Connected" : $0.waiting != nil ? "Connecting…" : "Not connected" } ?? ""
        return Button {
            guard !on else { return }
            agent = a.id
            let l = store.agents?.models(a.id) ?? []
            let def = Words.defaultModel(in: l)
            model = def?.id ?? ""
            effort = Words.pickEffort(def, effort)
        } label: {
            VStack(spacing: 5) {
                AgentMark(id: a.id, size: 28)
                Text(a.label).font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink)
                if !state.isEmpty {
                    Text(state).font(.caption).foregroundStyle(info?.ready == false ? Theme.sigInk : Theme.ink3)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(on ? Theme.bg : Theme.hover.opacity(0.5), in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
            .overlay {
                if on { RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous).stroke(Theme.ink, lineWidth: 1.5) }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(a.label), \(state)")
        .accessibilityAddTraits(on ? [.isSelected] : [])
    }
}

/// Main agents, from the Mac sheet: each one's state, and tap to make it the default for new projects.
/// Installing and signing in happen on the Mac, where the agent runs.
struct AgentsScreen: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        Form {
            if let v = store.agents {
                Section {
                    ForEach(v.agents) { a in
                        Button {
                            Task { @MainActor in await store.setDefaultAgent(a.id) }
                        } label: {
                            HStack(spacing: 12) {
                                AgentMark(id: a.id, size: 26)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(Words.agent(a.id)).foregroundStyle(Theme.ink)
                                    HStack(spacing: 6) {
                                        if !a.tone.isEmpty { Circle().fill(dot(a.tone)).frame(width: 7, height: 7) }
                                        Text(a.line).font(.footnote).foregroundStyle(a.tone == "ok" ? Theme.add : a.tone == "need" ? Theme.sigInk : Theme.ink2)
                                    }
                                }
                                Spacer(minLength: 0)
                                if v.default == a.id { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.ink) }
                            }
                        }
                        .disabled(!a.ready && v.default != a.id)
                        .accessibilityLabel("\(Words.agent(a.id)), \(a.line)")
                        .accessibilityAddTraits(v.default == a.id ? [.isSelected] : [])
                    }
                } header: {
                    FormHead("Your AI", trailing: "Default")
                } footer: {
                    Text("Bring your own: each AI connects with your plan or an API key, on your \(Desktop.word) in Settings, Agents and models. Tap a connected one to start new crew members on it.")
                }
                .listRowBackground(Theme.raised)
            } else {
                Text("This \(Desktop.word)'s app doesn't list its AIs yet. Update it to pick ChatGPT, Grok, Gemini or Antigravity.")
                    .foregroundStyle(Theme.ink2)
                    .listRowBackground(Theme.raised)
            }
        }
        .paperForm()
        .navigationTitle("Your AI")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await store.loadAgents() }
        .task { await store.loadAgents() }
    }

    private func dot(_ tone: String) -> Color { tone == "ok" ? Theme.add : tone == "need" ? Theme.signal : Theme.work }
}

/// Agent, model and effort for the next message: in a task's ⋯ menu and the project's settings. The Mac has it in
/// the message box; on the phone that box stays one line, since the model rarely changes.
/// The connected AIs' models, grouped (the one it is on stays, connected or not); then the efforts the model has.
/// AIs are set up on the Mac only, so a quiet line at the bottom says where to connect more.
/// Picking a model on another agent moves the chat there; the next turn starts with the conversation so far.
@MainActor
struct ModelPicker: View {
    @Environment(AppStore.self) private var store
    let agent: String
    let model: String
    let effort: String
    /// Under the menu: when the change applies.
    let note: String
    let pick: (_ agent: String?, _ model: String?, _ effort: String?) async -> Void
    /// As a line in another menu (the task's ⋯), "Model" over the model's name, instead of a chip.
    var inMenu = false

    /// Only connected AIs, as on the Mac, plus the one it is on. Before the Mac has listed its AIs, just that one.
    private var agentChoices: [Choice] {
        guard let v = store.agents else { return Words.agents.filter { $0.id == agent } }
        return v.choices.filter { a in a.id == agent || v.info(a.id)?.ready == true }
    }
    private var list: [AgentModel] { store.agents?.models(agent) ?? [] }
    private var currentModel: AgentModel? { model.isEmpty ? Words.defaultModel(in: list) : list.first { $0.id == model } }
    /// Empty when the agent picks its own or the list hasn't loaded yet.
    private var stops: [String] { currentModel?.efforts ?? [] }
    private var line: String {
        let name = Words.model(model, agent: agent, in: list)
        return stops.count > 1 ? "\(name) · \(Words.effort(effort))" : name
    }

    var body: some View {
        Menu {
            ForEach(agentChoices) { a in
                Section(a.label) {
                    let info = store.agents?.info(a.id)
                    if info?.ready == false {
                        Text(info?.waiting != nil ? info!.line : "Connect \(a.label) on your \(Desktop.word)")
                    } else {
                        let all = store.agents?.models(a.id) ?? []
                        let shown = Words.menuModels(all)
                        if a.id == agent && model.isEmpty {
                            Label(Words.defaultEntry(in: all), systemImage: "checkmark")
                        }
                        ForEach(shown) { m in
                            Button {
                                Task { @MainActor in
                                    if a.id == agent { await pick(nil, m.id, Words.pickEffort(m, effort)) }
                                    else { await pick(a.id, m.id, nil) }
                                }
                            } label: {
                                if a.id == agent && m.id == model { Label(m.label, systemImage: "checkmark") } else { Text(m.label) }
                            }
                        }
                        if a.id == agent && !model.isEmpty && !shown.contains(where: { $0.id == model }) {
                            Label(Words.model(model, agent: agent, in: all), systemImage: "checkmark")
                        }
                        if shown.isEmpty {
                            Text(info?.modelsChecking == true ? "Asking for its models…" : info?.modelsError != nil ? "Couldn't get its models" : "Models not listed yet")
                        }
                    }
                }
            }
            if stops.count > 1 {
                Section {
                    Picker("Effort", selection: Binding(get: { effort }, set: { new in Task { @MainActor in await pick(nil, nil, new) } })) {
                        ForEach(Words.efforts.filter { stops.contains($0.id) }) { Text($0.label).tag($0.id) }
                    }
                    .pickerStyle(.menu)
                }
            }
            Section { Text(note) }
            Section { Text(Self.connectMore) }
        } label: {
            if inMenu {
                Label {
                    Text("Model")
                    Text("\(Words.agent(agent)) · \(line)")
                } icon: {
                    Image(systemName: "cpu")
                }
            } else {
                chip
            }
        }
        .accessibilityLabel("Model: \(Words.agent(agent)), \(line). Change")
    }

    /// Under every model menu on the phone: AIs are connected on the Mac.
    static var connectMore: String { "Models not showing up? Connect them in Settings on your \(Desktop.word)." }

    private var chip: some View {
        HStack(spacing: 5) {
            AgentMark(id: agent, size: 15)
            Text(line).lineLimit(1)
            Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(Theme.ink3)
        }
        // Reads like the menu rows beside it in settings (Commands, Sandbox): same size, same ink.
        .font(.body)
        .foregroundStyle(store.agents?.info(agent)?.ready == false ? Theme.sigInk : Theme.ink)
        .frame(minHeight: 22)
        .contentShape(Rectangle())
    }
}
