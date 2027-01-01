import AppIntents
import SwiftUI
import WidgetKit

@main
struct SurfersWidgets: WidgetBundle {
    var body: some Widget {
        SurfersWidget()
        WorkOnLockScreen()
        if #available(iOS 18.0, *) { TalkControl() }
    }
}

/// The microphone for Control Center, the Lock Screen's corners and the Action button.
@available(iOS 18.0, *)
struct TalkControl: ControlWidget {
    static let kind = "SurfersTalk"

    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: Self.kind) {
            ControlWidgetButton(action: TalkIntent()) { Label("Talk to your crew", systemImage: "mic") }
        }
        .displayName("Talk to your crew")
        .description("Opens Surfers in your last chat, already listening.")
    }
}

/// The widget itself: what it is called in the gallery and the sizes it comes in. Its look is GlanceWidgetView.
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
