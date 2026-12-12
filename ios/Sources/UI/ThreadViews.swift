import SwiftUI

// One thread of a group, settled in place like a team chat: your post, the group's plan, the bots' replies, and under
// each reply what that bot's hidden task made (pages, pictures, forms, pull requests, next steps). The task itself is
// never shown and never opened: questions, the computer and progress are all here. Same rules as the Mac's
// threadLayout and threadNext (Groups.layout and Groups.next).

/// One thread: your message, the group's plan, the bots' replies with what they made, and what waits on you at the bottom.
///
/// It stays smooth while its bots work because it reads one thing: the thread's look (ThreadLook), which the index
/// works out off the main thread and hands over only when something the screen shows changed. Reading the thread's
/// messages and tasks here drew the screen again from the top on every step of a bot, and SwiftUI then walked every
/// row of a long thread, about 12 ms a step, even with each row left as it was. What a working bot is doing right
/// now is its own small view (WorkingBot), so a step redraws that one line.
@MainActor
struct ThreadView: View {
    @Environment(AppStore.self) private var store
    let id: String
    /// Bumped when a bot's "using the computer" runs out, so "Using …" and the live dot go away by themselves.
    @State private var computerTick = 0
    /// False on the first frame of a longer thread so push animation starts immediately while replies pre-warm off main thread.
    @State private var ready = false

    var body: some View {
        if let look = store.threadLook(id) {
            content(look)
        } else {
            Gone(what: "This thread was removed")
        }
    }

    private func content(_ look: ThreadLook) -> some View {
        let _ = Redraws.note("ThreadView")
        let unread = store.index.thread(id).unread
        let showNow = ready || look.msgs.count <= 2
        let computerExpiry = look.computerExpiry()
        return ThreadScreen(look: look, showNow: showNow, tick: computerTick)
            .equatable()
            .task(id: showNow ? "" : id) {
                guard !showNow else { return }
                let raw = store.index.thread(id).messages
                let names = look.mentionNames
                await Task.detached(priority: .userInitiated) {
                    ReplyCache.shared.prewarm(raw[...], mentionNames: names)
                }.value
                ready = true
            }
            .task(id: computerExpiry) {
                guard let computerExpiry else { return }
                let wait = max(0, computerExpiry - Date().timeIntervalSince1970 * 1000) + 50
                try? await Task.sleep(for: .milliseconds(Int(wait)))
                if !Task.isCancelled { computerTick += 1 }
            }
            .onChange(of: unread) { store.seen(thread: look.thread) }
    }

    /// Under a reply, lined up with its bubbles (past the 28pt face and its gap).
    static let indent: CGFloat = 36
}

/// A thread's screen, drawn from its look.
@MainActor
struct ThreadScreen: View, Equatable {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let look: ThreadLook
    /// False while a longer thread's replies are read off the main thread, as it opens.
    let showNow: Bool
    /// Changes when a bot's "using the computer" runs out.
    let tick: Int
    @State private var settings = false
    /// The sandboxes' names on the Mac, by "local:<id>", for "Using …".
    @State private var computerNames: [String: String] = [:]
    /// The first reply drawn. Older ones come in a page at a time as you scroll up, as in a crew chat (ChatWindow):
    /// a long thread drew every reply at once when it opened.
    @State private var firstShown: String?
    /// The end is in view: only then do new replies keep it in view (or when you sent one), as in a crew chat.
    @State private var atEnd = true
    @State private var away = false
    @State private var jumpTrigger = 0
    @State private var opening = true
    @State private var growingUp = false
    @State private var nearTop = false
    @State private var idle = true
    @State private var older = Older()
    /// The reply opened from Search, marked for a moment; the thread then opens there instead of at the end.
    @State private var found: String?
    @State private var focused = false

    /// Kept out of SwiftUI's state, so it doesn't redraw the thread.
    private final class Older { var loading = false }

    private static func first(_ id: String?, in msgs: [Message]) -> Int {
        guard !msgs.isEmpty else { return 0 }
        return id.flatMap { id in msgs.firstIndex { $0.id == id } } ?? ChatWindow.split(msgs)
    }

    /// Adds the next older page above, its replies read off the main thread first, while the top is still close.
    private func loadOlder() async {
        guard !older.loading else { return }
        older.loading = true
        defer { older.loading = false }
        let msgs = look.msgs
        let names = look.mentionNames
        while nearTop, idle, !Task.isCancelled {
            let first = Self.first(firstShown, in: msgs)
            guard first > 0 else { return }
            let next = ChatWindow.split(msgs, end: first, chars: ChatWindow.pageful)
            let page = msgs[next..<first]
            await Task.detached(priority: .userInitiated) { ReplyCache.shared.prewarm(page, mentionNames: names) }.value
            guard nearTop, idle, !Task.isCancelled else { return }
            growingUp = true
            try? await Task.sleep(for: .milliseconds(16))
            firstShown = msgs[next].id
            try? await Task.sleep(for: .milliseconds(80))
            growingUp = false
        }
    }

    nonisolated static func == (a: ThreadScreen, b: ThreadScreen) -> Bool {
        MainActor.assumeIsolated { a.look == b.look && a.showNow == b.showNow && a.tick == b.tick }
    }

    var body: some View {
        let _ = Redraws.note("ThreadScreen")
        let th = look.thread
        let group = look.group
        let status = look.status
        let members = look.members
        let draftKey = "th:" + th.id
        let extras = look.under.values.reduce(0) { $0 + $1.extras.count } + look.tail.reduce(0) { $0 + $1.bit.extras.count }
        let mine = store.sending(in: draftKey).count
        let count = look.msgs.count + extras + look.asking.count + (th.question == nil ? 0 : 1) + look.working.count + (th.coordBusy == true ? 1 : 0) + mine
        // Your own message going in follows; anything else only while you are at the end.
        let newest = mine > 0 ? "user" : look.msgs.last?.role
        let first = Self.first(firstShown, in: look.msgs)
        ScrollViewReader { proxy in
            ScrollView {
                if !showNow {
                    Color.clear.frame(height: 1)
                } else {
                VStack(alignment: .leading, spacing: 20) {
                    Color.clear.frame(height: 1)
                        .onGeometryChange(for: Bool.self) {
                            $0.frame(in: .scrollView).minY > -ChatWindow.ahead * ($0.bounds(of: .scrollView)?.height ?? 0)
                        } action: { nearTop = $0 }
                    if first > 0 { OlderDots() }
                    ThreadRows(msgs: look.msgs, from: first, under: look.under, version: look.version, older: look.older, thread: th, group: group, quoteKey: draftKey, found: found)
                        .equatable()
                    ForEach(look.tail.indices, id: \.self) { i in
                        let t = look.tail[i]
                        Speaker(bot: store.project(t.botId), group: group) {
                            ThreadBits(bit: t.bit, thread: th, marks: ThreadMarks(t.bit, version: look.version, older: look.older))
                        }
                    }
                    ForEach(look.asking) { t in
                        Speaker(bot: store.project(t.projectId), group: group, note: "asks you") {
                            if t.question?.kind == "form", let formId = t.question?.formId, let form = store.form(formId), form.form != nil {
                                // The form itself, right here, instead of a button that opens the task.
                                FormChatCard(message: form)
                                    .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.signal, lineWidth: 1.5) }
                            } else {
                                QuestionBody(task: t, onYellow: true)
                                    .padding(14)
                                    .foregroundStyle(Theme.sigInk)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                            }
                        }
                    }
                    SendingRows(key: draftKey, style: .thread)
                    if let q = th.question {
                        Speaker(bot: nil, group: group) { GroupQuestion(thread: th, question: q) }
                    }
                    if th.coordBusy == true {
                        LiveLine(bot: nil, group: group, label: "Picking who answers")
                    }
                    ForEach(look.working, id: \.self) { id in
                        WorkingBot(taskId: id, group: group, computerNames: computerNames, tick: tick)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 16)
                .noScrollToTop()
                }
            }
            .overlay {
                if !showNow {
                    ProgressView().controlSize(.regular).tint(Theme.ink3)
                }
            }
            .modifier(ChatAnchor(
                atEnd: atEnd,
                opening: opening,
                growingUp: growingUp,
                idle: idle,
                jumpTrigger: jumpTrigger,
                scrolling: { idle = !$0 },
                onPosition: { isEnd, isAway in
                    if atEnd != isEnd { atEnd = isEnd }
                    if away != isAway { away = isAway }
                }
            ))
            .overlay(alignment: .bottom) {
                if away {
                    JumpDownButton {
                        if #available(iOS 18.0, *) {
                            jumpTrigger += 1
                        } else {
                            withAnimation(.snappy) { proxy.scrollTo("end", anchor: .bottom) }
                        }
                    }
                    .padding(.bottom, 22)
                    .transition(.opacity.combined(with: .scale(scale: 0.85)))
                }
            }
            .animation(.snappy(duration: 0.2), value: away)
            .scrollDismissesKeyboard(.interactively)
            // Reading further up isn't pulled down while bots reply (P17).
            .onChange(of: count) {
                guard ChatFollow.follows(atEnd: atEnd, newest: newest) else { return }
                withAnimation(.snappy) { proxy.scrollTo("end", anchor: .bottom) }
            }
            .task {
                try? await Task.sleep(for: .seconds(0.4))
                opening = false
            }
            .onChange(of: nearTop && idle && !opening) { _, go in
                if go { Task { await loadOlder() } }
            }
            // Opened from Search: to the reply picked, drawn from a little above it, marked for a moment.
            .onChange(of: showNow, initial: true) { _, shown in
                guard shown, let focus = store.focusMessage, let at = look.msgs.firstIndex(where: { $0.id == focus }) else { return }
                store.focusMessage = nil
                focused = true
                found = focus
                opening = false
                atEnd = false
                if at < first { firstShown = look.msgs[max(0, at - 3)].id }
                Task { @MainActor in
                    proxy.scrollTo(focus, anchor: .center)
                    try? await Task.sleep(for: .milliseconds(150))
                    proxy.scrollTo(focus, anchor: .center)
                    try? await Task.sleep(for: .seconds(2))
                    withAnimation(.easeOut(duration: 0.6)) { found = nil }
                }
            }
            // Once more after the first layout, when the pills and the message box have taken their room at the bottom.
            .task(id: th.id) {
                try? await Task.sleep(for: .milliseconds(150))
                if !focused { proxy.scrollTo("end", anchor: .bottom) }
            }
        }
        .environment(\.mentionNames, look.mentionNames)
        .screenBackground()
        .topFade()
        .navigationTitle(th.title)
        .navigationBarTitleDisplayMode(.inline)
        // As in a task: back is an arrow and the group's faces; the pill in the middle is the thread and its status.
        .navigationBarBackButtonHidden(true)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { dismiss() } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left").font(.body.weight(.semibold))
                        GroupFace(group: group, size: 26)
                    }
                    .foregroundStyle(Theme.ink)
                }
                .accessibilityLabel("Back to \(group.name)")
            }
            ToolbarItem(placement: .principal) {
                NamePill(title: th.title, status: status)
                    .accessibilityLabel("\(th.title), \(Words.status(status))")
            }
            .ownBackground()
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if status == "working" {
                        Button("Stop this thread", systemImage: "stop.circle") {
                            store.notice = "Stopping…"
                            Task { @MainActor in await store.stop(thread: th) }
                        }
                    }
                    if status != "done" {
                        Button("Mark as resolved", systemImage: "checkmark.circle") {
                            store.notice = "Resolving…"
                            Task { @MainActor in await store.resolve(thread: th) }
                        }
                    }
                    Button("Group settings", systemImage: "gearshape") { settings = true }
                } label: {
                    CentredSymbol("ellipsis.circle", size: 17)
                }
                .accessibilityLabel("More")
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                ThreadPills(
                    thread: th,
                    group: group,
                    made: look.made,
                    prs: look.prs,
                    computers: look.computers,
                    computerLive: look.computerLive(),
                    progress: look.total > 0 ? (look.done, look.total) : nil
                )
                Composer(
                    placeholder: ComposerWords.thread,
                    draftKey: draftKey,
                    // A group keeps its own files and gives them to the bots that pick up the thread.
                    projectId: group.id,
                    busy: status == "working",
                    onStop: { await store.stop(thread: th) },
                    mentions: members,
                    mentionModels: look.mentionModels,
                    send: { text, files in await store.reply(in: th, text, files: files, models: store.tapsToSend(draftKey, text: text, bots: members)) }
                )
                .equatable()
            }
            .dockBackdrop()
        }
        .sheet(isPresented: $settings) { GroupSheet(group: group) { _ in } }
        .task(id: look.computers.compactMap(\.computer).joined(separator: ",")) { await loadComputerNames(look.computers) }
        .onShowing { on in
            if on {
                store.seen(thread: th)
                store.onScreen = "p:" + group.id
            } else if store.onScreen == "p:" + group.id {
                // The group underneath shows again just after and says so itself.
                store.onScreen = nil
            }
        }
    }

    private func loadComputerNames(_ bots: [Project]) async {
        guard !bots.isEmpty, let api = store.api, let all = try? await api.get("/api/computers", as: ComputersView.self) else { return }
        computerNames = Dictionary(all.local.map { ("local:" + $0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
    }
}

/// A bot at work in a thread: what it is doing right now, and its computer while it is on it. It reads its own task,
/// so each step of the bot redraws this line and nothing else.
@MainActor
struct WorkingBot: View {
    @Environment(AppStore.self) private var store
    let taskId: String
    let group: ChatGroup
    let computerNames: [String: String]
    /// Changes when a bot's "using the computer" runs out.
    let tick: Int

    var body: some View {
        let _ = Redraws.note("WorkingBot")
        if let t = store.task(taskId) {
            let b = store.project(t.projectId)
            VStack(alignment: .leading, spacing: 8) {
                LiveLine(bot: b, group: group, label: "\(b?.name ?? "A crew member"): \(t.appStep.map { $0 + "…" } ?? ReplyWords.line(t.line.isEmpty ? "Working" : t.line))")
                if let b, b.hasSandbox, let computer = b.computer, Groups.usingComputer(t) {
                    ComputerCard(bot: b, name: computerNames[computer])
                        .padding(.leading, ThreadView.indent)
                }
            }
        }
    }
}

/// Which version each artifact under a reply is, and which are shown again further down: only what one row needs
/// from the thread's layout, so a new artifact elsewhere leaves the row as it is.
struct ThreadMarks: Equatable {
    var version: [String: Int] = [:]
    var older: Set<String> = []

    init(_ bit: ThreadPlace.Bit?, _ layout: Groups.Layout) {
        self.init(bit, version: layout.version, older: layout.older)
    }

    init(_ bit: ThreadPlace.Bit?, version all: [String: Int], older allOlder: Set<String>) {
        for m in bit?.extras ?? [] {
            if let v = all[m.id] { version[m.id] = v }
            if allOlder.contains(m.id) { older.insert(m.id) }
        }
    }
}

/// The messages of a thread, as rows. Left alone while only something else on the screen changed, like the line that
/// says what a bot is doing now: checking 200 rows one by one on every step of a bot took about 12 ms a time.
@MainActor
struct ThreadRows: View, Equatable {
    let msgs: [Message]
    /// The first one drawn: older ones come in pages as you scroll up.
    var from = 0
    let under: [String: ThreadPlace.Bit]
    let version: [String: Int]
    let older: Set<String>
    let thread: GroupThread
    let group: ChatGroup
    let quoteKey: String
    /// The reply opened from Search, marked for a moment.
    var found: String? = nil

    var body: some View {
        let _ = Redraws.note("ThreadRows")
        // Each bot's latest reply, found once rather than by looking through the thread again for every row.
        var latestOf: [String: String] = [:]
        for m in msgs where m.role == "assistant" { if let b = m.botId { latestOf[b] = m.id } }
        let groupedIds = Self.groupedIds(msgs: msgs, from: from, under: under)
        return ForEach(Array(msgs.enumerated().dropFirst(from)), id: \.element.id) { i, m in
            let stamp = Stamp.before(msgs, i)
            if let stamp {
                Text(stamp).font(.caption).foregroundStyle(Theme.ink3).frame(maxWidth: .infinity)
            }
            let bit = under[m.id]
            let isGrouped = groupedIds.contains(m.id)
            ThreadRow(message: m, thread: thread, group: group, quoteKey: quoteKey, pickable: Groups.choiceOpen(m, in: msgs), latest: m.botId.map { latestOf[$0] == m.id } ?? false, grouped: isGrouped, bit: bit, marks: ThreadMarks(bit, version: version, older: older))
                .equatable()
                .padding(.top, isGrouped ? -14 : 0)
                .background {
                    // Neutral, since yellow means "needs you".
                    if found == m.id {
                        RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Theme.ink3, lineWidth: 2).padding(-6)
                    }
                }
                .id(m.id)
        }
    }

    private static func groupedIds(msgs: [Message], from: Int, under: [String: ThreadPlace.Bit]) -> Set<String> {
        var out: Set<String> = []
        var prev: (bot: String, at: Double)?
        for i in from..<msgs.count {
            let m = msgs[i]
            if Stamp.before(msgs, i) != nil { prev = nil }
            if m.role == "assistant" {
                let who = m.botId ?? "__group__"
                if let p = prev, p.bot == who, m.at - p.at <= 10 * 60 * 1000 {
                    out.insert(m.id)
                }
                let hasTail = under[m.id].map { !$0.isEmpty } ?? false
                prev = hasTail ? nil : (who, out.contains(m.id) ? (prev?.at ?? m.at) : m.at)
            } else {
                prev = nil
            }
        }
        return out
    }

    nonisolated static func == (a: ThreadRows, b: ThreadRows) -> Bool {
        MainActor.assumeIsolated {
            a.msgs == b.msgs && a.from == b.from && a.under == b.under && a.version == b.version && a.older == b.older && a.quoteKey == b.quoteKey && a.found == b.found
                && ThreadRow.same(a.thread, b.thread) && ThreadRow.same(a.group, b.group)
        }
    }
}

/// One row of a thread: a message and what its bot's task made under it. It redraws only when what it shows
/// changed. Without it every reply redrew its markdown whenever any bot in the thread took a step: about 35 ms a
/// time on a long thread, felt as a stutter (the chat's SameRow does the same).
@MainActor
struct ThreadRow: View, Equatable {
    let message: Message
    let thread: GroupThread
    let group: ChatGroup
    let quoteKey: String
    let pickable: Bool
    let latest: Bool
    var grouped = false
    let bit: ThreadPlace.Bit?
    let marks: ThreadMarks

    var body: some View {
        let _ = Redraws.note("ThreadRow")
        let _ = Redraws.note("ThreadRow#" + message.id)
        VStack(alignment: .leading, spacing: 8) {
            ThreadItem(message: message, thread: thread, group: group, quoteKey: quoteKey, pickable: pickable, latest: latest, grouped: grouped)
            if let bit, !bit.isEmpty {
                ThreadBits(bit: bit, thread: thread, marks: marks)
                    .padding(.leading, ThreadView.indent)
            }
        }
    }

    /// The thread and group change with every step (last activity, last line), and a row only uses them to know
    /// where to send a tap, for the group's faces and name, and for the plan on the plan card.
    nonisolated static func == (a: ThreadRow, b: ThreadRow) -> Bool {
        MainActor.assumeIsolated {
            a.message == b.message && a.quoteKey == b.quoteKey && a.pickable == b.pickable && a.latest == b.latest && a.grouped == b.grouped
                && a.bit == b.bit && a.marks == b.marks && same(a.thread, b.thread) && same(a.group, b.group)
        }
    }

    nonisolated static func same(_ a: GroupThread, _ b: GroupThread) -> Bool { a.id == b.id && a.plan == b.plan }
    nonisolated static func same(_ a: ChatGroup, _ b: ChatGroup) -> Bool { a.id == b.id && a.name == b.name && a.members == b.members }
}

/// One message in a thread. Yours sit on the right as in any chat; the bots' and the group's on the left, under a
/// face and a name.
@MainActor
struct ThreadItem: View {
    @Environment(AppStore.self) private var store
    let message: Message
    let thread: GroupThread
    let group: ChatGroup
    let quoteKey: String
    /// Its choice card still takes taps: you haven't answered and its bot hasn't said more (Groups.choiceOpen).
    var pickable = false
    /// This is its bot's latest reply in the thread: its model sheet offers a change.
    var latest = false
    /// Consecutive reply from the same crew member: skips repeated face and name.
    var grouped = false
    @State private var showModel = false

    var body: some View {
        let bot = message.botId.flatMap { store.project($0) }
        switch message.role {
        case "assistant":
            Speaker(bot: bot, group: group, model: bot == nil ? nil : message.by, onModel: { showModel = true }, grouped: grouped) {
                // A pick goes to that bot, like a Next step: "@Bot the option".
                ReplyText(text: message.text, at: message.at, onPick: pickable ? { pick in
                    let words = bot.map { Groups.stepMessage($0.name, pick) } ?? pick
                    store.pick(pick, in: quoteKey, shown: words) { await store.reply(in: thread, words) }
                } : nil, quoteKey: quoteKey, groupedTop: grouped)
            }
            .sheet(isPresented: $showModel) {
                if let bot, let by = message.by {
                    ReplyModelSheet(by: by, bot: bot, thread: thread, latest: latest).notices()
                }
            }
        case "system" where message.switched != nil:
            SwitchLine(change: message.switched!)
        case "card" where message.cardTaskId == nil:
            Speaker(bot: nil, group: group) { PlanCard(thread: thread) }
        case "card":
            // An older Mac's "started a task" card: the task stays hidden, its work shows under the bot's replies.
            EmptyView()
        case "access":
            Speaker(bot: bot, group: group) { AccessCard(message: message) }
        case "system":
            Text(message.text).font(.footnote).foregroundStyle(Theme.ink2).multilineTextAlignment(.center).frame(maxWidth: .infinity)
        case "user":
            // Your messages sit on the right in the ink bubble, matching 1-on-1 chats and the Mac (owner's pick, 2026-12-03).
            MessageRow(message: message, quoteKey: quoteKey)
        default:
            MessageRow(message: message, quoteKey: nil)
        }
    }
}

/// What a bot's hidden task made, under its reply: artifacts, pictures, forms, its open pull requests, Next steps.
@MainActor
struct ThreadBits: View {
    let bit: ThreadPlace.Bit
    let thread: GroupThread
    let marks: ThreadMarks

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(bit.extras) { m in
                ThreadExtra(message: m, version: marks.version[m.id] ?? 1, older: marks.older.contains(m.id))
            }
            ForEach(bit.prs) { ThreadPRRow(pr: $0) }
            ForEach(bit.next, id: \.task.id) { ThreadNextChips(next: $0, thread: thread) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One thing a hidden task made: an artifact card (opens it over everything), a picture, or a form.
@MainActor
struct ThreadExtra: View {
    @Environment(AppStore.self) private var store
    let message: Message
    var version = 1
    /// Shown again later in the thread, newer.
    var older = false

    var body: some View {
        switch message.role {
        case "artifact":
            VStack(alignment: .leading, spacing: 4) {
                if older {
                    Text("Updated further down").font(.caption).foregroundStyle(Theme.ink3)
                }
                ArtifactCard(message: message, version: version)
                    .opacity(older ? 0.7 : 1)
            }
        case "image":
            MadeImageCard(message: message)
        case "form":
            FormChatCard(message: message, closed: message.taskId.flatMap { store.task($0) }?.status == "done")
        default:
            EmptyView()
        }
    }
}

/// A picture a bot made: the picture, and what it was asked to draw. A tap opens it over everything.
@MainActor
struct MadeImageCard: View {
    @Environment(AppStore.self) private var store
    let message: Message

    var body: some View {
        if let file = message.attachments?.first {
            let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
            Button { store.artifactSmall = false; store.openArtifact = message } label: {
                VStack(alignment: .leading, spacing: 0) {
                    ArtifactThumb(message: message, file: file, kind: .image)
                        .frame(height: 200)
                        .frame(maxWidth: .infinity)
                        .clipped()
                    if !message.text.isEmpty {
                        Text(message.text)
                            .font(.footnote)
                            .foregroundStyle(Theme.ink2)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 9)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.raised)
                .clipShape(shape)
                .overlay { shape.strokeBorder(Theme.line) }
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Picture: \(message.text)")
            .accessibilityHint("Opens it full screen")
        }
    }
}

/// One pull request under a bot's reply: where it stands and its short name. A tap opens it in the browser.
struct ThreadPRRow: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let pr: PullRequest

    var body: some View {
        let url = URL(string: pr.url).flatMap { $0.scheme == "https" ? $0 : nil }
        Button { if let url { openURL(url) } } label: {
            HStack(spacing: 10) {
                Image(systemName: "arrow.triangle.pull")
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
                VStack(alignment: .leading, spacing: 3) {
                    if let title = pr.title, !title.isEmpty {
                        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(2).multilineTextAlignment(.leading)
                    }
                    HStack(spacing: 6) {
                        PrDot(pr: pr)
                        Text(pr.statusWord)
                            .fontWeight(pr.tone == "quiet" ? .medium : .semibold)
                            .foregroundStyle(Theme.pr(pr.tone, words: true))
                        Text("· " + pr.label).fontWeight(.regular).foregroundStyle(Theme.ink3)
                    }
                    .font(.footnote.weight(.medium))
                    .lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(CardPress(radius: 14))
        .disabled(url == nil)
        .contextMenu {
            if let url {
                Button(pr.state == "untracked" ? "Create pull request in browser" : "Open in browser", systemImage: "safari") { openURL(url) }
                Button("Copy link", systemImage: "link") { store.copy(pr.url, said: "Link copied") }
            }
            if let branch = pr.branch {
                Button("Copy branch name", systemImage: "doc.on.doc") { store.copy(branch, said: "Branch name copied") }
            }
        }
        .accessibilityLabel("Pull request \(pr.label), \(pr.statusWord)\(pr.title.map { ", " + $0 } ?? "")")
    }
}

/// A bot's Next steps in the thread, as chips. A tap posts "@Bot Label" in the thread; once you wrote in the thread
/// they go quiet, with the one you sent ticked.
@MainActor
struct ThreadNextChips: View {
    @Environment(AppStore.self) private var store
    let next: Groups.Next
    let thread: GroupThread
    @State private var sending: String?
    @State private var sent = 0

    var body: some View {
        let all = next.task.nextSteps ?? []
        let steps = NextStep.live(all, prs: store.prs(of: next.task.id))
        let picked = next.picked >= 0 && next.picked < all.count ? all[next.picked].label : nil
        let name = store.project(next.task.projectId)?.name ?? ""
        if !steps.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("Next steps").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                Flow(spacing: 6) {
                    ForEach(steps, id: \.label) { step in
                        let chosen = step.label == picked
                        let filled = chosen || (next.open && step.recommended == true)
                        Button {
                            sending = step.label
                            Task { @MainActor in
                                // Locked until the thread shows the pick (or a while), as in a task's Next card.
                                if await store.reply(in: thread, Groups.stepMessage(name, step.label)) {
                                    sent += 1
                                    try? await Task.sleep(for: .seconds(PendingAnswers.staleAfter))
                                }
                                sending = nil
                            }
                        } label: {
                            HStack(spacing: 5) {
                                if chosen { Image(systemName: "checkmark").font(.caption2.weight(.bold)) }
                                Text(step.label).multilineTextAlignment(.leading)
                                if sending == step.label { ProgressView().controlSize(.mini).tint(filled ? Theme.onInk : Theme.ink) }
                            }
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(filled ? Theme.onInk : Theme.ink)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(filled ? Theme.ink : Theme.hover, in: Capsule())
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .opacity(next.open || chosen ? 1 : 0.5)
                        .disabled(!next.open || sending != nil)
                        .accessibilityLabel(step.label + (chosen ? ", sent" : ""))
                        .accessibilityHint(next.open ? "Asks \(name) to do this" : "")
                    }
                }
            }
            .sensoryFeedback(.success, trigger: sent)
            .onChange(of: next.open) { if !next.open { sending = nil } }
        }
    }
}

/// Under a working bot's live line while it is on its computer (a computer step moments ago): what it's using. A tap watches it.
struct ComputerCard: View {
    let bot: Project
    let name: String?

    var body: some View {
        NavigationLink(value: Route.sandbox(bot.id)) {
            HStack(spacing: 8) {
                Image(systemName: "display").font(.footnote).foregroundStyle(Theme.ink2)
                Text("Using \(name ?? "its computer")").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                Spacer(minLength: 0)
                Text("Watch").font(.footnote).foregroundStyle(Theme.ink3)
                Image(systemName: "chevron.right").font(.caption2.weight(.bold)).foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
        }
        .buttonStyle(CardPress(radius: 12))
        .accessibilityLabel("\(bot.name) is using \(name ?? "its computer")")
        .accessibilityHint("Watch it")
    }
}

/// Over the thread's message box: Apps, Artifacts, PRs, Computer and Progress, each only when there is something.
@MainActor
struct ThreadPills: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    let thread: GroupThread
    let group: ChatGroup
    let made: [Message]
    let prs: [PullRequest]
    let computers: [Project]
    let computerLive: Bool
    let progress: (done: Int, total: Int)?
    @State private var sheet: Sheet?

    enum Sheet: String, Identifiable {
        case apps, artifacts, prs, progress
        var id: String { rawValue }
    }

    var body: some View {
        let apps = Apps.inGroup(group, in: store.index.appMessages)
        let appCount = apps.own.count + apps.crew.reduce(0) { $0 + $1.apps.count }
        if appCount > 0 || !made.isEmpty || !prs.isEmpty || !computers.isEmpty || progress != nil {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if appCount > 0 {
                        Button { sheet = .apps } label: {
                            pill {
                                Image(systemName: "square.grid.2x2").foregroundStyle(Theme.app)
                                Text("Apps").foregroundStyle(Theme.ink2)
                                Text("\(appCount)").fontWeight(.semibold).foregroundStyle(Theme.ink).monospacedDigit()
                            }
                        }
                        .buttonStyle(GlassPillPress())
                        .accessibilityLabel("Apps, \(appCount)")
                    }
                    if !made.isEmpty {
                        Button { sheet = .artifacts } label: {
                            pill {
                                Image(systemName: "doc.text").foregroundStyle(Theme.ink2)
                                Text("Artifacts").foregroundStyle(Theme.ink2)
                                Text("\(made.count)").fontWeight(.semibold).foregroundStyle(Theme.ink).monospacedDigit()
                            }
                        }
                        .buttonStyle(GlassPillPress())
                        .accessibilityLabel("Artifacts, \(made.count)")
                    }
                    if !prs.isEmpty { prsPill }
                    if !computers.isEmpty { computerPill }
                    if let progress {
                        Button { sheet = .progress } label: {
                            pill {
                                ProgressRing(part: Double(progress.done) / Double(max(progress.total, 1)), tint: progress.done == progress.total ? Theme.add : Theme.ink2, size: 13)
                                Text("\(progress.done)/\(progress.total)").fontWeight(.semibold).foregroundStyle(Theme.ink).monospacedDigit()
                            }
                        }
                        .buttonStyle(GlassPillPress())
                        .accessibilityLabel("Progress, \(progress.done) of \(progress.total) done")
                    }
                }
                .padding(.horizontal, 12)
                .padding(.top, 8)
            }
            .sheet(item: $sheet) { which in
                switch which {
                case .apps: GroupAppsSheet(group: group).notices()
                case .artifacts: ThreadArtifactsSheet(made: made).notices()
                case .prs: PrsSheet(threadId: thread.id)
                case .progress: ThreadProgressSheet(threadId: thread.id).notices()
                }
            }
        }
    }

    private func pill<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        HStack(spacing: 6) { content() }
    }

    private var prsPill: some View {
        let live = prs.filter(\.isOpen)
        let fails = live.filter { $0.tone == "fail" }.count
        let ready = live.filter(\.isReady).count
        let tone = PullRequest.pillTone(prs)
        return Button { sheet = .prs } label: {
            pill {
                Image(systemName: tone == "merged" ? "arrow.triangle.merge" : "arrow.triangle.pull")
                    .foregroundStyle(tone == nil ? Theme.ink2 : Theme.pr(tone))
                Text("PRs").foregroundStyle(Theme.ink2)
                Text("\(PullRequest.pillCount(prs))").fontWeight(.semibold).foregroundStyle(Theme.ink)
                if fails > 0 {
                    Text("· \(fails) failing").fontWeight(.semibold).foregroundStyle(Theme.del)
                } else if ready > 0 {
                    Text("· \(ready) ready").fontWeight(.semibold).foregroundStyle(Theme.add)
                }
            }
        }
        .buttonStyle(GlassPillPress())
        .accessibilityLabel("Pull requests, \(PullRequest.pillCount(prs))\(fails > 0 ? ", \(fails) failing" : ready > 0 ? ", \(ready) ready" : "")")
    }

    @ViewBuilder
    private var computerPill: some View {
        let label = pill {
            if computerLive { Circle().fill(Theme.add).frame(width: 7, height: 7).accessibilityHidden(true) }
            Image(systemName: "display").foregroundStyle(Theme.ink2)
            Text("Sandbox").foregroundStyle(Theme.ink2)
        }
        if computers.count == 1, let b = computers.first {
            Button { openRoute(.sandbox(b.id)) } label: { label }
                .buttonStyle(GlassPillPress())
                .accessibilityLabel("\(b.name)'s computer\(computerLive ? ", in use" : "")")
        } else {
            Menu {
                ForEach(computers) { b in
                    Button(b.name, systemImage: "display") { openRoute(.sandbox(b.id)) }
                }
            } label: { label }
                .buttonStyle(GlassPillPress())
                .accessibilityLabel("Computers\(computerLive ? ", one in use" : "")")
        }
    }
}

/// Everything the thread's bots made, newest version of each. A tap opens it over everything.
@MainActor
struct ThreadArtifactsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let made: [Message]

    var body: some View {
        NavigationStack {
            List(Array(made.reversed())) { m in
                let kind = m.role == "image" ? FileKind.image : FileKind(name: m.attachments?.first?.name ?? "")
                Button {
                    dismiss()
                    store.artifactSmall = false
                    store.openArtifact = m
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: ArtifactWords.icon(kind)).font(.title3).foregroundStyle(Theme.ink2).frame(width: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(m.text.isEmpty ? ArtifactWords.word(kind) : m.text).font(.callout.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(2)
                            let bot = m.projectId.isEmpty ? nil : store.project(m.projectId)?.name
                            Text([bot, ArtifactWords.word(kind), Words.ago(m.at)].compactMap { $0 }.joined(separator: " · "))
                                .font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .listRowBackground(Theme.raised)
            }
            .scrollContentBackground(.hidden)
            .screenBackground()
            .navigationTitle("Artifacts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(Theme.ink)
        .presentationDetents([.medium, .large])
        .presentationBackground(Theme.bg)
        .presentationDragIndicator(.visible)
    }
}

/// How far each bot in the thread got: its checklist, ticked as it goes.
@MainActor
struct ThreadProgressSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let threadId: String

    var body: some View {
        let tasks = store.index.thread(threadId).tasks
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    ForEach(tasks.filter { !($0.checklist ?? []).isEmpty }) { t in
                        let items = t.checklist ?? []
                        let bot = store.project(t.projectId)
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 8) {
                                if let bot { AvatarView(id: bot.avatarId, accessory: bot.avatarAccessoryId, size: 24) }
                                Text(bot?.name ?? "A crew member").font(.subheadline.weight(.semibold))
                                Spacer(minLength: 8)
                                Text(ChecklistCard.summary(items)).font(.footnote).foregroundStyle(Theme.ink3)
                            }
                            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Image(systemName: item.done ? "checkmark.circle.fill" : "circle")
                                        .font(.footnote)
                                        .foregroundStyle(item.done ? Theme.add : Theme.ink3)
                                    Text(item.text).font(.subheadline).foregroundStyle(item.done ? Theme.ink2 : Theme.ink)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                .accessibilityElement(children: .combine)
                                .accessibilityLabel("\(item.text), \(item.done ? "done" : "to do")")
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
            .screenBackground()
            .navigationTitle("Progress")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(Theme.ink)
        .presentationDetents([.medium, .large])
        .presentationBackground(Theme.bg)
        .presentationDragIndicator(.visible)
    }
}


// MARK: - Models in a thread

/// "Opus 5.5" for a stamp: the AI's own name for it now, else the name it had when it ran.
@MainActor
func modelLabel(_ s: ModelStamp, _ store: AppStore) -> String {
    let list = store.agents?.models(s.agent) ?? []
    let id = s.model ?? ""
    if !id.isEmpty, let m = list.first(where: { $0.id == id }) { return m.label }
    return s.label ?? Words.model(id, agent: s.agent, in: list)
}

/// An AI's logo and a model's name, small.
@MainActor
struct ModelTag: View {
    @Environment(AppStore.self) private var store
    let stamp: ModelStamp

    var body: some View {
        HStack(spacing: 4) {
            AgentMark(id: stamp.agent, size: 12)
            Text(modelLabel(stamp, store)).lineLimit(1)
        }
    }
}

/// "Crew A  Opus 5.5 → Gemini 4 Neon": where a bot moved to another model.
@MainActor
struct SwitchLine: View {
    @Environment(AppStore.self) private var store
    let change: ModelSwitch

    var body: some View {
        HStack(spacing: 6) {
            Text(store.project(change.botId)?.name ?? "A crew member").fontWeight(.semibold).foregroundStyle(Theme.ink2).lineLimit(1)
            ModelTag(stamp: change.from)
            Image(systemName: "arrow.right").font(.caption2.weight(.semibold))
            ModelTag(stamp: change.to)
        }
        .font(.caption)
        .foregroundStyle(Theme.ink3)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// A tap on the logo by a bot's name: which model wrote the reply, and on its latest reply, changing the model for
/// this thread with what goes along to another AI and what that costs. As ReplyModel and ModelSheet in groups.tsx.
@MainActor
struct ReplyModelSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let by: ModelStamp
    let bot: Project
    let thread: GroupThread
    let latest: Bool

    var body: some View {
        let slice = store.index.thread(thread.id)
        let tasks = slice.tasks
        let task = tasks.last { $0.projectId == bot.id }
        let msgs = Groups.messages(thread, slice.messages)
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 8) {
                        AgentMark(id: by.agent, size: 18)
                        Text(modelLabel(by, store)).font(.headline)
                    }
                    Text("\(Words.agent(by.agent))\(by.effort.map { " · \(Words.effort($0)) effort" } ?? "") · wrote this reply")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                    if let task {
                        let now = ModelStamp(agent: task.agent ?? "claude", model: task.model, effort: task.effort)
                        if now.agent != by.agent || (now.model ?? "") != (by.model ?? "") {
                            HStack(spacing: 4) {
                                Text("Now on").foregroundStyle(Theme.ink2)
                                ModelTag(stamp: now).foregroundStyle(Theme.ink)
                            }
                            .font(.footnote)
                        }
                    }
                }
                if latest, let task, task.status != "done" {
                    change(task, msgs)
                }
            }
            .navigationTitle(bot.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Theme.bg)
    }

    @ViewBuilder
    private func change(_ task: AgentTask, _ msgs: [Message]) -> some View {
        let open = Groups.openSwitch(task, in: msgs)
        let otherAi = open.map { $0.from.agent != $0.to.agent } ?? false
        let full = task.handover == "full"
        Section {
            HStack {
                Text("Model")
                Spacer()
                ModelPicker(
                    agent: task.agent ?? "claude",
                    model: task.model,
                    effort: task.effort,
                    note: "Applies from its next reply.",
                    pick: { a, m, e in await store.set(task: task, agent: a, model: m, effort: e) }
                )
            }
            if otherAi {
                Picker("Hand over", selection: Binding(get: { full ? "full" : "summary" }, set: { h in Task { @MainActor in await store.set(task: task, handover: h) } })) {
                    Text("Summary").tag("summary")
                    Text("Full history").tag("full")
                }
                .pickerStyle(.segmented)
            }
            if let open, let warn = warning(open, task: task, full: full) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(warn.title).fontWeight(.semibold)
                    Text(warn.body)
                }
                .font(.footnote)
                .foregroundStyle(Theme.sigInk)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.sigSoft, in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
                .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
            }
        } header: {
            Text("In this thread")
        } footer: {
            Text("Only this thread. \(bot.name)'s other work stays as it is.")
        }
    }

    private static func rough(_ n: Double) -> String { n >= 1000 ? "about \(Int((n / 1000).rounded()))k tokens" : "about \(Int(n)) tokens" }

    /// Same words as the Mac's ModelSheet.
    private func warning(_ open: ModelSwitch, task: AgentTask, full: Bool) -> (title: String, body: String)? {
        let to = modelLabel(open.to, store)
        let from = modelLabel(open.from, store)
        if open.from.agent == open.to.agent {
            let size = task.context.map(Self.rough) ?? "the whole conversation"
            return ("Costs a bit more once", "Same AI, so \(bot.name) keeps everything it knows. Its next reply re-reads \(size) without the cache discount.")
        }
        if full {
            let chars = store.index.task(task.id).made.chars
            return ("Costs more on every reply", "\(to) starts fresh with the whole conversation, \(Self.rough(Double(chars) / 4)). Every reply after that sends it again, so your \(Words.agent(open.to.agent)) limit runs down faster.")
        }
        return ("Starts fresh on \(Words.agent(open.to.agent))", "\(to) can't read \(from)'s memory. It gets a short handover: the brief, the Fixed and left list, changed files and recent messages. Tool output and older details are left out.")
    }
}
