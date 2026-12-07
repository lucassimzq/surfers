import SwiftUI
import UIKit

/// The bot's side of its own chat (CrewChat): its face on each burst, the work it started as rows inside its reply,
/// its "done" and "needs you" lines, and routine runs as its own messages, quiet ones in one digest a day. The same
/// as the Mac's app/src/ui/crew-chat.tsx.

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
    /// A routine run card: drawn as the bot's message, or as the day's digest of quiet runs.
    var run = false
    var digest: [String]?
    /// Of this row's tasks, the ones whose "needs you" line further down still asks.
    var asking: Set<String> = []
    /// A news message: it still asks; it's its task's newest "done".
    var askLive = false
    var latestDone = false

    init() {}

    init(_ m: Message, layout c: CrewChat.Layout) {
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

    var body: some View {
        let tasks = ids.compactMap { store.task($0) }
        let sent = host == nil ? [:] : store.index.chat("p:" + (tasks.first?.projectId ?? "")).threadsSent
        if !tasks.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(tasks) { t in
                    WorkRow(task: t, asking: asking.contains(t.id), sent: host.flatMap { sent[BotThreads.sentKey($0, t.id)] })
                }
            }
            .padding(4)
            .frame(maxWidth: 520, alignment: .leading)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
            .padding(.trailing, 28)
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
        let fresh = Unread.task(task)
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
                                    Capsule().fill(Theme.hover)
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
            Text(asking ? "Waiting on your answer below" : task.question == nil ? ReplyWords.line(task.line) : "Needs you")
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

    var body: some View {
        let about = message.fromTask
        let task = about.flatMap { store.task($0.id) }
        let ask = message.news?.kind == "ask"
        let title = task?.title ?? about?.title ?? ""
        let steps = !ask && latest && task?.status == "ready" ? task?.nextSteps ?? [] : []
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 4) {
                if let id = about?.id {
                    NavigationLink(value: Route.task(id)) {
                        Eyebrow(icon: ask ? nil : "checkmark", dot: ask, text: "\(ask ? (live ? "Needs you" : "Asked") : "Done") · \(title)")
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
            .background(Theme.raised, in: bubbleShape)
            .padding(.trailing, 28)
            if !steps.isEmpty, let task {
                FlowRow(spacing: 8) {
                    ForEach(steps, id: \.label) { s in
                        Button { Task { _ = await store.message(task: task, s.label) } } label: {
                            Text(s.label).font(.subheadline).padding(.horizontal, 13).padding(.vertical, 7)
                                .background(Theme.raised, in: Capsule())
                        }
                        .buttonStyle(.plain)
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
    let task: AgentTask

    var body: some View {
        let made = store.index.task(task.id).made
        if task.status == "working" {
            NavigationLink(value: Route.task(task.id)) {
                HStack(spacing: 10) {
                    TypingDots()
                    (Text(task.title).fontWeight(.semibold).foregroundStyle(Theme.ink) + Text(" · " + (task.appStep.map { $0 + "…" } ?? task.workflow?.line ?? ReplyWords.line(task.line))))
                        .font(.subheadline).foregroundStyle(Theme.ink2).lineLimit(1)
                }
                .padding(.horizontal, 13)
                .padding(.vertical, 2)
                .frame(minHeight: 16 + UIFont.preferredFont(forTextStyle: .callout).lineHeight)
                .background(Theme.raised, in: bubbleShape)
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
            .background(Theme.raised, in: bubbleShape)
            .padding(.trailing, 28)
        }
    }

    static func time(_ at: Double) -> String {
        Date(timeIntervalSince1970: at / 1000).formatted(date: .omitted, time: .shortened)
    }
}

/// A day's quiet routine runs in one message: nothing new, and what each checked. A row opens that run.
@MainActor
struct RunDigest: View {
    @Environment(AppStore.self) private var store
    let ids: [String]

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
            .background(Theme.raised, in: bubbleShape)
            VStack(alignment: .leading, spacing: 2) {
                ForEach(runs) { t in
                    NavigationLink(value: Route.task(t.id)) {
                        DigestRow(task: t, one: one)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(4)
            .frame(maxWidth: 520, alignment: .leading)
            .background(Theme.raised, in: bubbleShape)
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
