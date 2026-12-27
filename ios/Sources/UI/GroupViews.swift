import SwiftUI

// Group chats, as on the Mac (app/src/ui/groups.tsx there): a group is a few bots; every message you post starts a
// thread, and the bots work on it together. It reads like a team chat: the sidebar has one row per group; the group screen
// is your posts in chat order; a thread (ThreadViews.swift) is everything about one post, the bots' work included.
// The task each bot runs for a thread stays hidden: you never go to it.

/// Up to four of the group's faces in a rounded square: how a group looks wherever a bot would show its face.
@MainActor
struct GroupFace: View {
    @Environment(AppStore.self) private var store
    let group: ChatGroup
    var size: CGFloat = 36
    /// Its square, one tone from what it sits on.
    var ground = Theme.raised

    var body: some View {
        let bots = Array(store.members(group).prefix(4))
        let one = ((size - 6) / 2).rounded()
        ZStack {
            RoundedRectangle(cornerRadius: (size * 0.3).rounded(), style: .continuous).fill(ground)
            if bots.count <= 1 {
                AvatarView(id: bots.first?.avatarId ?? Avatars.appFace, accessory: bots.first?.avatarAccessoryId, size: size - 6)
            } else {
                VStack(spacing: 1) {
                    ForEach(Array(stride(from: 0, to: bots.count, by: 2)), id: \.self) { i in
                        HStack(spacing: 1) {
                            ForEach(bots[i..<min(i + 2, bots.count)]) { AvatarView(id: $0.avatarId, accessory: $0.avatarAccessoryId, size: one) }
                        }
                    }
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A few bots' faces side by side, a little overlapped.
struct FaceStack: View {
    let bots: [Project]
    var size: CGFloat = 20

    var body: some View {
        HStack(spacing: -size * 0.25) {
            ForEach(bots.prefix(5)) { b in
                AvatarView(id: b.avatarId, accessory: b.avatarAccessoryId, size: size)
            }
        }
        .accessibilityHidden(true)
    }
}

/// One group in Search's results, like a bot's row: its faces, name, when, the last line, the yellow dot when a thread needs you,
/// and how many replies are new.
@MainActor
struct GroupRow: View {
    @Environment(AppStore.self) private var store
    let group: ChatGroup

    var body: some View {
        let _ = Redraws.note("GroupRow")
        let slice = store.index.group(group.id)
        let unread = slice.unread
        let needs = slice.needs
        let working = slice.working
        HStack(spacing: HomeRowLook.gap) {
            GroupFace(group: group, size: HomeRowLook.face)
                // With the Mac out of reach nothing is known to be running, as on a crew member's row.
                .overlay(alignment: .bottomTrailing) { if working, store.reach != .down { RunningDot(size: HomeRowLook.face) } }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(group.name).font(.body.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(Words.when(group.lastActivity)).font(.caption).foregroundStyle(unread > 0 ? Theme.ink2 : Theme.ink4)
                }
                HStack(spacing: 8) {
                    Text(line)
                        .font(.subheadline)
                        .foregroundStyle(unread > 0 ? Theme.ink : Theme.ink3)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if needs { NeedsDot() }
                    if unread > 0 { UnreadBadge(count: unread) }
                }
            }
        }
        .padding(.horizontal, HomeRowLook.side)
        .padding(.vertical, HomeRowLook.vertical)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(group.name), group\(needs ? ", needs you" : "")\(unread > 0 ? ", \(unread) new" : ""). \(line)")
    }

    private var line: String {
        if !group.lastLine.isEmpty { return ReplyWords.line(group.lastLine) }
        if let about = group.about, !about.isEmpty { return about }
        let n = group.members.count
        return n == 1 ? "1 crew member" : "\(n) crew members"
    }
}

/// A group, like a team chat: every post you made, oldest at the top and newest at the bottom, each with where its
/// thread stands and who replied. A tap opens the thread; posting keeps you here.
@MainActor
struct GroupView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(Side.self) private var side: Side?
    let id: String
    /// Made under another screen: a notification opens a thread on top of its group, both in one go.
    var covered = false
    /// The chat you are in, with the sidebar's button at its top left (ProjectView.root).
    var root = false
    @State private var settings = false
    @State private var deleting = false
    @State private var names = Kept<[String]>()
    /// The post opened from Search, marked for a moment.
    @State private var found: String?

    var body: some View {
        if let group = store.group(id) {
            content(group)
        } else {
            Gone(what: "This group was removed").onAppear { if root { side?.gone(id) } }
        }
    }

    private func content(_ group: ChatGroup) -> some View {
        let _ = Redraws.note("GroupView")
        let members = store.members(group)
        let posts = store.index.group(id).posts
        let unread = store.index.group(id).unread
        let draftKey = "g:" + id
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if posts.isEmpty {
                        VStack(spacing: 12) {
                            FaceStack(bots: members, size: 44)
                            Text("Post what you need. \(group.name) works out which crew member does what, and they work on it together in a thread. Type @ and a name to ask one crew member.")
                                .font(.callout)
                                .foregroundStyle(Theme.ink2)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 12)
                        .padding(.top, 48)
                    }
                    ForEach(Array(posts.enumerated()), id: \.element.id) { i, th in
                        let stamped = i == 0 || th.createdAt - posts[i - 1].createdAt >= 3_600_000
                        if stamped {
                            Text(Stamp.label(Date(timeIntervalSince1970: th.createdAt / 1000)))
                                .font(.caption)
                                .foregroundStyle(Theme.ink3)
                                .frame(maxWidth: .infinity)
                        }
                        NavigationLink(value: Route.thread(th.id)) { GroupPost(threadId: th.id, group: group) }
                            .buttonStyle(CardPress(radius: 14))
                            .background {
                                // Neutral, since yellow means "needs you".
                                if found == th.id {
                                    RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Theme.ink3, lineWidth: 2).padding(-4)
                                }
                            }
                            .id(th.id)
                            // Same as your messages in a bot's chat: Copy, and Quote into the group's message box.
                            .contextMenu {
                                let slice = store.index.thread(th.id)
                                let text = slice.messages.first { $0.threadId == th.id && $0.role == "user" }?.text ?? slice.thread?.title ?? ""
                                Button("Copy", systemImage: "doc.on.doc") { store.copy(text) }
                                Button("Quote in reply", systemImage: "quote.opening") { store.quote(text, into: draftKey) }
                            }
                    }
                    SendingRows(key: draftKey, style: .post)
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .noScrollToTop()
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: posts.count) { withAnimation(.snappy) { proxy.scrollTo("end", anchor: .bottom) } }
            // Opened from Search at a post: to it, marked for a moment.
            .onAppear {
                guard let focus = store.focusMessage, posts.contains(where: { $0.id == focus }) else { return }
                store.focusMessage = nil
                found = focus
                Task { @MainActor in
                    proxy.scrollTo(focus, anchor: .center)
                    try? await Task.sleep(for: .milliseconds(100))
                    proxy.scrollTo(focus, anchor: .center)
                    try? await Task.sleep(for: .seconds(2))
                    withAnimation(.easeOut(duration: 0.6)) { found = nil }
                }
            }
        }
        .environment(\.mentionNames, names.keep(Groups.tagNames(members.map(\.name))))
        .screenBackground()
        .topFade()
        .navigationTitle(group.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if root { ToolbarItem(placement: .topBarLeading) { SideButton(chat: id) } }
            ToolbarItem(placement: .principal) {
                NamePill(title: group.name, spoken: "\(group.name), group settings", chat: root ? id : nil) {
                    GroupFace(group: group, size: 28)
                } action: {
                    settings = true
                }
            }
            .ownBackground()
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Group settings", systemImage: "gearshape") { settings = true }
                    Button("Delete group", systemImage: "trash", role: .destructive) { deleting = true }
                } label: {
                    MoreIcon()
                }
                .accessibilityLabel("More")
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                AsleepLine()
                // Posting starts a thread and keeps you here, as in a team chat: the post shows at the bottom.
                Composer(placeholder: ComposerWords.group, draftKey: draftKey, projectId: group.id, mentions: members, mentionModels: Dictionary(uniqueKeysWithValues: members.map { ($0.id, Groups.model(of: $0, tasks: [])) })) { text, files in
                    await store.post(in: group, text, files: files, models: store.tapsToSend(draftKey, text: text, bots: members)) != nil
                }
                .equatable()
            }
            .dockBackdrop()
        }
        .sheet(isPresented: $settings) { GroupSheet(group: group) { _ in } }
        .confirmationDialog("Delete \u{201C}\(group.name)\u{201D}?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task { @MainActor in if await store.delete(group: group) { dismiss() } }
            }
        } message: {
            Text("Its threads are deleted. The crew stays, with the tasks they ran.")
        }
        // Not onAppear: under a thread a notification opened, the group "appears" without being seen (onShowing).
        .onShowing(under: covered) { on in
            if on {
                store.seen(group: group)
                store.onScreen = "p:" + id
            } else if store.onScreen == "p:" + id {
                store.onScreen = nil
            }
        }
        .onChange(of: unread) { store.seen(group: group) }
    }
}

/// One post in a group, as on the Mac: you, what you wrote, a filled status pill with count pills for what the bots
/// made (and a waiting bot's question), then "3 replies" with the bots' faces. Your post is the thread.
@MainActor
struct GroupPost: View {
    @Environment(AppStore.self) private var store
    @Environment(\.mentionNames) private var mentionNames
    let threadId: String
    let group: ChatGroup

    var body: some View {
        // Its own thread's part of the state: a post redraws only when its thread changed.
        let slice = store.index.thread(threadId)
        if let thread = slice.thread { post(thread, slice) }
    }

    private func post(_ thread: GroupThread, _ slice: StateIndex.ThreadSlice) -> some View {
        Redraws.note("GroupPost")
        let status = Groups.status(thread, slice.tasks)
        let msgs = Groups.messages(thread, slice.messages)
        let first = msgs.first { $0.role == "user" }
        let said = msgs.filter { $0.role == "assistant" && !$0.isProgressNote && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let bots = store.bots(in: threadId)
        let tasks = slice.tasks
        let asking = tasks.first { $0.status == "needs" }
        let counts = counts(tasks, slice)
        let fresh = slice.unread
        let text = first.map(\.text) ?? thread.title
        let question: String? = status == "needs" ? ReplyWords.line(asking?.question?.text ?? thread.question?.text ?? "Waiting on you") : nil
        return VStack(alignment: .trailing, spacing: 6) {
            let files = first?.attachments ?? []
            if !files.isEmpty {
                Label(files.count == 1 ? files[0].name : "\(files.count) files", systemImage: "paperclip")
                    .font(.footnote)
                    .foregroundStyle(Theme.ink2)
                    .lineLimit(1)
            }
            Text(MentionTags.tag(AttributedString(text), names: mentionNames, onInk: true))
                .font(.callout)
                .foregroundStyle(Theme.onInk)
                .lineLimit(6)
                .multilineTextAlignment(.leading)
                .padding(.horizontal, 15)
                .padding(.vertical, 10)
                .background(Theme.ink, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            // Thread status, count pills and replies docked directly under your bubble with a quiet 2pt right rail (owner's pick, 2026-12-03).
            VStack(alignment: .trailing, spacing: 6) {
                if let question {
                    HStack(spacing: 6) {
                        Text(question).font(.subheadline).foregroundStyle(Theme.ink).lineLimit(1)
                        StatusChip(status: status, filled: true)
                    }
                }
                CountPills(counts: counts, status: question == nil ? status : nil, trailing: true)
                RepliesLine(bots: bots, replies: said.count, lastAt: said.last?.at ?? 0, fresh: fresh, trailing: true)
            }
            .padding(.trailing, 10)
            .overlay(alignment: .trailing) {
                Capsule().fill(Theme.edge.opacity(0.85)).frame(width: 2)
            }
            .padding(.trailing, 4)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: \(ReplyWords.line(text)). \(Words.status(status)). \(question.map { "\($0). " } ?? "")\(said.count) \(said.count == 1 ? "reply" : "replies")")
        .accessibilityHint("Opens the thread")
    }

    private func counts(_ tasks: [AgentTask], _ slice: StateIndex.ThreadSlice) -> WorkCounts {
        var c = WorkCounts.of(tasks: tasks, messages: slice.messages, prs: slice.prs)
        // Only while a bot is really on its computer, not just at work with one.
        if let w = tasks.first(where: { Groups.usingComputer($0) }), let b = store.project(w.projectId), b.hasSandbox { c.computer = "Computer" }
        return c
    }
}

/// Hands back the value it was given last time while the new one is equal to it, so what is passed down a screen
/// stays the very same value and nothing below draws again for it.
final class Kept<T: Equatable> {
    private var last: T?
    func keep(_ new: T) -> T {
        if let last, last == new { return last }
        last = new
        return new
    }
}

extension EnvironmentValues {
    /// In a group and its threads: the bots' names, so "@Name" shows as an orange tag. Empty everywhere else.
    @Entry var mentionNames: [String] = []
}

/// "@Name" in group posts and thread messages: the motto's orange, semibold (inverted inside your ink bubble).
enum MentionTags {
    static func tag(_ s: AttributedString, names: [String], onInk: Bool = false) -> AttributedString {
        guard !names.isEmpty else { return s }
        let spans = Groups.mentionSpans(String(s.characters), names: names)
        guard !spans.isEmpty else { return s }
        var out = s
        for span in spans {
            guard let r = Range(span.range, in: out) else { continue }
            out[r].foregroundColor = onInk ? Theme.mottoOnInk : Theme.motto
            out[r].inlinePresentationIntent = .stronglyEmphasized
        }
        return out
    }
}

/// Over the message box while you type "@" and part of a name: the group's bots that match, with what each is doing.
/// A tap puts "@Full Name " in the box.
@MainActor
struct MentionSuggestions: View {
    @Environment(AppStore.self) private var store
    let bots: [Project]
    /// The model each bot is on, by id, on the right of its row.
    var models: [String: ModelStamp] = [:]
    /// Shows "@all" first, to wake every bot in the group.
    var everyone = false
    var pickEveryone: () -> Void = {}
    let pick: (Project) -> Void
    /// How many bots "@all" wakes.
    var allCount = 0
    private static let row: CGFloat = 50

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        Group {
            if bots.count + (everyone ? 1 : 0) > 4 {
                ScrollView { rows }.frame(height: Self.row * 4.5)
            } else {
                rows
            }
        }
        .background(Theme.bg, in: shape)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Theme.line) }
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Crew members to mention")
    }

    private var rows: some View {
        VStack(spacing: 0) {
            if everyone {
                Button { pickEveryone() } label: {
                    HStack(spacing: 10) {
                        Text("@").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink2)
                            .frame(width: 30, height: 30)
                            .background(Theme.raised, in: Circle())
                        VStack(alignment: .leading, spacing: 1) {
                            Text("all").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                            Text("Wakes all \(allCount) crew members in the group").font(.caption).foregroundStyle(Theme.ink3).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: Self.row)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("all, every crew member in the group")
                .accessibilityHint("Puts @all in your message")
            }
            ForEach(bots) { b in
                let busy = store.busy(b)
                Button { pick(b) } label: {
                    HStack(spacing: 10) {
                        AvatarView(id: b.avatarId, accessory: b.avatarAccessoryId, size: 30)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(b.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                            Text(busy ? "Working" : "Idle").font(.caption).foregroundStyle(busy ? Theme.work : Theme.ink3).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        if let m = models[b.id] { ModelTag(stamp: m).font(.caption).foregroundStyle(Theme.ink2) }
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: Self.row)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(b.name), \(busy ? "working" : "idle")")
                .accessibilityHint("Puts @\(b.name) in your message")
            }
        }
    }
}

/// Who said it, on the left: a bot's face and name, or the group's own, over what it said.
@MainActor
struct Speaker<Content: View>: View {
    let bot: Project?
    let group: ChatGroup
    var note: String? = nil
    /// The AI that wrote this reply: its logo goes by the name, and a tap shows the model.
    var model: ModelStamp? = nil
    var onModel: (() -> Void)? = nil
    /// Consecutive message from the same bot: hides repeated face & name while keeping the left gutter aligned.
    var grouped = false
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            if grouped {
                Color.clear.frame(width: 28, height: 1)
            } else if let bot {
                AvatarView(id: bot.avatarId, accessory: bot.avatarAccessoryId, size: 28)
            } else {
                GroupFace(group: group, size: 28)
            }
            VStack(alignment: .leading, spacing: 4) {
                if !grouped {
                    HStack(spacing: 5) {
                        Text(bot?.name ?? group.name).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink)
                        if let model {
                            Button { onModel?() } label: {
                                // A 44 pt target that takes no more room in the line than the mark (P25).
                                AgentMark(id: model.agent, size: 13)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .padding(.horizontal, -15)
                            .padding(.vertical, -12)
                            .accessibilityLabel("Written with \(Words.agent(model.agent)). Model details")
                        }
                        if let note { Text(note).font(.footnote).foregroundStyle(Theme.ink3) }
                    }
                    .lineLimit(1)
                }
                content
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The group's plan: one line per step with its owner's face, the step, and how far it got.
@MainActor
struct PlanCard: View {
    @Environment(AppStore.self) private var store
    let thread: GroupThread

    var body: some View {
        let plan = thread.plan ?? []
        VStack(alignment: .leading, spacing: 0) {
            (Text("Plan").fontWeight(.semibold) + Text(" · one owner per step").foregroundColor(Theme.ink3))
                .font(.footnote)
                .padding(.horizontal, 14)
                .padding(.top, 12)
                .padding(.bottom, 4)
            ForEach(plan) { item in
                // A step's task stays hidden: what it does shows in the thread, so the row doesn't open anything.
                row(item, plan: plan, task: item.taskId.flatMap { store.task($0) })
            }
        }
        .padding(.bottom, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func row(_ item: PlanItem, plan: [PlanItem], task: AgentTask?) -> some View {
        let bot = store.project(item.botId)
        let note = Groups.planNote(item, plan: plan, task: task, projects: store.live.projects)
        let status = task?.status ?? (item.state == "done" ? "done" : nil)
        return HStack(spacing: 10) {
            if let bot { AvatarView(id: bot.avatarId, accessory: bot.avatarAccessoryId, size: 24) } else { Circle().fill(Theme.hover).frame(width: 24, height: 24) }
            VStack(alignment: .leading, spacing: 2) {
                Text(item.text).font(.subheadline).foregroundStyle(Theme.ink).multilineTextAlignment(.leading)
                Text([bot?.name ?? "A crew member", note].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(note == "waiting on you" ? Theme.sigInk : Theme.ink3)
            }
            Spacer(minLength: 0)
            if let status {
                StatusIcon(status: status)
            } else {
                Circle().strokeBorder(Theme.ink3, lineWidth: 1.5).frame(width: 8, height: 8).frame(width: 18, height: 18)
                    .accessibilityLabel("Not started")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}

/// The group's own question in a thread: keep going after the step limit, or stop here.
@MainActor
struct GroupQuestion: View {
    @Environment(AppStore.self) private var store
    let thread: GroupThread
    let question: ThreadQuestion
    @State private var sending: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(question.text).font(.callout.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                ForEach(Array(question.options.enumerated()), id: \.offset) { i, option in
                    Button {
                        sending = option
                        Task { @MainActor in
                            // Locked until the question leaves the thread (or a while): a second tap answered again.
                            if await store.answer(thread: thread, option) {
                                try? await Task.sleep(for: .seconds(PendingAnswers.staleAfter))
                            }
                            sending = nil
                        }
                    } label: {
                        if sending == option { ProgressView().tint(i == 0 ? Theme.onInk : Theme.ink) } else { Text(option) }
                    }
                    .buttonStyle(InkButton(quiet: i > 0, wide: true))
                }
            }
            .disabled(sending != nil)
        }
        .padding(14)
        .foregroundStyle(Theme.sigInk)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

/// Someone at work in a thread: their face, the typing dots, and what they're doing.
struct LiveLine: View {
    let bot: Project?
    let group: ChatGroup
    let label: String

    var body: some View {
        HStack(spacing: 8) {
            if let bot { AvatarView(id: bot.avatarId, accessory: bot.avatarAccessoryId, size: 28) } else { GroupFace(group: group, size: 28) }
            TypingDots()
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .background(Theme.raised, in: Capsule())
            Text(label).font(.subheadline).foregroundStyle(Theme.ink2).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}

/// New group, and Group settings: a name, what it's for, and which bots are in it (at least one).
@MainActor
struct GroupSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let group: ChatGroup?
    /// Called with the group's id once it is saved, so Home can open a new one.
    var saved: (String) -> Void
    @State private var name: String
    @State private var about: String
    @State private var members: [String]
    @State private var busy = false
    @FocusState private var onName: Bool

    init(group: ChatGroup? = nil, saved: @escaping (String) -> Void) {
        self.group = group
        self.saved = saved
        _name = State(initialValue: group?.name ?? "")
        _about = State(initialValue: group?.about ?? "")
        _members = State(initialValue: group?.members ?? [])
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let bots = store.projects
        let picked = members.filter { id in bots.contains { $0.id == id } }
        NavigationStack {
            Form {
                Section {
                    TextField("Surfers team", text: $name)
                        .focused($onName)
                        .submitLabel(.done)
                } header: { FormHead("Name") }
                .listRowBackground(Theme.raised)
                Section {
                    TextField("Building and launching Surfers", text: $about, axis: .vertical)
                        .lineLimit(1...4)
                } header: { FormHead("What's it for?", trailing: "Optional") }
                .listRowBackground(Theme.raised)
                Section {
                    if bots.isEmpty {
                        Text("Add a crew member first, then put it in a group.").foregroundStyle(Theme.ink3)
                    }
                    ForEach(bots) { b in
                        let on = members.contains(b.id)
                        Button {
                            if on { members.removeAll { $0 == b.id } } else { members.append(b.id) }
                        } label: {
                            HStack(spacing: 12) {
                                AvatarView(id: b.avatarId, accessory: b.avatarAccessoryId, size: 32)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(b.name).foregroundStyle(Theme.ink)
                                    Text(line(of: b)).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                                }
                                Spacer(minLength: 8)
                                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                    .font(.title3)
                                    .foregroundStyle(on ? Theme.ink : Theme.ink3)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                } header: {
                    FormHead("Who's in it", trailing: picked.isEmpty ? "Pick at least one" : picked.count == 1 ? "1 crew member" : "\(picked.count) crew members")
                }
                .listRowBackground(Theme.raised)
            }
            .paperForm()
            .navigationTitle(group == nil ? "New group" : "Group settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button(group == nil ? "Create" : "Save") { save(picked) }
                            .disabled(trimmed.isEmpty || picked.isEmpty)
                    }
                }
            }
            .onAppear { if group == nil { onName = true } }
        }
        .tint(Theme.ink)
        .notices()
        .interactiveDismissDisabled(busy || (group == nil && (!trimmed.isEmpty || !members.isEmpty)))
    }

    private func line(of b: Project) -> String {
        if let job = b.job, !job.isEmpty { return ReplyWords.line(job) }
        let folders = b.folders ?? []
        return folders.isEmpty ? "No job written yet" : folders.map(\.name).joined(separator: ", ")
    }

    private func save(_ picked: [String]) {
        busy = true
        Task { @MainActor in
            let out = await store.saveGroup(group, name: trimmed, about: about.trimmingCharacters(in: .whitespacesAndNewlines), members: picked)
            busy = false
            if let out {
                dismiss()
                saved(out.id)
            }
        }
    }
}
