import SwiftUI
import UIKit

// Workflows, as on the Mac: ordered steps the owner writes once in Settings, picked by projects and bots,
// followed by their tasks. Nothing here is built in: names, steps, wording and order are all the owner's.
// What a step needs, proof included, is in its description.

extension WorkflowStep {
    /// What the Mac takes for a step.
    var json: [String: Any] {
        var out: [String: Any] = ["id": id, "title": title]
        if let text, !text.isEmpty { out["text"] = text }
        return out
    }

    static func blank() -> WorkflowStep {
        WorkflowStep(id: "ws-" + UUID().uuidString.prefix(13).lowercased(), title: "")
    }
}

/// Settings > Workflows on the phone: the list, New, and delete (asks first).
@MainActor
struct WorkflowsScreen: View {
    @Environment(AppStore.self) private var store
    @State private var opened: String?
    @State private var removing: Workflow?
    @State private var making = false

    var body: some View {
        let list = store.live.workflows
        List {
            Section {
                if list.isEmpty {
                    Text("No workflows yet. Write the steps you want every task to follow, like how you check and ship work.")
                        .foregroundStyle(Theme.ink3)
                }
                ForEach(list) { w in
                    NavigationLink(value: w.id) { row(w) }
                        .swipeActions {
                            Button("Delete", role: .destructive) { removing = w }
                        }
                        .contextMenu {
                            Button("Duplicate", systemImage: "plus.square.on.square") {
                                Task { @MainActor in if let id = await store.createWorkflow(copyOf: w.id) { opened = id } }
                            }
                            Button("Delete…", systemImage: "trash", role: .destructive) { removing = w }
                        }
                }
            } footer: {
                Text("A crew member picks one in its settings, under Agent. Its new tasks follow the steps in order. Say in each step what you want to see, like screenshots or the tests passing.")
            }
            .listRowBackground(Theme.raised)
        }
        .paperForm()
        .navigationTitle("Workflows")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: String.self) { id in WorkflowEditor(id: id) }
        .navigationDestination(item: $opened) { id in WorkflowEditor(id: id) }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if making { ProgressView() } else {
                    Button("New", systemImage: "plus") {
                        making = true
                        Task { @MainActor in
                            if let id = await store.createWorkflow() { opened = id }
                            making = false
                        }
                    }
                }
            }
        }
        .confirmationDialog("Delete \u{201C}\(removing?.name ?? "")\u{201D}?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                if let w = removing { Task { @MainActor in await store.deleteWorkflow(w) } }
            }
        } message: {
            let n = store.live.projects.filter { $0.workflow == removing?.id }.count
            Text(n == 0 ? "No crew member uses it." : n == 1 ? "1 crew member uses it and will have no workflow. Tasks already running keep their copy." : "\(n) crew members use it and will have no workflow. Tasks already running keep their copy.")
        }
    }

    private func row(_ w: Workflow) -> some View {
        let used = store.live.projects.filter { $0.workflow == w.id }.count
        let bits = [w.steps.count == 1 ? "1 step" : "\(w.steps.count) steps", used > 0 ? "used by \(used)" : nil, store.live.defaultWorkflow == w.id ? "Default" : nil].compactMap { $0 }
        return VStack(alignment: .leading, spacing: 2) {
            Text(w.name).font(.subheadline.weight(.semibold))
            Text(bits.joined(separator: " · ")).font(.footnote).foregroundStyle(Theme.ink3)
        }
    }
}

/// One workflow: its name, whether new projects start with it, and its steps. Every change saves, as on the Mac.
@MainActor
struct WorkflowEditor: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State private var name = ""
    @State private var steps: [WorkflowStep] = []
    @State private var loaded = false
    @State private var editing: StepEdit?

    struct StepEdit: Identifiable {
        var step: WorkflowStep
        var isNew: Bool
        var id: String { step.id }
    }

    var body: some View {
        if let w = store.live.workflows.first(where: { $0.id == id }) {
            form(w)
        } else {
            Gone(what: "This workflow was deleted")
        }
    }

    private func form(_ w: Workflow) -> some View {
        Form {
            Section {
                TextField("Name", text: $name)
                    .submitLabel(.done)
                    .onSubmit { saveName() }
                Toggle("Default for new crew members", isOn: Binding(
                    get: { store.live.defaultWorkflow == id },
                    set: { on in Task { @MainActor in await store.updateWorkflow(id, ["isDefault": on]) } }
                ))
            } header: {
                FormHead("Name")
            }
            .listRowBackground(Theme.raised)

            Section {
                if steps.isEmpty {
                    Text("No steps yet.").foregroundStyle(Theme.ink3)
                }
                ForEach(Array(steps.enumerated()), id: \.element.id) { i, s in
                    Button { editing = StepEdit(step: s, isNew: false) } label: { stepRow(i, s) }
                        .foregroundStyle(Theme.ink)
                }
                .onMove { from, to in
                    steps.move(fromOffsets: from, toOffset: to)
                    saveSteps()
                }
                Button("Add step", systemImage: "plus") { editing = StepEdit(step: .blank(), isNew: true) }
                    .disabled(steps.count >= 20)
            } header: {
                FormHead("Steps")
            } footer: {
                Text("Hold a step and drag it to change the order. Tasks follow the steps top to bottom.")
            }
            .listRowBackground(Theme.raised)
        }
        .paperForm()
        .navigationTitle(name.isEmpty ? "Workflow" : name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            guard !loaded else { return }
            name = w.name
            steps = w.steps
            loaded = true
        }
        .onDisappear { saveName() }
        .sheet(item: $editing) { e in
            StepSheet(step: e.step, isNew: e.isNew, number: (steps.firstIndex { $0.id == e.step.id } ?? steps.count) + 1) { result in
                if let result {
                    if let i = steps.firstIndex(where: { $0.id == result.id }) { steps[i] = result } else { steps.append(result) }
                } else {
                    steps.removeAll { $0.id == e.step.id }
                }
                saveSteps()
            }
        }
    }

    private func stepRow(_ i: Int, _ s: WorkflowStep) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("\(i + 1)")
                .font(.footnote.weight(.semibold).monospacedDigit())
                .foregroundStyle(Theme.ink3)
                .frame(minWidth: 16)
            VStack(alignment: .leading, spacing: 4) {
                Text(s.title).font(.callout)
                if let t = s.text, !t.isEmpty {
                    Text(t).font(.footnote).foregroundStyle(Theme.ink2).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    private func saveName() {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard loaded, !n.isEmpty, n != store.live.workflows.first(where: { $0.id == id })?.name else { return }
        Task { @MainActor in await store.updateWorkflow(id, ["name": n]) }
    }

    private func saveSteps() {
        let body = steps.map(\.json)
        Task { @MainActor in await store.updateWorkflow(id, ["steps": body]) }
    }
}

/// One step, opened from the list: what it's called and what to do.
@MainActor
struct StepSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var step: WorkflowStep
    let isNew: Bool
    let number: Int
    /// The step to keep, or nil to delete it.
    var done: (WorkflowStep?) -> Void
    @State private var asking = false
    /// As it opened: once you changed it, a swipe down doesn't throw your words away (P25).
    private let opened: WorkflowStep

    init(step: WorkflowStep, isNew: Bool, number: Int, done: @escaping (WorkflowStep?) -> Void) {
        _step = State(initialValue: step)
        opened = step
        self.isNew = isNew
        self.number = number
        self.done = done
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Step name", text: $step.title)
                    TextField("What to do and what you want to see", text: Binding(get: { step.text ?? "" }, set: { step.text = $0 }), axis: .vertical)
                        .lineLimit(4...10)
                } header: {
                    FormHead("Step \(number)")
                } footer: {
                    Text("Say what you want to see in your own words, like: Run make test. All tests must pass. Take a screenshot of each screen you changed.")
                }
                .listRowBackground(Theme.raised)

                if !isNew {
                    Section {
                        Button("Delete step", role: .destructive) { asking = true }
                    }
                    .listRowBackground(Theme.raised)
                }
            }
            .paperForm()
            .navigationTitle(isNew ? "New step" : "Step")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isNew ? "Add" : "Done") { finish() }
                        .disabled(step.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .confirmationDialog("Delete \u{201C}\(step.title)\u{201D}?", isPresented: $asking, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    done(nil)
                    dismiss()
                }
            } message: {
                Text("Tasks already running keep their copy of the workflow.")
            }
        }
        .tint(Theme.ink)
        .interactiveDismissDisabled(step.title != opened.title || (step.text ?? "") != (opened.text ?? ""))
    }

    private func finish() {
        var s = step
        s.title = s.title.trimmingCharacters(in: .whitespacesAndNewlines)
        s.text = s.text?.trimmingCharacters(in: .whitespacesAndNewlines)
        done(s)
        dismiss()
    }
}

/// A task's workflow steps, at the top of its chat: where it is, and what each step handed in.
@MainActor
struct TaskStepsView: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    /// Opens a step's screenshots in the file viewer. The task screen owns the viewer.
    var openShots: (ShotOpen) -> Void
    @State private var open = true

    struct ShotOpen: Identifiable, Hashable {
        let shots: [String]
        let index: Int
        var id: String { shots.joined() + "\(index)" }
    }

    var body: some View {
        if let wf = task.workflow {
            let done = wf.steps.filter { $0.state == "done" || $0.state == "skipped" }.count
            VStack(alignment: .leading, spacing: 10) {
                Button { withAnimation(.snappy) { open.toggle() } } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "list.number")
                        Text(wf.name).font(.subheadline.weight(.semibold))
                        Text("\(done) of \(wf.steps.count)").font(.footnote).foregroundStyle(Theme.ink3)
                        Spacer(minLength: 0)
                        Image(systemName: open ? "chevron.up" : "chevron.down").font(.footnote).foregroundStyle(Theme.ink3)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(wf.name), \(done) of \(wf.steps.count) steps finished")
                if open {
                    ForEach(Array(wf.steps.enumerated()), id: \.element.id) { i, s in
                        StepLine(task: task, step: s, number: i + 1) { k in openShots(ShotOpen(shots: s.shots ?? [], index: k)) }
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Theme.line) }
        }
    }
}

/// One step in a task: a mark for its state, its name, and what it handed in.
@MainActor
private struct StepLine: View {
    let task: AgentTask
    let step: TaskStep
    let number: Int
    var openShot: (Int) -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            mark.frame(width: 18)
            VStack(alignment: .leading, spacing: 5) {
                Text(step.title)
                    .font(.callout.weight(step.state == "live" ? .semibold : .regular))
                    .foregroundStyle(step.state == "todo" ? Theme.ink3 : Theme.ink)
                if step.state == "skipped" {
                    Text("Skipped by you").font(.footnote).foregroundStyle(Theme.ink3)
                }
                if step.state == "live", let back = step.sentBack, !back.isEmpty {
                    Label(back, systemImage: "arrow.uturn.backward").font(.footnote).foregroundStyle(Theme.ink2)
                }
                if let shots = step.shots, !shots.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(Array(shots.enumerated()), id: \.offset) { k, path in
                                Button { openShot(k) } label: { ShotThumb(taskId: task.id, path: path) }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Screenshot \(k + 1)")
                            }
                        }
                    }
                }
                if let link = step.link, let url = URL(string: link) {
                    HStack(spacing: 4) {
                        Link(link, destination: url).font(.footnote).lineLimit(1)
                        if step.linkChecked != true { Text("· check it").font(.footnote).foregroundStyle(Theme.ink3) }
                    }
                }
                if let note = step.note, !note.isEmpty {
                    Text(note).font(.footnote).foregroundStyle(Theme.ink2)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var mark: some View {
        switch step.state {
        case "done": Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.ink2)
        case "skipped": Image(systemName: "arrow.turn.down.right").foregroundStyle(Theme.ink3)
        case "live":
            if task.status == "needs" && task.question?.step == true {
                // Yellow only when it is waiting on you.
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Theme.signal)
            } else if task.busy || task.status == "working" {
                // On a symbol's baseline, so it sits level with the title like the check marks. A bare
                // ProgressView has no baseline and hung below the row.
                Image(systemName: "circle").hidden().overlay { ProgressView().controlSize(.mini) }
            } else {
                Image(systemName: "circle.circle").foregroundStyle(Theme.ink)
            }
        default: Text("\(number)").font(.caption.monospacedDigit()).foregroundStyle(Theme.ink3)
        }
    }
}

/// A screenshot from the task's folder, small. Fetched from the Mac once.
@MainActor
private struct ShotThumb: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    let path: String
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Theme.raised
            if let image { Image(uiImage: image).resizable().scaledToFill() } else { Image(systemName: "photo").foregroundStyle(Theme.ink3) }
        }
        .frame(width: 92, height: 60)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Theme.line) }
        .task(id: path) {
            // From the phone's file cache once it has been fetched: it downloaded again every time the steps showed.
            guard image == nil, let api = store.api, let url = try? await api.shot(task: taskId, path: path, version: store.task(taskId)?.updatedAt) else { return }
            // Made thumbnail-sized off the main thread, not decoded full size on it.
            image = await Task.detached(priority: .userInitiated) { ThumbCache.downsampled(url, maxPixels: 240) }.value
        }
    }
}
