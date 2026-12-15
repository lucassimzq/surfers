import SwiftUI

/// A crew member's routines, from Routines in its settings: each one's name, when it runs and its next run, with a
/// switch to pause or resume it. Making or changing one is in chat or on the Mac (the Mac's ProjectRoutinesPage).
@MainActor
struct RoutinesList: View {
    @Environment(AppStore.self) private var store
    let project: Project
    /// Closes the settings sheet, to open a run's task.
    let close: () -> Void
    @State private var open: Routine?

    var body: some View {
        let list = store.routines[project.id] ?? []
        let live = store.reach == .live
        Form {
            if !list.isEmpty {
                Section {
                    ForEach(list) { r in
                        HStack(spacing: 10) {
                            Button { open = r } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(r.name).foregroundStyle(Theme.ink).lineLimit(2)
                                    Text(RoutineWords.line(r))
                                        .font(.footnote)
                                        .foregroundStyle(Theme.ink3)
                                        .lineLimit(2)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            RoutineSwitch(routine: r, live: live)
                        }
                    }
                } footer: { waiting(live) }
                .listRowBackground(Theme.raised)
            } else if store.routinesFailed.contains(project.id) {
                Section { LoadFailed { await store.loadRoutines(of: project.id) } }
                    .listRowBackground(Theme.raised)
            }
            if !(list.isEmpty && store.routinesFailed.contains(project.id)) {
                Section {
                    EmptyView()
                } footer: {
                    if list.isEmpty && store.routinesMissing {
                        Text("Routines need a newer Surfers on \(store.macName). Update the app there to see them here.")
                    } else {
                        Text(list.isEmpty
                             ? "No routines yet. Tell \(project.name) in chat what to do on a schedule, like \u{201C}Every weekday at 9am, …\u{201D}, or add one on the \(Desktop.word)."
                             : "To add, change or delete a routine, ask \(project.name) in chat or use the \(Desktop.word).")
                    }
                }
            }
        }
        .paperForm()
        .navigationTitle("Routines")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $open) { r in RoutineDetail(projectId: project.id, id: r.id, close: close) }
        // On each appearance, and again whenever a run's task moves on: routines aren't in the Mac's state updates,
        // so a run read "Working" after it had ended.
        .task(id: RoutineWords.runStatuses(list, task: { store.task($0)?.status })) { await store.loadRoutines(of: project.id) }
        .refreshable { await store.loadRoutines(of: project.id) }
    }

    @ViewBuilder
    private func waiting(_ live: Bool) -> some View {
        if !live { Text("Can't reach \(store.macName). This is the last list it sent; the switches wait until it's back.") }
    }
}

/// A routine's On switch. It turns once the Mac took the change, and waits while the Mac is out of reach.
@MainActor
struct RoutineSwitch: View {
    @Environment(AppStore.self) private var store
    let routine: Routine
    let live: Bool

    var body: some View {
        if store.routineBusy.contains(routine.id) {
            ProgressView().frame(width: 51, height: 31)
        } else {
            Toggle(isOn: Binding(get: { routine.enabled }, set: { on in Task { await store.setRoutine(routine, enabled: on) } })) {
                Text(routine.enabled ? "Pause \(routine.name)" : "Resume \(routine.name)")
            }
            .labelsHidden()
            .disabled(!live)
            .frame(minHeight: 44)
        }
    }
}

/// One routine: when it runs and its next run, what it does, an On switch, its last runs (tap one for its task)
/// and Run now.
@MainActor
struct RoutineDetail: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    let id: String
    let close: () -> Void
    @State private var started: String?

    var body: some View {
        let live = store.reach == .live
        if let r = store.routines[projectId]?.first(where: { $0.id == id }) {
            Form {
                Section {
                    HStack {
                        Text("On")
                        Spacer(minLength: 8)
                        RoutineSwitch(routine: r, live: live)
                    }
                    if r.trigger?.isEvent == true {
                        value("Starts", RoutineWords.starts(r))
                    } else {
                        value("Schedule", RoutineWords.schedule(r.schedule))
                        value("Next run", r.enabled ? RoutineWords.nextRun(r.nextRunAt) : "Paused")
                    }
                } footer: {
                    if let why = r.pausedReason, !r.enabled, !why.isEmpty {
                        Text(why)
                    } else if !live {
                        Text("Can't reach \(store.macName). The switch waits until it's back.")
                    }
                }
                .listRowBackground(Theme.raised)
                if !r.prompt.isEmpty {
                    Section {
                        Text(r.prompt).font(.callout).foregroundStyle(Theme.ink).textSelection(.enabled)
                    } header: { FormHead("What it does") }
                    .listRowBackground(Theme.raised)
                }
                Section {
                    Button {
                        Task { @MainActor in
                            if await store.runRoutine(r) != nil { started = "Started \u{201C}\(r.name)\u{201D}" }
                        }
                    } label: {
                        HStack {
                            Text("Run now")
                            Spacer(minLength: 8)
                            if store.routineBusy.contains(r.id) { ProgressView() }
                        }
                        .frame(minHeight: 44)
                    }
                    .disabled(!live || store.routineBusy.contains(r.id))
                } footer: {
                    if let started { Text(started) }
                }
                .listRowBackground(Theme.raised)
                if !r.runs.isEmpty {
                    Section {
                        ForEach(r.runs.prefix(6)) { run in runRow(run) }
                    } header: { FormHead("Last runs") }
                    .listRowBackground(Theme.raised)
                }
                Section {
                    EmptyView()
                } footer: {
                    Text("To change or delete it, ask \(store.project(projectId)?.name ?? "the crew member") in chat or use the \(Desktop.word).")
                }
            }
            .paperForm()
            .navigationTitle(r.name)
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await store.loadRoutines(of: projectId) }
            .task(id: RoutineWords.runStatuses([r], task: { store.task($0)?.status })) { await store.loadRoutines(of: projectId) }
        } else {
            Gone(what: "This routine was removed")
        }
    }

    private func value(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title)
            Spacer(minLength: 8)
            Text(value).foregroundStyle(Theme.ink3).multilineTextAlignment(.trailing)
        }
    }

    private func runRow(_ run: RoutineRun) -> some View {
        let word = RoutineWords.outcome(run)
        let summary = RoutineWords.summary(run)
        return Button {
            guard let task = run.taskId else { return }
            close()
            store.openTarget = .task(project: projectId, task: task)
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(Words.when(run.startedAt)).foregroundStyle(Theme.ink)
                    if !summary.isEmpty {
                        Text(summary).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                Text(word)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(run.outcome == "failed" ? Theme.del : run.outcome == "done" || run.outcome == "ready" ? Theme.add : Theme.ink3)
                if run.taskId != nil {
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(run.taskId == nil)
        .accessibilityLabel("\(Words.when(run.startedAt)), \(word). \(summary)")
    }
}
