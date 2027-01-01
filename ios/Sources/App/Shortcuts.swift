import AppIntents

/// What Surfers offers to the Action button, Shortcuts, Spotlight and Siri, with nothing to set up.
struct SurfersShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkIntent(),
            phrases: ["Talk to \(.applicationName)", "Talk to my crew in \(.applicationName)"],
            shortTitle: "Talk to your crew",
            systemImageName: "mic"
        )
    }
}
