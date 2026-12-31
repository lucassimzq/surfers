import SwiftUI
import WidgetKit

/// The widget itself: what it is called in the gallery and the sizes it comes in. Its look is GlanceWidgetView.
@main
struct SurfersWidget: Widget {
    /// The same name the app reloads (AppStore.widgetKind).
    static let kind = "SurfersGlance"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: GlanceProvider()) { entry in
            GlanceWidgetView(entry: entry)
                .containerBackground(for: .widget) { Tones.bg }
                // Straight to what it counts, one thing at a time.
                .widgetURL(CatchUpLink.url)
        }
        .configurationDisplayName("Surfers")
        .description("What needs you, what is working and what is ready.")
        .supportedFamilies([.systemSmall, .accessoryRectangular, .accessoryInline])
    }
}
