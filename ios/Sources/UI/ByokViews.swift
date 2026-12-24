import SwiftUI

// Bring your own AI, the same as the Mac: the project's AI in its header, messages that wait for an AI,
// starter asks, one-time tips, and the Board's empty state. Connecting an AI happens on the Mac.

/// The project's AI at the top of its chat. Tap to move the project to another connected AI.
@MainActor
struct AgentChip: View {
    @Environment(AppStore.self) private var store
    let project: Project
    /// As a line in the chat's ⋯ menu instead of a logo in the toolbar.
    var inMenu = false

    var body: some View {
        let agent = project.agent ?? "claude"
        Menu {
            Section("Runs on") {
                ForEach(store.agents?.choices ?? Words.agents) { a in
                    let ready = store.agents?.info(a.id)?.ready ?? (a.id == agent)
                    Button {
                        Task { @MainActor in await store.move(project, to: a.id) }
                    } label: {
                        if a.id == agent { Label(a.label, systemImage: "checkmark") } else { Text(ready ? a.label : "\(a.label) · connect on your \(Desktop.word)") }
                    }
                    .disabled(a.id == agent || !ready)
                }
            }
        } label: {
            if inMenu {
                Label {
                    Text("Runs on")
                    Text(Words.agent(agent))
                } icon: {
                    Image(systemName: "sparkles")
                }
            } else {
                AgentMark(id: agent, size: 20)
                    .toolbarChip(Circle(), horizontal: 5, vertical: 5)
            }
        }
        .accessibilityLabel("Runs on \(Words.agent(agent)). Change")
    }
}

/// Your message couldn't go to the project's AI: it isn't connected, or it hit its usage limit.
/// Offers the AIs connected on the Mac. The message sends by itself once one can take it.
@MainActor
struct BlockCard: View {
    @Environment(AppStore.self) private var store
    let message: Message
    let block: AgentBlock

    var body: some View {
        if block.why == "signin", let project = store.project(message.projectId) {
            SignInCard(agent: block.agent, task: false, retry: { await store.retry(project: project) }, instead: { a in await store.move(project, to: a) })
        } else {
            limitCard
        }
    }

    private var limitCard: some View {
        let name = Words.agent(block.agent)
        let project = store.project(message.projectId)
        // Requests tasks passed on wait with it: their AI goes first, since it's clearly working.
        let prefer = (block.requests?.first).flatMap { store.task($0.taskId)?.agent }
        let ready = store.readyAgents.filter { $0 != block.agent }
        let others = prefer.map { p in ready.filter { $0 == p } + ready.filter { $0 != p } } ?? ready
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                NeedsDot()
                Text(tooOld ? "\(name) needs an update" : block.why == "off" ? "\(name) isn't connected" : block.why == "error" ? "\(name) stopped" : "\(name) hit its usage limit").font(.callout.weight(.semibold))
            }
            Text(detail(name, project)).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            if let project {
                if tooOld {
                    // Gone once it's updating: the message sends by itself after that.
                    if let card = store.live.updateCard, card.tone == "need", card.agent == block.agent {
                        UpdateButton(label: "Update").buttonStyle(InkButton(wide: true))
                    }
                } else if block.why == "error" {
                    Button("Try again") { Task { @MainActor in await store.retry(project: project) } }
                        .buttonStyle(InkButton(wide: true))
                }
                ForEach(Array(others.enumerated()), id: \.element) { i, a in
                    Button {
                        Task { @MainActor in await store.move(project, to: a) }
                    } label: {
                        Label { Text("Run on \(Words.agent(a)) instead") } icon: { AgentMark(id: a, size: 16) }
                    }
                    .buttonStyle(InkButton(quiet: block.why == "error" || i > 0, wide: true))
                }
                if block.why == "limit" {
                    Button("Try again now") { Task { @MainActor in await store.retry(project: project) } }
                        .buttonStyle(InkButton(quiet: true, wide: true))
                } else if block.why == "off", others.isEmpty {
                    Text("Connect an AI on your \(Desktop.word), in Settings > AI.").font(.footnote).foregroundStyle(Theme.sigInk.opacity(0.8))
                }
            }
        }
        .foregroundStyle(Theme.sigInk)
        .padding(15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    /// "Your message is saved", or the requests tasks passed on when only those wait.
    private var saved: (what: String, it: String) {
        let reqs = block.requests ?? []
        let waitingMine = store.index.chat("p:" + message.projectId).messages.contains { $0.role == "user" && $0.waiting == true }
        if reqs.isEmpty || waitingMine { return ("Your message is saved", "it") }
        return reqs.count == 1 ? ("The request from \u{201C}\(reqs[0].title)\u{201D} is saved", "it") : ("\(reqs.count) requests from tasks are saved", "them")
    }

    /// The AI's program on the Mac is too old to run: updating it is the way out, not trying again.
    private var tooOld: Bool { block.update == true }

    private func detail(_ name: String, _ project: Project?) -> String {
        let (what, it) = saved
        if tooOld { return "The version on your \(Desktop.word) stopped working. \(what) and sends by itself after the update." }
        if block.why == "off" {
            return "This crew member runs on \(name), which isn't set up on your \(Desktop.word). \(what) and sends as soon as an AI is ready."
        }
        if block.why == "error" {
            return "\(block.error ?? "Something went wrong.") \(what) — try again or run \(it) on another AI."
        }
        guard let at = block.resetAt else { return "\(what). Try again, or run \(it) on another AI now." }
        let date = Date(timeIntervalSince1970: at / 1000)
        let time = date.formatted(date: .omitted, time: .shortened)
        let day = Calendar.current.isDateInToday(date) ? "" : " on " + date.formatted(.dateTime.weekday(.wide))
        return "Your \(name) limit resets at \(time)\(day). \(what) and sends then by itself, or run \(it) on another AI now."
    }
}

/// A request this task passed to its bot waits: the bot's AI is out of usage (or signed out, or not connected). Says
/// until when and offers to run the bot on another AI now (the task's own first); otherwise it goes by itself. The
/// Mac's HandoffWait in views.tsx; the words are HandoffWait.copy.
struct HandoffWaitCard: View {
    @Environment(AppStore.self) private var store
    let message: Message
    let block: AgentBlock
    @State private var busy = false

    var body: some View {
        let project = store.project(message.projectId)
        let lead = project?.name ?? "Your crew member"
        let alts = HandoffWait.alts(blocked: block.agent, ready: store.readyAgents, usage: store.live.usage, prefer: message.taskId.flatMap { store.task($0)?.agent })
        let words = HandoffWait.copy(lead: lead, block: block, alt: alts.first)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                NeedsDot()
                Text(words.title).font(.callout.weight(.semibold))
            }
            Text(words.body).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            if let project, let alt = alts.first {
                Button {
                    guard !busy else { return }
                    busy = true
                    Task { @MainActor in
                        await store.move(project, to: alt)
                        busy = false
                    }
                } label: {
                    Label { Text("Run \(lead) on \(Words.agent(alt))") } icon: { AgentMark(id: alt, size: 16) }
                }
                .buttonStyle(InkButton(wide: true))
                .disabled(busy)
            }
        }
        .foregroundStyle(Theme.sigInk)
        .padding(15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}

/// An AI's sign-in expired (or it refused its API key), the same as the Mac's card: Sign in starts the AI's own
/// sign-in on the Mac, the card waits while it's open there, then offers Try again (or Continue on a task).
@MainActor
struct SignInCard: View {
    @Environment(AppStore.self) private var store
    let agent: String
    /// A stopped task (Continue) rather than a waiting message (Try again).
    let task: Bool
    let retry: () async -> Bool
    /// Moves the work to another connected AI.
    var instead: ((String) async -> Bool)?
    /// Inside a task's question block, which has its own background.
    var inline = false
    @State private var busy = false

    private func go(_ work: @escaping () async -> Bool) {
        guard !busy else { return }
        busy = true
        Task { @MainActor in
            _ = await work()
            busy = false
        }
    }

    var body: some View {
        let info = store.agents?.info(agent)
        let stage = SignIn.stage(info)
        let retryWord = task ? "Continue" : "Try again"
        let other = store.agents?.agents.first { $0.ready && $0.expired == nil && $0.id != agent }?.id
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                switch stage {
                case .expired: Image(systemName: "key.horizontal").font(.subheadline.weight(.semibold))
                case .signing: Circle().fill(Theme.work).frame(width: 8, height: 8)
                case .back: Circle().fill(Theme.add).frame(width: 8, height: 8)
                }
                Text(SignIn.title(agent, info)).font(.callout.weight(.semibold))
            }
            Text(SignIn.detail(agent, info, task: task)).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            switch stage {
            case .expired:
                if let word = SignIn.button(agent, info) {
                    Button { go { await store.signInAgain(agent) } } label: {
                        if busy { ProgressView().tint(Theme.onInk) } else { Text(word) }
                    }
                    .buttonStyle(InkButton(wide: true))
                }
                if let other, let instead {
                    Button { go { await instead(other) } } label: {
                        Label { Text(task ? "Continue on \(Words.agent(other)) instead" : "Run on \(Words.agent(other)) instead") } icon: { AgentMark(id: other, size: 16) }
                    }
                    .buttonStyle(InkButton(quiet: true, wide: true))
                }
            case .signing:
                Button("I've signed in · \(retryWord)") { go(retry) }.buttonStyle(InkButton(quiet: true, wide: true))
            case .back:
                Button { go(retry) } label: {
                    if busy { ProgressView().tint(Theme.onInk) } else { Text(retryWord) }
                }
                .buttonStyle(InkButton(wide: true))
            }
        }
        .disabled(busy || store.reach == .down)
        .foregroundStyle(stage == .expired ? Theme.sigInk : Theme.ink)
        .padding(inline ? 0 : 15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(inline ? Color.clear : stage == .expired ? Theme.sigSoft : Theme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}

/// Under a message that is waiting for an AI.
struct WaitingLine: View {
    var body: some View {
        Label("Waiting to send", systemImage: "clock")
            .font(.caption)
            .foregroundStyle(Theme.ink3)
    }
}

/// Three asks to start with, in an empty chat.
@MainActor
struct Starters: View {
    @Environment(AppStore.self) private var store
    let project: Project

    var body: some View {
        // Same asks as the Mac's starters.
        let hasJob = !(project.job ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let asks = hasJob ? ["Start on your job", "What do you need from me first?", "What can you do?"] : ["Here is what I need help with", "What can you do?"]
        VStack(alignment: .leading, spacing: 12) {
            ProjectAvatar(project: project, size: 52)
            Text(intro).font(.callout).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            ForEach(asks, id: \.self) { a in
                Button(a) { Task { @MainActor in await store.message(project: project, a) } }
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Theme.raised, in: Capsule())
                    .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(24)
    }

    private var intro: String {
        let job = (project.job ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !job.isEmpty {
            return "\(project.name)'s job: \(job.hasSuffix(".") ? String(job.dropLast()) : job). Tell it what you need; it asks for any folders or apps it needs."
        }
        return "Tell \(project.name) what you need. It works out the rest and asks for any folders or apps it needs."
    }
}

/// A one-time tip. Got it hides it for good, on the Mac too.
@MainActor
struct TipCard: View {
    @Environment(AppStore.self) private var store
    let id: String
    let title: String
    let text: String
    /// A main button before Got it, like Review on the first finished task.
    var action: AnyView?

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            AppAvatar(size: 34)
            VStack(alignment: .leading, spacing: 10) {
                (Text(title).fontWeight(.semibold).foregroundColor(Theme.ink) + Text(" " + text))
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    if let action { action }
                    Button("Got it") { withAnimation(.snappy) { store.seenTip(id) } }.buttonStyle(InkButton(quiet: true))
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous).stroke(Theme.hover, lineWidth: 1) }
    }
}

/// Which one-time tip goes under a task card, if any: the first finished task, or the first command question.
@MainActor
func tipFor(_ task: AgentTask, in store: AppStore) -> String? {
    if task.status == "ready", store.showsTip("first-task"), store.index.firstReady == task.id { return "first-task" }
    if task.status == "needs", task.question?.kind == "permission", store.showsTip("first-ask"), store.index.firstAsk == task.id { return "first-ask" }
    return nil
}

/// No tasks yet: where tasks come from, what one looks like, and back to the chat.
struct BoardEmpty: View {
    let project: Project
    var askInChat: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            ProjectAvatar(project: project, size: 64)
            Text("No tasks yet").font(.headline)
            Text("When something needs its own run, \(project.name) starts a task and it shows up here.")
                .font(.callout)
                .foregroundStyle(Theme.ink2)
                .multilineTextAlignment(.center)
            VStack(alignment: .leading, spacing: 3) {
                Text("Check new listings").font(.callout.weight(.semibold))
                Text("Example · Working").font(.footnote).foregroundStyle(Theme.ink2)
            }
            .padding(14)
            .frame(maxWidth: 300, alignment: .leading)
            .overlay { RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous).strokeBorder(Theme.hover, style: StrokeStyle(lineWidth: 1.5, dash: [5, 4])) }
            .opacity(0.85)
            .accessibilityHidden(true)
            .padding(.vertical, 4)
            Button("Ask in Chat", action: askInChat).buttonStyle(InkButton())
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 28)
        .padding(.top, 48)
    }
}

extension Project {
    /// Memory as Markdown, for Share: the same file the Mac's Export makes.
    func memoryMarkdown(_ notes: [Note]) -> String {
        let kept = notes.filter { $0.projectId == id && $0.status == "kept" }
        return "# \(name): memory\n\nWhat every session of this crew member starts with, whichever AI runs it.\n\n" + kept.map { "- " + $0.text.replacingOccurrences(of: "\n", with: " ") }.joined(separator: "\n") + "\n"
    }
}
