// TEMPORARY: posts sample crew notifications in the communication style, to check the look. Not for the PR.
import UserNotifications
import Foundation

enum SenderDemo {
    static func runIfAsked() {
        let asked = ProcessInfo.processInfo.arguments.contains("-senderDemo")
        guard asked || !UserDefaults.standard.bool(forKey: "senderDemoShown2") else { return }
        UserDefaults.standard.set(true, forKey: "senderDemoShown2")
        Task { @MainActor in
            let samples: [(String, String, String, String, String)] = [
                ("Surfers Dev", "calico", "p_demo1", "Push notifications with the bot's avatar", "Ready: crew faces now show on iPhone notifications."),
                ("Spending Tracker", "tuxedo", "p_demo2", "Spending Tracker", "Done: logged RM 42.50 for lunch."),
            ]
            for (i, s) in samples.enumerated() {
                let c = UNMutableNotificationContent()
                c.title = s.0; c.body = s.4; c.threadIdentifier = s.2; c.sound = .default
                if s.3 != s.0 { c.subtitle = s.3 }
                let sender = Push.Sender(name: s.0, avatar: s.1)
                let face = SenderStyle.face(s.1, conversation: s.2)
                let msg = await SenderStyle.message(c, from: sender, conversation: s.2, face: face)
                NSLog("SenderDemo \(s.0): face \(face?.count ?? -1) bytes, styled \(msg != nil)")
                let req = UNNotificationRequest(identifier: "demo\(i)", content: msg ?? c, trigger: UNTimeIntervalNotificationTrigger(timeInterval: 10 + Double(i) * 4, repeats: false))
                try? await UNUserNotificationCenter.current().add(req)
            }
        }
    }
}
