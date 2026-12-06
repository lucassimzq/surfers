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
        guard let creds = PushSecrets.load(),
              let opened = Push.openAlert(content.userInfo, key: creds.key, peers: creds.peers) else {
            return deliver(content)
        }
        content.title = opened.title
        content.body = opened.body
        if !opened.category.isEmpty { content.categoryIdentifier = opened.category }
        if !opened.threadId.isEmpty { content.threadIdentifier = opened.threadId }
        content.userInfo[Push.key] = opened.inner
        guard let sender = opened.sender else { return deliver(content) }
        // The big title becomes the crew member's name, so a task's name moves to the line under it.
        if opened.title != sender.name { content.subtitle = opened.title }
        let conversation = opened.threadId.isEmpty ? sender.name : opened.threadId
        Task { @MainActor in
            let face = SenderStyle.face(sender.avatar, conversation: conversation)
            let message = await SenderStyle.message(content, from: sender, conversation: conversation, face: face)
            self.deliver(message ?? content)
        }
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
