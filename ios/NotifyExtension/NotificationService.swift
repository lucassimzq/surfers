import UserNotifications

/// Opens the Mac's end-to-end sealed notifications before iOS shows them (docs/relay-api.md, "Notifications").
/// If keys are missing or opening fails, iOS shows the relay's generic fallback ("Surfers / Open to see what's new.").
final class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttemptContent: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        self.contentHandler = contentHandler
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            return contentHandler(request.content)
        }
        bestAttemptContent = content
        if let creds = PushSecrets.load(),
           let opened = Push.openAlert(content.userInfo, key: creds.key, peers: creds.peers) {
            content.title = opened.title
            content.body = opened.body
            if !opened.category.isEmpty { content.categoryIdentifier = opened.category }
            if !opened.threadId.isEmpty { content.threadIdentifier = opened.threadId }
            content.userInfo[Push.key] = opened.inner
        }
        contentHandler(content)
    }

    override func serviceExtensionTimeWillExpire() {
        if let contentHandler, let bestAttemptContent {
            contentHandler(bestAttemptContent)
        }
    }
}
