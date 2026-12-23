import SwiftUI
import UIKit

/// The bot's side of its own chat (CrewChat): its face on each burst, the work it started as rows inside its reply,
/// its "done" and "needs you" lines (in a work chat, one updates card for the news since your last message), and
/// routine runs as its own messages, quiet ones in a row in one digest. The same as the Mac's app/src/ui/crew-chat.tsx.

/// What one row of a bot's chat draws besides its message, worked out by the chat from its CrewChat layout.
struct CrewRow: Equatable {
    /// It carries the bot's face (the first thing it says after you, or after a time line).
    var head = false
    /// Tasks drawn inside this reply, and your message it answered (for the Sent and Reopened tags).
    var work: [String] = []
    var host: String?
    /// After your message: tasks with no reply to sit in, and whether that bubble carries the face.
    var loose: [String] = []
    var looseHead = false
    /// A routine run card: drawn as the bot's message, or as the digest of a row of quiet runs.
    var run = false
    var digest: [String]?
    /// Of this row's tasks, the ones whose "needs you" line further down still asks.
    var asking: Set<String> = []
    /// A news message: it still asks; it's its task's newest "done" (or, in a plain chat, its newest word).
    var askLive = false
    var latestDone = false
    /// In a work chat: the updates card this news message draws as (the newest news since your last message), and
    /// whether it is news folded into a card, which draws nothing of its own unless it is the card.
    var updates: [CrewChat.UpdateLine]?
    var newsFolded = false
    /// The chat is plain (CrewChat.chatShape: a bot with no repo): work is a quiet line, and nothing opens a task.
    var plain = false

    init() {}

    init(_ m: Message, layout c: CrewChat.Layout, plain: Bool = false) {
        self.plain = plain
        head = c.heads.contains(m.id)
        work = c.rows[m.id] ?? []
        host = c.hosts[m.id]
        loose = c.loose[m.id] ?? []
        looseHead = c.heads.contains("work-" + m.id)
        run = c.runCards.contains(m.id)
        digest = c.digest[m.id]
        asking = Set((work + loose).filter { c.asking[$0] != nil })
        if let about = m.fromTask, m.news != nil {
            askLive = c.asking[about.id] == m.id
            latestDone = c.latestDone[about.id] == m.id
        }
        updates = c.updates[m.id]
        newsFolded = c.newsFolded.contains(m.id)
    }
}

/// The bot's 28pt face in the chat's left gutter, centred on the first line of a one-line bubble.
struct CrewFace: View {
    let face: BotFace
    /// The face and the 8pt between it and the bubbles.
    static let gutter: CGFloat = 36
    static let size: CGFloat = 28
    /// How far down the face sits: a one-line bubble is 8pt padding, a callout line, 8pt padding; the face's centre
    /// goes on that line's centre, at any text size.
    static var top: CGFloat { 8 + UIFont.preferredFont(forTextStyle: .callout).lineHeight / 2 - size / 2 }

    var body: some View {
        AvatarView(id: face.avatarId, accessory: face.accessoryId, size: Self.size, blink: false)
            .frame(width: Self.size, height: Self.size)
            .offset(y: Self.top)
            .accessibilityHidden(true)
    }
}

extension View {
    /// The bot's side of its chat: in the gutter, with its face when the row starts a burst.
    func crewSide(_ face: BotFace?, head: Bool) -> some View {
        padding(.leading, CrewFace.gutter)
            .overlay(alignment: .topLeading) {
                if head, let face { CrewFace(face: face) }
            }
    }
}

/// The work the bot started from your message, inside its reply (or in a bubble of its own when it said nothing).
@MainActor
struct WorkRows: View {
    @Environment(AppStore.self) private var store
    let ids: [String]
    var asking: Set<String> = []
    /// Your message it answered: tasks the lead messaged there carry a Sent or Reopened tag.
    var host: String?
    /// In a plain chat: one quiet line per piece of work, under the reply, in step with the bubble's text.
    var plain = false

    var body: some View {
        let tasks = ids.compactMap { store.task($0) }
        let sent = host == nil || plain ? [:] : store.index.chat("p:" + (tasks.first?.projectId ?? "")).threadsSent
        if plain, !tasks.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(tasks) { t in PlainRow(task: t, asking: asking.contains(t.id)) }
            }
            .padding(.horizontal, 13)
            .padding(.trailing, 28)
        } else if !tasks.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(tasks) { t in
                    WorkRow(task: t, asking: asking.contains(t.id), sent: host.flatMap { sent[BotThreads.sentKey($0, t.id)] })
                }
            }
            .padding(4)
            .frame(maxWidth: 520, alignment: .leading)
            .background(Theme.crew, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
            .padding(.trailing, 28)
        }
    }
}

/// In a plain chat (a bot with no repo, CrewChat.chatShape) a piece of work is one quiet line: what it does now, that
/// it waits on your answer below, or its name once it is over. A question only the app can ask (an error, a
/// permission) shows right here. A tap opens nothing: what the work says lands in the chat itself. Its steps are
/// still there for the curious, behind a long press.
@MainActor
struct PlainRow: View {
    @Environment(\.openRoute) private var openRoute
    let task: AgentTask
    var asking = false
    /// Grows with the text size, like the status icon in it.
    @ScaledMetric(relativeTo: .footnote) private var icon: CGFloat = 16

    var body: some View {
        if task.status == "needs", task.question != nil, !asking {
            QuestionBody(task: task, onYellow: true)
                .padding(.horizontal, 13)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.sigSoft, in: bubbleShape)
                // The yellow box lines up with the bubbles, not with their text.
                .padding(.horizontal, -13)
        } else {
            HStack(spacing: 8) {
                // The icon sits in a square as tall as the line, so it centres on it exactly.
                // Over is over: Ready and Resolved differ only for work with something to merge.
                StatusIcon(status: task.status == "ready" ? "done" : task.status, snug: true).frame(width: icon, height: icon)
                Text(Self.line(task)).font(.footnote).lineLimit(1)
                    .foregroundStyle(task.status == "needs" ? Theme.sigInk : task.status == "working" ? Theme.ink2 : Theme.ink3)
            }
            .frame(minHeight: icon)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
            .contextMenu { Button("Show the steps", systemImage: "list.bullet") { openRoute(.task(task.id)) } }
        }
    }

    /// What the line says: what it does now, that it waits on you, or its name once it is over.
    static func line(_ task: AgentTask) -> String {
        switch task.status {
        case "working":
            let live = task.appStep.map { $0 + "…" } ?? task.workflow?.line ?? ReplyWords.line(task.line)
            return live.isEmpty ? "Starting" : live
        case "needs": return "Waiting on your answer below"
        default: return task.title
        }
    }
}

/// One piece of work the bot started, as a row that changes in place. A tap opens it.
@MainActor
struct WorkRow: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    var asking = false
    var sent: String?
    /// Grows with the text size, like the status icon in it.
    @ScaledMetric(relativeTo: .subheadline) private var icon: CGFloat = 20

    var body: some View {
        let slice = store.index.task(task.id)
        let made = slice.made
        let fresh = slice.new > 0
        let list = task.checklist ?? []
        let done = list.filter(\.done).count
        VStack(alignment: .leading, spacing: 8) {
            NavigationLink(value: Route.task(task.id)) {
                HStack(alignment: .top, spacing: 10) {
                    // The icon sits in a square as tall as the title's line, so it centres on it exactly.
                    StatusIcon(status: task.status, snug: true)
                        .frame(width: icon, height: icon)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .center, spacing: 6) {
                            if let sent { SentTag(sent: sent) }
                            Text(task.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                            Spacer(minLength: 4)
                            HStack(spacing: 5) {
                                if fresh { Circle().fill(Theme.work).frame(width: 6, height: 6) }
                                Text(made.replies == 0 ? "Open" : "\(made.replies) \(made.replies == 1 ? "reply" : "replies")")
                            }
                            .font(.caption.weight(fresh ? .semibold : .regular))
                            .foregroundStyle(fresh ? Theme.work : Theme.ink3)
                            .fixedSize()
                        }
                        .frame(minHeight: icon)
                        line(slice.prs)
                        if task.status == "working", !list.isEmpty {
                            GeometryReader { g in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Theme.ink.opacity(0.12))
                                    Capsule().fill(Theme.work).frame(width: g.size.width * CGFloat(done) / CGFloat(list.count))
                                }
                            }
                            .frame(height: 3)
                            .padding(.top, 5)
                            .accessibilityLabel("\(done) of \(list.count) done")
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if task.status == "needs", task.question != nil, !asking {
                QuestionBody(task: task, onYellow: true)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 8)
            }
        }
        .background(task.status == "needs" ? Theme.sigSoft : .clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    /// Under the title: what it does now, that it waits on you, or how it ended (its pull request while Ready).
    @ViewBuilder
    private func line(_ prs: [PullRequest]) -> some View {
        switch task.status {
        case "working":
            Text(task.appStep.map { $0 + "…" } ?? task.workflow?.line ?? ReplyWords.line(task.line))
                .font(.footnote).foregroundStyle(Theme.ink2).lineLimit(1)
        case "needs":
            // Asking: its question is on the updates card below, and in full in the task, so the row says the task's own line.
            Text(asking ? ReplyWords.line(task.line.isEmpty ? "Waiting on you" : task.line) : task.question == nil ? ReplyWords.line(task.line) : "Needs you")
                .font(.footnote).foregroundStyle(Theme.sigInk).lineLimit(asking || task.question == nil ? 1 : 1)
        default:
            if task.status == "ready", let pr = prs.first(where: \.isOpen), let n = pr.number {
                HStack(spacing: 5) {
                    PrDot(pr: pr)
                    Text("#\(n) \(pr.statusWord)").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink2)
                }
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(Theme.hover, in: Capsule())
            } else {
                Text(ReplyWords.line(task.summary ?? task.line)).font(.footnote).foregroundStyle(Theme.ink2).lineLimit(1)
            }
        }
    }
}

/// The small line on top of the bot's own messages: what it is about.
private struct Eyebrow: View {
    let icon: String?
    var dot = false
    let text: String

    var body: some View {
        HStack(spacing: 6) {
            if dot { Circle().fill(Theme.signal).frame(width: 8, height: 8) }
            if let icon { Image(systemName: icon).font(.caption2.weight(.bold)) }
            Text(text).lineLimit(1)
        }
        .font(.caption)
        .foregroundStyle(Theme.ink3)
    }
}

/// Inline markdown of a short line, as the bot wrote it.
private func inline(_ text: String) -> AttributedString {
    (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
}

private let bubbleShape = RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous)

/// The bot telling you its work is done, or waits on you (Message.news). An ask that still waits carries the question
/// and its answers; once answered it reads as what was asked. Done carries the task's next steps while it is Ready.
@MainActor
struct NewsReply: View {
    @Environment(AppStore.self) private var store
    let message: Message
    var live = false
    var latest = false
    /// In a plain chat there is no task to open: the question is asked right here, under a quiet label.
    var plain = false

    /// A step of the job, sent to its own chat, which isn't this one.
    private func tapStep(_ task: AgentTask, _ label: String) {
        let key = TapKey.step(task.id, last: store.lastOfYours(in: "t:" + task.id), label)
        store.tap(Tap(chat: "pr:" + task.id, key: key, label: label) { [store] key in
            let ok = await store.message(task: task, label, idempotencyKey: key)
            if ok { store.notice = "Sent to \(task.title)" }
            return ok
        })
    }

    var body: some View {
        let about = message.fromTask
        let task = about.flatMap { store.task($0.id) }
        let ask = message.news?.kind == "ask"
        let title = task?.title ?? about?.title ?? ""
        let steps = !ask && latest && task?.takesSteps == true ? task?.nextSteps ?? [] : []
        if plain {
            VStack(alignment: .leading, spacing: 4) {
                if ask && live { Eyebrow(icon: nil, dot: true, text: "Needs you") }
                if ask && live, let task, task.question != nil {
                    QuestionBody(task: task)
                } else {
                    Text(inline(message.text)).font(.callout).foregroundStyle(ask && !live ? Theme.ink2 : Theme.ink).textSelection(.enabled)
                }
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(Theme.crew, in: bubbleShape)
            .padding(.trailing, 28)
        } else {
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 4) {
                if let id = about?.id {
                    NavigationLink(value: Route.task(id)) {
                        Eyebrow(icon: ask ? nil : "checkmark", dot: ask, text: "\(ask ? (live ? "Needs you" : "Asked") : "Ready") · \(title)")
                    }
                    .buttonStyle(.plain)
                }
                if ask && live, let task, task.question != nil {
                    QuestionBody(task: task)
                } else {
                    Text(inline(message.text)).font(.callout).foregroundStyle(ask && !live ? Theme.ink2 : Theme.ink).textSelection(.enabled)
                    if ask && live, let id = about?.id {
                        NavigationLink(value: Route.task(id)) { Text("Open to pick").font(.subheadline.weight(.semibold)) }
                            .buttonStyle(.bordered).controlSize(.small).padding(.top, 2)
                    }
                }
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(Theme.crew, in: bubbleShape)
            .padding(.trailing, 28)
            if !steps.isEmpty, let task {
                FlowRow(spacing: 8) {
                    ForEach(steps, id: \.label) { s in
                        TapButton(chat: "pr:" + task.id, label: s.label, height: 34, tap: { tapStep(task, s.label) }) { look in
                        Text(s.label).font(.subheadline)
                            .foregroundStyle(look == .wait ? Theme.ink2 : look == .fill ? Theme.onInk : Theme.ink)
                            .padding(.horizontal, 13).padding(.vertical, 7)
                            .background(look == .wait ? Theme.edge : look == .fill ? Theme.ink : Theme.raised, in: Capsule())
                            .contentShape(Capsule())
                    }
                    }
                }
            }
        }
        }
    }
}

/// A work chat's news since your last message, as one card (CrewChat.Layout.updates): one line per job at its latest
/// state. A job that asks says its question in one line with Open; one with a pull request to merge has Merge; the rest
/// read the board's own line (PR, live step, how it ended). A tap opens the job, where the detail is.
@MainActor
struct UpdatesCard: View {
    @Environment(AppStore.self) private var store
    let lines: [CrewChat.UpdateLine]

    var body: some View {
        let newest = lines.map(\.at).max() ?? 0
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(CrewChat.updatesTitle(lines)).lineLimit(1)
                Spacer(minLength: 0)
                Text(RunMessage.time(newest)).monospacedDigit()
            }
            .font(.caption)
            .foregroundStyle(Theme.ink3)
            .padding(.horizontal, 10)
            .padding(.top, 6)
            .padding(.bottom, 2)
            ForEach(lines, id: \.task) { l in
                if let t = store.task(l.task) { UpdateRow(task: t, line: l) }
            }
        }
        .padding(4)
        .frame(maxWidth: 520, alignment: .leading)
        .background(Theme.crew, in: bubbleShape)
        .padding(.trailing, 28)
    }
}

/// One job on an updates card: its status icon level with its title, and under it its question or the board's line.
@MainActor
private struct UpdateRow: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    let line: CrewChat.UpdateLine
    /// Grows with the text size, like the status icon in it.
    @ScaledMetric(relativeTo: .subheadline) private var icon: CGFloat = 20

    var body: some View {
        let prs = store.index.task(task.id).prs
        let toMerge = task.status != "done" && line.ask == nil ? Self.mergeable(prs) : nil
        HStack(alignment: .center, spacing: 8) {
            NavigationLink(value: Route.task(task.id)) {
                HStack(alignment: .top, spacing: 10) {
                    // The icon sits in a square as tall as the title's line, so it centres on it exactly.
                    StatusIcon(status: task.status, snug: true).frame(width: icon, height: icon)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            if store.index.task(task.id).new > 0 { Circle().fill(Theme.work).frame(width: 7, height: 7).accessibilityLabel("New") }
                            Text(task.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                        }
                        .frame(minHeight: icon)
                        if line.ask != nil {
                            Text(ReplyWords.line(line.text)).font(.footnote).foregroundStyle(Theme.ink2).lineLimit(1)
                        } else {
                            meta(BoardLook.meta(task, prs: prs))
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if line.ask != nil {
                NavigationLink(value: Route.task(task.id)) { Text("Open").font(.subheadline.weight(.semibold)) }
                    .buttonStyle(.bordered).controlSize(.small)
            } else if let pr = toMerge {
                // Merging is the crew's job: Merge asks for it in words, as the pull request's own Merge does.
                TapButton(chat: "pr:" + pr.id, label: "merge", height: 32, undoFill: Theme.hover, tap: {
                    store.tap(store.prTap(pr, "merge", PRView.Ask.merge(pr)))
                }) { look in
                    Label("Merge", systemImage: "arrow.triangle.merge").font(.subheadline.weight(.semibold))
                        .foregroundStyle(look == .wait ? Theme.ink2 : Color.white)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 32)
                        .background(look == .wait ? Theme.edge : Theme.add, in: Capsule())
                        .contentShape(Capsule())
                }
                .fixedSize()
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    /// The board's line for the job, in the board's colours: green ready to merge, red needs a fix, grey otherwise.
    private func meta(_ meta: BoardLook.Meta) -> some View {
        HStack(spacing: 4) {
            if let symbol = meta.symbol {
                Image(systemName: symbol).font(.caption.weight(.semibold)).foregroundStyle(Theme.symbolTint(symbol) ?? Theme.ink3)
            }
            Text(meta.text)
                .font(.footnote.weight(meta.ready || meta.fail ? .semibold : .regular))
                .foregroundStyle(meta.fail ? Theme.del : meta.ready ? Theme.add : Theme.ink3)
                .lineLimit(1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(meta.label)
    }

    /// The pull request Merge merges, as the Mac's mergeable: the job's one open pull request, when nothing stands in
    /// the way (failing checks, conflicts, a draft) and its checks aren't still running.
    static func mergeable(_ prs: [PullRequest]) -> PullRequest? {
        let open = prs.filter { $0.state == "open" }
        guard open.count == 1, let pr = open.first, !["fail", "conflicts", "draft", "run"].contains(pr.stage) else { return nil }
        return pr
    }
}

/// In a plain chat, what the work said reads as any other reply of the bot: its words in full, its choice card, and
/// the work's next steps under its newest word while that is the last thing said. What you tap goes in the chat, as
/// if you had typed it.
@MainActor
struct PlainSaid: View {
    @Environment(AppStore.self) private var store
    let message: Message
    /// Its task's newest word (CrewRow.latestDone).
    var latest = false
    var onNext: ((String) -> Void)?
    var onPick: ((String) -> Void)?
    var quoteKey: String?

    var body: some View {
        let task = message.fromTask.flatMap { store.task($0.id) }
        let steps = latest && onNext != nil && task?.takesSteps == true && !store.tapWaits(TapKey.idea(message.id, "")) ? CrewChat.plainSteps(task?.nextSteps) : []
        VStack(alignment: .leading, spacing: 6) {
            ReplyText(text: message.text, at: message.at, onNext: onNext, onPick: onPick, quoteKey: quoteKey)
            if !steps.isEmpty, let onNext {
                FlowRow(spacing: 8) {
                    ForEach(steps, id: \.label) { s in
                    TapButton(chat: quoteKey ?? "", label: s.label, height: 34, tap: { onNext(s.label) }) { look in
                        Text(s.label).font(.subheadline)
                            .foregroundStyle(look == .wait ? Theme.ink2 : look == .fill ? Theme.onInk : Theme.ink)
                            .padding(.horizontal, 13).padding(.vertical, 7)
                            .background(look == .wait ? Theme.edge : look == .fill ? Theme.ink : Theme.raised, in: Capsule())
                            .contentShape(Capsule())
                    }
                    }
                }
            }
        }
    }
}

/// A routine run, said by the bot: while it runs, typing dots and what it does; when it waits on you, the question;
/// when it found something, what it found. Quiet runs never get here (they fold into RunDigest).
@MainActor
struct RunMessage: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    let task: AgentTask
    /// In a plain chat there is no run to open: the routine says what it found in full, right here.
    var plain = false

    var body: some View {
        let made = store.index.task(task.id).made
        if plain {
            plainBody.contextMenu { Button("Show the steps", systemImage: "list.bullet") { openRoute(.task(task.id)) } }
        } else if task.status == "working" {
            NavigationLink(value: Route.task(task.id)) {
                HStack(spacing: 10) {
                    TypingDots()
                    (Text(task.title).fontWeight(.semibold).foregroundStyle(Theme.ink) + Text(" · " + (task.appStep.map { $0 + "…" } ?? task.workflow?.line ?? ReplyWords.line(task.line))))
                        .font(.subheadline).foregroundStyle(Theme.ink2).lineLimit(1)
                }
                .padding(.horizontal, 13)
                .padding(.vertical, 2)
                .frame(minHeight: 16 + UIFont.preferredFont(forTextStyle: .callout).lineHeight)
                .background(Theme.crew, in: bubbleShape)
            }
            .buttonStyle(.plain)
            .padding(.trailing, 28)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Eyebrow(icon: "clock", text: "\(task.title) · \(Self.time(task.createdAt))")
                if task.status == "needs", task.question != nil {
                    QuestionBody(task: task)
                } else {
                    Text(inline(CrewChat.runSaid(task).isEmpty ? "Finished." : CrewChat.runSaid(task))).font(.callout).foregroundStyle(Theme.ink)
                    NavigationLink(value: Route.task(task.id)) {
                        Text(made.replies == 0 ? "Open" : "\(made.replies) \(made.replies == 1 ? "reply" : "replies")")
                            .font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 2)
                }
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(Theme.crew, in: bubbleShape)
            .padding(.trailing, 28)
        }
    }

    @ViewBuilder
    private var plainBody: some View {
        if task.status == "working" {
            HStack(spacing: 10) {
                TypingDots()
                (Text(task.title).fontWeight(.semibold).foregroundStyle(Theme.ink) + Text(" · " + (task.appStep.map { $0 + "…" } ?? task.workflow?.line ?? ReplyWords.line(task.line))))
                    .font(.subheadline).foregroundStyle(Theme.ink2).lineLimit(1)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 2)
            .frame(minHeight: 16 + UIFont.preferredFont(forTextStyle: .callout).lineHeight)
            .background(Theme.crew, in: bubbleShape)
            .padding(.trailing, 28)
        } else {
            // Its last words in full (the summary when it left none), as Markdown inside its own bubble.
            let said = CrewChat.lastSaid(store.index.chat("t:" + task.id).messages)
            VStack(alignment: .leading, spacing: 4) {
                Eyebrow(icon: "clock", text: "\(task.title) · \(Self.time(task.createdAt))")
                if task.status == "needs", task.question != nil {
                    QuestionBody(task: task)
                } else {
                    ReplyText(text: !said.isEmpty ? said : CrewChat.runSaid(task).isEmpty ? "Finished." : CrewChat.runSaid(task), flat: true)
                }
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(Theme.crew, in: bubbleShape)
            .padding(.trailing, 28)
        }
    }

    static func time(_ at: Double) -> String {
        Date(timeIntervalSince1970: at / 1000).formatted(date: .omitted, time: .shortened)
    }
}

/// Quiet routine runs in a row (whatever the day) in one message: nothing new, and what each checked. A row opens that run.
@MainActor
struct RunDigest: View {
    @Environment(AppStore.self) private var store
    let ids: [String]
    /// In a plain chat a row opens nothing.
    var plain = false

    var body: some View {
        let runs = ids.compactMap { store.task($0) }
        let one = Set(runs.compactMap(\.routineId)).count == 1
        VStack(alignment: .leading, spacing: 3) {
            VStack(alignment: .leading, spacing: 4) {
                Eyebrow(icon: "clock", text: "Quiet routines")
                Text(CrewChat.digestLine(runs)).font(.callout).foregroundStyle(Theme.ink)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(Theme.crew, in: bubbleShape)
            VStack(alignment: .leading, spacing: 2) {
                ForEach(runs) { t in
                    if plain {
                        DigestRow(task: t, one: one)
                    } else {
                        NavigationLink(value: Route.task(t.id)) {
                            DigestRow(task: t, one: one)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(4)
            .frame(maxWidth: 520, alignment: .leading)
            .background(Theme.crew, in: bubbleShape)
        }
        .padding(.trailing, 28)
    }
}

private struct DigestRow: View {
    let task: AgentTask
    let one: Bool
    @ScaledMetric(relativeTo: .subheadline) private var icon: CGFloat = 20

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            StatusIcon(status: "done", snug: true).frame(width: icon, height: icon)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(one ? RunMessage.time(task.createdAt) : task.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                    Spacer(minLength: 4)
                    if !one { Text(RunMessage.time(task.createdAt)).font(.caption).foregroundStyle(Theme.ink3) }
                }
                .frame(minHeight: icon)
                Text(ReplyWords.line(CrewChat.runSaid(task).isEmpty ? "Nothing new." : CrewChat.runSaid(task))).font(.footnote).foregroundStyle(Theme.ink2).lineLimit(1)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}
