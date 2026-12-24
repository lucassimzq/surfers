import SwiftUI

/// Pull request links in replies (owner's pick, 2026-12-23): an icon in front (green open, purple merged, grey draft or
/// closed). A tap opens the browser; touch and hold shows the card the Mac shows on hover, with Open and Copy.
enum PrLinkText {
    /// Cheap test before looking through a text's links.
    static func mayHave(_ text: String) -> Bool { text.contains("/pull/") || text.contains("/pull-requests/") }

    /// The text with each pull request link's icon in front of it. The state is read here, so the view follows it.
    @MainActor
    static func text(_ said: AttributedString, state: (PrRef) -> PrLinkState) -> Text {
        var out = Text(verbatim: "")
        var plain = AttributedString()
        func flush() {
            if !plain.characters.isEmpty { out = out + Text(plain) }
            plain = AttributedString()
        }
        // One link can be several runs (part of it bold), so runs are taken by their link.
        for (link, range) in said.runs[\.link] {
            guard let link, let ref = PrRef(link) else {
                plain += AttributedString(said[range])
                continue
            }
            flush()
            var words = AttributedString(said[range])
            words.foregroundColor = Theme.ink
            words.underlineStyle = Text.LineStyle(pattern: .solid, color: Theme.ink3)
            let s = state(ref)
            // The no-break space keeps the icon on the line of the word it belongs to.
            let icon = Text(Image(systemName: s.symbol)).font(.footnote.weight(.semibold)).foregroundColor(Theme.pr(s.tone)) + Text(verbatim: "\u{00A0}")
            let both = icon + Text(words)
            if #available(iOS 18, *) { out = out + both.customAttribute(PrLinkMark(url: link)) } else { out = out + both }
        }
        flush()
        return out
    }
}

/// Marks a link's piece of text, so its place on screen can be found.
@available(iOS 18, *)
struct PrLinkMark: TextAttribute { let url: URL }

/// Inline text on its own (a table's cell), with the icons.
struct PrInlineText: View {
    @Environment(AppStore.self) private var store: AppStore?
    let text: String
    var body: some View { said }

    private var said: Text {
        let words: AttributedString = ReplyText.inline(text)
        guard let store, PrLinkText.mayHave(text) else { return Text(words) }
        return PrLinkText.text(words, state: store.linkState)
    }
}

extension View {
    /// Touch and hold on the pull request links inside. Before iOS 18 a text can't say where its links are: they only open.
    @ViewBuilder
    func prLinkHolds(_ on: Bool) -> some View {
        if #available(iOS 18, *), on { overlayPreferenceValue(Text.LayoutKey.self) { PrLinkSpots(layouts: $0) } } else { self }
    }
}

@available(iOS 18, *)
struct PrLinkSpots: View {
    let layouts: Text.LayoutKey.Value

    struct Spot: Identifiable { let id: Int; let url: URL; var rect: CGRect }

    var body: some View {
        GeometryReader { geo in
            ForEach(spots(geo)) { s in
                PrLinkSpot(url: s.url)
                    .frame(width: s.rect.width, height: s.rect.height)
                    .position(x: s.rect.midX, y: s.rect.midY)
            }
        }
    }

    /// One per link and line.
    private func spots(_ geo: GeometryProxy) -> [Spot] {
        var out: [Spot] = []
        for l in layouts {
            let origin = geo[l.origin]
            for line in l.layout {
                var last: URL?
                for run in line {
                    let url = run[PrLinkMark.self]?.url
                    if let url {
                        let r = run.typographicBounds.rect.offsetBy(dx: origin.x, dy: origin.y)
                        if last == url { out[out.count - 1].rect = out[out.count - 1].rect.union(r) } else { out.append(Spot(id: out.count, url: url, rect: r)) }
                    }
                    last = url
                }
            }
        }
        return out
    }
}

/// A clear button over one link.
private struct PrLinkSpot: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let url: URL

    var body: some View {
        Color.clear
            .contentShape(Rectangle())
            .onTapGesture { openURL(url) }
            .contextMenu {
                Button("Open in browser", systemImage: "safari") { openURL(url) }
                Button("Copy link", systemImage: "link") { store.copy(url.absoluteString, said: "Link copied") }
            } preview: {
                // A preview is drawn outside the chat, so it is handed the store.
                PrCardView(url: url).environment(store)
            }
            // The link in the text already speaks for itself.
            .accessibilityHidden(true)
    }
}

/// The card: details, bars while they are on their way, or why they can't be shown. One height for all three, since
/// a preview can't grow once it is up.
struct PrCardView: View {
    @Environment(AppStore.self) private var store
    @ScaledMetric(relativeTo: .footnote) private var height = 158.0
    let url: URL

    var body: some View {
        if let ref = PrRef(url) {
            let card = store.prCards.cards[ref.key]
            let error = store.prCards.errors[ref.key]
            VStack(alignment: .leading, spacing: 0) {
                if let card { details(card, ref) } else if let error {
                    Text("Couldn't load the details").font(.callout.weight(.semibold))
                    place(ref)
                    Text(PrCard.why(error, ref)).foregroundStyle(Theme.ink2).padding(.top, 8)
                } else {
                    bar(240, 16)
                    place(ref)
                    bar(190, 14).padding(.top, 10)
                    bar(92, 28).padding(.top, 14)
                }
                Spacer(minLength: 0)
            }
            .font(.footnote)
            .foregroundStyle(Theme.ink)
            .padding(16)
            .frame(width: 320, height: height, alignment: .topLeading)
            .background(Theme.raised)
            .task { await store.prCards.load(url, tracked: store.trackedState(ref), api: store.api) }
        }
    }

    private func place(_ ref: PrRef) -> some View {
        Text("\(ref.owner)/\(ref.repo) #\(String(ref.number))").foregroundStyle(Theme.ink3).lineLimit(1).padding(.top, 4)
    }

    private func bar(_ w: CGFloat, _ h: CGFloat) -> some View {
        Capsule().fill(Theme.hover).frame(width: w, height: h).accessibilityHidden(true)
    }

    @ViewBuilder
    private func details(_ c: PrCard, _ ref: PrRef) -> some View {
        Text(c.title).font(.callout.weight(.semibold)).lineLimit(2)
        place(ref)
        HStack(spacing: 6) {
            if let a = c.avatar, let u = URL(string: a), u.scheme == "https" {
                AsyncImage(url: u) { $0.resizable() } placeholder: { Theme.hover }.frame(width: 18, height: 18).clipShape(Circle())
            }
            facts(c).lineLimit(1).minimumScaleFactor(0.8)
        }
        .padding(.top, 8)
        HStack(spacing: 6) {
            Image(systemName: c.state.symbol).accessibilityHidden(true)
            Text(c.state.word)
        }
        .fontWeight(.semibold)
        .foregroundStyle(Theme.pr(c.state.tone, words: true))
        .padding(.horizontal, 12)
        .frame(minHeight: 28)
        .background(Theme.pr(c.state.tone, words: true).opacity(0.14), in: Capsule())
        .padding(.top, 12)
    }

    private func facts(_ c: PrCard) -> Text {
        var parts: [Text] = []
        if let a = c.author { parts.append(Text(verbatim: a)) }
        if let at = c.createdAt { parts.append(Text(verbatim: PrCard.age(at))) }
        if let n = c.added { parts.append(Text(verbatim: "+\(n)").foregroundColor(Theme.add) + Text(verbatim: " ") + Text(verbatim: "−\(c.removed ?? 0)").foregroundColor(Theme.del)) }
        if let f = c.files { parts.append(Text(verbatim: f == 1 ? "1 file" : "\(f) files")) }
        guard let first = parts.first else { return Text(verbatim: "") }
        return parts.dropFirst().reduce(first) { $0 + Text(verbatim: " · ") + $1 }.foregroundColor(Theme.ink2)
    }
}

/// The PRs pill's words over a task's or thread's message box (PullRequest.pillSays), as on the Mac.
struct PrPillLabel: View {
    let prs: [PullRequest]
    var body: some View {
        let says = PullRequest.pillSays(prs)
        Image(systemName: says.tone == "merged" ? "arrow.triangle.merge" : "arrow.triangle.pull")
            .foregroundStyle(Theme.pr(says.tone))
            .accessibilityHidden(true)
        Text(says.main).fontWeight(.semibold).foregroundStyle(Theme.ink)
        if !says.note.isEmpty { Text(says.note).fontWeight(.semibold).foregroundStyle(Theme.pr(says.tone, words: true)) }
    }
}
