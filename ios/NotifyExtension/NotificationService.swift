import UserNotifications

/// Opens the Mac's end-to-end sealed notifications before iOS shows them (docs/relay-api.md, "Notifications").
/// If keys are missing or opening fails, iOS shows the relay's generic fallback ("Surfers / Open to see what's new.").
/// A note from a crew member then shows as a message from them, with their face (Sender.swift).
final class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttemptContent: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        self.contentHandler = contentHandler
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            return contentHandler(request.content)
        }
        bestAttemptContent = content
        // Whichever account on this phone knows the computer it came from.
        guard let (account, creds) = PushSecrets.load(for: content.userInfo),
              let opened = Push.openAlert(content.userInfo, key: creds.key, peers: creds.peers) else {
            return deliver(content)
        }
        if let badge = content.badge { content.badge = NSNumber(value: PushSecrets.badge(after: badge.intValue, account)) }
        content.userInfo[Push.accountKey] = account
        content.title = opened.title
        content.body = opened.body
        if !opened.threadId.isEmpty { content.threadIdentifier = opened.threadId }
        content.userInfo[Push.key] = opened.inner
        let buttons = opened.payload.flatMap { NoteButtons.category(opened.category, for: $0) }
        content.categoryIdentifier = buttons?.identifier ?? opened.category
        guard let sender = opened.sender else {
            Task {
                await NoteButtons.know(buttons)
                self.deliver(content)
            }
            return
        }
        // The big title becomes the crew member's name, so a task's name moves to the line under it.
        if opened.title != sender.name { content.subtitle = opened.title }
        let conversation = opened.threadId.isEmpty ? sender.name : opened.threadId
        Task { @MainActor in
            await NoteButtons.know(buttons)
            await Self.replaceSaid(in: opened.threadId)
            let face = SenderStyle.face(sender.avatar, conversation: conversation)
            let message = await SenderStyle.message(content, from: sender, conversation: conversation, face: face)
            self.deliver(message ?? content)
        }
    }

    /// Something new from this chat: "You said: …" (AppDelegate.tellSaid) has done its work.
    private static func replaceSaid(in thread: String) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications()
            .filter { $0.request.identifier.hasSuffix("-said") && $0.request.content.threadIdentifier == thread }
            .map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    override func serviceExtensionTimeWillExpire() {
        if let bestAttemptContent { deliver(bestAttemptContent) }
    }

    /// Hands the notification to iOS once, whichever comes first: done, or out of time.
    private func deliver(_ content: UNNotificationContent) {
        guard let handler = contentHandler else { return }
        contentHandler = nil
        handler(content)
    }
}
