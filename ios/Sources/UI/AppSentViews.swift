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
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
    }
}

/// A small grey capsule, for what an opened row offers.
struct QuietPill: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.caption.weight(.medium))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 12)
            .frame(minHeight: 30)
            .background(Theme.raised, in: Capsule())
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

/// The task rests until its jobs end: the end of the chat says so, with a live clock, their output and Stop job.
@MainActor
struct WaitingOnJobs: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    @State private var stopping: Set<String> = []

    var body: some View {
        let jobs = store.jobs(of: taskId).filter { $0.status == "running" }
        if let first = jobs.first {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                let now = ctx.date.timeIntervalSince1970 * 1000
                let quiet = jobs.map { $0.quietMs(now: now) }.max() ?? 0
                QuietRow(title: "Waiting on \(jobs.count == 1 ? first.label : "\(jobs.count) jobs") · \(JobReport.time(now - first.startedAt))" + (quiet > 0 ? ", no output for \(BackgroundJob.quietWords(quiet))" : "")) {
                    WorkDots()
                } detail: {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(jobs) { job in output(job, alone: jobs.count == 1, now: now) }
                    }
                }
            }
        }
    }

    private func output(_ job: BackgroundJob, alone: Bool, now: Double) -> some View {
        let tail = (job.tail ?? "").split(separator: "\n", omittingEmptySubsequences: false).suffix(12).joined(separator: "\n")
        return VStack(alignment: .leading, spacing: 8) {
            Text(alone ? (tail.isEmpty ? "No output yet" : "Latest output") : "\(job.label) · \(JobReport.time(now - job.startedAt))")
                .font(.caption).foregroundStyle(Theme.ink3)
            if !tail.isEmpty { LogBox(text: tail) }
            Button(stopping.contains(job.id) ? "Stopping…" : "Stop job") {
                stopping.insert(job.id)
                Task { @MainActor in if !(await store.stopJob(job.id)) { stopping.remove(job.id) } }
            }
            .buttonStyle(QuietPill())
            .disabled(stopping.contains(job.id))
        }
        .padding(.vertical, 4)
    }
}
