import SwiftUI

/// Plan usage lives in two places, never in the message box (it took half of it, Lucas 2026-11-22) or on the Mac
/// pill (too busy): a "Plan usage" group in Settings, behind your face at the foot of the sidebar, and a "Plan usage" item in each chat's ⋯ menu
/// for the AI that chat runs on. Both open UsageSheet. Same numbers as the Mac's usage.tsx.

/// The ⋯ menu item: "Plan usage · 67%". Hidden when the Mac has no numbers for this AI.
@MainActor
struct UsageMenuButton: View {
    @Environment(AppStore.self) private var store
    let agent: String
    let open: () -> Void

    var body: some View {
        if let u = store.live.usage[agent], u.hasNumbers {
            Button(action: open) {
                Label(UsageWords.menu(u), systemImage: "gauge.with.dots.needle.67percent")
            }
        }
    }
}

enum UsageWords {
    /// "Plan usage · 67%", "Plan usage · limit reached", or just "Plan usage".
    static func menu(_ u: PlanUsage, now: Date = Date()) -> String {
        if u.state(now) == .limited { return "Plan usage · limit reached" }
        if let p = u.headline(now) { return "Plan usage · \(p)%" }
        return "Plan usage"
    }

    /// What VoiceOver reads for a Settings row: "Claude plan, Session 42 percent, Week 67 percent".
    static func row(_ agent: String, _ u: PlanUsage, now: Date = Date()) -> String {
        var parts = [Words.agent(agent) + " plan"]
        if u.state(now) == .limited, let at = u.limitedUntil { parts.append("limit reached, back at " + Words.reset(at, now: now)) }
        parts += u.summary(now).map { "\($0.name) \($0.pct) percent" }
        return parts.joined(separator: ", ")
    }
}

/// Settings' "Plan usage" group: one row per AI with short session and week bars. Tap for every limit.
@MainActor
struct UsageGroupRows: View {
    @Environment(AppStore.self) private var store
    let agents: [String]
    @State private var open: String?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { tl in
            VStack(spacing: 0) {
                ForEach(Array(agents.enumerated()), id: \.element) { i, agent in
                    if i > 0 { Divider().padding(.leading, 14) }
                    if let u = store.live.usage[agent] { row(agent, u, tl.date) }
                }
            }
        }
        .sheet(item: Binding(get: { open.map(OpenAgent.init) }, set: { open = $0?.id })) { UsageSheet(agent: $0.id).notices() }
    }

    private func row(_ agent: String, _ u: PlanUsage, _ now: Date) -> some View {
        Button { open = agent } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 7) {
                    AgentMark(id: agent, size: 15)
                    Text(Words.agent(agent)).foregroundStyle(Theme.ink)
                    Spacer(minLength: 8)
                    if u.state(now) == .limited, let at = u.limitedUntil {
                        Text("Back at " + Words.reset(at, now: now)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    }
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.ink3)
                }
                let bars = u.summary(now)
                if !bars.isEmpty {
                    HStack(spacing: 12) {
                        ForEach(bars, id: \.name) { b in
                            VStack(alignment: .leading, spacing: 5) {
                                HStack {
                                    Text(b.name).lineLimit(1)
                                    Spacer(minLength: 4)
                                    RollingText("\(b.pct)%").fontWeight(.semibold)
                                }
                                .font(.caption)
                                .foregroundStyle(Theme.ink2)
                                UsageBar(pct: b.pct, height: 5)
                            }
                        }
                    }
                }
            }
            .padding(14)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(UsageWords.row(agent, u, now: now))
    }

    private struct OpenAgent: Identifiable { let id: String }
}

/// A plain bar, ink on hover. Never yellow, which only means needs you.
struct UsageBar: View {
    @Environment(\.accessibilityReduceMotion) private var calm
    let pct: Int
    var height: CGFloat = 6

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.hover)
                Capsule().fill(Theme.ink).frame(width: g.size.width * CGFloat(min(100, max(0, pct))) / 100)
                    // With its number (RollingText).
                    .animation(Motion.move(calm), value: pct)
            }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }
}

/// Every limit of one AI's plan: a bar, the percent and when it resets.
@MainActor
struct UsageSheet: View {
    @Environment(AppStore.self) private var store
    let agent: String
    /// Live from the store, so it updates while open.
    private var usage: PlanUsage { store.live.usage[agent] ?? PlanUsage() }
    /// Grows with the text size, so large text isn't cut off at the bottom (P25).
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { tl in
            ScrollView { content(tl.date) }
                .scrollBounceBehavior(.basedOnSize)
        }
        .presentationDetents([.height(height * scale), .large])
        .presentationDragIndicator(.visible)
    }

    private var height: CGFloat {
        let rows = (usage.session != nil ? 1 : 0) + (usage.week != nil ? 1 : 0) + (usage.models?.count ?? 0)
        return CGFloat(250 + rows * 90 + usage.activeLimits().count * 22)
    }

    private var source: String { ["codex": "Codex", "antigravity": "Antigravity", "claude": "Claude Code"][agent] ?? Words.agent(agent) }

    @ViewBuilder
    private func content(_ now: Date) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                AgentMark(id: agent, size: 18)
                Text(Words.agent(agent) + " plan").font(.title3.weight(.semibold))
            }
            if usage.state(now) == .limited, let at = usage.limitedUntil {
                Text("Limit reached. Work waits and picks up at " + Words.reset(at, now: now) + ".")
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
            }
            ForEach(usage.activeLimits(now), id: \.name) { l in
                Text(l.name.replacingOccurrences(of: #"\s+models?$"#, with: "", options: [.regularExpression, .caseInsensitive]) + " models out until " + Words.reset(l.until, now: now) + ". Other models still run.")
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
            }
            if let s = usage.session { row("This session", resets(s, now, relative: true), s, now) }
            if let w = usage.week { row("This week", "All models · " + resets(w, now).lowercasedFirst, w, now) }
            ForEach(usage.models ?? [], id: \.name) { m in
                row(m.title, resets(m.window, now, relative: m.span == "session"), m.window, now)
            }
            Text(footnote(now)).font(.footnote).foregroundStyle(Theme.ink3)
            Spacer(minLength: 0)
        }
        .padding(24)
        .padding(.top, 6)
    }

    private func footnote(_ now: Date) -> String {
        let checked = usage.checkedAt.map { " · checked " + Words.reset($0, now: now) } ?? ""
        return "From " + source + " on your \(Desktop.word)" + checked
    }

    private func resets(_ w: PlanWindow, _ now: Date, relative: Bool = false) -> String {
        guard let at = w.resetsAt, at > now.timeIntervalSince1970 * 1000 else { return "Reset" }
        return relative ? "Resets in " + Words.left(at, now: now) : "Resets " + Words.reset(at, now: now)
    }

    private func row(_ name: String, _ sub: String, _ w: PlanWindow, _ now: Date) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(name).font(.callout)
                Spacer()
                RollingText("\(w.live(now))%").font(.callout.weight(.semibold))
            }
            UsageBar(pct: w.live(now))
            Text(sub).font(.footnote).foregroundStyle(Theme.ink2)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

private extension String {
    var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}
