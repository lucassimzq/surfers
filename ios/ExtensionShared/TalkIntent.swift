import AppIntents

/// "Talk to your crew": opens Surfers in the chat you were in last, already listening. It is what the Action button,
/// Control Center, the Lock Screen's corner buttons, Shortcuts and Siri offer. Nothing is recorded outside the app, and
/// nothing is sent until you tap Send.
struct TalkIntent: AppIntent {
    static let title: LocalizedStringResource = "Talk to your crew"
    static let description = IntentDescription("Opens Surfers in your last chat, already listening. Nothing is sent until you tap Send.")
    static let openAppWhenRun = true

    @MainActor func perform() async throws -> some IntentResult {
        TalkAsk.ask()
        return .result()
    }
}

/// How the button reaches the app: set as the app starts (AppDelegate). iOS runs the intent in the app, so in the widget
/// it stays empty.
@MainActor enum TalkAsk {
    static var ask: () -> Void = {}
}
