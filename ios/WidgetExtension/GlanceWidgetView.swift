import SwiftUI
import WidgetKit

// The Home Screen and Lock Screen widget: how many things need you, and how many tasks are working and ready.
// It reads the few numbers the app keeps in the shared folder (Glance) and never talks to the Mac itself. The app
// asks for a redraw when a count changes; iOS decides when that happens, so the widget can be a little behind.

struct GlanceEntry: TimelineEntry {
    let date: Date
    /// Nil before you have signed in and opened the app once.
    let glance: Glance?
}

struct GlanceProvider: TimelineProvider {
    func placeholder(in context: Context) -> GlanceEntry {
        GlanceEntry(date: Date(), glance: Glance(needs: 2, working: 3, ready: 1))
    }

    func getSnapshot(in context: Context, completion: @escaping (GlanceEntry) -> Void) {
        // In the widget gallery: sample numbers, so it shows what it will look like.
        completion(context.isPreview ? placeholder(in: context) : GlanceEntry(date: Date(), glance: Glance.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<GlanceEntry>) -> Void) {
        // One entry. The app reloads it when a count changes; the half-hourly refresh is only a safety net.
        let entry = GlanceEntry(date: Date(), glance: Glance.load())
        completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(30 * 60))))
    }
}

struct GlanceWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: GlanceEntry
    /// For previews: the size to draw as. Nil: the one iOS is showing.
    var drawAs: WidgetFamily? = nil

    var body: some View {
        switch drawAs ?? family {
        case .accessoryInline: Text(line)
        case .accessoryRectangular: lockScreen
        default: homeScreen
        }
    }

    /// "2 need you · 3 working", or what to do when there is nothing to show yet.
    private var line: String { entry.glance?.line ?? "Open Surfers" }

    private var headline: String {
        guard let g = entry.glance else { return "Surfers" }
        return g.needs == 0 ? "All clear" : g.needs == 1 ? "1 needs you" : "\(g.needs) need you"
    }

    private var homeScreen: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                // Yellow only when something needs you.
                if (entry.glance?.needs ?? 0) > 0 { Circle().fill(Tones.signal).frame(width: 9, height: 9) }
                Text("Surfers").font(.caption.weight(.semibold)).foregroundStyle(Tones.ink3)
            }
            Text(headline)
                .font(.title2.weight(.bold))
                .foregroundStyle(Tones.ink)
                .minimumScaleFactor(0.7)
                .lineLimit(2)
            Spacer(minLength: 0)
            if let g = entry.glance {
                VStack(alignment: .leading, spacing: 2) {
                    if g.working > 0 { count("\(g.working) working", Tones.work) }
                    if g.ready > 0 { count("\(g.ready) ready", Tones.ink) }
                    if g.working == 0 && g.ready == 0 { count("Nothing is running", Tones.ink3) }
                }
            } else {
                count("Open the app", Tones.ink3)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Surfers. \(line)")
    }

    private func count(_ words: String, _ color: Color) -> some View {
        Text(words).font(.footnote.weight(.medium)).foregroundStyle(color).lineLimit(1)
    }

    private var lockScreen: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(headline).font(.headline).lineLimit(1)
            if let g = entry.glance {
                Text(g.working > 0 || g.ready > 0
                     ? [g.working > 0 ? "\(g.working) working" : nil, g.ready > 0 ? "\(g.ready) ready" : nil].compactMap { $0 }.joined(separator: " · ")
                     : "Nothing is running")
                    .font(.subheadline)
                    .lineLimit(1)
            } else {
                Text("Open the app").font(.subheadline).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Surfers. \(line)")
    }
}
