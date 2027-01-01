import CryptoKit
import UserNotifications

/// The buttons on each kind of notification. Fixed kinds come from the app; a question's own answers are made by the
/// Notification Service Extension as it opens the push, since only then their words are known. No UIKit, for both.
///
/// Whatever answers for you needs the phone unlocked (owner's call, 2026-11-30, for Allow and Merge): anyone holding a
/// locked phone could otherwise let a command run. With Face ID that is a glance. Deny doesn't.
enum NoteButtons {
    /// What a question's own set of answers is named, followed by a hash of them.
    static let asks = "ASK."
    /// The fixed kinds with an answer to type.
    static let needsReply = "NEEDS_REPLY", readyReply = "READY_REPLY", doneReply = "DONE_REPLY"

    static let fixed: Set<UNNotificationCategory> = {
        let open = UNNotificationAction(identifier: Push.Action.open, title: "Open", options: [.foreground])
        let allow = UNNotificationAction(identifier: Push.Action.allow, title: "Allow", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: Push.Action.deny, title: "Deny", options: [.destructive])
        let review = UNNotificationAction(identifier: Push.Action.review, title: "Review", options: [.foreground])
        let merge = UNNotificationAction(identifier: Push.Action.merge, title: "Merge", options: [.authenticationRequired])
        func kind(_ id: String, _ actions: [UNNotificationAction]) -> UNNotificationCategory {
            UNNotificationCategory(identifier: id, actions: actions, intentIdentifiers: [])
        }
        return [
            kind(Push.Category.needsPermission, [allow, deny, open]),
            kind(Push.Category.needs, [open]),
            kind(needsReply, [typed("Type an answer…"), open]),
            kind(Push.Category.ready, [review, merge]),
            kind(readyReply, [review, merge, typed("Reply")]),
            kind(Push.Category.done, []),
            kind(doneReply, [typed("Reply")]),
            // No buttons: allowing a device means checking its number in the app first.
            kind(Push.Category.allowDevice, []),
        ]
    }()

    private static func typed(_ title: String) -> UNTextInputNotificationAction {
        UNTextInputNotificationAction(identifier: Push.Action.reply, title: title, options: [.authenticationRequired], textInputButtonTitle: "Send", textInputPlaceholder: "Message")
    }

    /// The kind to show an opened push as: the Mac's own, with typing where words make sense and the answers of its question.
    static func category(_ named: String, for p: Push.Payload) -> UNNotificationCategory? {
        if p.kind == "needs", named == Push.Category.needs, !p.answers.isEmpty {
            let picks = p.answers.enumerated().map { i, answer in
                UNNotificationAction(identifier: Push.Action.answer + String(i), title: title(answer), options: [.authenticationRequired])
            }
            return UNNotificationCategory(identifier: asks + hash(p.answers + [p.canReply ? "reply" : ""]), actions: picks + (p.canReply ? [typed("Type an answer…")] : []), intentIdentifiers: [])
        }
        let id = !p.canReply ? named : [Push.Category.needs: needsReply, Push.Category.ready: readyReply, Push.Category.done: doneReply][named] ?? named
        return fixed.first { $0.identifier == id }
    }

    /// "A · Half back" reads "Half back": the letter is only for typing it.
    static func title(_ answer: String) -> String {
        guard let dot = answer.range(of: " · "), answer.distance(from: answer.startIndex, to: dot.lowerBound) <= 2, dot.upperBound < answer.endIndex else { return answer }
        return String(answer[dot.upperBound...])
    }

    private static func hash(_ words: [String]) -> String {
        SHA256.hash(data: Data(words.joined(separator: "\u{1F}").utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// Makes a kind known to iOS, beside the fixed ones and those still on a notification. Call before showing it.
    static func know(_ one: UNNotificationCategory?, in center: UNUserNotificationCenter = .current()) async {
        let known = await center.notificationCategories()
        if let one, known.contains(where: { $0.identifier == one.identifier }), known.count >= fixed.count { return }
        let shown = Set(await center.deliveredNotifications().map(\.request.content.categoryIdentifier))
        center.setNotificationCategories(all(known, shown: shown, adding: one))
        // Asking again waits until they are in.
        _ = await center.notificationCategories()
    }

    static func all(_ known: Set<UNNotificationCategory>, shown: Set<String>, adding one: UNNotificationCategory?) -> Set<UNNotificationCategory> {
        var out = fixed
        for c in known where c.identifier.hasPrefix(asks) && shown.contains(c.identifier) && c.identifier != one?.identifier { out.insert(c) }
        if let one, !out.contains(where: { $0.identifier == one.identifier }) { out.insert(one) }
        return out
    }
}
