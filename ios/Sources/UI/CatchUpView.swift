import SwiftUI

// Catch up (owner's pick 2027-01-01): what is new comes to you, one thing at a time. The mark beside the two lines grows
// into this sheet, and a yellow mark lands on the question it stood for. You answer, read or tap a next step right here;
// the next one comes by itself after an answer, or with a swipe or the arrow. After the last one it says so and goes back
// where it came from. It is there only while something is new, so it is never a page you land on.

/// What the sheet can grow out of (CardSpot's ids).
enum CatchUpSpot {
    /// The two lines and the mark beside them.
    static let button = "catch-up-button"
    /// "Catch up" on top of the sidebar.
    static let row = "catch-up-row"
}

/// Over the chat, under an open artifact.
@MainActor
struct CatchUpLayer: View {
    let side: Side

    var body: some View {
        if let run = side.catching { CatchUpSheet(side: side, run: run) }
    }
}

@MainActor
private struct CatchUpSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var calm
    @Environment(\.colorScheme) private var scheme
    let side: Side
    @State private var run: CatchUp.Run
    /// 1 on the button it comes from, 0 at rest.
    @State private var out = 1.0
    @State private var closing = false
    /// The card in front, by id; `end` after the last.
    @State private var front: String?
    /// The yellow mark's place on the first card, and whether it has got there.
    @State private var markPlace: CGRect?
    @State private var landed: Bool
    /// How far the sheet is pulled down by its top.
    @State private var pull: CGFloat = 0
    @State private var steps = 0
    /// Between two cards, with Reduce Motion.
    @State private var faded = false
    /// What you had seen as your answer went out. What is asked while it is on its way is not what you answered.
    @State private var before: CatchUp.Run?

    static let end = "end"
    static let corner: CGFloat = 38
    /// After an answer, long enough to see it was taken.
    static let beat: Duration = .milliseconds(850)
    /// How long the end stays.
    static let rest: Duration = .milliseconds(1500)

    init(side: Side, run: CatchUp.Run) {
        self.side = side
        _run = State(initialValue: run)
        _front = State(initialValue: run.items.first?.id ?? Self.end)
        _landed = State(initialValue: !(run.items.first?.kind == .asks && side.catchingFrom == CatchUpSpot.button))
    }

    var body: some View {
        GeometryReader { g in
            let safe = g.safeAreaInsets
            let screen = CGSize(width: g.size.width + safe.leading + safe.trailing, height: g.size.height + safe.top + safe.bottom)
            // The whole screen: with the keyboard up, `safe.bottom` is the keyboard, so the sheet stays and its foot rises.
            // Just under the status bar, as a sheet of the system's own.
            let top = max(safe.top - 6, 24)
            let sheet = CGRect(x: 0, y: top, width: screen.width, height: screen.height - top)
            ZStack(alignment: .topLeading) {
                Color.black.opacity((scheme == .dark ? 0.5 : 0.18) * (1 - out))
                    .contentShape(Rectangle())
                    .onTapGesture { close() }
                    .accessibilityHidden(true)
                content(bottom: safe.bottom)
                    .frame(width: sheet.width, height: sheet.height)
                    .offset(y: sheet.minY)
                    .frame(width: screen.width, height: screen.height, alignment: .topLeading)
                    .modifier(FromButton(t: out, spot: side.catchingFrom, sheet: sheet, corner: Self.corner, calm: calm))
                    .offset(y: pull)
                if !landed, let markPlace, let from = CardSpots.place(CatchUpSpot.button) {
                    MarkView(mark: .needs, size: 18)
                        .modifier(FlyingMark(t: out, from: CGPoint(x: from.maxX - 11, y: from.midY), to: CGPoint(x: markPlace.midX, y: markPlace.midY)))
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .frame(width: screen.width, height: screen.height)
            .offset(x: -safe.leading, y: -safe.top)
        }
        // One thing around all of it: on a loose group the trait lands on each part, and VoiceOver then hears only one.
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { close() }
        .onAppear { Task { @MainActor in open() } }
        .onChange(of: store.index.catchUp) { _, now in took(now) }
        .onChange(of: front, initial: true) { _, id in came(to: id) }
        .task(id: front == Self.end) { if front == Self.end { await finish() } }
        .sensoryFeedback(.selection, trigger: steps)
    }

    // MARK: What is in it

    private func content(bottom: CGFloat) -> some View {
        let ended = front == Self.end
        return VStack(spacing: 0) {
            head(ended: ended)
            ScrollView(.horizontal) {
                // Each has its place from the start, so none is ever found out of it; only the one in front and those
                // beside it are drawn. (A lazy row placed them again as the box left, and one flew past the end.)
                HStack(spacing: 0) {
                    ForEach(Array(run.items.enumerated()), id: \.element.id) { i, item in
                        ZStack {
                            if abs(i - run.at) <= 1 { card(item) }
                        }
                        .frame(maxHeight: .infinity)
                        .containerRelativeFrame(.horizontal)
                    }
                    CatchUpEnd(on: ended)
                        .containerRelativeFrame(.horizontal)
                        .id(Self.end)
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $front)
            .scrollIndicators(.hidden)
            .opacity(faded ? 0 : 1)
            // Reaches the edges of the sheet, so a card slides out of sight and not under a margin.
            .safeAreaInset(edge: .bottom, spacing: 0) { foot(ended: ended).padding(.bottom, bottom > 0 ? 0 : 8) }
        }
        .safeAreaPadding(.bottom, bottom)
        .background(Theme.bg)
    }

    private func card(_ item: CatchUp.Item) -> some View {
        CatchUpCard(item: item, opened: run.opened, front: front == item.id, marked: landed, markPlace: { if markPlace == nil { markPlace = $0 } },
                    leave: { go(to: item) }, started: { before = run }, done: { done(item) })
    }

    private func head(ended: Bool) -> some View {
        HStack {
            // The number rolls as you go; the whole line is one thing to VoiceOver.
            HStack(spacing: 4) {
                RollingText(min(run.at + 1, max(1, run.items.count)))
                Text("of")
                RollingText(run.items.count)
            }
            .font(.subheadline)
            .foregroundStyle(Theme.ink3)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(min(run.at + 1, run.items.count)) of \(run.items.count)")
            Spacer(minLength: 0)
            Button(action: close) {
                CentredSymbol("xmark", size: 14, weight: .bold)
                    .foregroundStyle(Theme.ink)
                    .frame(width: Theme.hit, height: Theme.hit)
                    .background(Theme.raised, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close")
        }
        .opacity(ended ? 0 : 1)
        .animation(Motion.calm, value: ended)
        .padding(.horizontal, 20)
        .padding(.top, 14)
        .padding(.bottom, 8)
        .contentShape(Rectangle())
        .accessibilityElement(children: .contain)
        // Pulled down by its top, as any sheet.
        .gesture(
            DragGesture(coordinateSpace: .global)
                .onChanged { pull = max(0, $0.translation.height) }
                .onEnded { g in
                    if g.translation.height > 120 || g.predictedEndTranslation.height > 320 { close() } else { withAnimation(Motion.move(calm)) { pull = 0 } }
                }
        )
    }

    @ViewBuilder private func foot(ended: Bool) -> some View {
        if !ended, let item = run.current {
            HStack(alignment: .bottom, spacing: 0) {
                CatchUpBox(item: item, started: { before = run }, sent: { if item.kind != .asks { return }; done(item) })
                    .id(item.id)
                Button(action: next) {
                    CentredSymbol("chevron.right", size: 17, weight: .semibold)
                        .foregroundStyle(Theme.ink)
                        .barCircle()
                }
                .buttonStyle(.plain)
                .padding(.trailing, 12)
                .padding(.leading, -4)
                .padding(.bottom, 8)
                .accessibilityLabel(run.at + 1 < run.items.count ? "Next" : "Finish")
            }
            .dockBackdrop()
            .transition(.opacity)
        }
    }

    // MARK: Going through it

    private func open() {
        withAnimation(calm ? Motion.calm : Motion.card, completionCriteria: .logicallyComplete) { out = 0 } completion: { landed = true }
    }

    private func close() {
        guard !closing else { return }
        closing = true
        Keyboard.close()
        // Back to the button, wherever it came from: a row of the sidebar is out of sight by now.
        side.catchingFrom = CatchUpSpot.button
        landed = true
        withAnimation(calm ? Motion.calm : Motion.card, completionCriteria: .logicallyComplete) {
            out = 1
            pull = 0
        } completion: {
            side.catching = nil
        }
    }

    /// Its own chat, from its name on the card.
    private func go(to item: CatchUp.Item) {
        close()
        switch item.place {
        case .task(let id):
            if let t = store.task(id) { side.openTask(t) }
        case .chat(let id): side.openRoute(.project(id))
        case .thread(let id): side.openRoute(.thread(id))
        }
    }

    private func next() { step(from: run.at) }

    private func step(from at: Int) {
        guard at == run.at, !closing else { return }
        Keyboard.close()
        let to = run.items.indices.contains(at + 1) ? run.items[at + 1].id : Self.end
        guard calm else { return withAnimation(Motion.card) { front = to } }
        // With Reduce Motion nothing slides: one fades out, and the next one in.
        withAnimation(Motion.calm, completionCriteria: .logicallyComplete) { faded = true } completion: {
            front = to
            withAnimation(Motion.calm) { faded = false }
        }
    }

    /// Answered, or sent on its way: the next one comes by itself, unless you have moved on already.
    private func done(_ item: CatchUp.Item) {
        // The card beside it can be the same chat, and hears of it too.
        guard run.current?.id == item.id else { return }
        let (at, was) = (run.at, before ?? run)
        before = nil
        Task { @MainActor in
            try? await Task.sleep(for: Self.beat)
            guard run.current?.id == item.id else { return }
            // It asks the next thing already: its card shows that one.
            if let now = store.index.catchUp.first(where: { $0.place == item.place }), !was.knows(now) { return }
            step(from: at)
        }
    }

    /// What is new joins at the end. When that is where you are, it comes: nothing that waits for you is left behind.
    private func took(_ now: [CatchUp.Item]) {
        run.take(now)
        guard front == Self.end, !closing, let item = run.current else { return }
        withAnimation(calm ? Motion.calm : Motion.card) { front = item.id }
    }

    /// A card is in front: it counts as seen, as if you had opened its chat.
    private func came(to id: String?) {
        guard let id else { return }
        let was = run.at
        run.at = run.items.firstIndex { $0.id == id } ?? run.items.count
        if run.at != was { steps += 1 }
        // The one in front is being seen, and the one before it may have asked something else since.
        took(store.index.catchUp)
        guard let item = run.current else { return }
        switch item.place {
        case .task(let id): if let t = store.task(id) { store.seen(task: t) }
        case .chat(let id): if let p = store.project(id) { store.seen(project: p) }
        case .thread(let id): if let th = store.thread(id) { store.seen(thread: th) }
        }
    }

    private func finish() async {
        try? await Task.sleep(for: Self.rest)
        if !Task.isCancelled, front == Self.end { close() }
    }
}

// MARK: - The way in and out

/// The sheet grows out of the button and goes back into it. Only its outline moves: what is in it is laid out once, in
/// its place. With Reduce Motion it fades.
private struct FromButton: ViewModifier, Animatable {
    var t: Double
    let spot: String
    let sheet: CGRect
    let corner: CGFloat
    let calm: Bool

    var animatableData: Double {
        get { t }
        set { t = newValue }
    }

    func body(content: Content) -> some View {
        let shape = CatchUpShape.at(t: calm ? 0 : t, from: t > 0 && !calm ? CardSpots.place(spot) : nil, sheet: sheet, corner: corner)
        content
            // The words come once there is room for them, and are gone before it is small again.
            .opacity(calm ? 1 - t : 1 - min(1, max(0, (t - 0.35) / 0.4)))
            .background { shape.fill(Theme.bg).opacity(calm ? 1 - t : min(1, (1 - t) / 0.12)) }
            .clipShape(shape)
    }
}

enum CatchUpShape {
    /// Its outline at one moment. With nothing to come from, it rises from the bottom.
    static func at(t: Double, from: CGRect?, sheet: CGRect, corner: CGFloat) -> SheetShape {
        guard t > 0 else { return SheetShape(rect: sheet, top: corner, bottom: 0) }
        guard let from else { return SheetShape(rect: sheet.offsetBy(dx: 0, dy: sheet.height * t), top: corner, bottom: 0) }
        // The glass around the button: 44 tall, and 12 wider than what is in it on each side.
        let glass = CGRect(x: from.minX - 12, y: from.midY - Theme.hit / 2, width: from.width + 24, height: Theme.hit)
        func mix(_ a: CGFloat, _ b: CGFloat) -> CGFloat { a + (b - a) * t }
        let r = CGRect(x: mix(sheet.minX, glass.minX), y: mix(sheet.minY, glass.minY), width: mix(sheet.width, glass.width), height: mix(sheet.height, glass.height))
        // Round all the way down, and square only as it meets the bottom of the screen.
        let low = mix(corner * 0.7, Theme.hit / 2) * min(1, max(0, (sheet.maxY - r.maxY) / 60))
        return SheetShape(rect: r, top: mix(corner, Theme.hit / 2), bottom: low)
    }
}

struct SheetShape: Shape, Equatable {
    let rect: CGRect
    let top: CGFloat
    let bottom: CGFloat

    func path(in _: CGRect) -> Path {
        UnevenRoundedRectangle(topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom, topTrailingRadius: top, style: .continuous).path(in: rect)
    }
}

/// The yellow mark on its way from the button to the question.
private struct FlyingMark: ViewModifier, Animatable {
    var t: Double
    let from: CGPoint
    let to: CGPoint

    var animatableData: Double {
        get { t }
        set { t = newValue }
    }

    func body(content: Content) -> some View {
        content.position(x: to.x + (from.x - to.x) * t, y: to.y + (from.y - to.y) * t)
    }
}

/// After the last one.
private struct CatchUpEnd: View {
    let on: Bool
    @Environment(\.accessibilityReduceMotion) private var calm

    var body: some View {
        VStack(spacing: 12) {
            CatAvatarView(id: "captain", size: 72)
                .scaleEffect(on || calm ? 1 : 0.6)
                .animation(Motion.pop(calm), value: on)
            Text("That\u{2019}s everything").font(.body).foregroundStyle(Theme.ink2)
        }
        .opacity(on ? 1 : 0)
        .animation(Motion.move(calm), value: on)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }
}
