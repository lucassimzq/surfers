import SwiftUI

/// A task's question on its soft yellow card: the mark, the question, and an answer a row, each a calm round button.
/// Once you answered, your answer stays with a tick, the others fold away, and the yellow goes with the question: yellow
/// only ever means something waits for you. Questions with parts of their own (a form, a sign-in, the computer) keep them
/// (QuestionBody).
@MainActor
struct AskCard: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var calm
    let task: AgentTask
    /// The mark is on its way here from somewhere else (CatchUpLayer), so this one isn't drawn yet.
    var marked = true
    /// Where the mark is on the screen.
    var place: (CGRect) -> Void = { _ in }
    /// Your answer is on its way, or it failed and the question is back.
    var sending: (Bool) -> Void = { _ in }
    /// Your answer got there.
    var answered: () -> Void = {}

    /// The question you answered here, kept while the task itself has moved on.
    @State private var kept: Question?
    /// Your answer: one of its options, or the other AI to carry on with.
    @State private var said: String?
    @State private var there = false
    @State private var taps = 0

    /// A question that is its words and a few answers.
    static func plain(_ q: Question) -> Bool {
        !q.options.isEmpty && q.signIn == nil && !["computer", "form"].contains(q.kind)
    }

    /// Two short answers stand side by side, like Allow and Not now; anything longer gets a row each.
    static func beside(_ options: [String]) -> Bool { options.count == 2 && options.allSatisfy { $0.count <= 14 } }

    var body: some View {
        if let q = kept ?? task.question {
            let over = said != nil
            Group {
                if Self.plain(q) { choices(q) } else { QuestionBody(task: task, onYellow: true, marked: marked, place: place) }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(over ? Theme.ink2 : Theme.sigInk)
            .background(over ? Theme.crew : Theme.sigSoft, in: RoundedRectangle(cornerRadius: Theme.Radius.panel, style: .continuous))
            .sensoryFeedback(.impact(weight: .light), trigger: taps)
            .sensoryFeedback(.success, trigger: there) { _, now in now }
            // It asks the next thing: that one isn't answered yet.
            .onChange(of: task.question?.id) { _, id in
                guard let id, let kept, kept.id != id else { return }
                self.kept = nil
                said = nil
                there = false
                sending(false)
            }
        }
    }

    private func choices(_ q: Question) -> some View {
        // Answered from somewhere else, like the notification, it shows here just the same.
        let mine = said ?? store.sendingAnswer(q.id)
        let layout = Self.beside(q.options) ? AnyLayout(HStackLayout(spacing: 8)) : AnyLayout(VStackLayout(spacing: 8))
        return VStack(alignment: .leading, spacing: 12) {
            AskHead(text: q.text, over: said != nil, marked: marked, place: place)
            if let detail = q.detail, !detail.isEmpty {
                Text(detail)
                    .font(.footnote.monospaced())
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.ink.opacity(0.06), in: RoundedRectangle(cornerRadius: Theme.Radius.small, style: .continuous))
            }
            VStack(spacing: 8) {
                layout {
                    ForEach(q.options, id: \.self) { option in
                        if mine == nil || mine == option {
                            // The first answer is the main one where it lets the work go on.
                            row(option, strong: (q.kind == "permission" || q.kind == "error" || q.step == true) && option == q.options.first, middle: Self.beside(q.options) || q.options.count == 1, mine: mine) {
                                send(option, q) { await store.answer(task, option) }
                            }
                        }
                    }
                }
                if q.kind == "error", let other = store.readyAgents.first(where: { $0 != (task.agent ?? "claude") }), mine == nil || mine == other {
                    row("Continue on \(Words.agent(other)) instead", strong: false, middle: true, mine: mine == nil ? nil : "Continue on \(Words.agent(other)) instead", mark: other) {
                        send(other, q) { await store.continueTask(task, on: other) }
                    }
                }
            }
            // Out of reach, an answer could only fail: the buttons wait for the computer.
            if store.reach == .down {
                Label("Answer when your \(Desktop.word) wakes", systemImage: "moon.zzz").font(.footnote).padding(.horizontal, 6)
            }
        }
    }

    private func row(_ words: String, strong: Bool, middle: Bool, mine: String?, mark: String? = nil, tap: @escaping () -> Void) -> some View {
        let on = mine == words
        let down = store.reach == .down
        return Button(action: tap) {
            HStack(spacing: 10) {
                if let mark { AgentMark(id: mark, size: 15) }
                Text(words).font(.callout.weight(.medium)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                if !middle { Spacer(minLength: 0) }
                if on { WaitMark(done: there).transition(.opacity) }
            }
            .foregroundStyle(on || strong ? Theme.onInk : Theme.ink)
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: Theme.hit)
            .background(on || strong ? Theme.ink : Theme.answer, in: RoundedRectangle(cornerRadius: Theme.Radius.round, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.round, style: .continuous))
        }
        .buttonStyle(CardPress(radius: Theme.Radius.round))
        .disabled(mine != nil || down)
        .opacity(down ? 0.45 : 1)
        .accessibilityValue(on ? there ? "Sent" : "Sending" : "")
        // Its words move with it, and the others are gone before it passes them.
        .geometryGroup()
        .transition(.opacity.animation(Motion.tap))
    }

    private func send(_ words: String, _ q: Question, _ go: @escaping @MainActor () async -> Bool) {
        guard said == nil else { return }
        taps += 1
        kept = q
        sending(true)
        withAnimation(calm ? Motion.calm : Motion.flow) { said = words }
        Task { @MainActor in
            let ok = await go()
            // It asked the next thing before this came back: the card is about that one now.
            guard kept?.id == q.id else { return }
            if ok {
                there = true
                answered()
            } else {
                withAnimation(calm ? Motion.calm : Motion.flow) { said = nil }
                kept = nil
                sending(false)
            }
        }
    }
}

/// The mark and the question on a yellow card.
@MainActor
struct AskHead: View {
    let text: String
    /// Answered: the work goes on, so its mark does too.
    var over = false
    var marked = true
    var place: (CGRect) -> Void = { _ in }
    /// Grows with the words beside it.
    @ScaledMetric(relativeTo: .callout) private var size: CGFloat = 18

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: size / 2) {
            MarkView(mark: over ? .working : .needs, size: size)
                .opacity(marked ? 1 : 0)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { place($0) }
                // Its middle on the first line's.
                .alignmentGuide(.firstTextBaseline) { [size] in $0[VerticalAlignment.center] + size * 0.305 }
                .accessibilityHidden(true)
            Text(ReplyWords.line(text)).font(.callout).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 6)
        .padding(.top, 3)
    }
}
