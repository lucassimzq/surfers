import SwiftUI

/// A chat: your messages, replies, task cards, and what the agent did in each turn.
///
/// Drawn from the chat's look (ChatLook), laid out off the main thread by the index: nil while it is first worked out.
@MainActor
struct MessageList: View {
    @Environment(AppStore.self) private var store
    let look: ChatLook?
    /// The chat's key ("t:<task>", "p:<bot>"): set, the list reads the chat's look itself (AppStore.chatLook), so only
    /// the list draws again when its rows change, not the screen around it.
    var chat: String? = nil
    /// Its first page's replies are read already (ChatWindow.prime), so it draws at once.
    var primed = false
    /// The message box's draft key, so Quote in reply on a bubble lands there.
    var quoteKey: String?
    /// The agent is at work and nothing at the bottom of the chat shows it yet: what it is doing, like "Thinking".
    var working: String?
    /// What the Mac itself is doing for a task now (Task.appStep, like "Wrapping up"). While the live run ends the
    /// chat it is that run's live row; otherwise it comes in `working`, as the working line.
    var appStep: String? = nil
    /// Live health of the running turn (retrying, slow, stalled).
    var health: RunHealth? = nil
    var agentId: String = "claude"
    /// Retry, or carry on with another AI, on a stalled turn. Each says whether the Mac took it.
    var onRetryStalled: (() async -> Bool)? = nil
    var onSwitchStalled: ((String) async -> Bool)? = nil
    /// The agent is at work: the newest progress note of the running turn shows as the working line.
    var busy = false
    /// Continue on a "the app was closed" note, when it is the last thing in the chat.
    var onContinue: ((String) -> Void)?
    /// Sends a follow-up the agent offered on its latest reply.
    /// Taps a suggestion under a reply: its words, and the reply's id.
    var onNext: ((String, String) -> Void)?
    /// Taps an option on the chat's open choice card (ChoiceCards.open): its words, and the reply's id.
    var onPick: ((String, String) -> Void)? = nil
    /// Shown after the last message, like a finished task's report.
    var footer: AnyView?
    /// Shown before the first message, like a task's workflow steps.
    var header: AnyView?
    /// Shown just above the agent's latest reply (after the header when there is none), like a task's "Fixed and left" list.
    var aboveLatestReply: AnyView?
    /// Shown just under the agent's latest reply (at the end when there is none), like a task's Next card.
    var belowLatestReply: AnyView?
    /// The message Search opened this chat at, marked for a moment.
    @State private var found: String?
    /// Whether the end of the chat is in view. Only then do new messages keep it in view (or when you sent one),
    /// so reading further up isn't pulled down while tasks report back.
    @State private var atEnd = true
    /// Scrolled far enough up to show the centred jump-to-latest button.
    @State private var away = false
    /// Incremented when the user taps the jump-to-latest button.
    @State private var jumpTrigger = 0
    /// The first message drawn. Older ones come in a page at a time once the chat is open (ChatWindow).
    @State private var firstShown: String?
    /// Holds the chat at its end while it first lays out. Kept after that, the initial-offset anchor went back to the
    /// end whenever the chat grew, like a page of older messages coming in. Off at once when Search opened it.
    @State private var opening = true
    /// A page of older messages is going in above (KeepPlace holds what you read in place).
    @State private var growingUp = false
    @State private var older = OlderEdge()
    /// The top of what's drawn is within a screen or so: the next older page goes in once the chat is still.
    @State private var nearTop = false
    /// No finger on the chat and no glide.
    @State private var idle = true
    /// A finger is on the chat, or its throw still glides. A glide of the chat's own isn't that.
    @State private var held = false
    /// False on the very first frame of a longer chat so NavigationStack slides in immediately while
    /// layout and reply formatting pre-warm off the main thread in parallel.
    @State private var ready = false
    /// The chat has been on screen. A notification opens a task on top of its bot's chat, both at once: that chat is
    /// made under the task without ever showing. It draws once the task has slid in, not in the same frames, and it
    /// stays at its latest message with no older page going in until you come back to it.
    @State private var shown = false

    var body: some View {
        content
            .onShowing {
                older.arrivals.front = $0
                if let chat { store.writing.open(chat, $0) }
                if $0, !shown { shown = true }
            }
    }

    @ViewBuilder
    private var content: some View {
        let look = chat.map { store.chatLook($0) } ?? self.look
        let open = look.map { ready || primed || $0.rows.count <= 2 } ?? false
        // One view whichever is in it. As a Group, what a screen puts on the chat (the message box too) was made again
        // when the messages came: tapped as the chat opened, the box lost its keyboard.
        ZStack {
            if let look, open { chatBody(look) } else { coming(look) }
        }
        // The shapes of a chat while it is read, and the chat comes through them.
        .overlay { WaitCover(waiting: !open, kind: .chat).padding(16) }
    }

    /// Nothing yet: it reads the first page's replies off the main thread, then the chat draws at once.
    private func coming(_ look: ChatLook?) -> some View {
        ScrollView {
            Color.clear.frame(height: 1)
        }
        // Again once the look is in, to read the first page's replies off the main thread before it draws.
        .task(id: [look == nil, shown]) {
            guard let rows = look?.rows else { return }
            // Under another screen: after that one has slid in. Drawn with it, the two froze the slide for about
            // half a second. Coming back sooner starts this again at once.
            if !shown {
                try? await Task.sleep(for: .seconds(ChatWindow.covered))
                if Task.isCancelled { return }
            }
            let focusId = store.focusMessage
            let startId = await ChatWindow.prime(rows, focus: focusId)
            if Task.isCancelled { return }
            if firstShown == nil { firstShown = startId }
            ready = true
        }
    }

    @ViewBuilder
    private func chatBody(_ look: ChatLook) -> some View {
        // Artifacts sit after their turn's last reply, drawn once per title (ChatTurns). Stored order is unchanged.
        // Progress notes don't draw as bubbles: they fold into their turn's worked row (ProgressNotes).
        let messages = look.rows
        // One working indicator a chat (RunAtEnd.shown): the working line, or the live run with what it would say.
        let troubled = health != nil && health?.phase != "active"
        let indicator = RunAtEnd.shown(runAtEnd: look.runAtEnd, special: troubled, live: look.live, working: working, appStep: appStep)
        // From the end: the live run is the last run drawn. Only its row gets the label, so only it draws again with it.
        let liveRun = indicator.runLabel == nil ? nil : messages.last { $0.role == "run" }.flatMap { $0.run?.live == true ? $0.id : nil }
        let lastReply = look.lastReply
        let first = Self.first(firstShown, in: messages)
        // What is being written here, until the chat shows the message it became, in the same place.
        let here = chat != nil && store.writing.chat == chat
        let live = here ? store.writing.look : LiveReply.Look()
        let landed = live.saved.map { id in messages.suffix(12).contains { $0.id == id } } ?? false
        let writes = live.on && !landed
        let making = here ? store.writing.making : nil
        let made = making.map { older.became($0, in: messages) } ?? false
        let _ = older.arrivals.look(at: messages, written: live.on ? live.saved : nil)
        ScrollViewReader { proxy in
            ScrollView {
                // Room between messages, so the chat reads like a calm conversation rather than a log.
                // Every drawn row is a plain stack row with its real height. A lazy stack opened quickly but guessed the
                // height of rows it hadn't drawn: on a real 300-message chat the guess was 4 times too tall, so rows drew
                // over each other while it corrected and the chat jumped to the middle. Drawing every reply at once took
                // 4 s, so only the latest page is drawn when the chat opens, and the next older page joins above it when
                // you scroll near its top, as chat apps do. Loading them all in the background kept the scroll bar
                // shrinking and flickering while you read.
                VStack(alignment: .leading, spacing: 16) {
                    Color.clear.frame(height: 1)
                        .onGeometryChange(for: Bool.self) {
                            $0.frame(in: .scrollView).minY > -ChatWindow.ahead * ($0.bounds(of: .scrollView)?.height ?? 0)
                        } action: { nearTop = $0 }
                    if first > 0 { OlderDots() } else if let header { header }
                    if lastReply == nil, let aboveLatestReply { aboveLatestReply }
                    ForEach(messages[first...], id: \.id) { m in row(look, m, runLabel: m.id == liveRun ? indicator.runLabel : nil) }
                        .environment(\.replying, writes)
                    if lastReply == nil, let belowLatestReply { belowLatestReply }
                    if writes { LiveBubble() }
                    if let making, !made { MakingCard(page: making) }
                    if let chat { SendingRows(key: chat, style: .chat) }
                    if let label = indicator.line, !writes || troubled {
                        WorkingLine(label: label, health: health, agentId: agentId, onRetry: onRetryStalled, onSwitch: onSwitchStalled)
                    }
                    if let footer { footer }
                    // On iOS 17 (no ScrollGeometry), fall back to measuring the end marker.
                    // On iOS 18+, KeepPlace measures the exact gap above the bottom safeAreaInset (pills + composer).
                    Color.clear.frame(height: 1).id("end")
                        .onGeometryChange(for: Bool.self) {
                            if #available(iOS 18.0, *) { return true }
                            return ChatFollow.atEnd(endY: $0.frame(in: .scrollView).minY, height: $0.bounds(of: .scrollView)?.height ?? 0)
                        } action: { val in
                            if #unavailable(iOS 18.0) {
                                atEnd = val
                                away = !val
                            }
                        }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 16)
                .noScrollToTop()
            }
            .modifier(ChatAnchor(
                atEnd: atEnd,
                opening: opening,
                growingUp: growingUp,
                writing: writes || (making != nil && !made),
                idle: idle,
                jumpTrigger: jumpTrigger,
                held: held,
                scrolling: { moving, byHand in
                    idle = !moving
                    if held != byHand { held = byHand }
                },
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
                    .padding(.bottom, 22) // Clear of the dock's fade.
                    .transition(.opacity.combined(with: .scale(scale: 0.85)))
                }
            }
            .animation(.snappy(duration: 0.2), value: away)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: landed) { if landed, let id = live.saved { store.writing.landed(id) } }
            .onChange(of: made) { if made, let making { store.writing.pageLanded(making.n) } }
            .onChange(of: messages.last?.id) {
                guard ChatFollow.follows(atEnd: atEnd, newest: messages.last?.role) else { return }
                // Just after opening, the Mac's fresh copy of the chat lands on top of the one kept on the phone: a
                // glide then looked like the chat sliding up by itself, so it goes straight to the end.
                if CACurrentMediaTime() - older.opened < ChatWindow.settle {
                    proxy.scrollTo("end", anchor: .bottom)
                } else {
                    withAnimation(Motion.flow) { proxy.scrollTo("end", anchor: .bottom) }
                }
            }
            // Your message makes its room as it leaves the box, on the same spring.
            .background {
                if let chat { SendingWatch(key: chat) { withAnimation(Motion.flow) { proxy.scrollTo("end", anchor: .bottom) } } }
            }
            // Open at the latest message, as the Mac does.
            .onAppear {
                // Drawn, it stays drawn. A chat of one or two messages draws without waiting, and its third one used to
                // send it back to its shapes for a moment, with a new message box and the keyboard gone.
                if !ready { ready = true }
                if firstShown == nil, !messages.isEmpty { firstShown = messages[ChatWindow.split(messages)].id }
                // Opened from Search: to the message picked, marked for a moment. Otherwise to the latest.
                if let id = store.focusMessage, let at = messages.firstIndex(where: { $0.id == id }) {
                    store.focusMessage = nil
                    found = id
                    opening = false
                    // Drawn from a little above it, so it can sit in the middle of the screen.
                    if at < Self.first(firstShown, in: messages) { firstShown = messages[max(0, at - 3)].id }
                    proxy.scrollTo(id, anchor: .center)
                    Task { @MainActor in
                        proxy.scrollTo(id, anchor: .center)
                        try? await Task.sleep(for: .seconds(2))
                        withAnimation(.easeOut(duration: 0.6)) { found = nil }
                    }
                    return
                }
                if #unavailable(iOS 18.0) {
                    // Once more after the first layout, when long replies have their real height.
                    proxy.scrollTo("end", anchor: .bottom)
                    Task { @MainActor in proxy.scrollTo("end", anchor: .bottom) }
                }
            }
            // From when it is first on screen: made under another screen, it was done opening before you saw it, so
            // it came up away from its end with an older page going in.
            .task(id: shown) {
                guard shown else { return }
                try? await Task.sleep(for: .seconds(0.4))
                if Task.isCancelled { return }
                opening = false
            }
            // Only once your finger is off: keeping your place moves the scroll position, which stopped a glide.
            .onChange(of: nearTop && idle && !opening) { _, go in
                if go { Task { await loadOlder() } }
            }
        }
    }

    /// Kept out of SwiftUI's state, so it doesn't redraw the chat.
    @MainActor private final class OlderEdge {
        var loading = false
        let opened = CACurrentMediaTime()
        let arrivals = Arrivals()
        private var page: (n: Int, last: String?) = (0, nil)

        /// Whether the chat shows the card of the page being made: the first new one since that page began.
        func became(_ making: LiveReply.Making, in rows: [Message]) -> Bool {
            let last = rows.suffix(80).last { $0.role == "artifact" }?.id
            if page.n != making.n { page = (making.n, last) }
            return last != page.last
        }
    }

    private static func first(_ id: String?, in messages: [Message]) -> Int {
        guard !messages.isEmpty else { return 0 }
        // From the end: the first row drawn is near it, and this is asked every time the chat draws.
        return id.flatMap { id in messages.lastIndex { $0.id == id } } ?? ChatWindow.split(messages)
    }

    /// Adds the next older page above the drawn part, and another while the top is still close.
    private func loadOlder() async {
        guard !older.loading else { return }
        older.loading = true
        OlderPages.began()
        defer {
            older.loading = false
            OlderPages.ended()
        }
        while nearTop, idle, !Task.isCancelled {
            guard let messages = (chat.map { store.chatLook($0) } ?? look)?.rows else { return }
            let first = Self.first(firstShown, in: messages)
            guard first > 0 else { return }
            let next = ChatWindow.split(messages, end: first, chars: ChatWindow.pageful)
            // Its replies read off the main thread before the page goes in: read as it went in, a page froze the
            // scroll for up to 158 ms.
            let page = messages[next..<first]
            await Task.detached(priority: .userInitiated) { ReplyCache.shared.prewarm(page) }.value
            guard nearTop, idle, !Task.isCancelled else { return }
            // Marked a frame before the page goes in, so KeepPlace sees it go in.
            growingUp = true
            try? await Task.sleep(for: .milliseconds(16))
            firstShown = messages[next].id
            OlderPages.wentIn()
            try? await Task.sleep(for: .milliseconds(80))
            growingUp = false
        }
    }

    @ViewBuilder
    private func row(_ rows: ChatLook, _ m: Message, runLabel: String? = nil) -> some View {
        if rows.stamps.contains(m.id) {
            Text(Stamp.label(Date(timeIntervalSince1970: m.at / 1000))).font(.caption).foregroundStyle(Theme.ink3).frame(maxWidth: .infinity)
        }
        if m.id == rows.lastReply, let aboveLatestReply { aboveLatestReply }
        let plain = crewPlain
        let crew = rows.crew.map { CrewRow(m, layout: $0, plain: plain) }
        // A quiet routine run folded into its row's digest draws nothing of its own, nor does news folded into an
        // updates card that isn't the card.
        if let crew, (rows.crew?.folded.contains(m.id) == true && crew.digest == nil) || (crew.newsFolded && crew.updates == nil) {
            EmptyView()
        } else {
        SameRow(row: MessageRow(message: m, shows: rows.shows[m.id] ?? [], notes: rows.notes[m.id] ?? [], jobs: rows.jobs[m.id] ?? [], onNext: m.id == rows.latest ? onNext : nil, onPick: m.id == rows.openCard ? onPick : nil, onContinue: m.id == rows.rows.last?.id && m.resume == true ? onContinue : nil, quoteKey: quoteKey, canThread: !plain && rows.threadable.contains(m.id), crew: crew, runLabel: runLabel))
            .equatable()
            .environment(\.grows, older.arrivals.grows(m))
            .background {
                // Neutral, since yellow means "needs you".
                if found == m.id {
                    RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Theme.ink3, lineWidth: 2).padding(-6)
                }
            }
            .id(m.id)
        }
        // The Next card goes under the reply and the artifacts it made.
        if m.id == rows.underReply, let belowLatestReply { belowLatestReply }
    }

    /// In a bot's own chat: the chat is plain (CrewChat.chatShape), so its work is a quiet line and it has no threads.
    /// Read from the bot's slice alone, which changes only when the bot gets or loses a repo.
    private var crewPlain: Bool {
        guard let chat, chat.hasPrefix("p:") else { return false }
        return store.index.project(String(chat.dropFirst(2))).plain
    }
}

extension MessageList {
    /// A chat laid out here, from its messages as stored: for previews and tests. Screens pass the index's look.
    init(messages: [Message], working: String? = nil, busy: Bool = false) {
        Redraws.note("ChatLayoutOnMain")
        self.init(look: ChatLook.make(messages, busy: busy), working: working, busy: busy)
    }
}

/// Pages of a chat: the latest page is drawn when it opens, older ones a page at a time as you scroll up to them.
/// A real long reply takes about 36 ms to draw, so a page is kept to a couple of screens.
enum ChatWindow {
    /// At least this many messages in a page.
    static let least = 4
    /// More are added while they are short (task cards, one-line answers), so a page fills a couple of screens.
    static let most = 16
    static let screenful = 3000
    /// An older page: a couple of screens. Bigger pages froze the chat for up to 350 ms as they went in.
    static let pageful = 3000
    /// How many screens from the top of what's drawn the next page goes in, so you rarely reach the edge.
    static let ahead: CGFloat = 1.5
    /// Seconds after opening when new messages are the chat catching up, not someone replying.
    static let settle = 2.0
    /// Seconds a chat made under another screen waits before it draws, so the screen on top slides in first.
    /// A var so a test can stretch it.
    nonisolated(unsafe) static var covered = 0.8

    /// Reads the replies of a chat's first page off the main thread, before it draws. Returns the message it starts at.
    @discardableResult
    static func prime(_ rows: [Message], focus: String? = nil) async -> String? {
        await Task.detached(priority: .userInitiated) {
            guard !rows.isEmpty else { return nil }
            var first = split(rows)
            if let focus, let at = rows.firstIndex(where: { $0.id == focus }), at < first {
                first = max(0, at - 3)
            }
            ReplyCache.shared.prewarm(rows[first..<rows.count])
            return rows[first].id
        }.value
    }

    /// The index of the first message of the page that ends just before `end` (the end of the chat by default).
    static func split(_ messages: [Message], end: Int? = nil, chars screenful: Int = screenful) -> Int {
        let end = min(end ?? messages.count, messages.count)
        guard end > 0 else { return 0 }
        var start = max(0, end - least)
        var chars = messages[start..<end].reduce(0) { $0 + $1.text.count }
        while start > 0, end - start < most, chars < screenful {
            start -= 1
            chars += messages[start].text.count
        }
        return start
    }
}

/// Tells when the view is really on screen (in a window) and when it leaves. onAppear can't say: SwiftUI makes and
/// "appears" every screen of a navigation path set in one go, the ones underneath too, and after the one on top. A
/// notification's task opened on its bot's chat that way, so the chat you never saw counted as the screen in front
/// and was marked read. UIKit only puts the top screen in the window, and takes a covered one out.
private struct InWindow: UIViewRepresentable {
    let change: (Bool) -> Void

    final class Probe: UIView {
        var change: ((Bool) -> Void)?
        private var said = false
        override func didMoveToWindow() {
            super.didMoveToWindow()
            // Not inside UIKit's own pass: it changes SwiftUI state. And where it is once that pass is over: setting up a
            // push takes a screen out of the window and puts it back, which looked like leaving and coming back.
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                let on = window != nil
                guard on != said else { return }
                said = on
                change?(on)
            }
        }
    }

    func makeUIView(context: Context) -> Probe {
        let v = Probe()
        v.isUserInteractionEnabled = false
        v.isAccessibilityElement = false
        v.change = change
        return v
    }

    func updateUIView(_ v: Probe, context: Context) { v.change = change }
}

/// Turns "in the window" into "in front", for a screen that can be made under another one.
private struct Showing: ViewModifier {
    let under: Bool
    let change: (Bool) -> Void
    @State private var at = Place()

    /// Kept out of SwiftUI's sight: where the screen is must not redraw it.
    @MainActor final class Place {
        var inWindow = false
        var left = false
        var front = false
    }

    func body(content: Content) -> some View {
        content
            .background {
                InWindow { on in
                    at.inWindow = on
                    if !on { at.left = true }
                    tell(on && (!under || at.left))
                }
            }
            .onChange(of: under) { if !under, at.inWindow { tell(true) } }
    }

    private func tell(_ front: Bool) {
        guard front != at.front else { return }
        at.front = front
        change(front)
    }
}

extension View {
    /// Calls `change` with true when this is really on screen, and with false when it is covered or closed.
    /// `under`: another screen is on top of it. The chat is the stack's first screen, so when a notification opens a
    /// task in another chat, that chat is in the window for a moment before the task covers it: that isn't seeing it.
    /// It counts once it has been out of the window and comes back, or once nothing is on top of it.
    func onShowing(under: Bool = false, _ change: @escaping (Bool) -> Void) -> some View {
        modifier(Showing(under: under, change: change))
    }
}

/// When a chat follows its newest message, as on the Mac: while you are at the end, or when you sent it.
/// Scrolled up to read, replies, task cards and steps that arrive at the end leave you where you are.
enum ChatFollow {
    /// The end is in view, give or take a little, like the Mac's 32 px.
    static func atEnd(endY: CGFloat, height: CGFloat) -> Bool { endY <= height + 40 }

    /// Distance from the true bottom (clearing bottom safeAreaInset) at which the jump-down button shows/hides.
    static func isAway(gap: CGFloat, was: Bool) -> Bool {
        was ? gap > 120 : gap > 240
    }

    static func follows(atEnd: Bool, newest role: String?) -> Bool { atEnd || role == "user" }
}

/// Centred floating Liquid Glass button above the pills and composer when scrolled up; tapping jumps to the latest message.
struct JumpDownButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            CentredSymbol("arrow.down", size: 15, weight: .semibold)
                .foregroundStyle(Theme.ink)
                .frame(width: 38, height: 38)
                .jumpGlass()
        }
        .buttonStyle(.plain)
        .shadow(color: .black.opacity(0.16), radius: 10, y: 4)
        .accessibilityLabel("Jump to latest message")
    }
}

private extension View {
    @ViewBuilder func jumpGlass() -> some View {
        if #available(iOS 26, *) {
            // Not .interactive(): over the chat it took the touch, and the button's action never ran.
            contentShape(Circle()).glassEffect(.regular, in: Circle())
        } else {
            background(.ultraThinMaterial, in: Circle())
                .overlay { Circle().stroke(Theme.edge, lineWidth: 1) }
        }
    }
}

/// Opens a chat at the end. After that, a change in size keeps the end in view only while you are there; scrolled up,
/// the top stays put, so what you read doesn't move as messages arrive below it.
/// A page of older messages going in above moves the chat down by its height, so what you read stays put.
struct ChatAnchor: ViewModifier {
    let atEnd: Bool
    /// Not when Search opened the chat at an older message.
    let opening: Bool
    /// A page of older messages is going in above.
    var growingUp = false
    /// A reply is being written at the end (LiveBubble), or a page made.
    var writing = false
    /// No finger on the chat and no glide.
    var idle = true
    /// Incremented to smoothly jump to the latest message.
    var jumpTrigger = 0
    /// A finger is on the chat, or its throw still glides.
    var held = false
    /// Whether the chat moves, and whether that is by hand.
    var scrolling: (Bool, Bool) -> Void = { _, _ in }
    /// Reports (atEnd, away) from ScrollGeometry so the bottom safeAreaInset (pills + composer) is accounted for.
    var onPosition: (Bool, Bool) -> Void = { _, _ in }

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
                .defaultScrollAnchor(opening ? .bottom : nil, for: .initialOffset)
                .defaultScrollAnchor(.bottom, for: .alignment)
                // With a finger on a chat that is being written in, it stays under the finger.
                .defaultScrollAnchor(atEnd && !growingUp && !(held && writing) ? .bottom : .top, for: .sizeChanges)
                .modifier(KeepPlace(opening: opening, atEnd: atEnd, growingUp: growingUp, writing: writing, idle: idle, held: held, jumpTrigger: jumpTrigger, onPosition: onPosition))
                // Following a reply isn't you scrolling: no bar at the side the whole time.
                .scrollIndicators(writing && !held && atEnd ? .hidden : .automatic)
                .onScrollPhaseChange { _, phase in scrolling(phase != .idle, phase != .idle && phase != .animating) }
        } else {
            // iOS 17 has one anchor for all three.
            content.defaultScrollAnchor(.bottom)
        }
    }
}

/// Moves the chat down by what a page of older messages added above, while it goes in. Also keeps initial open and
/// safe-area inset growth aligned cleanly above the floating Board/PRs pills and Composer, and drives the jump-down button.
@available(iOS 18.0, *)
private struct KeepPlace: ViewModifier {
    let opening: Bool
    let atEnd: Bool
    let growingUp: Bool
    let writing: Bool
    let idle: Bool
    let held: Bool
    let jumpTrigger: Int
    let onPosition: (Bool, Bool) -> Void
    @State private var position = ScrollPosition()
    @State private var lastAway = false
    /// The latest geometry, kept out of SwiftUI's state so scrolling doesn't redraw the chat. The jump button needs it.
    @State private var last = LastPlace()

    private final class LastPlace {
        var place = ChatPlace(y: 0, height: 0)
        /// Scrolled away from the end while the chat was still opening: the opening snap stops, so it can't pull
        /// you back down (scrolling up in the first moments jumped back to the latest message).
        var left = false
    }

    /// To the end, resting above the pills and composer. By offset: scrollTo(edge: .bottom) ignored the bottom
    /// safe-area inset on iOS 26 (the end opened under the composer), and did nothing when the position already said
    /// .bottom, as it did after the chat opened (the jump button was dead).
    private func toEnd(_ place: ChatPlace, animated: Bool) {
        if animated {
            // Scrolling by finger doesn't change the position, so the same target again would be no change at all:
            // cleared first, then set on the next turn.
            position = ScrollPosition()
            Task { @MainActor in withAnimation(.snappy) { position.scrollTo(y: last.place.maxY) } }
        } else {
            var now = Transaction()
            now.disablesAnimations = true
            withTransaction(now) { position.scrollTo(y: place.maxY) }
        }
    }

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .onScrollGeometryChange(for: ChatPlace.self) {
                ChatPlace(offset: $0.contentOffset.y, insetTop: $0.contentInsets.top, height: $0.contentSize.height, container: $0.containerSize.height)
            } action: { old, new in
                last.place = new
                if let y = ChatPlace.kept(old: old, new: new, growingUp: growingUp) {
                    // At once: an animated move fought the finger and landed short.
                    var now = Transaction()
                    now.disablesAnimations = true
                    withTransaction(now) { position.scrollTo(y: y) }
                    return
                }
                // On initial open (or when the bottom safeAreaInset settles after first layout), snap cleanly above the pills + composer.
                // Only for the layout settling (heights, insets), never for a scroll: same size, a new place is you.
                if opening, !growingUp, !last.left, old.height > 0, new.size == old.size, abs(new.y - old.y) > 0.5, new.gap > 1 {
                    last.left = true
                }
                if opening, !growingUp, !last.left, new.gap > 1 {
                    toEnd(new, animated: false)
                    lastAway = false
                    onPosition(true, false)
                    return
                }
                // While parked at the end, if the bottom dock grows (pills/queue tray/multiline composer), keep the last reply above it.
                if atEnd, !growingUp, idle, old.visibleHeight > 0, new.visibleHeight < old.visibleHeight - 0.5, new.gap > 1 {
                    toEnd(new, animated: false)
                    lastAway = false
                    onPosition(true, false)
                    return
                }
                // A reply being written: its end stays in view as it grows, a little on every frame.
                // Whatever comes in at once, only a finger is you going elsewhere.
                if atEnd, writing, !held, !growingUp {
                    // The glide back from the arrow ends first.
                    if idle, new.gap > 0.1 { toEnd(new, animated: false) }
                    return
                }
                // Content growing at the bottom or gliding downward toward the new end while already atEnd
                // isn't the user scrolling up: keep atEnd = true so follow animations and subsequent arrivals stay pinned.
                if atEnd, !growingUp, !writing, new.height > old.height + 0.5 || new.y > old.y + 0.5 {
                    return
                }
                let isEnd = new.gap <= 40
                let isAway = isEnd ? false : ChatFollow.isAway(gap: new.gap, was: lastAway)
                lastAway = isAway
                onPosition(isEnd, isAway)
            }
            // What came in while the chat still moved: the rest of the way once it is still.
            .onChange(of: idle) {
                if idle, writing, atEnd, !held, last.place.gap > 0.1 { toEnd(last.place, animated: false) }
            }
            .onChange(of: jumpTrigger) {
                lastAway = false
                onPosition(true, false)
                toEnd(last.place, animated: true)
            }
    }
}

/// Where a chat is scrolled to and how tall it is. y counts from the top of the content, as ScrollPosition does;
/// the scroll geometry's offset counts from under the navigation bar.
struct ChatPlace: Equatable {
    var y: CGFloat
    var height: CGFloat
    /// Visible height between the top and bottom safe-area insets (above the floating pills and composer).
    var visibleHeight: CGFloat = 0

    /// From a ScrollGeometry's numbers. The container is the height between the insets; the visible rect is the whole
    /// scroll view, under the bar and the dock too, which put the end of the chat under the composer.
    init(offset: CGFloat, insetTop: CGFloat, height: CGFloat, container: CGFloat) {
        self.init(y: offset + insetTop, height: height, visibleHeight: container)
        self.insetTop = insetTop
    }

    /// Only so the bar and dock arriving count as a change. On iOS 26 they came in a frame after a geometry with the
    /// same y and height had been measured and thrown away, so the action never saw the chat end up under the dock.
    var insetTop: CGFloat = 0

    init(y: CGFloat, height: CGFloat, visibleHeight: CGFloat = 0) {
        self.y = y
        self.height = height
        self.visibleHeight = visibleHeight
    }

    /// Everything but where it's scrolled to: the same size at a new y means the chat was scrolled, not laid out.
    var size: [CGFloat] { [height, visibleHeight, insetTop] }

    /// Content y when the bottom of the chat sits cleanly at the top of the bottom safe-area inset.
    var maxY: CGFloat { max(0, height - visibleHeight) }
    /// How many points of content sit below the bottom of the visible safe area (0 at the true bottom).
    var gap: CGFloat { max(0, maxY - y) }

    /// The offset that keeps what was in view in place when a page went in above. Not at the end, where the bottom
    /// anchor already moves the chat. Added to where the finger has it now, since a page often goes in mid-scroll.
    static func kept(old: ChatPlace, new: ChatPlace, growingUp: Bool) -> CGFloat? {
        let grown = new.height - old.height
        guard growingUp, grown > 0.5 else { return nil }
        return new.y + grown
    }
}

@MainActor
/// A row that redraws only when what it shows changed. Without it every reply redrew its markdown whenever the chat
/// did (a page of older messages going in, a new message, the end coming into view): about 100 ms a time on a long
/// chat, felt as a stutter. The actions are compared by whether there is one; they do the same thing each time.
struct SameRow: View, Equatable {
    let row: MessageRow
    var body: some View { row }
    nonisolated static func == (a: SameRow, b: SameRow) -> Bool {
        MainActor.assumeIsolated {
            a.row.message == b.row.message && a.row.shows == b.row.shows && a.row.notes == b.row.notes && a.row.jobs == b.row.jobs && a.row.quoteKey == b.row.quoteKey && a.row.canThread == b.row.canThread && a.row.crew == b.row.crew && a.row.runLabel == b.row.runLabel
                && (a.row.onNext == nil) == (b.row.onNext == nil)
                && (a.row.onPick == nil) == (b.row.onPick == nil)
                && (a.row.onContinue == nil) == (b.row.onContinue == nil)
        }
    }
}

struct MessageRow: View {
    @Environment(AppStore.self) private var store
    let message: Message
    /// The emoji agents put on your message (Reactions).
    var shows: [Reactions.Shown] = []
    /// For a run: the progress notes of its turn, folded into its worked row.
    var notes: [Message] = []
    /// For a run: the background job reports its turn was about.
    var jobs: [Message] = []
    var onNext: ((String, String) -> Void)?
    var onPick: ((String, String) -> Void)? = nil
    var onContinue: ((String) -> Void)?
    var quoteKey: String?
    /// Offers Reply in thread or Move to a thread (BotThreads.threadable), worked out by the chat for every row at once.
    var canThread = false
    /// In a bot's own chat: its work, news and routine runs around this message (CrewChat). Nil elsewhere.
    var crew: CrewRow? = nil
    /// For the live run that ends the chat: what its live row says (RunAtEnd.shown), in place of a working line under it.
    var runLabel: String? = nil
    /// In a group: the bots' names, for the orange @mention tags.
    @Environment(\.mentionNames) private var mentionNames
    /// In a feed, your messages read from the left as plain text, under your face and name.
    @Environment(\.feed) private var feed
    @Environment(\.openRoute) var openRoute

    var body: some View {
        let _ = Redraws.note("MessageRow")
        switch message.role {
        case "user":
            let files = message.attachments ?? []
            let snippets = files.filter(Paste.isSnippet)
            let others = files.filter { !Paste.isSnippet($0) }
            // One row, so what the chat puts on a row (its id, the found mark) goes on it once.
            VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: feed ? .leading : .trailing, spacing: 6) {
                ForEach(snippets, id: \.id) { file in
                    SnippetCard(projectId: message.projectId, file: file)
                }
                if !message.text.isEmpty {
                    let words = mentionNames.isEmpty ? AttributedString(message.text) : MentionTags.tag(AttributedString(message.text), names: mentionNames, onInk: !feed)
                    Text(words)
                        .font(.callout)
                        .textSelection(.enabled)
                        .padding(.horizontal, feed ? 0 : 13)
                        .padding(.vertical, feed ? 0 : 7)
                        .foregroundStyle(feed ? Theme.ink : Theme.onInk)
                        .modifier(OwnGround(words: message.text, shown: words, feed: feed))
                        // Same as the Mac's Copy and Quote on your own messages.
                        .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
                        .contextMenu {
                            // The exact time, which the chat no longer shows under the bubble.
                            Text(Stamp.label(Date(timeIntervalSince1970: message.at / 1000)))
                            Button("Copy", systemImage: "doc.on.doc") { store.copy(message.text) }
                            if let quoteKey {
                                Button("Quote in reply", systemImage: "quote.opening") { store.quote(message.text, into: quoteKey) }
                            }
                            if let onThread = threadAction {
                                Button("Reply in thread", systemImage: "bubble.left.and.text.bubble.right", action: onThread)
                            }
                        }
                        .reactions(feed ? [] : shows) { id in id.flatMap { store.project($0)?.name } ?? store.project(message.projectId)?.name ?? "Your crew" }
                }
                ForEach(others, id: \.id) { file in
                    SentFile(projectId: message.projectId, file: file)
                }
                if let scheduled = message.scheduled {
                    HStack(spacing: 4) {
                        Image(systemName: "clock")
                        Text(scheduled.words(sent: message.at))
                    }
                    .font(.caption)
                    .foregroundStyle(Theme.ink3)
                    .padding(.trailing, feed ? 0 : 4)
                    .accessibilityElement(children: .combine)
                }
                if let state = message.midTurn, state != "read" {
                    MidTurnLine(message: message).padding(.trailing, feed ? 0 : 4)
                }
                if let line = shows.compactMap(\.line).first { LaterLine(line: line).padding(.trailing, feed ? 0 : 4) }
                if message.waiting == true {
                    WaitingLine().padding(.trailing, feed ? 0 : 4)
                }
                if inBotChat && crew == nil { ThreadsUnder(message: message) }
            }
            .frame(maxWidth: .infinity, alignment: feed ? .leading : .trailing)
            .padding(.leading, feed ? 0 : 44)
            // Work the bot started without a reply to sit in: a bubble of its own, on its side.
            if let crew, !crew.loose.isEmpty {
                WorkRows(ids: crew.loose, asking: crew.asking, host: message.id, plain: crew.plain)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            }
        case "assistant":
            if let crew, crew.plain, CrewChat.plainSaid(message) {
                // A plain chat: what the work said is a reply like any other, with the work's next steps under it.
                PlainSaid(message: message, latest: crew.latestDone, onNext: next, onPick: pick, quoteKey: quoteKey)
            } else if let crew, let lines = crew.updates {
                // A work chat: the news since your last message, as one card.
                UpdatesCard(lines: lines)
            } else if let crew, message.news != nil, message.fromTask != nil {
                NewsReply(message: message, live: crew.askLive, latest: crew.latestDone, plain: crew.plain)
            } else if let crew, !crew.work.isEmpty {
                // The reply and the work it started, one row.
                VStack(alignment: .leading, spacing: 3) {
                    ReplyText(text: message.text, at: message.at, message: message, steps: ideas, onNext: next, onPick: pick, quoteKey: quoteKey, onThread: threadAction)
                    WorkRows(ids: crew.work, asking: crew.asking, host: crew.host, plain: crew.plain)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                ReplyText(text: message.text, at: message.at, message: message, steps: ideas, onNext: next, onPick: pick, quoteKey: quoteKey, onThread: threadAction)
            }
        case "card":
            if let crew, let ids = crew.digest {
                RunDigest(ids: ids, plain: crew.plain)
            } else if let crew, crew.run, let id = message.cardTaskId, let task = store.task(id) {
                RunMessage(task: task, plain: crew.plain)
            } else if let id = message.cardTaskId, let task = store.task(id) {
                TaskCard(task: task, sent: message.cardSent)
                if let tip = tipFor(task, in: store) { TaskTip(id: tip, task: task) }
            }
        case "run":
            if let run = message.run { RunBlock(run: run, notes: notes, jobs: jobs.compactMap { $0.app?.job }, liveLabel: runLabel) }
        case "data":
            if let changes = message.changes { DataLine(message: message, changes: changes) }
        case "artifact":
            ArtifactCard(message: message, version: store.index.artifactVersion(of: message))
        case "form":
            FormChatCard(message: message, closed: message.taskId.flatMap { store.task($0) }?.status == "done")
        case "access":
            AccessCard(message: message)
        case "talk":
            if let talk = message.talk { CrewTalkCard(talk: talk, at: message.at) }
        default:
            if let block = message.blocked {
                BlockCard(message: message, block: block)
            } else if let wait = message.handoff?.wait {
                HandoffWaitCard(message: message, block: wait)
            } else if let app = message.app {
                AppLine(message: message, app: app)
            } else if let pr = message.pr {
                PrLineRow(text: message.text, pr: pr)
            } else if HairlineNote.shows(message) {
                HairlineNote(text: message.text)
            } else if let onContinue {
                ContinueLine(text: message.text, chat: quoteKey, action: { onContinue(message.id) })
            } else {
                Text(message.text).font(.footnote).foregroundStyle(Theme.ink2)
            }
        }
    }
}

/// "The app was closed" at the end of a chat, with Continue. The tap sends like a typed message (AppStore.pick):
/// until the chat has it, the button carries a spinner and takes no second tap.
@MainActor
struct ContinueLine: View {
    /// What Continue sends.
    static let words = "Continue where you left off."
    static let label = "Continue"
    @Environment(AppStore.self) private var store
    let text: String
    /// The chat's key, to see the send on its way.
    var chat: String?
    let action: () -> Void

    var body: some View {
        let going = chat.flatMap { store.picking(in: $0) } == Self.label
        HStack(spacing: 12) {
            Text(text).font(.footnote).foregroundStyle(Theme.ink2)
            TapButton(chat: chat ?? "", label: Self.label, height: 32, tap: action) { look in
                HStack(spacing: 6) {
                    if going { WaitMark(size: 12) }
                    Text(going ? "Continuing…" : "Continue")
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(look == .wait ? Theme.ink2 : look == .fill ? Theme.onInk : Theme.ink)
                .padding(.horizontal, 12)
                .frame(minHeight: 32)
                .background(look == .wait ? Theme.edge : look == .fill ? Theme.ink : Theme.raised, in: Capsule())
                .contentShape(Capsule())
            }
            .fixedSize()
        }
    }
}

extension MessageRow {
    var next: ((String) -> Void)? { onNext.map { f in { f($0, message.id) } } }
    var pick: ((String) -> Void)? { onPick.map { f in { f($0, message.id) } } }
    /// Its suggestions, unless one of them waits in the queue above the box: it stands there then.
    var ideas: [NextStep] {
        guard let steps = message.next, onNext != nil else { return [] }
        return store.tapWaits(TapKey.idea(message.id, "")) ? [] : steps
    }

    /// A message in a bot's own chat (not a task's, not a group's).
    var inBotChat: Bool { message.taskId == nil && (message.groupId ?? "").isEmpty }

    /// Reply in thread (your message) or Move to a thread (a reply), while that message of yours has no thread yet.
    /// The new thread opens once the Mac started it.
    /// Not read from the chat here: a row that read it drew again on every change to the chat.
    var threadAction: (() -> Void)? {
        guard canThread, inBotChat, message.role == "user" || message.role == "assistant" else { return nil }
        let id = message.id
        return { [store, openRoute] in
            Task { if let t = await store.threadFrom(messageId: id) { openRoute(.task(t)) } }
        }
    }
}

/// Work the bot started for one message of yours, hanging under it like a group post (the Mac's TaskThread): a filled
/// status pill with what it's doing or asking, count pills, and "3 replies". A tap opens the task.
@MainActor
struct ThreadsUnder: View {
    @Environment(AppStore.self) private var store
    let message: Message

    var body: some View {
        let slice = store.index.chat("p:" + message.projectId)
        let ids = slice.threadsUnder[message.id] ?? []
        let tasks = ids.compactMap { store.task($0) }
        if !tasks.isEmpty {
            VStack(alignment: .trailing, spacing: 10) {
                ForEach(tasks) { t in
                    BotThreadRow(task: t, titled: tasks.count > 1, sent: slice.threadsSent[BotThreads.sentKey(message.id, t.id)])
                }
            }
            .padding(.top, 2)
        }
    }
}

@MainActor
struct BotThreadRow: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    var titled = false
    /// The lead sent it a message rather than started it ("reopened" or "sent"): always titled, with a tag.
    var sent: String? = nil

    var body: some View {
        let slice = store.index.task(task.id)
        let made = slice.made
        let counts = WorkCounts.of(task: task, made: made, prs: slice.prs)
        let bot = store.project(task.projectId)
        let live = task.appStep.map { $0 + "…" } ?? (task.status == "working" ? (task.workflow?.line ?? ReplyWords.line(task.line)) : "")
        VStack(alignment: .trailing, spacing: 6) {
            NavigationLink(value: Route.task(task.id)) {
                VStack(alignment: .trailing, spacing: 6) {
                    if let sent {
                        HStack(alignment: .center, spacing: 6) {
                            SentTag(sent: sent)
                            Text(task.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).multilineTextAlignment(.trailing)
                        }
                    } else if titled {
                        Text(task.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).multilineTextAlignment(.trailing)
                    }
                    if !live.isEmpty {
                        HStack(spacing: 6) {
                            Text(live).font(.subheadline).foregroundStyle(Theme.ink2).lineLimit(1)
                            StatusChip(status: task.status, filled: true)
                        }
                    }
                    CountPills(counts: counts, status: live.isEmpty ? task.status : nil, trailing: true)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if task.status == "needs", task.question != nil {
                QuestionBody(task: task)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            OverlapLine(task: task)
            NavigationLink(value: Route.task(task.id)) {
                RepliesLine(bots: bot.map { [$0] } ?? [], replies: made.replies, lastAt: made.lastReplyAt, fresh: store.index.task(task.id).new, trailing: true)
            }
            .buttonStyle(.plain)
        }
        .padding(.trailing, 10)
        .overlay(alignment: .trailing) {
            Capsule().fill(Theme.edge.opacity(0.85)).frame(width: 2)
        }
        .padding(.trailing, 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Thread: \(sent == "reopened" ? "Reopened, " : sent != nil ? "Sent, " : "")\(task.title). \(Words.status(task.status)). \(made.replies) \(made.replies == 1 ? "reply" : "replies")")
    }
}

/// A task in a chat, like a thread in a team chat (the Mac's TaskCard): its title and status, what it's doing, its
/// question if it has one, small count pills for what it made, and "3 replies". A tap opens it.
@MainActor
struct TaskCard: View {
    @Environment(AppStore.self) private var store
    let task: AgentTask
    /// The lead sent it a message rather than started it ("reopened" or "sent"): a tag before the title.
    var sent: String? = nil

    private var done: Bool { task.status == "done" }

    var body: some View {
        let _ = Redraws.note("TaskCard")
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        let slice = store.index.task(task.id)
        let made = slice.made
        let counts = WorkCounts.of(task: task, made: made, prs: slice.prs)
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 0) {
                NavigationLink(value: Route.task(task.id)) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            if let sent { SentTag(sent: sent) }
                            Text(task.title).font(.callout.weight(.semibold)).multilineTextAlignment(.leading)
                                .foregroundStyle(done ? Theme.ink2 : Theme.ink)
                            Spacer(minLength: 4)
                            StatusChip(status: task.status)
                        }
                        if let step = task.workflow?.line {
                            Text(step).font(.caption.weight(.medium)).foregroundStyle(Theme.ink3).lineLimit(1)
                        }
                        if !(task.status == "needs" && task.question != nil), !task.line.isEmpty {
                            // What it is doing now changes every few seconds: one line, so the card keeps its height
                            // and the chat stays still, as on the Mac.
                            Text(ReplyWords.line(task.line)).font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.leading)
                                .lineLimit(task.status == "working" ? 1 : 2)
                        }
                        CountPills(counts: counts)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                // Square veil: the card's own shape clips it.
                .buttonStyle(CardPress(radius: 0))
                if showsFooter {
                    VStack(alignment: .leading, spacing: 10) {
                        OverlapLine(task: task)
                        if task.status == "needs", task.question != nil { QuestionBody(task: task) }
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 14)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(done ? Color.clear : Theme.raised, in: shape)
            .clipShape(shape)
            .overlay { if done { shape.strokeBorder(Theme.line) } }
            NavigationLink(value: Route.task(task.id)) {
                RepliesLine(replies: made.replies, lastAt: made.lastReplyAt, fresh: store.index.task(task.id).new)
            }
            .buttonStyle(.plain)
        }
    }

    private var hasOverlap: Bool { !(task.overlaps ?? []).isEmpty && !done }

    /// The overlap warning or the question sit under the body.
    private var showsFooter: Bool {
        (task.status == "needs" && task.question != nil) || hasOverlap
    }
}

/// What the agent did during one turn: its phases, each one line. Tap a phase for its steps.
/// When the turn ends the block folds into a timer row ("Worked for 4m 12s · 9 updates" for VoiceOver): unfolded, its progress notes show
/// in order among the phases, on a quiet rule.
@MainActor
struct RunBlock: View {
    let run: Run
    /// The turn's progress notes, oldest first.
    var notes: [Message] = []
    /// The background job reports this turn was about: they show here, not as messages.
    var jobs: [JobReport] = []
    /// While the run is live and ends the chat: what its live phase says (the newest progress note, or the Mac's own
    /// step), since no working line shows under it then. Nil: the phase's own title.
    var liveLabel: String? = nil
    /// Its reply is being written under it: the bubble took the live row's place.
    @Environment(\.replying) private var replying
    @State private var open: Set<Int> = []
    @State private var unfolded = false

    private var title: String {
        var t = "\(run.cut == nil ? "Worked for" : "Stopped after") \(Words.duration(ms: (run.endedAt ?? run.startedAt) - run.startedAt))"
        if !jobs.isEmpty { t += " · " + JobReport.title(jobs) }
        if !notes.isEmpty { t += " · " + ProgressNotes.count(notes.count) }
        return t
    }

    var body: some View {
        if run.live ? shownPhases.isEmpty == false : !(run.phases.isEmpty && notes.isEmpty && jobs.isEmpty) {
            VStack(alignment: .leading, spacing: 4) {
                if !run.live {
                    Button {
                        withAnimation(.snappy) { unfolded.toggle() }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.bold))
                                .rotationEffect(.degrees(unfolded ? 90 : 0))
                            // Fewer words, more icons: a timer (or stop) and the time, a bubble and the note count.
                            // The words stay in the VoiceOver label (title).
                            RowSymbol(run.cut == nil ? "timer" : "stop.circle")
                            Text(Words.duration(ms: (run.endedAt ?? run.startedAt) - run.startedAt))
                            if !jobs.isEmpty {
                                Text("·")
                                Image(systemName: JobReport.symbol(jobs))
                                Text(JobReport.title(jobs)).lineLimit(1)
                            } else if !notes.isEmpty {
                                Text("·")
                                Image(systemName: "text.bubble")
                                Text("\(notes.count)")
                            }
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
                    .accessibilityHint(unfolded ? "Hides what it did" : "Shows what it did")
                }
                // While the turn runs, its notes stay out: the newest is the live phase's label (liveLabel), or the
                // working line at the end of the chat when the run isn't the last thing there.
                if run.live || unfolded {
                    if run.live || (notes.isEmpty && jobs.isEmpty) {
                        phases
                    } else {
                        VStack(alignment: .leading, spacing: 4) {
                            if !jobs.isEmpty { JobReports(jobs: jobs) }
                            ForEach(Array(ProgressNotes.timeline(phases: run.phases, notes: notes).enumerated()), id: \.offset) { _, entry in
                                switch entry {
                                case let .phase(i): phaseRow(i)
                                case let .note(m): NoteLine(message: m)
                                }
                            }
                        }
                        .padding(.leading, 12)
                        .overlay(alignment: .leading) {
                            Rectangle().fill(Theme.line).frame(width: 1).padding(.vertical, 2)
                        }
                        .padding(.leading, 2)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var phases: some View {
        ForEach(shownPhases, id: \.self) { i in phaseRow(i) }
    }

    /// The live one makes room for the reply, unless you have it open.
    private var shownPhases: [Int] {
        run.phases.indices.filter { !(replying && run.live && run.phases[$0].state == "live" && !open.contains($0)) }
    }

    private func phaseRow(_ i: Int) -> some View {
        // The first live phase, as the Mac picks it (liveRunTitle in app/src/ui/runs.tsx).
        let label = run.live && liveLabel != nil && i == run.phases.firstIndex(where: { $0.state == "live" }) ? liveLabel : nil
        return PhaseRow(phase: run.phases[i], label: label, since: run.live ? run.startedAt : nil, open: open.contains(i)) {
            withAnimation(.snappy) {
                if open.contains(i) { open.remove(i) } else { open.insert(i) }
            }
        }
    }
}

/// A progress note in an unfolded worked row: small and quiet, with its time.
private struct NoteLine: View {
    let message: Message

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(Date(timeIntervalSince1970: message.at / 1000).formatted(date: .omitted, time: .shortened))
                .font(.caption2.monospacedDigit())
            Text(ReplyWords.line(message.text))
                .font(.footnote)
                .multilineTextAlignment(.leading)
                .textSelection(.enabled)
        }
        .foregroundStyle(Theme.ink3)
        .padding(.vertical, 3)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

@MainActor
private struct PhaseRow: View {
    @Environment(\.workCat) private var cat
    @Environment(\.workAsks) private var asks
    let phase: RunPhase
    /// Said in place of the title while this is the live phase of the run that ends the chat (RunBlock.liveLabel).
    var label: String? = nil
    /// When the running turn started: its live phase says for how long, so long work never looks stuck.
    var since: Double? = nil
    let open: Bool
    let toggle: () -> Void

    private var hasBody: Bool { !phase.steps.isEmpty || !(phase.thinking ?? "").isEmpty }

    /// Groups the app makes are named in the past tense; while live they read as now.
    private var title: String {
        if let label, phase.state == "live" { return label }
        guard phase.auto == true, phase.state == "live" else { return phase.title }
        switch phase.title {
        case "Looked around": return "Looking around"
        case "Edited files": return "Editing files"
        case "Ran commands": return "Running commands"
        case "Used git": return "Using git"
        case "Searched the web": return "Searching the web"
        case "Used the sandbox": return "Using the sandbox"
        case "Used tools": return "Using tools"
        case "Used helpers": return "Using helpers"
        case "Made images": return "Making images"
        default: return phase.title
        }
    }

    private var meta: String {
        guard phase.state == "done" else { return "" }
        var parts: [String] = []
        if !phase.steps.isEmpty { parts.append(phase.steps.count == 1 ? "1 step" : "\(phase.steps.count) steps") }
        if let a = phase.startedAt, let b = phase.endedAt { parts.append(Words.duration(ms: b - a)) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(action: toggle) {
                HStack(spacing: 9) {
                    Group {
                        switch phase.state {
                        case "live": WorkMark(job: asks ? .ask : Job(words: title, step: phase.steps.last), cat: cat)
                        case "done": Image(systemName: "checkmark.circle")
                        default: Image(systemName: "circle.dashed")
                        }
                    }
                    .frame(width: 18)
                    Text(title).multilineTextAlignment(.leading)
                    Spacer(minLength: 6)
                    if phase.state == "live", let since {
                        TimelineView(.periodic(from: Date(timeIntervalSince1970: since / 1000), by: 60)) { now in
                            Text(ProgressNotes.sofar(since: since, now: now.date.timeIntervalSince1970 * 1000))
                                .font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                        }
                    } else {
                        Text(meta).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                    }
                    if hasBody {
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(Theme.ink3)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .font(.subheadline)
                .foregroundStyle(phase.state == "todo" ? Theme.ink3 : phase.state == "live" ? Theme.ink : Theme.ink2)
                .padding(.vertical, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!hasBody)
            if open && hasBody {
                VStack(alignment: .leading, spacing: 6) {
                    if let thinking = phase.thinking, !thinking.isEmpty {
                        Text(thinking).font(.footnote).foregroundStyle(Theme.ink2)
                    }
                    ForEach(Array(phase.steps.enumerated()), id: \.offset) { _, step in
                        Label(step, systemImage: Self.icon(step))
                            .font(.footnote)
                            .foregroundStyle(Theme.ink2)
                    }
                }
                .padding(.leading, 27)
                .padding(.bottom, 6)
            }
        }
    }

    /// An icon for a step, from how its line starts.
    static func icon(_ step: String) -> String {
        if step.hasPrefix("Edited") || step.hasPrefix("Wrote") { return "pencil" }
        if step.hasPrefix("Ran git") || step.hasPrefix("Ran gh") { return "arrow.triangle.branch" }
        if step.hasPrefix("Ran") { return "terminal" }
        if step.hasPrefix("Searched") || step.hasPrefix("Looked for") { return "magnifyingglass" }
        if step.hasPrefix("Read") { return "doc" }
        if step.contains("sandbox") { return "display" }
        return "checkmark"
    }
}

/// An agent at work, at the bottom of its chat: what it is doing now where its reply will be (WorkPill), and live retrying/slow/stalled health.
@MainActor
struct WorkingLine: View {
    @Environment(AppStore.self) private var store
    @Environment(\.workCat) private var cat
    let label: String
    var health: RunHealth? = nil
    var agentId: String = "claude"
    var onRetry: (() async -> Bool)? = nil
    var onSwitch: ((String) async -> Bool)? = nil
    /// "retry", or the AI being switched to, from the tap until the turn's health changes or the call fails: the
    /// buttons used to look the same until the Mac reacted.
    @State private var acting: String?

    private func act(_ what: String, _ work: @escaping () async -> Bool) {
        guard acting == nil else { return }
        acting = what
        Task { @MainActor in
            if !(await work()) { acting = nil; return }
            // The Mac's next state says how it went (onChange below). If it somehow never does, the buttons come back.
            try? await Task.sleep(for: .seconds(PendingAnswers.staleAfter))
            if acting == what { acting = nil }
        }
    }

    private func healthText(now: Date) -> String {
        guard let h = health, h.phase != "active" else { return label }
        let ai = Words.agent(agentId)
        let ms = now.timeIntervalSince1970 * 1000
        if h.phase == "retrying" {
            let left = h.retryAt.map { max(1, Int(ceil(($0 - ms) / 1000))) }
            let count = (h.attempt != nil && h.maxAttempts != nil) ? " (\(h.attempt!) of \(h.maxAttempts!))" : ""
            return "\(ai) is busy · retrying\(left.map { " in \($0)s" } ?? "")\(count)"
        }
        let elapsed = max(1, Int((ms - (h.lastEventAt ?? h.since)) / 1000))
        let dur = elapsed < 60 ? "\(elapsed)s" : "\(elapsed / 60)m" + (elapsed % 60 > 0 ? " \(elapsed % 60)s" : "")
        if h.phase == "stalled" { return "No response from \(ai) for \(dur)" }
        return "Waiting on \(ai) · \(dur)"
    }

    var body: some View {
        let special = health != nil && health?.phase != "active"
        TimelineView(.periodic(from: .now, by: special ? 1 : 60)) { ctx in
            let shown = healthText(now: ctx.date)
            VStack(alignment: .leading, spacing: 8) {
                WorkPill(words: shown, line: special ? health?.phase : nil, cat: cat, job: special ? (health?.phase == "stalled" ? .rest : .think) : nil)
                if health?.phase == "stalled" {
                    let alt = store.readyAgents.first { $0 != agentId }
                    HStack(spacing: 8) {
                        if let onRetry {
                            Button { act("retry") { await onRetry() } } label: {
                                HStack(spacing: 6) {
                                    if acting == "retry" { WaitMark(size: 12) }
                                    Text(acting == "retry" ? "Retrying…" : "Retry")
                                }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Theme.ink)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Theme.raised, in: Capsule())
                            }
                        }
                        if let alt, let onSwitch {
                            Button { act(alt) { await onSwitch(alt) } } label: {
                                HStack(spacing: 6) {
                                    if acting == alt { WaitMark(size: 12) }
                                    Text(acting == alt ? "Switching to \(Words.agent(alt))…" : "Switch to \(Words.agent(alt))")
                                }
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.ink2)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Theme.raised, in: Capsule())
                            }
                        }
                    }
                    .disabled(acting != nil)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(shown)
        }
        .onChange(of: health?.phase) { acting = nil }
    }
}

/// At the top of a chat while older messages are still to come: the next page goes in once your finger lifts.
/// Three dots in a bubble, centred.
struct OlderDots: View {
    var body: some View {
        TypingDots()
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .background(Theme.raised, in: Capsule())
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Loading earlier messages")
    }
}

struct TypingDots: View {
    @State private var on = false

    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<3, id: \.self) { i in
                Circle()
                    .fill(Theme.ink3)
                    .frame(width: 7, height: 7)
                    // Only the fade repeats: applied to the whole dot, the endless animation also caught where the
                    // row was laid out, so the dots drifted away from their bubble.
                    .animation(.easeInOut(duration: 0.6).repeatForever().delay(Double(i) * 0.15)) { $0.opacity(on ? 1 : 0.3) }
            }
        }
        .padding(.vertical, 6)
        .onAppear { on = true }
        .accessibilityLabel("Thinking")
    }
}

@MainActor
private enum SnippetCache {
    static var texts: [String: String] = [:]
}

/// A sent pasted-text .txt attachment: compact collapsible snippet card showing the first lines with a fade.
@MainActor
private struct SnippetCard: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    let file: Attachment
    @State private var open = false
    @State private var text: String? = nil
    @State private var loading = false
    @State private var failed = false
    @State private var copied = false

    private var cacheKey: String { "\(projectId)/\(file.id)" }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        let lines = text.map(Paste.snippetLines)
        let preview = text.map { open ? $0 : $0.split(separator: "\n", omittingEmptySubsequences: false).prefix(4).joined(separator: "\n") }
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy(duration: 0.2)) { open.toggle() }
                if open && text == nil { Task { await load() } }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "doc.text")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.ink2)
                        .frame(width: 30, height: 30)
                        .background(Theme.bg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    VStack(alignment: .leading, spacing: 1) {
                        Text(lines.map { "Pasted text · \($0) lines" } ?? "Pasted text")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.ink)
                            .lineLimit(1)
                        Text("TXT · \(FileLabel.size(file.size ?? 0))\(open ? "" : " · tap to expand")")
                            .font(.caption2)
                            .foregroundStyle(Theme.ink3)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(Theme.ink3)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if let preview, !preview.isEmpty {
                Group {
                    if open {
                        ScrollView {
                            Text(preview)
                                .font(.system(.caption2, design: .monospaced))
                                .foregroundStyle(Theme.ink2)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(maxHeight: 240)
                    } else {
                        Text(preview)
                            .font(.system(.caption2, design: .monospaced))
                            .foregroundStyle(Theme.ink2)
                            .lineLimit(4)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .mask {
                                LinearGradient(stops: [
                                    .init(color: .black, location: 0),
                                    .init(color: .black, location: 0.55),
                                    .init(color: .clear, location: 1),
                                ], startPoint: .top, endPoint: .bottom)
                            }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 10)
            } else if open && loading {
                WaitMark(size: 16).foregroundStyle(Theme.ink3).padding(.horizontal, 12).padding(.bottom, 10)
            } else if open && failed {
                Text("Couldn't load snippet.").font(.caption).foregroundStyle(Theme.ink3).padding(.horizontal, 12).padding(.bottom, 10)
            }

            if open, let text {
                HStack(spacing: 8) {
                    Button(copied ? "Copied" : "Copy") {
                        UIPasteboard.general.string = text
                        copied = true
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(1.4))
                            copied = false
                        }
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(copied ? Theme.add : Theme.ink2)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Theme.hover, in: Capsule())
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 10)
            }
        }
        .frame(maxWidth: 300, alignment: .leading)
        .background(Theme.raised, in: shape)
        .overlay(shape.strokeBorder(Theme.edge, lineWidth: 1))
        .task(id: cacheKey) {
            if let cached = SnippetCache.texts[cacheKey] {
                text = cached
            } else if (file.size ?? 0) <= 256 * 1024 {
                await load()
            }
        }
    }

    private func load() async {
        guard !loading, text == nil, let api = store.api else { return }
        loading = true
        defer { loading = false }
        do {
            let url = try await api.download(project: projectId, file: file)
            let s = try String(contentsOf: url, encoding: .utf8)
            SnippetCache.texts[cacheKey] = s
            text = s
            failed = false
        } catch {
            failed = true
        }
    }
}

/// Queued prompts waiting behind a live turn (or paused or scheduled). Hidden when empty. What waits for the computer to
/// wake stands in the chat itself (WaitingBubble).
@MainActor
struct QueueTray: View {
    @Environment(AppStore.self) private var store
    let projectId: String
    var taskId: String? = nil
    var busy = false
    /// The chat's AI, for whether it can read while it works.
    var agent: String? = nil
    /// While typing: only the counts, one line each, so the chat keeps its room on a small phone.
    var collapsed = false
    @State private var editing: QueuedPrompt?
    @State private var editDraft = ""
    /// Queued messages with a call on its way (Send now, Run now, Remove), and "resume" for Resume queue: their
    /// buttons wait, so a second tap can't send one twice.
    @State private var working: Set<String> = []

    /// This chat's message box, where a removed message's words go back.
    private var boxKey: String { taskId.map { "t:" + $0 } ?? "p:" + projectId }

    private func run(_ id: String, _ work: @escaping () async -> Bool) {
        guard !working.contains(id) else { return }
        working.insert(id)
        Task { @MainActor in
            _ = await work()
            working.remove(id)
        }
    }

    /// Takes a message out of the Mac's queue. It was typed, so it isn't thrown away: its words go back in the message box
    /// when that is empty, else the line at the bottom offers Undo.
    private func remove(_ q: QueuedPrompt) {
        run(q.id) {
            guard await store.cancelQueued(q.id) else { return false }
            if QueueRemove.backInBox(draft: store.drafts[boxKey], files: q.attachments?.count ?? 0) {
                store.drafts[boxKey] = q.text
            } else {
                store.say("Removed from the queue") { Task { @MainActor in await store.requeue(q) } }
            }
            return true
        }
    }

    private func tagOf(_ q: QueuedPrompt) -> String? {
        if q.kind == "scheduled", let at = q.runAt {
            let d = Date(timeIntervalSince1970: at / 1000)
            return "At " + d.formatted(date: Calendar.current.isDateInToday(d) ? .omitted : .abbreviated, time: .shortened)
        }
        if q.kind == "after_task", let depId = q.afterTaskId {
            let t = store.task(depId)
            return "After " + (t?.title ?? "task")
        }
        if q.paused == true || q.kind == "paused" { return "Paused" }
        return nil
    }

    var body: some View {
        let items = store.queued(projectId: projectId, taskId: taskId)
        if !items.isEmpty {
            let paused = items.contains { $0.paused == true || $0.kind == "paused" }
            VStack(alignment: .leading, spacing: 6) {
                if !items.isEmpty {
                    HStack {
                        let scheduled = items.filter { $0.kind == "scheduled" || $0.kind == "after_task" }.count
                        let title = paused
                            ? "Paused · \(items.count) queued"
                            : scheduled == items.count
                            ? (scheduled == 1 ? "Scheduled" : "\(scheduled) scheduled")
                            : MidTurn.trayTitle(items.count, agent: agent) + (collapsed && items.count > 1 ? " · \(items.count)" : "")
                        Text(title)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.ink2)
                        Spacer(minLength: 8)
                        if paused {
                            Button {
                                run("resume") { await store.resumeQueue(projectId: projectId, taskId: taskId) }
                            } label: {
                                HStack(spacing: 5) {
                                    if working.contains("resume") { WaitMark(size: 12) }
                                    Text(working.contains("resume") ? "Resuming…" : "Resume queue")
                                }
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.ink)
                            .disabled(working.contains("resume"))
                        }
                    }
                    if !collapsed { ForEach(items) { q in
                        HStack(spacing: 8) {
                            Image(systemName: "clock")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Theme.ink3)
                            // A tap on the words edits them. The pencil that was here sat a few points from Remove.
                            Button {
                                editing = q
                                editDraft = q.text
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(q.text.isEmpty ? (q.attachments?.map(\.name).joined(separator: ", ") ?? "") : q.text)
                                        .font(.subheadline)
                                        .foregroundStyle(Theme.ink)
                                        .lineLimit(1)
                                    if let tag = tagOf(q) {
                                        Text(tag)
                                            .font(.caption2)
                                            .foregroundStyle(Theme.ink3)
                                            .lineLimit(1)
                                    }
                                }
                                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Edits the queued message")
                            let going = working.contains(q.id)
                            Button {
                                run(q.id) { await store.sendQueuedNow(q.id) }
                            } label: {
                                HStack(spacing: 5) {
                                    if going { WaitMark(size: 12) }
                                    Text(q.kind == "scheduled" || q.kind == "after_task" ? "Run now" : "Send now")
                                }
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.ink)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(Theme.hover, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityValue(going ? "Sending" : "")
                            Button {
                                remove(q)
                            } label: { TrayRemove() }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove queued message")
                            .disabled(going)
                        }
                    } }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous).stroke(Theme.line) }
            .padding(.horizontal, 12)
            .padding(.top, 6)
            .sheet(item: $editing) { q in
                NavigationStack {
                    Form {
                        TextField("Message", text: $editDraft, axis: .vertical)
                            .lineLimit(3...8)
                    }
                    .navigationTitle("Edit queued message")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { editing = nil } }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Save") {
                                let t = editDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                                guard !t.isEmpty else { return }
                                let id = q.id
                                editing = nil
                                Task { @MainActor in await store.editQueued(id, text: t) }
                            }
                            .disabled(editDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                }
                .notices()
                .presentationDetents([.medium])
                .presentationBackground(Theme.bg)
            }
        }
    }
}

/// Remove on a row of the queue tray: a small x with a full 44pt to the finger, kept clear of the row's other button.
private struct TrayRemove: View {
    var body: some View {
        CentredSymbol("xmark", size: 12, weight: .semibold)
            .foregroundStyle(Theme.ink3)
            .frame(width: 28, height: 28)
            .frame(width: Theme.hit, height: Theme.hit)
            .contentShape(Rectangle())
            .padding(.vertical, -8)
            .padding(.trailing, -10)
    }
}

/// Sheet for scheduling a message to run later (preset times, custom date, after an open task, or paused).
@MainActor
private struct RunLaterSheet: View {
    @Environment(AppStore.self) private var store
    let projectId: String?
    let except: String?
    let onPick: (_ kind: String, _ runAt: Double?, _ afterTaskId: String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var customDate = Date().addingTimeInterval(3600)

    private var tomorrowNine: Date {
        let cal = Calendar.current
        let next = cal.date(byAdding: .day, value: 1, to: Date()) ?? Date().addingTimeInterval(86_400)
        return cal.date(bySettingHour: 9, minute: 0, second: 0, of: next) ?? next
    }

    private var openTasks: [AgentTask] {
        guard let projectId else { return [] }
        return store.index.project(projectId).ownTasks.filter { $0.id != except && $0.status != "done" && $0.status != "ready" }
    }

    var body: some View {
        NavigationStack {
            List {
                Section("At a time") {
                    Button("In 30 minutes") {
                        onPick("scheduled", Date().addingTimeInterval(30 * 60).timeIntervalSince1970 * 1000, nil)
                        dismiss()
                    }
                    Button("In 1 hour") {
                        onPick("scheduled", Date().addingTimeInterval(60 * 60).timeIntervalSince1970 * 1000, nil)
                        dismiss()
                    }
                    Button("Tomorrow morning · 9:00 AM") {
                        onPick("scheduled", tomorrowNine.timeIntervalSince1970 * 1000, nil)
                        dismiss()
                    }
                    // One row: pick the time, then Schedule beside it.
                    HStack(spacing: 8) {
                        DatePicker("Pick a time", selection: $customDate, in: Date().addingTimeInterval(60)..., displayedComponents: [.date, .hourAndMinute])
                            .labelsHidden()
                        Spacer(minLength: 0)
                        Button("Schedule") {
                            onPick("scheduled", customDate.timeIntervalSince1970 * 1000, nil)
                            dismiss()
                        }
                        .buttonStyle(InkButton())
                    }
                }
                if !openTasks.isEmpty {
                    Section("After a task finishes") {
                        ForEach(openTasks.prefix(5)) { t in
                            Button("After \u{201C}\(t.title)\u{201D}") {
                                onPick("after_task", nil, t.id)
                                dismiss()
                            }
                        }
                    }
                }
                Section {
                    Button("Save for later (paused)") {
                        onPick("paused", nil, nil)
                        dismiss()
                    }
                }
            }
            .navigationTitle("Run later")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .notices()
        .presentationDetents([.medium, .large])
        // Solid: at half height iOS 26 makes the sheet glass, and the chat showed through the rows.
        .presentationBackground(Theme.bg)
    }
}

/// The message box at the bottom of a chat. Keeps what you typed and attached per chat until it is sent.
/// One line: "+" (photos or files, as on the Mac), the text, Send (or Stop while busy and empty). Longer text gets the
/// full width of the box, with the buttons in a row under it (ComposerShape).
/// The model lives in the task’s ⋯ menu and the project’s settings. No plan usage here (it is in the chat’s ⋯ menu and Settings): even near the limit,
/// "91% · resets …" took half the box (Lucas, 2026-11-22).
@MainActor
/// Kept still while bots work: `.equatable()` where a chat uses it. It is rebuilt with new actions on every step of
/// the chat's bot, and without this the whole message box drew again each time. The actions are compared by whether
/// there is one: they do the same thing each time, for the same chat.
extension Composer: Equatable {
    nonisolated static func == (a: Composer, b: Composer) -> Bool {
        a.placeholder == b.placeholder && a.draftKey == b.draftKey && a.projectId == b.projectId && a.busy == b.busy
            && (a.onStop == nil) == (b.onStop == nil) && (a.onSendNow == nil) == (b.onSendNow == nil) && (a.onAfter == nil) == (b.onAfter == nil) && a.live == b.live && (a.onSchedule == nil) == (b.onSchedule == nil)
            && a.runLaterAfter == b.runLaterAfter && a.runLaterExcept == b.runLaterExcept
            && Self.shown(a.mentions) == Self.shown(b.mentions) && a.mentionModels == b.mentionModels
    }

    /// What the box shows of the bots you can @tag: names and faces. Not the whole bot, which changes on every step its
    /// lead takes, so the box drew again whenever any crew member worked.
    private nonisolated static func shown(_ bots: [Project]) -> [BotFace] {
        bots.map(BotFace.init)
    }
}

/// The message box of a bot's or a task's own chat, where the other crew members can be @tagged. The crew is read
/// here, not by the chat's screen: the list changes on every step of every crew member's lead, and read by the screen
/// it drew the whole chat again each time. The box itself draws again only when a name or face changes (Composer ==).
@MainActor
struct CrewComposer: View {
    @Environment(AppStore.self) private var store
    /// The bot whose chat it is, left out. Nil: nobody to @tag.
    let except: String?
    let composer: Composer

    var body: some View {
        var box = composer
        if let except { box.mentions = store.projects.filter { $0.id != except } }
        return box.equatable()
    }
}

struct Composer: View {
    @Environment(AppStore.self) private var store
    let placeholder: String
    /// Which chat this is, so its draft is its own.
    let draftKey: String
    /// Where attached files go. Nil: no "+".
    var projectId: String? = nil
    /// Agent is running: empty box shows Stop.
    var busy = false
    /// This AI reads while it works, so Send always sends now. For the others Send queues, and a long press offers
    /// Send now, which stops their work.
    var live = false
    /// "After this": the message waits until everything that runs is done.
    /// Says whether the Mac took the stop.
    var onStop: (() async -> Bool)? = nil
    var onAfter: ((String, [Attachment]) async -> Bool)? = nil
    var onSendNow: ((String, [Attachment]) async -> Bool)? = nil
    var onSchedule: ((String, [Attachment], String, Double?, String?) async -> Bool)? = nil
    /// Run later can wait for one of this bot's open tasks. Read only in the Run later sheet: read by the chat, every
    /// step of a sibling task drew the chat again.
    var runLaterAfter: String? = nil
    /// The task whose chat this is, left out of that list.
    var runLaterExcept: String? = nil
    /// A group's bots: typing "@" and part of a name shows them in a list over the box. Empty: no suggestions.
    var mentions: [Project] = []
    /// The model each of those bots is on, by bot id: shown in the list, and in the tags over the box once your message
    /// names one (where a tap picks another for this message).
    var mentionModels: [String: ModelStamp] = [:]
    /// Returns whether the message went out. The text and files stay if it didn't.
    let send: (String, [Attachment]) async -> Bool
    @State private var sending = false
    @State private var showRunLater = false
    /// Counts sends, for the light tap of haptics as a message leaves.
    @State private var sent = 0
    @State private var caret = 0
    @State private var moveCaret: Int?
    /// Stop was tapped: the button waits with a spinner until the agent has stopped (busy clears) or the call failed.
    @State private var stopping = false
    /// Counts taps on Stop, for their haptic, and tells one tap's wait from the next.
    @State private var stops = 0
    /// Send was tapped with a file in the box that didn't attach: asked first, since it would go without it.
    @State private var askingFailed = false
    /// Which way that Send went.
    @State private var askedHow = How.now

    private enum How { case now, interrupt, after }
    @Environment(\.accessibilityReduceMotion) private var calm
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var tall
    @State private var sizer = ComposerSizer()
    @State private var boxWidth = ComposerSizer.guess()
    @State private var place = BoxPlace()

    /// Where the box is on the screen, for a message to start from. Not SwiftUI state: it changes with every frame of
    /// the keyboard and nothing is drawn from it.
    private final class BoxPlace { var frame = CGRect.zero }

    /// The box's shape with these words in it.
    private func shape(_ text: String, buttons: CGFloat) -> ComposerShape {
        let lead = projectId == nil ? ComposerShape.side : RoundIcon.target + ComposerShape.gap
        return sizer.shape(.init(chat: draftKey, text: text, names: Groups.tagNames(mentions.map(\.name)), box: boxWidth,
                                 beside: boxWidth - lead - buttons, short: tall == .compact, type: typeSize, talking: talking))
    }

    /// Talk instead of type (Talk.swift): this box listens, or is paused in the middle of it.
    private var talk: Talk { .shared }
    private var talking: Bool { talk.key == draftKey }
    private var talkBox: Talk.Box {
        let key = draftKey, store = store, sizer = sizer
        return Talk.Box(
            key: key,
            text: { store.drafts[key] ?? "" },
            put: { new in
                var moves = Transaction()
                moves.boxMoves = true
                withTransaction(moves) { store.drafts[key] = new.isEmpty ? nil : new }
            },
            caret: { (sizer.typeHere as? UITextView)?.selectedRange },
            moveCaret: { moveCaret = $0 },
            shows: { Talk.shows(sizer.typeHere) },
            names: store.projects.map(\.name) + store.live.groups.map(\.name),
            say: { store.say($0) },
            owner: sizer
        )
    }

    /// Asked from the Action button or Control Center: this box listens as soon as it is the one in front and the app is
    /// open. Where the phone can't turn talk into words, the keyboard comes up instead, with its own microphone.
    private func talkAsAsked() async {
        guard talk.wanted != nil else { return }
        await talk.ready()
        while talk.wanted != nil, !(UIApplication.shared.applicationState == .active && !Opening.shared.on && talkBox.shows()) {
            try? await Task.sleep(for: .milliseconds(100))
            if Task.isCancelled { return }
        }
        guard talk.takeWanted() else { return }
        if projectId != nil, talk.can { talk.start(talkBox) } else { sizer.typeHere?.becomeFirstResponder() }
    }

    /// The quieter Stop beside Send while you type.
    private static let quietStop: CGFloat = 32

    /// How long Stop waits for the agent to stop before the button comes back by itself.
    static let stopPatience: TimeInterval = 20

    private func stop() {
        guard !stopping, let onStop else { return }
        stopping = true
        stops += 1
        let mine = stops
        Task { @MainActor in
            // It failed: the notice says why, and Stop is there to try again.
            if !(await onStop()) { stopping = false; return }
            // The Mac's next state says it stopped (onChange of busy). If that never comes, the button comes back.
            try? await Task.sleep(for: .seconds(Self.stopPatience))
            if stops == mine { stopping = false }
        }
    }

    /// Send or Send now. With a file in the box that didn't attach it asks first (AttachGate); `anyway` is the
    /// answer "Send without it", which takes those files out of the box.
    private func go(_ how: How, anyway: Bool = false) {
        var files = store.draftFiles[draftKey] ?? []
        if AttachGate.failed(files) > 0 {
            guard anyway else {
                askedHow = how
                askingFailed = true
                return
            }
            files.removeAll { $0.error != nil }
            store.draftFiles[draftKey] = files.isEmpty ? nil : files
        }
        let out = (store.drafts[draftKey] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let attached = files.compactMap(\.attachment)
        guard !out.isEmpty || !attached.isEmpty, !files.contains(where: \.uploading), !sending else { return }
        fire(out, attached, files, how)
    }

    /// Sends what's in the box. It leaves the box at once and shows in the chat as on its way (AppStore.beginSending);
    /// if it doesn't go, the words and files come back into the box.
    private func fire(_ out: String, _ attached: [Attachment], _ files: [PendingFile], _ how: How) {
        // The light tap as it leaves: Send, and Send now from either menu.
        self.sent += 1
        let sent = Set(files.filter { $0.attachment != nil }.map(\.id))
        let taken = files.filter { sent.contains($0.id) }
        // A post in a group's feed is no bubble of its own kind, and with the Mac away it waits in the outbox.
        if attached.isEmpty, store.reach == .live, !draftKey.hasPrefix("g:") { Lifts.shared.leave(out, from: place.frame) }
        let shown = store.beginSending(out, files: attached, in: draftKey)
        // On disk before the box lets go of it, so a kill mid-send doesn't lose it (P08).
        let held = store.hold(out, in: draftKey)
        var emptied = Transaction()
        emptied.boxMoves = true
        withTransaction(emptied) { store.drafts[draftKey] = nil }
        // Only what goes out. A file that failed stays, so you see it didn't.
        store.draftFiles[draftKey]?.removeAll { sent.contains($0.id) }
        if store.draftFiles[draftKey]?.isEmpty == true { store.draftFiles[draftKey] = nil }
        sending = true
        Task { @MainActor in
            let way = how == .after ? onAfter : how == .interrupt ? onSendNow : nil
            let ok = await (way ?? send)(out, attached)
            store.release(held)
            sending = false
            if ok {
                store.modelTaps[draftKey] = nil
                if let shown { await store.sent(shown) }
            } else {
                if let shown { store.notSent(shown) }
                let now = store.drafts[draftKey] ?? ""
                store.drafts[draftKey] = now.isEmpty ? out : out + "\n" + now
                if !taken.isEmpty { store.draftFiles[draftKey, default: []].insert(contentsOf: taken, at: 0) }
            }
        }
    }

    var body: some View {
        let files = store.draftFiles[draftKey] ?? []
        let attached = files.compactMap(\.attachment)
        let uploading = files.contains(where: \.uploading)
        let typed = !(store.drafts[draftKey] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let ready = (typed || !attached.isEmpty) && !uploading && !sending
        let showStop = busy && onStop != nil && !typed && attached.isEmpty && !uploading && !sending
        let failed = AttachGate.failed(files)
        let mic = projectId != nil && talk.can
        let buttons = RoundIcon.target + (busy && onStop != nil && !showStop ? Self.quietStop : 0) + (mic ? RoundIcon.target : 0)
        let shape = self.shape(store.drafts[draftKey] ?? "", buttons: buttons)
        let text = Binding(get: { store.drafts[draftKey] ?? "" }, set: { new in
            var change = Transaction()
            // What sits over the box moves with it (movesWithBox).
            change.boxMoves = self.shape(new, buttons: buttons) != shape
            withTransaction(change) { store.drafts[draftKey] = new }
        })
        VStack(spacing: 6) {
            if !mentions.isEmpty && !mentionModels.isEmpty {
                ModelTagsRow(text: text.wrappedValue, bots: mentions, defaults: mentionModels, draftKey: draftKey)
            }
            if let note = talk.note, note.key == draftKey { TalkNote(note: note.what) { talk.start(talkBox) }.transition(.opacity) }
            if ready, onAfter != nil, !talking {
                HStack {
                    Spacer(minLength: 0)
                    Button("After this") { go(.after) }
                        .buttonStyle(QuietPill())
                        .accessibilityHint("Sends it when the work is done")
                }
            }
            composerBox(text: text, files: files, attached: attached, uploading: uploading, ready: ready, showStop: showStop, shape: shape)
        }
        // Everything in the box in one movement, however the words changed (typed, sent, a draft put back).
        .animation(calm ? nil : ComposerShape.motion, value: shape)
        // The bars go back into the microphone though the box keeps its shape under words of two lines.
        .animation(calm ? nil : ComposerShape.motion, value: talking)
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .sensoryFeedback(.impact(weight: .medium), trigger: stops)
        .task { await talk.ready() }
        .task(id: talk.wanted) { await talkAsAsked() }
        .onDisappear { talk.left(draftKey, sizer) }
        .onChange(of: draftKey) { was, _ in talk.left(was, sizer) }
        .onChange(of: busy) { if !busy { stopping = false } }
        .confirmationDialog(AttachGate.question(max(failed, 1)), isPresented: $askingFailed, titleVisibility: .visible) {
            if let projectId, AttachGate.canRetry(files) {
                Button("Retry") { store.retryFiles(in: draftKey, project: projectId) }
            }
            Button(AttachGate.without(max(failed, 1))) { go(askedHow, anyway: true) }
            Button("Cancel", role: .cancel) {}
        }
        .overlay(alignment: .topLeading) {
            if !mentions.isEmpty, let q = Groups.mentionQuery(text.wrappedValue, caret: caret) {
                let hits = Groups.suggest(q.query, bots: mentions)
                let everyone = Groups.suggestsAll(q.query, bots: mentions)
                let fill = { (name: String) in
                    let filled = Groups.fillMention(text.wrappedValue, start: q.start, caret: caret, name: name)
                    moveCaret = filled.caret
                    caret = filled.caret
                    store.drafts[draftKey] = filled.text
                }
                if !hits.isEmpty || everyone {
                    MentionSuggestions(bots: hits, models: mentionModels, everyone: everyone, pickEveryone: { fill(Groups.allName) }, pick: { fill($0.name) }, allCount: mentions.count)
                    .padding(.horizontal, 12)
                    // Floats just over the box, over the chat.
                    .alignmentGuide(.top) { $0[.bottom] }
                    .transition(.opacity)
                }
            }
        }
    }

    /// What the empty box says.
    private var hint: String {
        if stopping { return "Stopping…" }
        guard talking else { return placeholder }
        return talk.phase == .paused ? "Paused" : talk.phase == .opening ? "Starting…" : "Listening…"
    }

    private func composerBox(text: Binding<String>, files: [PendingFile], attached: [Attachment], uploading: Bool, ready: Bool, showStop: Bool, shape: ComposerShape) -> some View {
        VStack(spacing: 0) {
            PendingFilesRow(draftKey: draftKey, projectId: projectId)
            ComposerLayout(shape: shape) {
                HStack(spacing: 0) {
                    if talking {
                        TalkCancel().transition(.identity)
                    } else if let projectId {
                        AttachButton(
                            draftKey: draftKey,
                            projectId: projectId,
                            onSendNow: busy && !live && ready && onSendNow != nil ? { go(.interrupt) } : nil,
                            onRunLater: ready && onSchedule != nil && store.reach == .live ? { showRunLater = true } : nil
                        )
                    }
                }
                ComposerText(
                    placeholder: hint,
                    text: text,
                    onFiles: projectId.map { project in
                        { picked in store.attach(reading: picked, to: draftKey, project: project) }
                    },
                    onLongText: projectId.map { project in
                        { pasted in store.attach([Pick.pastedText(pasted)], to: draftKey, project: project) }
                    },
                    caret: mentions.isEmpty ? nil : $caret,
                    moveCaret: $moveCaret,
                    mentionNames: Groups.tagNames(mentions.map(\.name)),
                    size: shape.text,
                    sizer: sizer,
                    quiet: talking ? talk.quiet : nil,
                    // Typing takes over: the microphone waits, so what you say to someone else doesn't end up in it.
                    onEditing: { if talking { talk.pause() } }
                )
                .overlay(alignment: .topLeading) {
                    if text.wrappedValue.isEmpty {
                        Text(hint)
                            .foregroundStyle(Color(uiColor: .placeholderText))
                            .lineLimit(1)
                            .padding(.top, ComposerText.inset)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                            // Gone with the first letter, not fading under it.
                            .transition(.identity)
                    }
                }
                HStack(spacing: 0) {
                    if projectId != nil, talk.can {
                        if talking, !talk.held {
                            TalkControls(box: { talkBox }).transition(calm ? .identity : .opacity.combined(with: .scale(scale: 0.6, anchor: .trailing)))
                        } else {
                            TalkButton(box: { talkBox }).transition(calm ? .identity : .opacity)
                        }
                    }
                    if showStop, !talking {
                        Button(action: stop) {
                            RoundIcon(systemName: stopping ? "progress" : "stop.fill", fill: Theme.ink, tint: Theme.onInk)
                        }
                        .buttonStyle(.plain)
                        .disabled(stopping)
                        .accessibilityLabel(stopping ? "Stopping" : "Stop")
                        .transition(.identity)
                    } else {
                        // Still running while you type: Stop stays in reach, quieter, beside Send.
                        if busy, onStop != nil, !talking {
                            Button(action: stop) {
                                RoundIcon(systemName: stopping ? "progress" : "stop.fill", fill: Theme.hover, tint: Theme.ink)
                                    .frame(width: Self.quietStop)
                            }
                            .buttonStyle(.plain)
                            .disabled(stopping)
                            .accessibilityLabel(stopping ? "Stopping" : "Stop")
                            .transition(.identity)
                        }
                        Button {
                            guard talking else { return go(.now) }
                            // The last words are still on their way.
                            Task { await talk.finish(); go(.now) }
                        } label: {
                            RoundIcon(systemName: "arrow.up", fill: ready ? Theme.ink : Theme.ink3.opacity(0.5), tint: Theme.onInk)
                        }
                        .buttonStyle(.plain)
                        .disabled(!ready)
                        .contextMenu {
                            if busy, !live, ready, onSendNow != nil {
                                Button("Send now (interrupt)", systemImage: "bolt.fill") { go(.interrupt) }
                            }
                            if ready, onSchedule != nil, store.reach == .live {
                                Button("Run later…", systemImage: "clock") {
                                    showRunLater = true
                                }
                            }
                        }
                        .sheet(isPresented: $showRunLater) {
                            RunLaterSheet(projectId: runLaterAfter, except: runLaterExcept) { kind, runAt, afterTaskId in
                                let out = text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
                                let sent = Set(files.filter { $0.attachment != nil }.map(\.id))
                                sending = true
                                Task { @MainActor in
                                    if await onSchedule?(out, attached, kind, runAt, afterTaskId) == true {
                                        store.drafts[draftKey] = nil
                                        store.draftFiles[draftKey]?.removeAll { sent.contains($0.id) }
                                        if store.draftFiles[draftKey]?.isEmpty == true { store.draftFiles[draftKey] = nil }
                                    }
                                    sending = false
                                }
                            }
                        }
                        .sensoryFeedback(.impact(weight: .light), trigger: sent)
                        .accessibilityLabel(uploading ? "Send, waiting for files to attach" : busy && !live ? "Queue next" : "Send")
                        .transition(.identity)
                    }
                }
                // Out of the microphone, which was beside Send, and back into it.
                TalkBar(out: talking ? 1 : 0, mic: boxWidth - RoundIcon.target * 2.5)
            }
            .sensoryFeedback(.impact(weight: .light), trigger: talk.turns)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                guard width > 0 else { return }
                ComposerSizer.lastBox = width
                boxWidth = width
            }
            // The space between the buttons under wide text is the box's too: a tap there starts typing.
            .background {
                Color.clear.contentShape(Rectangle()).onTapGesture { sizer.typeHere?.becomeFirstResponder() }
                    .accessibilityHidden(true)
            }
            // No padding round the 44pt row: each 28pt circle sits in its 44pt tap square with 8pt clear to the box's
            // edge on every side, and the box's radius is half its single-line height (22pt), so every round button is
            // concentric with the rounded end (owner's pick, option A1, 2026-12-05).
        }
        .composerGlass()
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { place.frame = $0 }
        .overlay { LiftPicture() }
    }
}

/// A round button's face in the message box: a 28pt circle, centred in a 44pt square that all takes the tap,
/// so a thumb that lands near the circle still hits it. "+", Send and Stop share it, so they are the same size.
/// Their icons are drawn as shapes symmetric about the circle's centre, not SF Symbols: a symbol's glyph sits on its
/// own metrics (the up arrow came out half a pixel left), and the owner wants them exactly centred.
/// RoundIconCentreTests measures the pixels.
struct RoundIcon: View {
    let systemName: String
    var fill: Color = Theme.hover
    var tint: Color = Theme.ink
    static let face: CGFloat = 28
    static let target: CGFloat = 44

    var body: some View {
        glyph
            .foregroundStyle(tint)
            .frame(width: Self.face, height: Self.face)
            .background(fill, in: Circle())
            .frame(width: Self.target, height: Self.target)
            .contentShape(Rectangle())
    }

    @ViewBuilder private var glyph: some View {
        let line = StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round)
        switch systemName {
        case "stop.fill":
            RoundedRectangle(cornerRadius: 2.5, style: .continuous).frame(width: 10, height: 10)
        case "arrow.up":
            SendArrow()
        case "plus":
            PlusMark().stroke(style: line).frame(width: 12, height: 12)
        case "progress":
            // A call on its way (Stopping…): the system's spinner, which sits on its frame's centre.
            WaitMark(size: 16).foregroundStyle(tint)
        default:
            CentredSymbol(systemName, size: 13, weight: .bold) // symbols: xmark, mic, pause
        }
    }
}

/// Send's arrow, wherever there is a Send button.
struct SendArrow: View {
    var body: some View {
        UpArrow().stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round)).frame(width: 10, height: 12)
    }
}

/// Send's arrow: a stem the full height and a head as wide as the frame, symmetric about the frame's middle.
private struct UpArrow: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.midX, y: r.maxY)); p.addLine(to: CGPoint(x: r.midX, y: r.minY))
        p.move(to: CGPoint(x: r.minX, y: r.minY + r.width / 2)); p.addLine(to: CGPoint(x: r.midX, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX, y: r.minY + r.width / 2))
        return p
    }
}

private struct PlusMark: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.midX, y: r.minY)); p.addLine(to: CGPoint(x: r.midX, y: r.maxY))
        p.move(to: CGPoint(x: r.minX, y: r.midY)); p.addLine(to: CGPoint(x: r.maxX, y: r.midY))
        return p
    }
}

private extension View {
    /// Liquid Glass on iOS 26 and later: the chat shows through as it scrolls under the box.
    /// Not interactive glass: that kind lights up and bulges under every touch, so the whole box blinked when you
    /// pressed "+" and it took the touch before the menu could. Earlier iPhones get a thin blur.
    @ViewBuilder func composerGlass() -> some View {
        // Half the 44pt single-line height: a true oval, and it stays this round as it grows (8pt clear + 14pt circle).
        let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        if #available(iOS 26, *) {
            glassEffect(.regular, in: shape)
        } else {
            background(.ultraThinMaterial, in: shape)
                .overlay { shape.stroke(Theme.line) }
        }
    }
}

/// The one-time tip under the first finished task, or the first command question. Same words as the Mac.
@MainActor
struct TaskTip: View {
    @Environment(AppStore.self) private var store
    let id: String
    let task: AgentTask

    var body: some View {
        if id == "first-task" {
            // Point at the task's own thread, as on the Mac.
            let inThread = task.reviewsInThread
            TipCard(id: id, title: "Your first task is done.", text: inThread ? "There's nothing to merge. Open shows what it made. Write to it any time to pick it up again." : "It worked on its own copy, so your files haven't changed. Ask it to open a pull request or merge, or tap one of its next steps.", action: AnyView(
                NavigationLink(value: Route.task(task.id)) { Text("Open") }
                    .buttonStyle(InkButton())
                    .simultaneousGesture(TapGesture().onEnded { store.seenTip(id) })
            ))
        } else {
            let project = store.project(task.projectId)
            let name = project?.name ?? "the crew member"
            if (project?.commands ?? Words.defaultCommands) == "all" {
                TipCard(id: id, title: "Agents ask only before commands that can't be undone,", text: "like a force push. Everything else runs on its own. You can change this in \(name)'s settings.")
            } else {
                TipCard(id: id, title: "Agents ask before commands that change things.", text: "This works the same whichever AI runs \(name). Always allow skips this question next time.")
            }
        }
    }
}

/// The time line between chat messages, as on the Mac: above the first message, and above any message
/// an hour or more after the one before. "Today 2:41 PM", "Yesterday 9:10 AM", "Tuesday 9:10 AM", "18 Nov, 9:10 AM".
enum Stamp {
    static func before(_ messages: [Message], _ index: Int) -> String? {
        if index > 0 && messages[index].at - messages[index - 1].at < 3_600_000 { return nil }
        return label(Date(timeIntervalSince1970: messages[index].at / 1000))
    }

    static func label(_ d: Date, now: Date = Date()) -> String {
        let cal = Calendar.current
        let time = d.formatted(date: .omitted, time: .shortened)
        if cal.isDate(d, inSameDayAs: now) { return "Today " + time }
        if let y = cal.date(byAdding: .day, value: -1, to: now), cal.isDate(d, inSameDayAs: y) { return "Yesterday " + time }
        if now.timeIntervalSince(d) < 6 * 86_400 { return d.formatted(.dateTime.weekday(.wide)) + " " + time }
        return d.formatted(.dateTime.day().month(.abbreviated)) + ", " + time
    }

    /// A reply's time when you tap it: time only today ("8:41 AM"), date and time when older ("23 Nov, 8:41 PM").
    static func message(_ at: Double, now: Date = Date()) -> String {
        let d = Date(timeIntervalSince1970: at / 1000)
        let time = d.formatted(date: .omitted, time: .shortened)
        if Calendar.current.isDate(d, inSameDayAs: now) { return time }
        return d.formatted(.dateTime.day().month(.abbreviated)) + ", " + time
    }
}

/// "Updated launch, 2 changes": what a turn wrote to the live store, on one line. It opens to each change with its Undo.
/// Same as the Mac.
@MainActor
struct DataLine: View {
    @Environment(AppStore.self) private var store
    let message: Message
    let changes: [DataStep]

    var body: some View {
        QuietRow(title: DataLines.title(changes)) {
            RowSymbol("square.stack.3d.up")
        } detail: {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(changes) { step in
                    let undone = step.change.undone == true
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(step.change.summary).foregroundStyle(undone ? Theme.ink3 : Theme.ink2)
                        Spacer(minLength: 0)
                        if undone {
                            Text("Undone").foregroundStyle(Theme.ink3)
                        } else {
                            Button { Task { @MainActor in await store.undoData(step, projectId: message.projectId) } } label: {
                                Text("Undo").fontWeight(.medium).foregroundStyle(Theme.ink2)
                                    .frame(minWidth: Theme.hit, minHeight: Theme.hit, alignment: .trailing)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Undo \(step.change.summary)")
                        }
                    }
                    .font(.footnote)
                    .frame(minHeight: Theme.hit)
                }
            }
        }
    }
}

/// A pull request's one line, which changes as it goes: "#42 Merged". A long reason opens under it. Same as the Mac.
@MainActor
struct PrLineRow: View {
    let text: String
    let pr: PrLine
    @State private var open = false

    private var words: Text {
        Text(pr.head).fontWeight(.medium).foregroundStyle(pr.needs == true ? Theme.del : Theme.ink)
            + Text(String(text.dropFirst(pr.head.count))).foregroundStyle(Theme.ink2)
    }

    var body: some View {
        if let more = pr.more {
            VStack(alignment: .leading, spacing: 4) {
                Button { withAnimation(.snappy) { open.toggle() } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        words.multilineTextAlignment(.leading)
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(Theme.ink3)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    .font(.footnote)
                    .frame(minHeight: 28)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(text)
                .accessibilityAddTraits(.isButton)
                .accessibilityHint(open ? "Hides the whole reason" : "Shows the whole reason")
                if open {
                    Text(ReplyText.inline(more)).font(.footnote).foregroundStyle(Theme.ink2).textSelection(.enabled).padding(.vertical, 4).quietDetail()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            words.font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Whether the keyboard is up, for docks that give the chat its room back while you type.
struct KeyboardUp: ViewModifier {
    @Binding var up: Bool

    func body(content: Content) -> some View {
        content
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                withAnimation(.snappy(duration: 0.2)) { up = true }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                withAnimation(.snappy(duration: 0.2)) { up = false }
            }
    }
}

/// Tells when one more of your messages is on its way in a chat, without the chat itself watching for it.
struct SendingWatch: View {
    @Environment(AppStore.self) private var store
    let key: String
    let more: () -> Void

    var body: some View {
        Color.clear
            // One that waits for the computer counts too, and is the same one when it goes.
            .onChange(of: store.sending(in: key).count + store.waiting(in: key).count) { old, new in if new > old { more() } }
            .accessibilityHidden(true)
    }
}

/// Your messages on their way to the Mac (AppStore.sending), at the end of their chat, drawn as they will be once
/// the Mac has them, with one tick.
@MainActor
struct SendingRows: View {
    enum Style { case chat, feed, thread, post }
    @Environment(AppStore.self) private var store
    let key: String
    let style: Style

    var body: some View {
        ForEach(store.sending(in: key)) { s in
            let m = s.message
            switch style {
            case .chat, .feed, .thread:
                MessageRow(message: m).modifier(TapLand(from: store.tapRows[s.id].flatMap { $0.isNull ? nil : $0 }))
                if store.tapRows[s.id] != nil { TapStatus(sent: false) }
            case .post:
                VStack(alignment: .trailing, spacing: 6) {
                    if !m.text.isEmpty {
                        Text(m.text)
                            .font(.callout)
                            .foregroundStyle(Theme.onInk)
                            .lineLimit(6)
                            .multilineTextAlignment(.leading)
                            .padding(.horizontal, 13)
                            .padding(.vertical, 7)
                            .background(Theme.ink, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.leading, 44)
                .opacity(0.65)
            }
        }
        if store.tapSent.contains(key) { TapStatus(sent: true) }
        ForEach(store.waiting(in: key)) { WaitingBubble(item: $0).transition(.opacity) }
    }
}

/// What you wrote while the computer is asleep, in its place in the chat: your bubble as an outline. It fills in when
/// the computer wakes and takes it (AppStore.flushOutbox puts a sent message exactly where this stood). A tap changes the
/// words; holding it takes it back.
@MainActor
struct WaitingBubble: View {
    @Environment(AppStore.self) private var store
    let item: OfflineOutboxItem
    @State private var editing = false
    @State private var draft = ""

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous)
        Button {
            draft = item.text
            editing = true
        } label: {
            // The same measures as your bubble (MessageRow), so nothing moves as it fills in.
            Text(item.text)
                .font(.callout)
                .multilineTextAlignment(.leading)
                .foregroundStyle(Theme.ink2)
                .padding(.horizontal, 13)
                .padding(.vertical, 7)
                .overlay { shape.strokeBorder(Theme.ink4, lineWidth: 1) }
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button("Change it", systemImage: "pencil") {
                draft = item.text
                editing = true
            }
            Button("Copy", systemImage: "doc.on.doc") { store.copy(item.text) }
            Button("Don\u{2019}t send", systemImage: "xmark", role: .destructive, action: remove)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
        .accessibilityLabel("Waiting for your \(Desktop.word): \(item.text)")
        .accessibilityHint("Changes the message")
        .sheet(isPresented: $editing) { edit }
        .onChange(of: editing) { _, on in store.change(waiting: on ? item.id : nil) }
        .onDisappear { if editing { store.change(waiting: nil) } }
    }

    /// It was typed, so it isn't thrown away: its words go back in the message box when that is empty, else the line at
    /// the bottom offers Undo.
    private func remove() {
        let at = store.outbox.firstIndex { $0.id == item.id }
        store.cancelOutbox(item.id)
        if QueueRemove.backInBox(draft: store.drafts[item.key], files: 0) {
            store.drafts[item.key] = item.text
        } else {
            store.say("Removed. It won't be sent.") { [store, item] in store.restoreOutbox(item, at: at) }
        }
    }

    private var edit: some View {
        NavigationStack {
            Form {
                TextField("Message", text: $draft, axis: .vertical).lineLimit(3...8)
            }
            .navigationTitle("Waiting to send")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { editing = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        store.editOutbox(item.id, text: draft)
                        editing = false
                    }
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .notices()
        .presentationDetents([.medium])
        .presentationBackground(Theme.bg)
    }
}

/// The tag on a task the lead sent a message to rather than started (Message.cardSent), like the Mac's .sent-tag.
struct SentTag: View {
    let sent: String

    var body: some View {
        let reopened = sent == "reopened"
        HStack(spacing: 4) {
            if reopened { Image(systemName: "arrow.counterclockwise").font(.system(size: 10, weight: .semibold)) }
            Text(reopened ? "Reopened" : "Sent").font(.caption2.weight(.semibold))
        }
        .foregroundStyle(reopened ? Theme.work : Theme.ink2)
        .padding(.horizontal, 7)
        .frame(height: 20)
        .background(reopened ? Theme.work.opacity(0.14) : Theme.ink.opacity(0.08), in: Capsule())
        .fixedSize()
    }
}
