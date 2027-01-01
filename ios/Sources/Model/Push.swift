import CryptoKit
import Foundation

/// What the Mac's push notifications carry, and what each tap or button does. No UIKit here, so the tests and the
/// Notification Service Extension can both use it. Contract: docs/relay-api.md and docs/phone-api.md in the Mac repo.
enum Push {
    /// Notification categories, the same names the Mac puts in aps.category / sealed notify.category.
    enum Category {
        static let needsPermission = "NEEDS_PERMISSION"
        static let needs = "NEEDS"
        static let ready = "READY"
        static let done = "DONE"
        /// From the relay itself, plain: a device asks to join the account.
        static let allowDevice = "ALLOW_DEVICE"
    }

    /// The key the Mac and the relay put their part of a push under, outside (userInfo) and inside the sealed body.
    static let key = "surfers"
    /// The same, from an older relay or Mac.
    static let legacyKey = "ao"

    /// Our part of a push or of its sealed body: under "surfers", or "ao" from an older relay or Mac.
    static func part(_ d: [AnyHashable: Any]) -> [String: Any]? {
        (d[key] as? [String: Any]) ?? (d[legacyKey] as? [String: Any])
    }

    /// Whose notification it is (AccountPlace), written beside our part by the extension once it is open. Missing: it has
    /// not been opened yet, or there was one account.
    static let accountKey = "account"

    static func account(_ userInfo: [AnyHashable: Any]) -> String? {
        (userInfo[accountKey] as? String) ?? PushSecrets.load(for: userInfo)?.place
    }

    /// The device an "Allow this Mac?" notification is about (surfers.allow), or nil for any other notification.
    static func allowDevice(_ userInfo: [AnyHashable: Any]) -> String? {
        guard let id = part(userInfo)?["allow"] as? String, !id.isEmpty else { return nil }
        return id
    }

    /// Button ids on the notifications.
    enum Action {
        static let allow = "ALLOW"
        static let deny = "DENY"
        static let open = "OPEN"
        static let review = "REVIEW"
        static let merge = "MERGE"
        /// Words typed on the notification.
        static let reply = "REPLY"
        /// One of the question's answers, followed by which (NoteButtons).
        static let answer = "ANSWER."
    }

    /// The token the relay sends to Apple, as hex. APNs wants it lower case, two digits a byte.
    static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }

    /// Which APNs the relay should send to: debug builds are signed for the sandbox, release builds for production.
    static var environment: String {
        #if DEBUG
        "sandbox"
        #else
        "production"
        #endif
    }

    /// The outer sealed envelope the relay sends to Apple inside userInfo["surfers"] (or "ao").
    struct Envelope: Equatable {
        let from: String
        let id: String
        let sealed: String

        init?(_ userInfo: [AnyHashable: Any]) {
            guard let part = Push.part(userInfo),
                  let from = part["from"] as? String, !from.isEmpty,
                  let id = part["id"] as? String, !id.isEmpty,
                  let sealed = part["sealed"] as? String, !sealed.isEmpty else { return nil }
            self.from = from
            self.id = id
            self.sealed = sealed
        }
    }

    /// This phone's device id and the public keys of the other devices on the account, kept in the shared Keychain so
    /// the Notification Service Extension can open sealed notifications in its own process.
    struct Peers: Codable, Equatable {
        let deviceId: String
        let peers: [String: String]
    }

    /// Who a notification is from: the crew member's name and cat id (Avatars.swift).
    struct Sender: Equatable {
        let name: String
        let avatar: String
    }

    /// What a sealed alert opens to (docs/phone-api.md, "What the phone opens").
    struct OpenedAlert {
        let title: String
        let body: String
        let category: String
        let threadId: String
        /// The crew member it's from (sealed notify.sender, newer Macs): shown as a message from them, with their face.
        var sender: Sender? = nil
        /// The inner "surfers" (or "ao") dictionary, placed into userInfo["surfers"] by the extension so taps and
        /// buttons read it.
        let inner: [String: Any]

        var payload: Payload? {
            Payload([Push.key: inner, "aps": ["category": category]])
        }
    }

    /// Opens the sealed JSON inside an alert or clear push. Nil when not sealed or when the key doesn't match.
    private static func openSealed(_ userInfo: [AnyHashable: Any], key: Curve25519.KeyAgreement.PrivateKey, peers: Peers) -> [String: Any]? {
        guard let env = Envelope(userInfo),
              let theirKey = peers.peers[env.from],
              let shared = try? RelayCrypto.sharedKey(mine: key, theirs: theirKey),
              let plain = RelayCrypto.open(shared, env.sealed, from: env.from, to: peers.deviceId, id: env.id),
              let json = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any] else { return nil }
        return json
    }

    /// Opens a sealed alert notification (t == "notify").
    static func openAlert(_ userInfo: [AnyHashable: Any], key: Curve25519.KeyAgreement.PrivateKey, peers: Peers) -> OpenedAlert? {
        guard let j = openSealed(userInfo, key: key, peers: peers),
              j["t"] as? String == "notify",
              let title = j["title"] as? String,
              let body = j["body"] as? String,
              var inner = part(j) else { return nil }
        // Which computer it came from: an account can have two, and words said on it are for this one.
        inner["mac"] = Envelope(userInfo)?.from
        let category = j["category"] as? String ?? ""
        let threadId = j["threadId"] as? String ?? ""
        var sender: Sender?
        if let s = j["sender"] as? [String: Any], let name = s["name"] as? String, !name.isEmpty {
            sender = Sender(name: name, avatar: s["avatar"] as? String ?? "")
        }
        return OpenedAlert(title: title, body: body, category: category, threadId: threadId, sender: sender, inner: inner)
    }

    /// Reads a clear push: either already plain (tests / legacy) or sealed from the relay (t == "clear").
    static func openClear(_ userInfo: [AnyHashable: Any], key: Curve25519.KeyAgreement.PrivateKey?, peers: Peers?) -> Clear? {
        if let plain = Clear(userInfo) { return plain }
        guard let key, let peers,
              let j = openSealed(userInfo, key: key, peers: peers),
              j["t"] as? String == "clear",
              let ids = j["ids"] as? [String] else { return nil }
        let badge = (userInfo["aps"] as? [String: Any])?["badge"] as? Int
        return Clear(ids: ids, badge: badge)
    }

    /// Reads an alert's Payload: directly when the Notification Service Extension already opened it, or by opening
    /// the sealed envelope in the app if the extension didn't run.
    static func resolvePayload(_ userInfo: [AnyHashable: Any], key: Curve25519.KeyAgreement.PrivateKey?, peers: Peers?) -> Payload? {
        if let plain = Payload(userInfo) { return plain }
        guard let key, let peers else { return nil }
        return openAlert(userInfo, key: key, peers: peers)?.payload
    }

    /// The same, asking for the key and peers only when the notification is still sealed. The extension has nearly
    /// always opened it already, and reading the two Keychain items held the main thread on every tap and banner.
    static func resolvePayload(_ userInfo: [AnyHashable: Any], secrets: () -> (key: Curve25519.KeyAgreement.PrivateKey, peers: Peers)?) -> Payload? {
        if let plain = Payload(userInfo) { return plain }
        guard let creds = secrets() else { return nil }
        return openAlert(userInfo, key: creds.key, peers: creds.peers)?.payload
    }

    /// One notification: the "surfers" (or "ao") part, plus the category from "aps".
    struct Payload: Equatable {
        /// "needs", "ready" or "done".
        let kind: String
        let projectId: String
        var taskId: String?
        /// The question to answer, for Allow and Deny.
        var askId: String?
        /// The notification's own id, which a clear push names. The Mac also uses it as apns-collapse-id.
        let id: String
        var category: String?
        /// What can be picked as the answer (newer Macs): the question's own, or a choice card's, which are said in the chat.
        var answers: [String] = []
        /// Whether typed words answer it.
        var canReply = false
        /// The computer it came from.
        var mac: String?

        init(kind: String, projectId: String, taskId: String? = nil, askId: String? = nil, id: String, category: String? = nil, answers: [String] = [], canReply: Bool? = nil) {
            self.kind = kind
            self.projectId = projectId
            self.taskId = taskId
            self.askId = askId
            self.id = id
            self.category = category
            self.answers = answers
            self.canReply = canReply ?? Self.olderCanReply(id)
        }

        /// Nil when it isn't one of the Mac's (no "surfers" or "ao", or a clear push).
        init?(_ userInfo: [AnyHashable: Any]) {
            guard let part = Push.part(userInfo), let kind = part["kind"] as? String,
                  let projectId = part["projectId"] as? String, let id = part["id"] as? String else { return nil }
            self.kind = kind
            self.projectId = projectId
            taskId = (part["taskId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            askId = (part["askId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            self.id = id
            category = (userInfo["aps"] as? [String: Any])?["category"] as? String
            answers = part["answers"] as? [String] ?? []
            canReply = part["reply"] as? Bool ?? Self.olderCanReply(id)
            mac = (part["mac"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        }

        /// A Mac from before 2027 doesn't say: words answer a question and a reply, but not a sign-in, a form in the
        /// lead's chat, a paused routine or several things at once.
        static func olderCanReply(_ id: String) -> Bool {
            !["group:", "stalled:", "needs:form:", "needs:signin:", "needs:routine:"].contains { id.hasPrefix($0) }
        }
    }

    /// A silent push that takes notifications away (answered or seen on the Mac) and sets the badge.
    struct Clear: Equatable {
        let ids: [String]
        var badge: Int?

        init(ids: [String], badge: Int? = nil) {
            self.ids = ids
            self.badge = badge
        }

        init?(_ userInfo: [AnyHashable: Any]) {
            guard let ids = Push.part(userInfo)?["clear"] as? [String] else { return nil }
            self.ids = ids
            badge = (userInfo["aps"] as? [String: Any])?["badge"] as? Int
        }
    }

    /// The screen a notification opens.
    enum Target: Equatable {
        /// The project's chat with its lead.
        case chat(project: String)
        case task(project: String, task: String)
        /// A Ready task's review. The phone has no Review screen: its buttons are on the task.
        case review(project: String, task: String)
        /// The chat behind work on the Lock Screen, by its key (LockWork).
        case work(String)
    }

    /// What a tap or a button does.
    enum Outcome: Equatable {
        case open(Target)
        /// Answers a permission question without opening the app.
        case answer(task: String, ask: String, with: String)
        case merge(task: String)
        /// Says these words in its chat: typed, or picked from a choice card.
        case say(project: String, task: String?, text: String)
        /// Dismissed, or a button that doesn't fit what the notification carries.
        case nothing

        /// What you said with it, for "You said: …".
        var said: String? {
            switch self {
            case .answer(_, _, let answer): NoteButtons.title(answer)
            case .say(_, _, let text): NoteButtons.title(text)
            default: nil
            }
        }
    }

    /// An id as the Mac makes them: letters, digits, "_" and "-" only. Anything else ("../", "?", "%2F") could turn a
    /// path like /api/tasks/<id>/answer into another one.
    static func safeId(_ id: String) -> Bool {
        !id.isEmpty && id.utf8.allSatisfy { c in (48...57).contains(c) || (65...90).contains(c) || (97...122).contains(c) || c == 95 || c == 45 }
    }

    /// Plain taps on a notification open its screen.
    static func target(_ p: Payload) -> Target {
        guard let task = p.taskId else { return .chat(project: p.projectId) }
        return p.kind == "ready" ? .review(project: p.projectId, task: task) : .task(project: p.projectId, task: task)
    }

    /// `action` is the button id, or UNNotificationDefaultActionIdentifier / UNNotificationDismissActionIdentifier.
    /// `text`: what was typed on the notification.
    static func route(_ p: Payload, action: String, text: String? = nil) -> Outcome {
        // Its ids go into the Mac's API paths and the screens' routes: one that isn't a plain id does nothing.
        guard safeId(p.projectId), p.taskId.map(safeId) ?? true, p.askId.map(safeId) ?? true else { return .nothing }
        switch action {
        case Action.allow, Action.deny:
            guard let task = p.taskId, let ask = p.askId else { return .open(target(p)) }
            return .answer(task: task, ask: ask, with: action == Action.allow ? "Allow" : "Deny")
        case Action.merge:
            guard let task = p.taskId else { return .open(target(p)) }
            return .merge(task: task)
        case Action.review:
            guard let task = p.taskId else { return .open(target(p)) }
            return .open(.review(project: p.projectId, task: task))
        case Action.reply:
            let words = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return words.isEmpty ? .nothing : .say(project: p.projectId, task: p.taskId, text: words)
        case _ where action.hasPrefix(Action.answer):
            guard let i = Int(action.dropFirst(Action.answer.count)), p.answers.indices.contains(i) else { return .open(target(p)) }
            // A question takes one of its own answers. A choice card's pick is a message, as a tap on it in the chat is.
            if let task = p.taskId, let ask = p.askId { return .answer(task: task, ask: ask, with: p.answers[i]) }
            return .say(project: p.projectId, task: p.taskId, text: p.answers[i])
        case "com.apple.UNNotificationDismissActionIdentifier":
            return .nothing
        default:
            // Open and a plain tap.
            return .open(target(p))
        }
    }

    /// The screen on top while the app is open, as "p:<project>" (its chat) or "t:<task>".
    /// A notification about it shows no banner.
    static func isOnScreen(_ p: Payload, screen: String?) -> Bool {
        guard let screen else { return false }
        if let task = p.taskId { return screen == "t:" + task }
        return screen == "p:" + p.projectId
    }
}

/// Shared Keychain bridge between the main app and the Notification Service Extension (both share the app's default
/// keychain-access-groups entry so existing sign-ins keep working with no migration).
enum PushSecrets {
    static let service = "com.heysurfers.ios.relay"
    private static let keyAccount = "key"
    private static let peersAccount = "push-peers"
    private static let placesAccount = "accounts"
    private static let badgeAccount = "badge"

    /// What an account (AccountPlace) calls something here. The first one's names are the ones from before there could be two.
    static func name(_ base: String, _ place: String) -> String { place.isEmpty ? base : base + "." + place }

    /// The accounts on this phone, for the extension, which has nothing but the Keychain to ask.
    static var places: [String] {
        get {
            guard let text = Keychain.read(service: service, account: placesAccount),
                  let list = try? JSONDecoder().decode([String].self, from: Data(text.utf8)), !list.isEmpty else { return [""] }
            return list
        }
        set {
            guard newValue != places else { return }
            guard newValue != [""], let data = try? JSONEncoder().encode(newValue) else { return Keychain.delete(service: service, account: placesAccount) }
            Keychain.write(String(decoding: data, as: UTF8.self), service: service, account: placesAccount)
        }
    }

    /// How many things need you in one account, as its computer last said. The app's badge is all of them together.
    static func badge(_ place: String) -> Int {
        Keychain.read(service: service, account: name(badgeAccount, place)).flatMap(Int.init) ?? 0
    }

    static func note(badge n: Int, _ place: String) {
        guard n != badge(place) else { return }
        if n > 0 { Keychain.write(String(n), service: service, account: name(badgeAccount, place)) } else { Keychain.delete(service: service, account: name(badgeAccount, place)) }
    }

    /// The badge for the app, once this account says `n`. With one account it is simply that.
    static func badge(after n: Int, _ place: String) -> Int {
        let all = places
        guard all.count > 1 else { return n }
        note(badge: n, place)
        return all.reduce(0) { $0 + badge($1) }
    }

    /// The badge once this account is signed out. Nil: it was never one of this phone's accounts, as when you add one you
    /// are signed in to already, so nothing changes.
    static func badge(without place: String) -> Int? {
        let all = places
        guard all.contains(place) else { return nil }
        return all.count > 1 ? badge(after: 0, place) : 0
    }

    static func savePeers(deviceId: String?, peers: [String: String], _ place: String = "") {
        guard let deviceId, !deviceId.isEmpty else { return clearPeers(place) }
        guard let data = try? JSONEncoder().encode(Push.Peers(deviceId: deviceId, peers: peers)),
              let text = String(data: data, encoding: .utf8) else { return }
        Keychain.write(text, service: service, account: name(peersAccount, place))
    }

    static func clearPeers(_ place: String = "") {
        Keychain.delete(service: service, account: name(peersAccount, place))
    }

    typealias Creds = (key: Curve25519.KeyAgreement.PrivateKey, peers: Push.Peers)

    /// What opens this notification, and whose it is: the account that knows the device it came from.
    static func load(for userInfo: [AnyHashable: Any]) -> (place: String, creds: Creds)? {
        guard let from = Push.Envelope(userInfo)?.from else { return nil }
        for place in places {
            if let creds = load(place), creds.peers.peers[from] != nil { return (place, creds) }
        }
        return nil
    }

    static func load(_ place: String = "") -> Creds? {
        guard let k = Keychain.read(service: service, account: name(keyAccount, place)),
              let raw = B64URL.decode(k),
              let priv = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw),
              let pText = Keychain.read(service: service, account: name(peersAccount, place)),
              let peers = try? JSONDecoder().decode(Push.Peers.self, from: Data(pText.utf8)) else { return nil }
        return (priv, peers)
    }
}

extension Push {
    /// How registering this iPhone for notifications went, for the row in Settings.
    enum Registered: Equatable {
        case registered
        /// The relay didn't take it, and why.
        case failed(String)
        /// iOS hasn't handed this iPhone a token (always so in the simulator, or just after turning them on).
        case noToken

        var ok: Bool { self == .registered }

        var words: String {
            switch self {
            case .registered: "This iPhone is registered for notifications."
            case .failed(let why): "Couldn't register this iPhone: \(why)"
            case .noToken: "iOS hasn't given this iPhone a notification token yet. Try again in a moment."
            }
        }
    }
}
