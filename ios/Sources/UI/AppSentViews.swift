import SwiftUI

// What the app sent an agent, in a chat (AppSent): small grey rows that open, never your bubble. Same as the Mac's
// app/src/ui/app-sent.tsx. A job's report joins its turn's activity row (RunBlock); the rest stand on their own.

/// A row's symbol in a box of one width, so the words after it start at the same place in every row.
struct RowSymbol: View {
    let name: String
    @ScaledMetric(relativeTo: .footnote) private var width: CGFloat = 15

    init(_ name: String) { self.name = name }

    var body: some View { Image(systemName: name).frame(width: width) }
}

/// One quiet row that opens, drawn like the activity row (RunBlock) so the two line up.
@MainActor
struct QuietRow<Icon: View, Detail: View>: View {
    let title: String
    @ViewBuilder let icon: Icon
    @ViewBuilder let detail: Detail
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { withAnimation(.snappy) { open.toggle() } } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.bold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                    icon
                    Text(title).lineLimit(1).monospacedDigit()
                }
                .font(.footnote)
                .foregroundStyle(Theme.ink3)
                .frame(minHeight: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint(open ? "Hides the details" : "Shows the details")
            if open { detail.quietDetail() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension View {
    /// The line down the left of an opened row, as under an opened activity row.
    func quietDetail() -> some View {
        frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 12)
            .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 1).padding(.vertical, 2) }
            .padding(.leading, 2)
    }
}

/// A job's last lines, with its full log and Copy output.
@MainActor
struct JobOutput: View {
    @Environment(AppStore.self) private var store
    let job: JobReport
    @State private var log: String?
    @State private var loading = false
    @State private var failed: String?

    private var text: String { log ?? job.tail ?? "" }

    private var facts: String {
        [log != nil ? "Full log" : text.isEmpty ? "It printed nothing" : "Last lines of output",
         job.exitCode.map { "exit code \($0)" },
         (job.state == "running" ? "running for " : "ran for ") + JobReport.time(job.ms)].compactMap { $0 }.joined(separator: ", ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(facts).font(.caption).foregroundStyle(Theme.ink3)
            if !text.isEmpty { LogBox(text: text) }
            HStack(spacing: 8) {
                if !job.id.isEmpty, log == nil {
                    Button(loading ? "Opening…" : "Open full log") { open() }.disabled(loading)
                }
                if log != nil { Button("Show less") { log = nil } }
                if !text.isEmpty { Button("Copy output") { store.copy(text) } }
            }
            .buttonStyle(QuietPill())
            if let failed { Text(failed).font(.caption).foregroundStyle(Theme.ink3) }
        }
        .padding(.vertical, 4)
    }

    private func open() {
        guard let api = store.api else { failed = "Can't reach \(store.macName)"; return }
        loading = true
        failed = nil
        Task { @MainActor in
            struct LogText: Decodable { let text: String }
            do {
                let all = try await api.get("/api/jobs/\(job.id)/log?full=1", as: LogText.self).text
                // One Text can't hold a whole megabyte smoothly: the end is where the result is.
                log = all.isEmpty ? "(empty)" : String(all.suffix(60_000))
            } catch { failed = MacAPI.why(error) }
            loading = false
        }
    }
}

private struct LogBox: View {
    let text: String
    var fill: Color = Theme.raised

    var body: some View {
        ScrollView {
            Text(text)
                .font(.caption2.monospaced())
                .foregroundStyle(Theme.ink2)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
        }
        .frame(maxHeight: 280)
        .fixedSize(horizontal: false, vertical: true)
        .background(fill, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
    }
}

/// A small grey capsule, for what an opened row offers.
struct QuietPill: ButtonStyle {
    var fill: Color = Theme.raised

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.caption.weight(.medium))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 12)
            .frame(minHeight: 30)
            .background(fill, in: Capsule())
            .opacity(configuration.isPressed ? 0.6 : 1)
            .contentShape(Capsule())
    }
}

/// The reports inside an open activity row: one shows its output at once, several are a list to open one by one.
@MainActor
struct JobReports: View {
    let jobs: [JobReport]

    var body: some View {
        if jobs.count == 1 {
            JobOutput(job: jobs[0])
        } else {
            ForEach(Array(jobs.enumerated()), id: \.offset) { _, j in ReportRow(job: j) }
        }
    }
}

@MainActor
private struct ReportRow: View {
    let job: JobReport
    var body: some View {
        QuietRow(title: "\(job.title) · \(JobReport.time(job.ms))") { RowSymbol(job.symbol) } detail: { JobOutput(job: job) }
    }
}

/// A message the app sent the agent, on its own row.
@MainActor
struct AppLine: View {
    let message: Message
    let app: AppSent

    var body: some View {
        if app.kind == "job", let job = app.job {
            ReportRow(job: job)
        } else {
            let words = app.words ?? message.text
            QuietRow(title: title(ReplyWords.line(words))) {
                RowSymbol(app.kind == "note" ? "text.bubble" : "clock")
            } detail: {
                Text(words).font(.footnote).foregroundStyle(Theme.ink2).textSelection(.enabled).padding(.vertical, 4)
            }
        }
    }

    private func title(_ line: String) -> String {
        if app.kind == "note" { return "\(app.from ?? "The main chat") sent a note: \(line)" }
        let at = app.at.map { " for " + Words.reset($0, now: Date(timeIntervalSince1970: message.at / 1000)) } ?? ""
        return "Follow-up it set\(at): \(line)"
    }
}

/// What runs beside the talk, over the message box: one calm line with how long and Stop, its output one tap away. Same
/// as the Mac's RunningStrip. Everything still running in this chat is here and nowhere else.
@MainActor
struct RunningStrip: View {
    @Environment(AppStore.self) private var store
    let jobs: [BackgroundJob]
    /// In a group thread: whose each one is, by job id.
    var who: [String: String] = [:]
    @State private var open = false
    @State private var stopping: Set<String> = []

    var body: some View {
        if !jobs.isEmpty {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                let now = ctx.date.timeIntervalSince1970 * 1000
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        Button { withAnimation(.snappy) { open.toggle() } } label: {
                            HStack(spacing: 8) {
                                WorkDots()
                                Text(jobs.count == 1 ? name(jobs[0]) : "\(jobs.count) running").foregroundStyle(Theme.ink).lineLimit(1)
                                Text(jobs.count == 1 ? time(jobs[0], now) : JobReport.time(now - (jobs.map(\.startedAt).min() ?? now)))
                                    .foregroundStyle(Theme.ink3).monospacedDigit().lineLimit(1).layoutPriority(1)
                                Image(systemName: "chevron.down")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(Theme.ink3)
                                    .rotationEffect(.degrees(open ? 180 : 0))
                                Spacer(minLength: 0)
                            }
                            .frame(minHeight: 38)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint(open ? "Hides the output" : "Shows the output")
                        if jobs.count == 1 { stop(jobs[0]) }
                    }
                    if open { ForEach(jobs) { job in output(job, now) } }
                }
                .font(.footnote)
                .padding(.leading, 14)
                .padding(.trailing, 4)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 19, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 19, style: .continuous).stroke(Theme.line) }
                .padding(.horizontal, 12)
                .padding(.top, 6)
            }
        }
    }

    private func name(_ j: BackgroundJob) -> String { [who[j.id] ?? "", j.label].filter { !$0.isEmpty }.joined(separator: " · ") }

    private func time(_ j: BackgroundJob, _ now: Double) -> String {
        let quiet = j.quietMs(now: now)
        return JobReport.time(now - j.startedAt) + (quiet > 0 ? ", quiet \(BackgroundJob.quietWords(quiet))" : "")
    }

    @ViewBuilder
    private func stop(_ job: BackgroundJob) -> some View {
        if job.noStop != true {
            Button(stopping.contains(job.id) ? "Stopping…" : "Stop") {
                stopping.insert(job.id)
                Task { @MainActor in if !(await store.stopJob(job.id)) { stopping.remove(job.id) } }
            }
            .buttonStyle(QuietPill(fill: Theme.hover))
            .disabled(stopping.contains(job.id))
            .accessibilityLabel("Stop \(job.label)")
        }
    }

    private func output(_ job: BackgroundJob, _ now: Double) -> some View {
        let tail = (job.tail ?? "").split(separator: "\n", omittingEmptySubsequences: false).suffix(12).joined(separator: "\n")
        return VStack(alignment: .leading, spacing: 6) {
            if jobs.count > 1 {
                HStack(spacing: 8) {
                    Text(name(job)).foregroundStyle(Theme.ink).lineLimit(1)
                    Text(time(job, now)).foregroundStyle(Theme.ink3).monospacedDigit()
                    Spacer(minLength: 0)
                    stop(job)
                }
            }
            if tail.isEmpty {
                Text((job.moved == true ? "Its output comes when it ends" : "No output yet") + (job.noStop == true ? ". It stops only with the whole turn" : ""))
                    .foregroundStyle(Theme.ink3)
            } else {
                LogBox(text: tail, fill: Theme.bg).padding(.trailing, 10)
            }
        }
        .padding(.bottom, 10)
    }
}

/// Under a message the AI hasn't read yet, when that takes more than a moment: why.
@MainActor
struct MidTurnLine: View {
    @Environment(AppStore.self) private var store
    let message: Message

    var body: some View {
        let agent = (message.taskId.flatMap { store.task($0)?.agent }) ?? store.projects.first { $0.id == message.projectId }?.agent
        TimelineView(.periodic(from: .now, by: 1)) { ctx in
            if let line = MidTurn.waitLine(message.midTurn, at: message.at, agent: agent, now: ctx.date.timeIntervalSince1970 * 1000) {
                HStack(spacing: 4) {
                    Image(systemName: "clock")
                    Text(line)
                }
                .font(.caption)
                .foregroundStyle(Theme.ink3)
                .accessibilityElement(children: .combine)
            }
        }
    }
}
