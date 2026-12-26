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
                        if let info, let status = Words.modelsStatus(info, none: shown.isEmpty) {
                            if status.retry {
                                Button("\(status.text) · Try again") { Task { await store.refreshModels(a.id) } }
                            } else {
                                Text(status.text)
                            }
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
