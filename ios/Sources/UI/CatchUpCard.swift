import SwiftUI

/// One thing that is new, on the whole width: whose it is, what was said or made since you last looked, and what you can
/// do about it. The parts are the chats' own (MessageRow, AskCard, NextStepsCard), so what works there works here.
@MainActor
struct CatchUpCard: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var type
    let item: CatchUp.Item
    let opened: Double
    let front: Bool
    /// False while the yellow mark is still on its way to the question.
    let marked: Bool
    let markPlace: (CGRect) -> Void
    /// Opens its own chat.
    let leave: () -> Void
    /// An answer, a step or a choice is on its way.
    let started: () -> Void
    /// Answered, or a step was sent: on to the next one.
    let done: () -> Void

    /// What it showed as you answered, held until you leave it: your answer is in the question's own card, so neither
    /// your bubble nor what the crew does next pushes in while the card says it was taken.
    @State private var held: [Message]?
    /// A new question card each time you come back, without the last answer on it.
    @State private var visit = 0

    var body: some View {
        let _ = Redraws.note("CatchUpCard")
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                switch item.place {
                case .task(let id):
                    if let task = store.task(id) { of(task) } else { gone }
                case .chat(let id):
                    if let project = store.project(id) { of(project) } else { gone }
                case .thread(let id):
                    if let thread = store.thread(id), let group = store.group(thread.groupId) { of(thread, group) } else { gone }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
            .noScrollToTop()
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        // Only the one in front can be tapped or read out: the next is beside it, out of sight.
        .accessibilityHidden(!front)
        .onChange(of: front) { _, now in
            guard !now, held != nil else { return }
            Task { @MainActor in
                // Out of sight first.
                try? await Task.sleep(for: .milliseconds(600))
                held = nil
                visit += 1
            }
        }
    }

    private func hold(_ on: Bool, _ shown: [Message]) {
        held = on ? shown : nil
        if on { started() }
    }

    private var gone: some View {
        Text("This was removed.").font(.callout).foregroundStyle(Theme.ink3)
    }

    // MARK: A task

    @ViewBuilder private func of(_ task: AgentTask) -> some View {
        let project = store.project(task.projectId)
        let all = store.index.chat(item.place.key).messages
        let shown = held ?? CatchUp.messages(all, since: item.since, opened: opened)
        name(project?.name ?? "", task.title) { if let project { ProjectAvatar(project: project, size: 40) } }
        rows(shown, all: all, next: { step, id in
            store.tap(store.taskTap(task, step, key: TapKey.idea(id, step)))
        }, pick: { pick, id in
            store.tap(store.taskTap(task, pick, key: TapKey.pick(id)))
        })
        // The form is among the messages, with its own Answer.
        if task.question?.kind != "form" {
            AskCard(task: task, marked: marked, place: { if front { markPlace($0) } }, sending: { hold($0, shown) }, answered: done).id(visit).padding(.top, 4)
        }
        let steps = held == nil && task.takesSteps && !NextCard.place(all).answered ? NextStep.live(task.nextSteps ?? [], prs: store.live.prs.filter { $0.taskId == task.id }) : []
        if !steps.isEmpty {
            NextStepsCard(steps: steps, chat: item.place.key) { label in
                var tap = store.taskTap(task, label, key: TapKey.step(task.id, last: store.lastOfYours(in: item.place.key), label))
                tap.stale = { [store] in store.staleStep(task.id, label) }
                store.tap(tap)
            }
        }
        if !store.prs(of: task.id).isEmpty { PrsPill(task: task).padding(.horizontal, -12).padding(.top, -8) }
        sent
    }

    // MARK: A crew member's chat

    @ViewBuilder private func of(_ project: Project) -> some View {
        let all = store.index.chat(item.place.key).messages
        let shown = CatchUp.messages(all, since: item.since, opened: opened)
        let offer = { (label: String, key: String) in
            store.tap(Tap(chat: "p:" + project.id, key: key, label: label) { [store] in await store.message(project: project, label, idempotencyKey: $0) })
        }
        name(project.name, CatchUp.asked(all, before: shown.first) ?? project.job ?? "") { ProjectAvatar(project: project, size: 40) }
        rows(shown, all: all, next: { step, id in offer(step, TapKey.idea(id, step)) }, pick: { pick, id in offer(pick, TapKey.pick(id)) })
        sent
    }

    // MARK: A thread of a group

    @ViewBuilder private func of(_ thread: GroupThread, _ group: ChatGroup) -> some View {
        let slice = store.index.thread(thread.id)
        let shown = held ?? CatchUp.messages(slice.messages.filter { $0.threadId == thread.id }, since: item.since, opened: opened)
        name(group.name, thread.title) { GroupFace(group: group, size: 40) }
        VStack(alignment: .leading, spacing: 20) {
            ForEach(shown) { m in
                ThreadItem(message: m, thread: thread, group: group, quoteKey: item.place.key, pickable: Groups.choiceOpen(m, in: slice.messages))
            }
        }
        .environment(\.mentionNames, Groups.tagNames(store.members(group).map(\.name)))
        // Every part of the thread, so the one you just answered keeps its card.
        ForEach(slice.tasks) { task in
            AskCard(task: task, marked: marked, place: { if front { markPlace($0) } }, sending: { hold($0, shown) }, answered: { if slice.tasks.filter({ $0.question != nil }).count <= 1 { done() } })
        }
        .id(visit)
        SendingRows(key: item.place.key, style: .thread)
            .background { SentWatch(key: item.place.key, started: started, done: done) }
    }

    // MARK: The parts

    /// Whose it is and what it is about. A tap opens the whole chat.
    private func name(_ who: String, _ what: String, @ViewBuilder face: () -> some View) -> some View {
        Button(action: leave) {
            HStack(spacing: 12) {
                face()
                // With very large text the time goes under the name, so the name keeps the width.
                let big = type.isAccessibilitySize
                VStack(alignment: .leading, spacing: 1) {
                    Text(who).font(.body.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(big ? 2 : 1)
                    if !what.isEmpty { Text(what).font(.subheadline).foregroundStyle(Theme.ink3).lineLimit(big ? 3 : 1) }
                    if big { Text(Words.when(item.at)).font(.subheadline).foregroundStyle(Theme.ink3) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                if !big { Text(Words.when(item.at)).font(.subheadline).foregroundStyle(Theme.ink3).lineLimit(1).fixedSize() }
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(CardPress(radius: Theme.Radius.card))
        .accessibilityHint("Opens the chat")
    }

    /// The messages. A reply has the whole width and no bubble; what you write from here is your bubble, on the right.
    private func rows(_ shown: [Message], all: [Message], next: @escaping (String, String) -> Void, pick: @escaping (String, String) -> Void) -> some View {
        ForEach(shown) { m in
            let last = m.id == shown.last?.id
            MessageRow(message: m, onNext: last ? next : nil, onPick: ChoiceCards.isOpen(m, in: all) ? pick : nil, quoteKey: item.place.key)
                .environment(\.feed, m.role != "user")
        }
    }

    /// What you sent from here, on its way.
    private var sent: some View {
        SendingRows(key: item.place.key, style: .chat)
            .background { SentWatch(key: item.place.key, started: started, done: done) }
    }
}

/// Watches for a tapped step or choice to get there: then the card is dealt with. Its own view, so the sends of a chat
/// don't draw the card.
@MainActor
private struct SentWatch: View {
    @Environment(AppStore.self) private var store
    let key: String
    let started: () -> Void
    let done: () -> Void

    var body: some View {
        Color.clear
            .onChange(of: store.picking(in: key)) { was, now in
                if was == nil, now != nil { started() }
                // Gone and in the chat: sent. Gone and not: it failed, and the button is back.
                if let was, now == nil, store.landed(was, in: key) { done() }
            }
            .accessibilityHidden(true)
    }
}

extension AppStore {
    /// Whether these words are the last thing you said in a chat, there already or on their way.
    func landed(_ words: String, in key: String) -> Bool {
        // In a thread they go as "@Bot words".
        if sending(in: key).last?.words.hasSuffix(words) == true { return true }
        let said = key.hasPrefix("th:") ? index.thread(String(key.dropFirst(3))).messages : index.chat(key).messages
        return said.last { $0.role == "user" }?.text.hasSuffix(words) == true
    }
}

/// The message box for the thing in front, the same box as in its own chat with the same draft.
@MainActor
struct CatchUpBox: View {
    @Environment(AppStore.self) private var store
    let item: CatchUp.Item
    /// What you typed is on its way.
    let started: () -> Void
    /// It got there.
    let sent: () -> Void

    var body: some View {
        switch item.place {
        case .task(let id):
            if let task = store.index.task(id).steady {
                let works = task.busy || task.status == "working"
                Composer(placeholder: task.question != nil ? task.composerPlaceholder : words(store.project(task.projectId)?.name), draftKey: item.place.key, projectId: task.projectId,
                         busy: works, live: MidTurn.takes(task.agent)) { text, files in
                    started()
                    let ok = await store.message(task: task, text, files: files)
                    if ok { sent() }
                    return ok
                }
                .equatable()
            }
        case .chat(let id):
            if let project = store.project(id) {
                Composer(placeholder: words(project.name), draftKey: item.place.key, projectId: id, busy: project.leadBusy, live: MidTurn.takes(project.agent)) { text, files in
                    started()
                    let ok = await store.message(project: project, text, files: files)
                    if ok { sent() }
                    return ok
                }
                .equatable()
            }
        case .thread(let id):
            if let thread = store.thread(id), let group = store.group(thread.groupId) {
                let members = store.members(group)
                Composer(placeholder: words(group.name), draftKey: item.place.key, projectId: group.id, mentions: members) { text, files in
                    started()
                    let ok = await store.reply(in: thread, text, files: files)
                    if ok { sent() }
                    return ok
                }
                .equatable()
            }
        }
    }

    /// "Reply to Garden shop", or just "Reply" for a name with no room beside the buttons.
    private func words(_ name: String?) -> String {
        let whole = "Reply to " + (name ?? "")
        return name != nil && whole.count <= ComposerWords.maxLength ? whole : "Reply"
    }
}

/// "Catch up" on top of the sidebar, only while something is new outside the chat you are in.
@MainActor
struct SideCatchUp: View {
    @Environment(AppStore.self) private var store
    @AppStorage(SideStyle.key) private var style = SideStyle.classic
    let side: Side
    let open: String?

    var body: some View {
        let news = store.newsElsewhere(than: open)
        if news.shows {
            Button { side.catchUp(store.index.catchUp, than: open, from: CatchUpSpot.row) } label: {
                // The symbol's middle under the faces' middles, the words where the names start, in both looks.
                HStack(spacing: SideLook.names(style) - SideLook.side - SideLook.column(style)) {
                    CentredSymbol("rectangle.stack", size: 19, weight: .medium)
                        .foregroundStyle(Theme.ink)
                        .frame(width: SideLook.column(style), height: SideLook.face)
                    Text("Catch up").font(.body.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                    Spacer(minLength: 0)
                    UnreadBadge(count: news.new)
                }
                .frame(minHeight: SideLook.row)
                .padding(.horizontal, SideLook.side - SideLook.inset)
                .contentShape(Rectangle())
                .background { CardSpot(id: CatchUpSpot.row) }
            }
            .buttonStyle(RowPress(radius: SideLook.radius))
            .padding(.horizontal, SideLook.inset)
            .padding(.top, 8)
            .accessibilityLabel("Catch up")
            .accessibilityValue(news.spoken)
            .transition(.opacity)
        }
    }
}
