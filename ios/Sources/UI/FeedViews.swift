import SwiftUI

// The feed's parts on the phone (Sources/Model/Feed.swift has the rules), as on the Mac's threads.tsx: a face and a
// name over the first of each sender's messages, count pills under a task or thread, and its "3 replies" line.

extension EnvironmentValues {
    /// In a feed (bot chats, tasks, threads): your messages and the bots' replies read from the left as plain text
    /// under a face and a name, instead of bubbles.
    @Entry var feed: Bool = false
}

/// What the feeds call you: the captain of your crew of bots (the Mac's YOU_NAME in threads.tsx).
let youName = "Captain"

/// You, the captain, in a feed: a gray tabby cat in a captain's cap (the Mac's CaptainAvatar). Not one of the 12 bot cats,
/// so bots can't pick it.
struct YouFace: View {
    var size: CGFloat = 28

    var body: some View {
        AvatarView(id: "captain", accessory: "sailor-cap", size: size)
    }
}

/// A sender's face, name and time over the first of their messages in a row. The face sits in the 36pt gutter the
/// messages under it leave on their left.
struct FeedHead<Face: View>: View {
    let name: String
    var at: Double?
    /// In a chat the centred stamp above already says the day, so the head says only the time.
    var timeOnly = false
    @ViewBuilder var face: Face

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            face.frame(width: 28, height: 28)
            Text(name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1)
            if let at { Text(timeOnly ? Stamp.time(at) : Stamp.message(at)).font(.caption2.monospacedDigit()).foregroundStyle(Theme.ink3) }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    /// How far a sender's messages sit from the left: the face and its gap.
    static var indent: CGFloat { 36 }
}

/// Small pills under a task or thread, like reactions in a team chat: a question waiting on you, pull requests,
/// artifacts, images, progress and a live computer. The card around them opens the work.
struct CountPills: View {
    let counts: WorkCounts
    /// A thread's filled status pill, first in the row so it wraps with the others instead of squeezing them.
    var status: String? = nil
    /// Right-aligned when docked under your right-aligned message bubble.
    var trailing = false

    var body: some View {
        if !counts.isEmpty || status != nil {
            FlowRow(spacing: 5, trailing: trailing) {
                if let status { StatusChip(status: status, filled: true) }
                if let asks = counts.asks {
                    pill(Image(systemName: "questionmark.circle.fill"), "Asks you", tint: Theme.sigInk, fill: Theme.sigSoft)
                        .accessibilityLabel("Asks you: \(asks)")
                }
                if !counts.prs.isEmpty {
                    let tone = PullRequest.pillTone(counts.prs)
                    pill(Image(systemName: tone == "merged" ? "arrow.triangle.merge" : "arrow.triangle.pull"), "\(counts.prs.count)", icon: tone == nil ? Theme.ink2 : Theme.pr(tone))
                        .accessibilityLabel(counts.prs.count == 1 ? "1 pull request" : "\(counts.prs.count) pull requests")
                }
                if counts.artifacts > 0 {
                    pill(Image(systemName: "doc.richtext"), "\(counts.artifacts)", icon: Theme.work)
                        .accessibilityLabel(counts.artifacts == 1 ? "1 artifact" : "\(counts.artifacts) artifacts")
                }
                if counts.images > 0 {
                    pill(Image(systemName: "photo"), "\(counts.images)", icon: Theme.pr("merged"))
                        .accessibilityLabel(counts.images == 1 ? "1 image" : "\(counts.images) images")
                }
                if counts.total > 0 {
                    pill(nil, "\(counts.done)/\(counts.total)", icon: counts.done == counts.total ? Theme.add : Theme.ink2, ring: Double(counts.done) / Double(counts.total))
                        .accessibilityLabel(counts.done == counts.total ? "All done" : "Progress \(counts.done) of \(counts.total)")
                }
                if let pc = counts.computer {
                    // The computer's name moves to the label: a green live dot and the screen symbol say it.
                    HStack(spacing: 4) {
                        Circle().fill(Theme.add).frame(width: 7, height: 7)
                        Image(systemName: "display").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.ink2)
                    }
                    .padding(.horizontal, 8)
                    .frame(minHeight: 22)
                    .background(Theme.bg, in: Capsule())
                    .overlay { Capsule().strokeBorder(Theme.hover) }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("On \(pc) now")
                }
            }
        }
    }

    private func pill(_ image: Image?, _ text: String, icon: Color? = nil, tint: Color = Theme.ink2, fill: Color = Theme.bg, small: Bool = false, ring: Double? = nil) -> some View {
        HStack(spacing: 4) {
            if let ring { ProgressRing(part: ring, tint: icon ?? tint) }
            image?.font(.system(size: small ? 7 : 11, weight: .semibold)).foregroundStyle(icon ?? tint)
            Text(text).font(.caption.weight(.semibold).monospacedDigit()).foregroundStyle(tint).lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .frame(minHeight: 22)
        .background(fill, in: Capsule())
        .overlay { Capsule().strokeBorder(fill == Theme.bg ? Theme.hover : .clear) }
    }
}

/// How far a checklist is, as a small ring that fills (the Mac's ProgressRing). Decorative: the pill's label says it.
struct ProgressRing: View {
    let part: Double
    var tint: Color = Theme.ink2
    var size: CGFloat = 11

    var body: some View {
        ZStack {
            Circle().stroke(tint.opacity(0.22), lineWidth: 2)
            Circle().trim(from: 0, to: max(0, min(1, part))).stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A speech bubble with the reply count and when the last came, under a task or thread card, with who replied.
/// The words ("3 replies, last 10:42") are the VoiceOver label.
struct RepliesLine: View {
    var bots: [Project] = []
    let replies: Int
    var lastAt: Double = 0
    var fresh = 0
    /// Right-aligned when docked under your right-aligned message bubble.
    var trailing = false

    var body: some View {
        HStack(spacing: 6) {
            if trailing { Spacer(minLength: 0) }
            if !bots.isEmpty { FaceStack(bots: bots, size: 18) }
            HStack(spacing: 4) {
                if replies > 0 { Image(systemName: "bubble.left") }
                Text(replies == 0 ? "Open" : "\(replies)")
            }
            .fontWeight(.semibold)
            .foregroundStyle(Theme.work)
            if fresh > 0 {
                Text("\(fresh)").font(.caption2.weight(.bold)).foregroundStyle(.white)
                    .padding(.horizontal, 6).frame(minHeight: 17).background(Theme.work, in: Capsule())
            }
            if lastAt > 0 { Text(Stamp.message(lastAt)).foregroundStyle(Theme.ink3) }
            if !trailing { Spacer(minLength: 0) }
        }
        .font(.footnote)
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private var spoken: String {
        var s = replies == 0 ? "Open" : replies == 1 ? "1 reply" : "\(replies) replies"
        if fresh > 0 { s += ", \(fresh) new" }
        if lastAt > 0 { s += ", last \(Stamp.message(lastAt))" }
        return s
    }
}

/// Lays its views out in rows, wrapping to the next row when one is full.
///
/// Measuring and placing break rows with the same pass, over the same width, with half a point of slack: the width
/// a parent places it in can come back a fraction narrower than the one it measured with (pixel rounding, or an
/// HStack sharing out space), and a row that fit when measured must not wrap when placed, or the wrapped view lands
/// outside the frame, on whatever sits under it (seen on an iPhone: "✓ 6/6" over "5 replies").
struct FlowRow: Layout {
    var spacing: CGFloat = 6
    var trailing = false

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let rows = Self.rows(subviews, width: width, spacing: spacing)
        let widest = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: min(widest, width), height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        // The wider of what it was measured for and what it got, so rows break where sizeThatFits said they would.
        let width = max(bounds.width, proposal.width ?? bounds.width)
        var y = bounds.minY
        for row in Self.rows(subviews, width: width, spacing: spacing) {
            var x = trailing ? bounds.maxX - row.width : bounds.minX
            for (i, s) in row.items {
                subviews[i].place(at: CGPoint(x: x, y: y + (row.height - s.height) / 2), proposal: ProposedViewSize(s))
                x += s.width + spacing
            }
            y += row.height + spacing
        }
    }

    struct Row {
        var items: [(Int, CGSize)] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    static func rows(_ subviews: Subviews, width: CGFloat, spacing: CGFloat) -> [Row] {
        rows(subviews.map { $0.sizeThatFits(.unspecified) }, width: width, spacing: spacing)
    }

    /// Row breaks for views of these sizes. A view wider than the whole row gets a row of its own.
    static func rows(_ sizes: [CGSize], width: CGFloat, spacing: CGFloat) -> [Row] {
        var rows: [Row] = []
        var row = Row()
        for (i, s) in sizes.enumerated() {
            if !row.items.isEmpty, row.width + spacing + s.width > width + 0.5 {
                rows.append(row)
                row = Row()
            }
            row.width += (row.items.isEmpty ? 0 : spacing) + s.width
            row.height = max(row.height, s.height)
            row.items.append((i, s))
        }
        if !row.items.isEmpty { rows.append(row) }
        return rows
    }
}
