import UIKit
import UserNotifications

/// Push notifications from the Mac, sealed end to end and sent through the relay once this iPhone has registered its
/// token with PUT /v1/push (AppStore.sendPushToken). What they carry and what each button does: Model/Push.swift.
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// Made here, not in the App, so a notification that opens the app cold has a store to act on.
    let store = AppStore()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        TalkAsk.ask = { Talk.shared.want() }
        // Beside the answers of questions still on the Lock Screen, which the extension added.
        Task { await NoteButtons.know(nil) }
        return true
    }

    /// Registers for pushes when notifications are on. Called when Home first shows and whenever the app becomes
    /// active while signed in, so turning notifications on later in iOS Settings registers right away. iOS's question
    /// (alerts, badges and sounds, shown only once) is put only with `ask`: from the primer's Turn on or the Settings
    /// row, never cold, so it comes after the primer has said why.
    static func start(ask: Bool = false) async {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        LockScreenWork.shared.quiet = settings.showPreviewsSetting == .never
        switch settings.authorizationStatus {
        case .notDetermined:
            guard ask else { return }
            let granted = (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) ?? false
            if granted { UIApplication.shared.registerForRemoteNotifications() }
        case .authorized, .provisional, .ephemeral:
            UIApplication.shared.registerForRemoteNotifications()
        default:
            break
        }
        await clearSaid()
    }

    /// Where notifications stand, for Settings.
    enum Standing { case notAsked, on, off }

    static func standing() async -> Standing {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: .notAsked
        case .authorized, .provisional, .ephemeral: .on
        default: .off
        }
    }

    // MARK: The token

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        store.pushTokenChanged(Push.hex(deviceToken))
    }

    /// Usually the simulator, or a build signed without the Push Notifications capability. Nothing to do: no token, no pushes.
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    // MARK: Silent clear pushes

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        let creds = PushSecrets.load()
        guard let clear = Push.openClear(userInfo, key: creds?.key, peers: creds?.peers) else { return completionHandler(.noData) }
        Task { @MainActor in
            await Self.apply(clear)
            completionHandler(.newData)
        }
    }

    /// Takes away the notifications the Mac names (answered or seen there) and sets the badge.
    static func apply(_ clear: Push.Clear) async {
        let center = UNUserNotificationCenter.current()
        let ids = Set(clear.ids)
        let creds = PushSecrets.load()
        let delivered = await center.deliveredNotifications()
        let gone = delivered.filter { n in
            ids.contains(n.request.identifier)
                || Push.resolvePayload(n.request.content.userInfo, key: creds?.key, peers: creds?.peers).map { ids.contains($0.id) } == true
        }
        center.removeDeliveredNotifications(withIdentifiers: gone.map(\.request.identifier))
        if let badge = clear.badge { try? await center.setBadgeCount(badge) }
    }

    // MARK: Showing and acting

    /// In the app: no banner for the chat or task you're looking at, a banner for anything else.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let userInfo = notification.request.content.userInfo
        // The app asks by itself while it's open ("Allow a new Mac?"), so no banner on top of it.
        if Push.allowDevice(userInfo) != nil { return completionHandler([.list]) }
        let payload = Push.resolvePayload(userInfo, secrets: PushSecrets.load)
        Task { @MainActor in
            if let payload, Push.isOnScreen(payload, screen: self.store.onScreen) {
                completionHandler([.badge])
            } else {
                completionHandler([.banner, .list, .sound, .badge])
            }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let userInfo = response.notification.request.content.userInfo
        let action = response.actionIdentifier
        let typed = (response as? UNTextInputNotificationResponse)?.userText
        if let device = Push.allowDevice(userInfo) {
            Task { @MainActor in
                if action != UNNotificationDismissActionIdentifier { self.store.review(device: device) }
                completionHandler()
            }
            return
        }
        let payload = Push.resolvePayload(userInfo, secrets: PushSecrets.load)
        Task { @MainActor in
            guard let payload else { return completionHandler() }
            // Answering and merging can outlast the moment iOS gives a button; ask for more time.
            let more = MoreTime()
            let outcome = Push.route(payload, action: action, text: typed)
            if await self.store.perform(outcome, from: payload), let words = outcome.said, UIApplication.shared.applicationState != .active {
                await Self.tellSaid(words, on: response.notification.request.content, payload)
            }
            completionHandler()
            more.end()
        }
    }

    /// A notification of the phone's own, for a button that didn't work. Tapping it opens the same screen.
    static func tell(_ title: String, _ body: String, about payload: Push.Payload) {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.threadIdentifier = payload.projectId
        var part: [String: Any] = ["kind": payload.kind, "projectId": payload.projectId, "id": payload.id + "-failed"]
        if let t = payload.taskId { part["taskId"] = t }
        if let m = payload.mac { part["mac"] = m }
        c.userInfo = [Push.key: part]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: payload.id + "-failed", content: c, trigger: nil))
    }

    /// What a confirmation's id ends with.
    nonisolated static let saidMark = "-said"

    /// Answered from the notification: it stays as "You said: …", without a sound, until the crew's next word or until
    /// you open the app. The notification itself goes as soon as a button is pressed, so without this nothing says it went.
    private static func tellSaid(_ words: String, on note: UNNotificationContent, _ payload: Push.Payload) async {
        guard let c = note.mutableCopy() as? UNMutableNotificationContent else { return }
        c.body = "You said: " + words
        c.sound = nil
        c.badge = nil
        c.categoryIdentifier = ""
        c.interruptionLevel = .passive
        var part = Push.part(note.userInfo) ?? [:]
        part["id"] = payload.id + saidMark
        c.userInfo = [Push.key: part]
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: payload.id + saidMark, content: c, trigger: nil))
    }

    /// In the app you see your answer in the chat itself.
    private static func clearSaid() async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications().map(\.request.identifier).filter { $0.hasSuffix(saidMark) }
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    /// Signed out: nothing from that Mac should stay on the lock screen.
    static func clearAll() {
        let center = UNUserNotificationCenter.current()
        center.removeAllDeliveredNotifications()
        center.setBadgeCount(0)
    }
}

/// Extra time in the background, ended when the work is done or iOS says time is up.
@MainActor
final class MoreTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init() {
        id = UIApplication.shared.beginBackgroundTask { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
