import SwiftUI

/// Work on the Lock Screen: who does it, what it is, which step, and for how long. It ends with a tick. iOS draws it on
/// its own material, so the colours are the system's; yellow only ever means it needs you.
struct WorkCard: View {
    let work: WorkActivity
    let now: WorkActivity.ContentState
    var stale = false

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 11) {
                WorkFace(id: work.face)
                WorkWords(work: work, now: now, stale: stale)
                Spacer(minLength: 0)
                WorkEnd(work: work, now: now, stale: stale)
            }
            if let steps = now.steps, !stale { WorkSteps(steps: steps) }
        }
        // iOS gives it at most 160 points: past this size the words would be cut instead.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .accessibilityElement(children: .combine)
    }
}

/// The cat in its circle.
struct WorkFace: View {
    let id: String
    var size: CGFloat = 38

    var body: some View {
        CatAvatarView(id: id, size: size * 28 / 38, blink: false)
            .frame(width: size, height: size)
            .background(Color.gray.opacity(0.22), in: Circle())
    }
}

struct WorkWords: View {
    let work: WorkActivity
    let now: WorkActivity.ContentState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(work.title).font(.subheadline.weight(.semibold)).lineLimit(1)
            Text(work.line(now, stale: stale))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                // Only the digits that changed roll.
                .contentTransition(.numericText())
        }
    }
}

/// How long it has been, then how it ended.
struct WorkEnd: View {
    let work: WorkActivity
    let now: WorkActivity.ContentState
    let stale: Bool

    var body: some View {
        HStack(spacing: 6) {
            if let took = now.took, now.over {
                Text(WorkActivity.clock(took)).modifier(ClockLook())
            } else if !now.over, !now.needs, !stale {
                WorkClock(since: work.since)
            }
            if now.over || now.needs { WorkEnding(now: now) }
        }
    }
}

private struct ClockLook: ViewModifier {
    func body(content: Content) -> some View {
        content.font(.footnote.monospacedDigit()).foregroundStyle(.secondary)
    }
}

/// Counts up by itself: iOS moves it, nothing is sent for it. A running clock asks for all the width there is, so it is
/// laid over the widest it can get.
struct WorkClock: View {
    let since: Date

    var body: some View {
        Text(verbatim: Date().timeIntervalSince(since) >= 3000 ? "0:00:00" : "00:00")
            .modifier(ClockLook())
            .hidden()
            .overlay(alignment: .trailing) {
                Text(timerInterval: since...since.addingTimeInterval(24 * 60 * 60), countsDown: false)
                    .modifier(ClockLook())
                    .multilineTextAlignment(.trailing)
            }
            .accessibilityHidden(true)
    }
}

/// One line for each step: done, part of the one it is on, and the rest. Past eight, one line for all of them.
struct WorkSteps: View {
    let steps: WorkActivity.Steps
    private static let most = 8

    var body: some View {
        HStack(spacing: 4) {
            if steps.of <= Self.most {
                ForEach(1...steps.of, id: \.self) { i in
                    bar(i < steps.at ? 1 : i == steps.at ? WorkActivity.Steps.partly : 0)
                }
            } else {
                bar(steps.part)
            }
        }
        .frame(height: 4)
        .accessibilityHidden(true)
    }

    private func bar(_ part: Double) -> some View {
        GeometryReader { box in
            ZStack(alignment: .leading) {
                Capsule().fill(.primary.opacity(0.18))
                Capsule().fill(.primary).frame(width: box.size.width * part)
            }
        }
    }
}

/// How it ended, or that it needs you: the app's own marks.
struct WorkEnding: View {
    let now: WorkActivity.ContentState
    var size: CGFloat = 18
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Canvas { ctx, box in
            ctx.scaleBy(x: box.width / MarkArt.grid, y: box.height / MarkArt.grid)
            let pen = StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round)
            if now.needs {
                // Needs you: half a ring, the rest of it dots.
                ctx.stroke(MarkArt.arc(0.5), with: .color(yellow), style: StrokeStyle(lineWidth: 2.1, lineCap: .round))
                ctx.fill(MarkArt.dots([3, 4, 5], radius: 1.05), with: .color(yellow))
            } else if now.state == "stopped" {
                ctx.stroke(MarkArt.disc(7), with: .style(.primary), style: pen)
                ctx.stroke(MarkArt.line([CGPoint(x: 6.4, y: 9), CGPoint(x: 11.6, y: 9)]), with: .style(.primary), style: pen)
            } else {
                ctx.stroke(MarkArt.disc(7), with: .style(.primary), style: pen)
                ctx.stroke(MarkArt.line([CGPoint(x: 5.9, y: 9.15), CGPoint(x: 8.05, y: 11.3), CGPoint(x: 12.1, y: 6.7)]), with: .style(.primary), style: pen)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var yellow: Color { scheme == .dark ? Color(hex: 0xFFD60A) : Color(hex: 0xC29700) }
}

/// In the Dynamic Island, beside the cat: how much of the plan is behind it. With no plan, how long it has been.
struct WorkGlance: View {
    let work: WorkActivity
    let now: WorkActivity.ContentState
    let stale: Bool

    var body: some View {
        if now.over || now.needs {
            WorkEnding(now: now)
        } else if let steps = now.steps, !stale {
            Canvas { ctx, box in
                ctx.scaleBy(x: box.width / MarkArt.grid, y: box.height / MarkArt.grid)
                let pen = StrokeStyle(lineWidth: 2.1, lineCap: .round)
                ctx.stroke(MarkArt.disc(7), with: .style(.primary.opacity(0.28)), style: pen)
                ctx.stroke(MarkArt.arc(steps.part), with: .style(.primary), style: pen)
            }
            .frame(width: 18, height: 18)
            .accessibilityLabel("Step \(steps.at) of \(steps.of)")
        } else if stale {
            // No word from the computer: the same ring, nothing in it.
            Canvas { ctx, box in
                ctx.scaleBy(x: box.width / MarkArt.grid, y: box.height / MarkArt.grid)
                ctx.fill(MarkArt.dots(Array(0..<8), radius: 1.05), with: .style(.primary.opacity(0.6)))
            }
            .frame(width: 18, height: 18)
        } else {
            WorkClock(since: work.since)
        }
    }
}
