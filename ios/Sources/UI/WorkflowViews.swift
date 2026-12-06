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
