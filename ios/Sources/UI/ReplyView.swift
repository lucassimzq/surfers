import SwiftUI

/// An agent reply as bubbles on the left, like on the Mac: split into a few short bubbles (ReplyFormat.bubbles),
/// with the answer line, quiet section labels, list labels, warning box, "Not checked" marks and next-step buttons.
/// Long-press a bubble to copy just that part, the whole reply, or quote it in the message box.
@MainActor
struct ReplyText: View {
    @Environment(AppStore.self) private var store
    let text: String
    /// When the reply was sent (ms since 1970). Shown in the long-press menu, matching your own bubbles.
    var at: Double? = nil
    /// The saved reply, so you can put an emoji on it.
    var message: Message? = nil
    /// Sends a follow-up the agent offered. Only the latest reply gets one; without it the buttons are hidden.
    /// The steps to offer under it (Message.next), sent through onNext.
    var steps: [NextStep] = []
    var onNext: ((String) -> Void)?
    /// Sends the option tapped on this reply's choice card. Left out, the card only shows what was offered.
    var onPick: ((String) -> Void)? = nil
    /// The message box's draft, for Quote in reply.
    var quoteKey: String?
    /// Outside a chat (a review summary): the same blocks without bubbles.
    var flat = false
    /// In a bot's chat: Move to a thread, which starts a thread on the message of yours this reply answered.
    var onThread: (() -> Void)? = nil
    /// Tightens the top-left corner when grouped directly under another reply from the same crew member.
    var groupedTop = false
    /// In a group: the bots' names, for the orange @mention tags. Empty everywhere else.
    @Environment(\.mentionNames) private var mentionNames
    /// In a feed, replies read as plain text under the bot's name; warnings and wide blocks keep their box.
    @Environment(\.feed) private var feed
    /// It has just come, in front of you: it grows out of the working line (WorkPill).
    @Environment(\.grows) private var grows
    /// A reply with several choice cards: the pick on each card so far (by card), until Send sends them together.
    /// Starts empty; tests pass some to draw picked cards.
    @State var picks: [Int: String] = [:]
    /// Still being written (LiveBubble): read anew with every few words, and its bubbles grow smoothly.
    var live = false

    var body: some View {
        Group {
            if flat {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array(ReplyCache.shared.blocks(text).enumerated()), id: \.offset) { index, block in
                        view(block, first: index == 0)
                    }
                }
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                bubbles
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            let scheme = url.scheme?.lowercased()
            if scheme == "http" || scheme == "https" || scheme == "mailto" {
                return .systemAction
            }
            // Local file or relative path link (e.g. 002_member_presets.sql, file:///…): copy its path cleanly instead of failing.
            let path = url.isFileURL ? url.path : url.relativeString
            if !path.isEmpty {
                store.copy(path, said: "Path copied")
            }
            return .handled
        })
    }

    @ViewBuilder
    private var bubbles: some View {
        let grouped = live ? ReplyFormat.bubbles(ReplyFormat.blocks(text)) : ReplyCache.shared.bubbles(text)
        let count = grouped.bubbles.count
        // The bubbles of one reply sit close, so a turn reads as one; turns are further apart (MessageList).
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(grouped.bubbles.enumerated()), id: \.offset) { index, bubble in
                bubbleView(bubble, top: index == 0, bottom: index == count - 1)
                    .modifier(FadeIn(on: grows && index > 0, order: live ? 0 : index + 1))
            }
            ForEach(Array(grouped.cards.enumerated()), id: \.offset) { index, card in
                if grouped.cards.count > 1, let onPick {
                    pickCard(card, index: index).padding(.top, 6)
                } else {
                    chooseCard(card.question, card.choices, onPick: onPick).padding(.top, 6)
                }
            }
            .modifier(FadeIn(on: grows, order: count + 1))
            if grouped.cards.count > 1, let onPick, !picks.isEmpty {
                sendPicks(grouped.cards, onPick: onPick).padding(.top, 4)
            }
            if let onNext, !steps.isEmpty {
                nextSteps(steps.map(\.label), onNext: onNext).padding(.top, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Your emoji on it: the one you have just tapped, at once, or the saved one.
    private var yours: String? {
        guard let message else { return nil }
        guard let tapped = store.reacting[message.id] else { return message.yours }
        return tapped.isEmpty ? nil : tapped
    }

    private func bubbleView(_ bubble: ReplyBubble, top: Bool, bottom: Bool) -> some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: (top && !groupedTop) ? Theme.Radius.bubble : 6, bottomLeadingRadius: bottom ? Theme.Radius.bubble : 6, bottomTrailingRadius: Theme.Radius.bubble, topTrailingRadius: Theme.Radius.bubble, style: .continuous)
        let plain = feed && bubble.kind != .wide && bubble.kind != .warn
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(bubble.blocks.enumerated()), id: \.offset) { index, block in
                view(block, first: index == 0)
            }
        }
        .modifier(GrowsDown(on: live, fromNothing: !top))
        .modifier(FadeIn(on: grows && top))
        .font(.callout)
        .textSelection(.enabled)
        .prLinkHolds(PrLinkText.mayHave(text))
        .padding(.horizontal, plain ? 0 : bubble.kind == .wide ? 6 : 13)
        .padding(.vertical, plain ? 2 : bubble.kind == .wide ? 6 : 8)
        .frame(maxWidth: bubble.kind == .wide ? CGFloat.infinity : nil, alignment: .leading)
        .background(bubble.kind == .warn ? Theme.del.opacity(0.10) : .clear, in: shape)
        .background(plain ? Color.clear : Theme.crew, in: shape)
        .modifier(GrowIn(on: grows && top && !plain))
        .contentShape(.contextMenuPreview, shape)
        .contextMenu {
            if let message { ReactMenu(id: message.id, yours: yours) }
            if let at {
                Text(Stamp.label(Date(timeIntervalSince1970: at / 1000)))
            }
            Button("Copy this part", systemImage: "doc.on.doc") { store.copy(ReplyFormat.plain(bubble)) }
            Button("Copy whole reply", systemImage: "doc.on.doc.fill") { store.copy(ReplyFormat.plain(text)) }
            if let quoteKey {
                Button("Quote in reply", systemImage: "quote.opening") { store.quote(ReplyFormat.plain(bubble), into: quoteKey) }
            }
            if let onThread {
                Button("Move to a thread", systemImage: "bubble.left.and.text.bubble.right", action: onThread)
            }
        }
        .yourReaction(top ? yours : nil)
        // Short bubbles hug their text; leave room on the right so replies read as the agent's side.
        .padding(.trailing, bubble.kind == .wide || plain ? 0 : 28)
    }

    /// An option's name, with "Recommended" flowing after it on the same line, so a long name keeps the row's width.
    private func choiceName(_ c: ReplyChoice, tag: Color = Theme.ink2) -> Text {
        let name = said(c.name).font(.subheadline.weight(.semibold))
        guard c.recommended else { return name }
        return name + Text("  Recommended").font(.caption2.weight(.medium)).foregroundColor(tag)
    }

    /// What you tapped on this reply that is on its way (AppStore.pick): its row carries a spinner and the reply's
    /// cards and chips take no more taps until the chat shows it, so a second tap can't send it again.
    private var going: String? {
        guard onPick != nil || onNext != nil, let quoteKey else { return nil }
        return store.picking(in: quoteKey)
    }

    /// A decision: the question and an option per row. Tappable on the latest reply (onPick); older ones just show it.
    private func chooseCard(_ question: String, _ choices: [ReplyChoice], onPick: ((String) -> Void)?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            said(question).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            ForEach(Array(choices.enumerated()), id: \.offset) { _, c in
                if let onPick {
                    TapButton(chat: quoteKey ?? "", label: c.text, radius: 14, height: 44, tap: { onPick(c.text) }) { choiceFace(c, $0) }
                        .accessibilityHint("Sends this option")
                } else {
                    choiceFace(c, .rest)
                }
            }
        }
        .animation(.snappy(duration: 0.2), value: going)
        // An older card (answered, or the bot said more since) only shows what was offered: quiet, so it doesn't look tappable.
        .opacity(onPick == nil ? 0.55 : 1)
        .padding(.trailing, 28)
    }

    private func choiceFace(_ c: ReplyChoice, _ look: TapFace) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        let quiet = look == .fill ? Theme.onInk.opacity(0.75) : Theme.ink2
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let key = c.key { Text(key).font(.footnote.weight(.bold)).foregroundStyle(quiet).lineLimit(1).fixedSize() }
            VStack(alignment: .leading, spacing: 2) {
                choiceName(c, tag: quiet)
                if let line = c.line { said(line).font(.footnote).foregroundStyle(quiet) }
            }
            Spacer(minLength: 0)
        }
        .foregroundStyle(look == .wait ? Theme.ink2 : look == .fill ? Theme.onInk : Theme.ink)
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 13)
        .padding(.vertical, 9)
        .background(look == .wait ? Theme.edge : look == .fill ? Theme.ink : Theme.raised, in: shape)
        .overlay { if c.recommended, look == .rest { shape.stroke(Theme.edge) } }
        .contentShape(shape)
    }

    /// One of several cards on a reply: a tap holds the pick on this card (tap it again to clear it) instead of sending,
    /// so the other cards keep taking taps. sendPicks sends them all in one message.
    private func pickCard(_ card: ReplyCard, index: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            said(card.question).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            ForEach(Array(card.choices.enumerated()), id: \.offset) { _, c in
                let held = picks[index] == c.text
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    withAnimation(.easeOut(duration: 0.15)) { picks = ReplyFormat.pick(picks, card: index, c.text) }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let key = c.key { Text(key).font(.footnote.weight(.bold)).foregroundStyle(held ? Theme.ink : Theme.ink2).lineLimit(1).fixedSize() }
                        VStack(alignment: .leading, spacing: 2) {
                            choiceName(c)
                            if let line = c.line { said(line).font(.footnote).foregroundStyle(Theme.ink2) }
                        }
                        Spacer(minLength: 0)
                        if held { Image(systemName: "checkmark").font(.footnote.weight(.bold)).foregroundStyle(Theme.ink) }
                    }
                    .multilineTextAlignment(.leading)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay {
                        if held { RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.ink, lineWidth: 1.5) }
                        else if c.recommended { RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.edge) }
                    }
                }
                .buttonStyle(.plain)
                .disabled(going != nil)
                .accessibilityAddTraits(held ? .isSelected : [])
                .accessibilityHint(held ? "Tap again to clear" : "Picks this option")
            }
        }
        .padding(.trailing, 28)
    }

    /// Under the last of several cards, once one has a pick: how many are picked, and Send, which sends every pick
    /// as one message (ReplyFormat.picksText).
    private func sendPicks(_ cards: [ReplyCard], onPick: @escaping (String) -> Void) -> some View {
        HStack(spacing: 12) {
            Spacer(minLength: 0)
            Text(picks.count == cards.count ? "All \(picks.count) picked" : "\(picks.count) of \(cards.count) picked")
                .font(.footnote)
                .foregroundStyle(Theme.ink2)
            Button {
                // The picks stay on their cards until the chat has the message: a send that failed keeps them.
                onPick(ReplyFormat.picksText(cards.map(\.question), picks))
            } label: {
                HStack(spacing: 8) {
                    if going != nil { WaitMark(size: 16) }
                    Text(picks.count == 1 ? "Send answer" : "Send answers")
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.onInk)
                .padding(.horizontal, 16)
                .frame(minHeight: 36)
                .background(Theme.ink, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(going != nil)
            .accessibilityValue(going != nil ? "Sending" : "")
        }
        .padding(.trailing, 28)
        .transition(.opacity)
    }

    private func nextSteps(_ steps: [String], onNext: @escaping (String) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(steps, id: \.self) { step in
                TapButton(chat: quoteKey ?? "", label: step, height: 36, tap: { onNext(step) }) { look in
                    Text(step).multilineTextAlignment(.leading)
                        .font(.subheadline)
                        .foregroundStyle(look == .wait ? Theme.ink2 : look == .fill ? Theme.onInk : Theme.ink)
                        .padding(.horizontal, 13)
                        .padding(.vertical, 8)
                        .background(look == .wait ? Theme.edge : look == .fill ? Theme.ink : Theme.raised, in: Capsule())
                        .contentShape(Capsule())
                }
            }
        }
        .animation(.snappy(duration: 0.2), value: going)
    }

    @ViewBuilder
    private func view(_ block: ReplyBlock, first: Bool) -> some View {
        switch block {
        case let .answer(s):
            said(s)
                .font(.headline)
        case let .heading(s):
            // Always first in its bubble: a small label.
            said(s).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink2)
        case let .label(s):
            said(s).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink2)
                .padding(.top, first ? 0 : 4)
        case let .paragraph(s):
            said(s).lineSpacing(3)
        case let .bullets(items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("•").foregroundStyle(Theme.ink3)
                        said(item).lineSpacing(3)
                    }
                }
            }
        case let .numbered(start, items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { k, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(start + k).").monospacedDigit().foregroundStyle(Theme.ink3)
                        said(item).lineSpacing(3)
                    }
                }
            }
        case let .warning(title, body):
            // Its own bubble, tinted with del, never yellow: yellow means "needs you".
            VStack(alignment: .leading, spacing: 4) {
                Label(title, systemImage: "exclamationmark.triangle")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.del)
                if !body.isEmpty { said(body).lineSpacing(3) }
            }
        case let .quote(s):
            HStack(alignment: .top, spacing: 10) {
                Rectangle().fill(Theme.line).frame(width: 3)
                said(s).foregroundStyle(Theme.ink2).lineSpacing(3)
            }
            .fixedSize(horizontal: false, vertical: true)
        case let .code(s):
            CodeBlock(code: s)
        case let .table(s):
            // Laid out as a grid, as the file viewer does, not as its pipes.
            MarkdownTable(rows: DocumentText.tableRows(s))
        case .next:
            // Shown under the last bubble instead (nextSteps).
            EmptyView()
        case let .choose(question, choices):
            // Outside a chat (flat): shown, not tappable. In a chat it sits under the last bubble (chooseCard).
            chooseCard(question, choices, onPick: nil)
        }
    }

    /// Inline Markdown as text, with the icon in front of each pull request link.
    private func said(_ text: String) -> Text {
        PrLinkText.mayHave(text) ? PrLinkText.text(inl(text)) { store.linkState($0) } : Text(inl(text))
    }

    /// Inline Markdown, with @mentions tagged in a group (cached).
    private func inl(_ text: String) -> AttributedString {
        ReplyCache.shared.inline(text, mentionNames: mentionNames)
    }

    /// Inline Markdown (bold, italics, code, links; bare addresses become links, PR links get short names), plus :unchecked[claim] as a dotted underline and a "Not checked" tag.
    static func inline(_ text: String) -> AttributedString {
        ReplyCache.shared.inline(text)
    }
}

extension AppStore {
    /// Quote in reply: adds the text to the message box's draft as a "> " block, after anything already typed.
    func quote(_ text: String, into key: String) {
        let quoted = text.components(separatedBy: "\n").map { "> " + $0 }.joined(separator: "\n") + "\n\n"
        let draft = drafts[key] ?? ""
        drafts[key] = draft.isEmpty ? quoted : draft + "\n\n" + quoted
    }
}

/// A reply's code block, with a small copy button always in its top right corner (no hover on a phone).
/// It copies the code as written, without the fence or language, and shows a check with "Copied" for a moment.
struct CodeBlock: View {
    let code: String
    /// The fence's language ("ts", "python"): coloured in the Mac's syntax colours when the phone knows it (CodeColour).
    var lang = ""
    var ground: Color = Theme.bg
    @State private var copied = false

    var body: some View {
        // Copy has a place of its own beside the code, never over it: long lines scroll under a soft edge before it.
        HStack(alignment: .top, spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                Text(Self.coloured(code, lang: lang)).font(.system(.footnote, design: .monospaced)).padding(12)
            }
            .mask {
                HStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 12)
                }
            }
            Button {
                UIPasteboard.general.string = code
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                copied = true
                UIAccessibility.post(notification: .announcement, argument: "Copied")
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(1.4))
                    copied = false
                }
            } label: {
                HStack(spacing: 4) {
                    CentredSymbol(copied ? "checkmark" : "doc.on.doc", size: 12, weight: copied ? .bold : .regular) // symbols: doc.on.doc
                    if copied { Text("Copied").font(.caption.weight(.medium)) }
                }
                .foregroundStyle(copied ? Theme.add : Theme.ink3)
                .padding(.horizontal, 7)
                .frame(minWidth: 28, minHeight: 28)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .contentShape(Rectangle().inset(by: -8))
            }
            .buttonStyle(.plain)
            .padding(6)
            .accessibilityLabel(copied ? "Copied" : "Copy code")
            .animation(.easeOut(duration: 0.15), value: copied)
        }
        .background(ground, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }
}

extension CodeBlock {
    /// The code in Theme.syntax colours, or plain when its language isn't one the phone colours.
    static func coloured(_ code: String, lang: String) -> AttributedString {
        guard !lang.isEmpty, let lines = CodeColour.lines(code, lang: lang) else { return AttributedString(code) }
        var out = AttributedString()
        for (k, runs) in lines.enumerated() {
            if k > 0 { out += AttributedString("\n") }
            for run in runs {
                var piece = AttributedString(run.text)
                if let c = Theme.syntax(run.kind) { piece.foregroundColor = c }
                if run.kind == "com" { piece.font = .system(.footnote, design: .monospaced).italic() }
                out += piece
            }
        }
        return out
    }
}
