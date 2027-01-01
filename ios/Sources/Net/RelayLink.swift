import AuthenticationServices
import CryptoKit
import Foundation
import Observation
import Security
import UIKit

/// A device on your account, as the relay lists it.
struct RelayDevice: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    let kind: String
    var publicKey: String
    let createdAt: Double
    let lastSeenAt: Double?
    let push: Bool?
    /// "approved", "waiting" (asking to join; allow or refuse it) or "denied". Older relays send none: approved.
    var state: String? = nil
    /// "iPhone17,1", "MacBook Pro". What the device said it is.
    var model: String? = nil
    /// "macOS 27.1", "Windows 11 Pro", "iOS 27.1". The system it said it runs.
    var osVersion: String? = nil
    /// A rough place, like "Austin, US", from where it signed in.
    var place: String? = nil
    /// The 2-digit number the relay worked out, while waiting. The phone works it out itself (pairNumber).
    var number: String? = nil
    /// Waiting: when it gets in without your other device if nobody says no (ms).
    var waitUntil: Double? = nil
    /// In: it got in that way (ms).
    var letInAt: Double? = nil

    /// In: the other devices talk only to these.
    var approved: Bool { state == nil || state == "approved" }
    var waiting: Bool { state == "waiting" }
    /// A desktop joins as kind "mac" whether it's a Mac or a Windows PC; the system it reported says which.
    var kindName: String { kind == "mac" ? Desktop.word(os: osVersion) : kind == "iphone" ? "iPhone" : "computer" }
}

struct RelayAccount: Codable, Equatable {
    let id: String
    let email: String?
    let name: String?
    var createdAt: Double? = nil
    /// The ways in: "apple", "google", "email".
    var methods: [String]? = nil
    /// Each way in with the email it verified, oldest first (Settings, Ways to sign in). Older relays leave it out.
    var logins: [RelayLogin]? = nil
}

/// One way into the account: "apple", "google" or "email", and the email that way verified.
struct RelayLogin: Codable, Equatable {
    let provider: String
    let email: String?
}

/// Where this device stands with the account (docs/relay-api.md, "Allowing a new device").
enum RelayStanding: String, Codable {
    case approved
    /// Signed in, but a device already on the account must allow this one first.
    case waiting
    case denied
    /// Nobody answered in time.
    case expired
}

/// A wrong or expired email code.
struct RelayCodeError: LocalizedError {
    let message: String
    /// Ask for a new code: this one expired, was used, or had too many wrong tries.
    let expired: Bool
    var errorDescription: String? { message }
}

struct RelayError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    static var macOffline: RelayError { RelayError(message: "Your \(Desktop.word) is asleep or the app is closed there.") }
}

/// Your account and devices, through the relay. Signing in with Google adds this iPhone to your account; the Mac
/// signed in with the same account answers the phone's calls, sealed end to end (RelayCrypto). Contract:
/// docs/relay-api.md in the Mac repo.
@MainActor
@Observable
final class RelayLink {
    /// The live relay. A different one (a relay on your Mac while developing) can be set with
    /// `defaults write com.heysurfers.ios relayURL http://…` in the simulator.
    static var base: String { UserDefaults.standard.string(forKey: "relayURL") ?? "https://relay.heysurfers.com" }

    private(set) var account: RelayAccount?
    private(set) var deviceId: String?
    private(set) var devices: [RelayDevice] = [] {
        // Which system your computer runs, for "your Mac" or "your PC" in every sentence (Desktop).
        didSet { Desktop.note(os: mac?.osVersion, in: place.defaults) }
    }
    /// The key each device was first seen with, by device id (firstKeys).
    private var known: [String: String] = [:]
    private(set) var online: Set<String> = []
    private(set) var connected = false
    /// Signing in with Google right now.
    private(set) var signingIn = false
    /// Approved, or still waiting to be allowed (then `number` shows on the waiting screen), or refused.
    private(set) var standing: RelayStanding = .approved
    /// This iPhone's 2-digit number, worked out from its own key.
    var number: String? { key.map { Self.pairNumber(B64URL.encode($0.publicKey.rawRepresentation)) } }
    /// The ways in this relay offers (GET /), so the welcome shows only those buttons.
    private(set) var offers: [String] = ["apple", "google", "email"]

    var signedIn: Bool { token != nil }

    /// The devices this iPhone talks to and opens notifications from: only the ones that are in.
    var peers: [RelayDevice] { devices.filter { $0.approved && $0.id != deviceId } }
    /// Devices asking to join, for "Allow a new Mac?".
    var asking: [RelayDevice] { devices.filter { $0.waiting && $0.id != deviceId } }
    /// Devices that got in while this iPhone was on the account, nobody having said no, and you haven't said are yours.
    var gotIn: [RelayDevice] {
        guard let since = devices.first(where: { $0.id == deviceId })?.createdAt else { return [] }
        return devices.filter { d in d.approved && d.id != deviceId && (d.letInAt ?? 0) > since && !mine.contains(d.id) }
    }
    /// Those you said are yours ("It's mine"), so they're not asked about again here.
    private var mine: Set<String>
    private static let mineKey = "relayMine"

    func know(_ device: RelayDevice) {
        mine.insert(device.id)
        place.defaults.set(Array(mine), forKey: Self.mineKey)
    }

    /// Waiting: when this iPhone is in without your other device, if nobody says no.
    var waitUntil: Date? {
        guard standing == .waiting, let at = devices.first(where: { $0.id == deviceId })?.waitUntil else { return nil }
        return Date(timeIntervalSince1970: at / 1000)
    }

    /// A relay on your Mac while developing: its test sign-in stands in for Apple and Google.
    static var local: Bool { base.hasPrefix("http://localhost") || base.hasPrefix("http://127.0.0.1") }

    /// Every computer on the account this phone may talk to, by name (the menu of your face).
    var macs: [RelayDevice] {
        peers.filter { $0.kind == "mac" }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// The computer picked in the menu of your face, kept across launches. Nil until one is picked.
    private(set) var pickedMac: String?
    nonisolated static let pickedKey = "pickedMac"

    /// Talk to this computer from now on, until another is picked (AppStore.use(mac:)).
    func pick(mac id: String?) {
        pickedMac = id
        place.defaults.set(id, forKey: Self.pickedKey)
    }

    /// The Mac this phone talks to: the one picked in the menu of your face while it's still on the account, else a
    /// connected one, else the one seen last.
    var mac: RelayDevice? { Self.choose(macs, picked: pickedMac, online: online) }

    nonisolated static func choose(_ macs: [RelayDevice], picked: String?, online: Set<String>) -> RelayDevice? {
        if let picked, let m = macs.first(where: { $0.id == picked }) { return m }
        return macs.first { online.contains($0.id) } ?? macs.max { ($0.lastSeenAt ?? 0) < ($1.lastSeenAt ?? 0) }
    }

    var macOnline: Bool { mac.map { online.contains($0.id) } ?? false }

    /// Something changed: the device list, who is online, or the connection.
    var onChange: () -> Void = {}
    /// A word from the Mac: "changed", "computers" or "agents".
    var onEvent: (String) -> Void = { _ in }
    /// A sandbox screen's stream from the Mac (sbx_opened, sbx_data, sbx_closed), for the screen on view (ScreenRelay).
    var onScreen: ([String: Any]) -> Void = { _ in }
    /// Words being written in the chat this phone has open, from the Mac.
    var onLive: (LiveWords) -> Void = { _ in }

    private var token: String?
    private var key: Curve25519.KeyAgreement.PrivateKey?
    private var socket: URLSessionWebSocketTask?
    private var listening: Task<Void, Never>?
    private var pinger: Task<Void, Never>?
    private var backoff: Double = 1
    /// Retried once since the last good connection: the first retry goes at once, the next ones wait (backoff).
    private var retried = false
    /// When the app went to the background, to tell on return whether the connection iOS held is likely gone.
    private var awaySince: Date?
    /// When the connection held now was started.
    private var socketAt: Date?
    /// When anything last came in, the answer to a ping too.
    private var heardAt: Date?
    /// Calls with more time than a ping gets, like a file on its way: a ping waits behind them.
    private var slowCalls = 0
    private var parts = RelayParts()
    /// Messages being opened off the main thread (big ones), and the last of them, so the rest wait their turn.
    private var reading = 0
    private var lastRead: Task<Void, Never>?
    private var keys: [String: SymmetricKey] = [:]
    private var pending: [String: CheckedContinuation<(Int, [String: String], Data), Error>] = [:]
    private var signInSession: ASWebAuthenticationSession?
    /// Asking the relay whether this iPhone was allowed yet.
    private var watching: Task<Void, Never>?
    /// What Surfers counts went to the relay in this run.
    private var countsSent = false
    private let anchor = SignInAnchor()

    private static let service = "com.heysurfers.ios.relay"
    private static let savedKey = "relay"

    /// Which account on this phone it is, and where that keeps its things.
    let place: AccountPlace

    init(place: AccountPlace = .first) {
        self.place = place
        mine = Set(place.defaults.stringArray(forKey: Self.mineKey) ?? [])
        pickedMac = place.defaults.string(forKey: Self.pickedKey)
        token = Keychain.read(service: Self.service, account: place.secret("token"))
        if let k = Keychain.read(service: Self.service, account: place.secret("key")), let raw = B64URL.decode(k) {
            key = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw)
        }
        if let d = place.defaults.data(forKey: Self.savedKey), let s = try? JSONDecoder().decode(Saved.self, from: d) {
            account = s.account
            deviceId = s.deviceId
            devices = s.devices
            // Saved by a version from before `known`: the keys it had.
            known = s.known ?? Dictionary(s.devices.map { ($0.id, $0.publicKey) }, uniquingKeysWith: { a, _ in a })
            standing = s.standing ?? .approved
        }
        if key == nil || deviceId == nil { token = nil }
        if token != nil { syncPushPeers() }
    }

    private struct Saved: Codable {
        var account: RelayAccount?
        var deviceId: String?
        var devices: [RelayDevice]
        var standing: RelayStanding?
        var known: [String: String]?
    }

    private func save() {
        let s = Saved(account: account, deviceId: deviceId, devices: devices, standing: standing, known: known)
        place.defaults.set(try? JSONEncoder().encode(s), forKey: Self.savedKey)
        syncPushPeers()
    }

    /// Keeps this phone's id and every other device's public key in the shared Keychain so the Notification Service
    /// Extension can open sealed notifications even when the app isn't running.
    private func syncPushPeers() {
        guard deviceId != nil, token != nil else { return PushSecrets.clearPeers(place.id) }
        let map = Dictionary(peers.map { ($0.id, $0.publicKey) }, uniquingKeysWith: { a, _ in a })
        PushSecrets.savePeers(deviceId: deviceId, peers: map, place.id)
    }

    // MARK: Signing in

    /// Reads which ways in the relay offers. Quiet on failure: the welcome keeps its buttons.
    func loadOffers() async {
        struct Root: Decodable { let signIn: [String]? }
        guard let (status, data) = try? await raw("GET", "/", nil), status == 200,
              let got = try? JSONDecoder().decode(Root.self, from: data).signIn else { return }
        // The test sign-in stands in for Apple and Google on a relay on your Mac.
        offers = got.contains("test") ? Array(Set(got + ["apple", "google"]).subtracting(["test"])) : got
    }

    /// Google (or Apple on a relay without the native check) opens in a sign-in sheet; the relay sends it back to the
    /// app, and the app collects the result.
    func signIn(provider: String = "google") async throws {
        guard !signingIn else { return }
        signingIn = true
        onChange()
        defer {
            signingIn = false
            onChange()
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let verifier = B64URL.encode(Data(bytes))
        let challenge = B64URL.encode(Data(SHA256.hash(data: Data(verifier.utf8))))
        struct Started: Decodable { let flow: String; let url: String }
        let started: Started = try await post("/v1/auth/start", ["provider": Self.local ? "test" : provider, "challenge": challenge].merging(Self.backHere) { a, _ in a })
        guard let url = URL(string: started.url) else { throw RelayError(message: "The sign-in server sent a link this phone can't open.") }

        let code = try await webSheet(url)

        let newKey = Curve25519.KeyAgreement.PrivateKey()
        // The relay usually has the answer already; if not, it says to wait, so ask again a few times.
        for _ in 0..<5 {
            let (status, data) = try await raw("POST", "/v1/auth/finish", ["flow": started.flow, "verifier": verifier, "device": Self.device(newKey)].merging(code) { a, _ in a })
            if status == 202 {
                try await Task.sleep(for: .seconds(1))
                continue
            }
            guard (200..<300).contains(status) else { throw Self.failure(status, data) }
            return try signedIn(data, key: newKey)
        }
        throw RelayError(message: "Sign-in didn't finish. Try again.")
    }

    /// Asks the relay to send the sheet back to surfers:// with a one-time code: only this phone gets it, and only the
    /// code finishes (docs/relay-api.md, "Back to the app").
    static let backHere: [String: Any] = ["returnTo": "app", "returnCode": true]

    /// What a finish call adds from the link the sheet came back on. Empty with a relay from before the code; nil when
    /// the step didn't work.
    static func returned(_ back: URL) -> [String: Any]? {
        let items = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if items.contains(where: { $0.name == "error" }) { return nil }
        guard let code = items.first(where: { $0.name == "code" })?.value else { return [:] }
        return ["code": code]
    }

    /// The sign-in sheet: Google (or Apple) on the web, until the relay sends it back to surfers://. Returns what the
    /// finish call adds (`returned`).
    private func webSheet(_ url: URL) async throws -> [String: Any] {
        let back: URL = try await withCheckedThrowingContinuation { done in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "surfers") { url, error in
                if let url { done.resume(returning: url) } else { done.resume(throwing: error ?? RelayError(message: "Sign-in stopped.")) }
            }
            session.presentationContextProvider = anchor
            signInSession = session
            if !session.start() { done.resume(throwing: RelayError(message: "Couldn't open the sign-in sheet.")) }
        }
        signInSession = nil
        guard let code = Self.returned(back) else { throw RelayError(message: "Sign-in didn't finish. Try again.") }
        return code
    }

    // MARK: Ways to sign in (Settings)

    /// Settings, "Link": Google in the sign-in sheet, joined to this account whatever its email. A Google account that
    /// already has its own Surfers account throws the relay's words (409, never a sign-out).
    func link(provider: String) async throws {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let verifier = B64URL.encode(Data(bytes))
        let challenge = B64URL.encode(Data(SHA256.hash(data: Data(verifier.utf8))))
        struct Started: Decodable { let flow: String; let url: String }
        let started: Started = try await post("/v1/account/link/start", ["provider": Self.local ? "test" : provider, "challenge": challenge].merging(Self.backHere) { a, _ in a })
        guard let url = URL(string: started.url) else { throw RelayError(message: "The sign-in server sent a link this phone can't open.") }
        let code = try await webSheet(url)
        for _ in 0..<5 {
            let (status, data) = try await raw("POST", "/v1/account/link/finish", ["flow": started.flow, "verifier": verifier].merging(code) { a, _ in a })
            if status == 202 {
                try await Task.sleep(for: .seconds(1))
                continue
            }
            return try accountChanged(status, data)
        }
        throw RelayError(message: "Linking didn't finish. Try again.")
    }

    /// Settings, "Link" for Apple: Apple's own sheet, then its token (asked with hex(SHA-256(nonce))).
    func linkApple(identityToken: String, nonce: String) async throws {
        let (status, data) = try await raw("POST", "/v1/account/link/apple", ["identityToken": identityToken, "nonce": nonce])
        try accountChanged(status, data)
    }

    /// Settings, "Remove". The relay refuses the last way in.
    func unlink(provider: String) async throws {
        let (status, data) = try await raw("DELETE", "/v1/account/logins/\(provider)", nil)
        try accountChanged(status, data)
    }

    private func accountChanged(_ status: Int, _ data: Data) throws {
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
        struct Answer: Decodable { let account: RelayAccount }
        account = try JSONDecoder().decode(Answer.self, from: data).account
        save()
        onChange()
    }

    /// Sign in with Apple's own sheet: the app asked Apple with hex(SHA-256(nonce)) and sends the token it got back.
    func signInWithApple(identityToken: String, nonce: String, name: String?) async throws {
        let newKey = Curve25519.KeyAgreement.PrivateKey()
        var body: [String: Any] = ["identityToken": identityToken, "nonce": nonce, "device": Self.device(newKey)]
        if let name, !name.isEmpty { body["name"] = name }
        let (status, data) = try await raw("POST", "/v1/auth/apple", body)
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
        try signedIn(data, key: newKey)
    }

    /// Emails a 6-digit code. Returns the code itself on a test relay.
    @discardableResult
    func sendCode(to email: String) async throws -> String? {
        struct Sent: Decodable { let testCode: String? }
        let sent: Sent = try await post("/v1/auth/email/start", ["email": email])
        return sent.testCode
    }

    /// Signs in with the emailed code. A wrong or expired code throws RelayCodeError.
    func verify(email: String, code: String) async throws {
        let newKey = Curve25519.KeyAgreement.PrivateKey()
        let (status, data) = try await raw("POST", "/v1/auth/email/verify", ["email": email, "code": code, "device": Self.device(newKey)])
        if status == 400 || status == 410 {
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            if status == 410 || j?["error"] as? String == "wrong_code" {
                let left = j?["triesLeft"] as? Int
                let message = status == 410 ? (j?["message"] as? String ?? "This code expired. Send a new one.")
                    : left.map { $0 == 1 ? "That code isn't right. 1 try left." : "That code isn't right. \($0) tries left." } ?? "That code isn't right."
                throw RelayCodeError(message: message, expired: status == 410)
            }
        }
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
        try signedIn(data, key: newKey)
    }

    /// The QR code in the Mac's Setup (JoinLink): joins the Mac's account at once, already allowed, with no sign-in of
    /// its own. Sent without a token: only a signed-out phone joins. A used or expired code throws the relay's words.
    func join(code: String) async throws {
        guard token == nil else { return }
        let newKey = Curve25519.KeyAgreement.PrivateKey()
        let (status, data) = try await raw("POST", "/v1/pair/claim", ["code": code, "device": Self.device(newKey)])
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
        try signedIn(data, key: newKey)
        // The answer names only this iPhone. Reading the devices now finds the Mac, so the app goes straight on rather
        // than showing "Now set up your Mac" until the room says hello.
        if standing == .approved { await refreshDevices() }
    }

    /// What this iPhone tells the relay about itself when it signs in.
    private static func device(_ key: Curve25519.KeyAgreement.PrivateKey) -> [String: Any] {
        var d: [String: Any] = ["name": UIDevice.current.name, "kind": "iphone", "publicKey": B64URL.encode(key.publicKey.rawRepresentation)]
        for (k, v) in counts { d[k] = v }
        return d
    }

    /// What Surfers counts about this iPhone: its model and the app and iOS versions.
    static var counts: [String: String] {
        var c = ["osVersion": "iOS " + UIDevice.current.systemVersion, "model": modelName]
        if let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String { c["appVersion"] = v }
        return c
    }

    /// "iPhone17,1": the model's own id (the simulator reports the iPhone it plays).
    static var modelName: String {
        if let sim = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return sim }
        var u = utsname()
        uname(&u)
        let id = withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        return id.isEmpty ? UIDevice.current.model : id
    }

    /// Every way in ends here: keep the token and key, then connect, or wait to be allowed.
    private func signedIn(_ data: Data, key newKey: Curve25519.KeyAgreement.PrivateKey) throws {
        struct Finished: Decodable { let status: String?; let token: String; let account: RelayAccount; let device: RelayDevice }
        let finished = try JSONDecoder().decode(Finished.self, from: data)
        Keychain.write(finished.token, service: Self.service, account: place.secret("token"))
        Keychain.write(B64URL.encode(newKey.rawRepresentation), service: Self.service, account: place.secret("key"))
        token = finished.token
        key = newKey
        account = finished.account
        deviceId = finished.device.id
        devices = [finished.device]
        known = [:]
        standing = finished.status == "waiting_for_approval" ? .waiting : .approved
        countsSent = false
        save()
        onChange()
        if standing == .approved { connect() } else { watchStanding() }
    }

    /// While waiting to be allowed: asks the relay every 2 seconds until the answer changes. Called again when the app
    /// comes back to the front.
    func watchStanding() {
        guard standing == .waiting, token != nil, watching == nil, !resting else { return }
        watching = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, self.token != nil, self.standing == .waiting, !self.resting else { break }
                await self.refreshDevices()
                if self.standing != .waiting { break }
                // Less often over a day than while someone may be about to allow it.
                try? await Task.sleep(for: .seconds((self.waitUntil?.timeIntervalSinceNow ?? 0) > 60 ? 5 : 2))
            }
            self?.watching = nil
        }
    }

    /// The new device's number: the first two bytes of SHA-256 of its raw public key, big-endian, mod 100. Worked out
    /// here from the key itself. It helps tell requests apart and spot one you didn't make. It does not prove the
    /// key: whoever picks the key can try about 100 of them until one shows the same number.
    nonisolated static func pairNumber(_ publicKey: String) -> String {
        guard let raw = B64URL.decode(publicKey) else { return "--" }
        let h = Array(SHA256.hash(data: raw))
        return String(format: "%02d", (Int(h[0]) << 8 | Int(h[1])) % 100)
    }

    /// "I don't have my other device": the relay tells the others, and this iPhone is in after 24 hours if none says no.
    func askToWait() async throws {
        let (status, data) = try await raw("POST", "/v1/me/wait", [:])
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
        await refreshDevices()
    }

    /// Allows or refuses a device asking to join. Throws with words to show.
    func answer(_ device: RelayDevice, allow: Bool) async throws {
        let (status, data) = try await raw("POST", "/v1/devices/\(device.id)/\(allow ? "allow" : "deny")", nil)
        await refreshDevices()
        // Already answered somewhere else: nothing to say.
        guard (200..<300).contains(status) || status == 409 else {
            if status == 410 { throw RelayError(message: "That request expired. It can sign in again to ask again.") }
            throw Self.failure(status, data)
        }
    }

    /// Erases the account and its ways in from the relay; every device is signed out. Projects stay on the Mac.
    func deleteAccount() async throws {
        let (status, data) = try await raw("DELETE", "/v1/account", nil)
        guard (200..<300).contains(status) || status == 401 else { throw Self.failure(status, data) }
        forget()
    }

    /// Tells the relay what Surfers counts about this iPhone (PUT /v1/me), once a run while in.
    func sendCounts() async {
        guard token != nil, standing == .approved, !countsSent else { return }
        countsSent = true
        if let (status, _) = try? await raw("PUT", "/v1/me", Self.counts), (200..<300).contains(status) || status == 404 { return }
        countsSent = false
    }

    func signOut() async {
        _ = try? await raw("POST", "/v1/signout", nil)
        forget()
    }

    /// Takes a device off your account. It's cut off at once. Removing this iPhone signs it out.
    func remove(_ device: RelayDevice) async throws {
        let (status, data) = try await raw("DELETE", "/v1/devices/\(device.id)", nil)
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
        if device.id == deviceId { return forget() }
        await refreshDevices()
    }

    private func forget() {
        hangUp()
        pick(mac: nil)
        watching?.cancel()
        watching = nil
        standing = .approved
        Keychain.delete(service: Self.service, account: place.secret("token"))
        Keychain.delete(service: Self.service, account: place.secret("key"))
        Desktop.forget(in: place.defaults)
        token = nil
        key = nil
        account = nil
        deviceId = nil
        devices = []
        known = [:]
        online = []
        keys = [:]
        save()
        onChange()
    }

    /// The devices the relay lists, each with the key it was first seen with. A device has one key for as long as it's
    /// on the account (signing in again makes a new device with a new id), so whatever the relay says later about an id
    /// we know, we keep talking to the key we know. The Mac does the same (firstKeys in relay-crypto.ts).
    nonisolated static func firstKeys(_ listed: [RelayDevice], known: inout [String: String]) -> [RelayDevice] {
        for d in listed where known[d.id] == nil { known[d.id] = d.publicKey }
        // Far more than an account can have: only then are ones no longer listed let go.
        if known.count > 500 { known = known.filter { id, _ in listed.contains { $0.id == id } } }
        return listed.map { d in
            var d = d
            d.publicKey = known[d.id] ?? d.publicKey
            return d
        }
    }

    /// Reads the account, this iPhone's standing and the devices (GET /v1/me). Signed out or removed: forgets.
    func refreshDevices() async {
        struct Me: Decodable { let status: String?; let account: RelayAccount?; let device: RelayDevice?; let devices: [RelayDevice]? }
        guard token != nil, let got = try? await raw("GET", "/v1/me", nil) else { return }
        if got.0 == 401 { return forget() }
        guard got.0 == 200, let me = try? JSONDecoder().decode(Me.self, from: got.1) else { return }
        let was = standing
        standing = me.status.flatMap(RelayStanding.init(rawValue:)) ?? .approved
        if let list = me.devices { devices = Self.firstKeys(list, known: &known) } else if let d = me.device { devices = [d] }
        if let a = me.account { account = a }
        keys = [:]
        save()
        onChange()
        if was != .approved, standing == .approved { connect() }
    }

    /// Signs this iPhone up for push notifications on the relay (PUT /v1/push).
    /// `also`: the devices this same iPhone is on its other accounts. The relay takes a token off every other device (a
    /// phone that signed in anew mustn't get the old account's), but not off these. An older relay doesn't know the word.
    func registerPush(token pushToken: String, environment: String, also: [String] = []) async throws {
        guard token != nil else { return }
        var body: [String: Any] = ["token": pushToken, "environment": environment]
        if !also.isEmpty { body["also"] = also }
        let (status, data) = try await raw("PUT", "/v1/push", body)
        if status == 401 {
            forget()
            throw RelayError(message: "Signed out.")
        }
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
    }

    /// Tells the relay to stop sending push notifications to this iPhone (DELETE /v1/push).
    func clearPush() async {
        guard token != nil else { return }
        _ = try? await raw("DELETE", "/v1/push", nil)
    }

    // MARK: HTTP to the relay

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 20
        return URLSession(configuration: c)
    }()

    private func raw(_ method: String, _ path: String, _ body: [String: Any]?) async throws -> (Int, Data) {
        guard let url = URL(string: Self.base + path) else { throw RelayError(message: "The relay address doesn't look right.") }
        var r = URLRequest(url: url)
        r.httpMethod = method
        if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        do {
            let (data, response) = try await Self.session.data(for: r)
            return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
        } catch {
            throw RelayError(message: "Can't reach the sign-in server. Check your internet connection.")
        }
    }

    private func post<T: Decodable>(_ path: String, _ body: [String: Any]) async throws -> T {
        let (status, data) = try await raw("POST", path, body)
        guard (200..<300).contains(status) else { throw Self.failure(status, data) }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private static func failure(_ status: Int, _ data: Data) -> RelayError {
        let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return RelayError(message: (j?["message"] as? String) ?? "The sign-in server said no (\((j?["error"] as? String) ?? String(status))).")
    }

    // MARK: The room

    /// Another account is in front: not connected, and not connecting again, until `wake`.
    private(set) var resting = false
    /// Calls to the computer that haven't ended, from the moment they are made: a big one is sealed first.
    @ObservationIgnored private var callsOut = 0
    /// Nothing asked of the computer is on its way or waiting for its answer.
    var idle: Bool { callsOut == 0 }

    func rest() {
        guard !resting else { return }
        resting = true
        hangUp("Another account is open.")
        online = []
    }

    func wake() {
        guard resting else { return }
        resting = false
        backoff = 1
        retried = false
        // Allowed, refused or removed meanwhile, or another computer: asked beside connecting, as on coming back.
        if token != nil { Task { await refreshDevices() } }
        connect()
    }

    /// Connects to the account's room, or does nothing when already connected. Called at launch and on return to the app.
    func connect() {
        guard !resting else { return }
        guard let token, standing == .approved else { return watchStanding() }
        guard socket == nil else { return }
        guard let url = URL(string: Self.base.replacingOccurrences(of: "http", with: "ws", options: .anchored) + "/v1/connect") else { return }
        var r = URLRequest(url: url)
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let ws = URLSession.shared.webSocketTask(with: r)
        ws.maximumMessageSize = 1024 * 1024
        socket = ws
        socketAt = Date()
        ws.resume()
        listening = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    let m = try await ws.receive()
                    guard let self else { return }
                    if case .string(let text) = m { self.received(text) }
                }
            } catch {
                await self?.dropped(ws)
            }
        }
        pinger = Self.pulse(ws, heard: { [weak self] in self?.heardAt }, busy: { [weak self] in (self?.slowCalls ?? 0) > 0 })
    }

    /// Seconds between pings, and how long one may go unanswered.
    nonisolated static let pingEvery: Double = 20

    /// Pings the relay, which answers every one, and cuts a connection that stopped answering. A phone that changed
    /// networks can hold one that looks open for minutes while nothing comes through; cut, it fails at once and
    /// `dropped` connects again. While `busy` nothing is cut: the ping may wait behind a file, and iOS doesn't show
    /// the bytes of a message still on its way, so that call's own time limit decides.
    static func pulse(_ ws: URLSessionWebSocketTask, every: Double = pingEvery, heard: @escaping () -> Date?, busy: @escaping () -> Bool) -> Task<Void, Never> {
        Task {
            var asked: Date?
            while true {
                try? await Task.sleep(for: .seconds(every))
                guard !Task.isCancelled else { return }
                if let asked, !busy(), (heard() ?? .distantPast) < asked { return ws.cancel() }
                asked = Date()
                // Not waited for: a dead connection stops taking messages, and the wait would never end.
                ws.send(.string("{\"t\":\"ping\"}")) { _ in }
            }
        }
    }

    private func dropped(_ ws: URLSessionWebSocketTask) async {
        guard socket === ws else { return }
        socket = nil
        pinger?.cancel()
        connected = false
        online = []
        failAll(RelayError(message: "Lost the connection. Trying again."))
        onChange()
        // Removed from the account while away? Then this answers 401 and the phone signs out. Asked beside the
        // reconnect, not before it: waiting for it first, then a second, made coming back slow.
        Task { await refreshDevices() }
        guard token != nil else { return }
        let wait = Self.retryWait(retried: retried, backoff: backoff)
        if wait > 0 {
            try? await Task.sleep(for: .seconds(wait))
            backoff = min(backoff * 2, 30)
        }
        retried = true
        guard token != nil, socket == nil else { return }
        connect()
    }

    /// How long to wait before connecting again: not at all the first time after a good connection, then backoff.
    nonisolated static func retryWait(retried: Bool, backoff: Double) -> Double { retried ? backoff : 0 }

    /// Away longer than this, the connection iOS kept is taken as gone (it closes them in the background without a word).
    nonisolated static let staleAfter: TimeInterval = 5

    /// A connection still not through after this long is taken as stuck.
    nonisolated static let stuckAfter: TimeInterval = 10

    /// Whether to drop the held connection on coming back: there is one, and the app was away long enough to have
    /// lost it, or it was never through and is stuck (away meanwhile, or trying for a while). One still being made
    /// at launch, or after a glance at Control Center, is left to finish.
    nonisolated static func dropsOnReturn(holding: Bool, connected: Bool, away: TimeInterval?, age: TimeInterval) -> Bool {
        guard holding else { return false }
        if (away ?? 0) >= staleAfter { return true }
        return !connected && (away != nil || age >= stuckAfter)
    }

    /// The app went to the background.
    func wentAway() { awaySince = Date() }

    /// The app is back in front: a connection held from before is likely dead, so it is dropped and a new one made at
    /// once, with the device list asked beside it. Kept, connect() did nothing until the dead one timed out.
    func cameBack() {
        let away = awaySince.map { Date().timeIntervalSince($0) }
        awaySince = nil
        let age = socketAt.map { Date().timeIntervalSince($0) } ?? 0
        if Self.dropsOnReturn(holding: socket != nil, connected: connected, away: away, age: age) {
            listening?.cancel()
            pinger?.cancel()
            socket?.cancel(with: .goingAway, reason: nil)
            socket = nil
            connected = false
            online = []
            failAll(RelayError(message: "Lost the connection. Trying again."))
            onChange()
            backoff = 1
            retried = false
            if token != nil { Task { await refreshDevices() } }
        }
        connect()
    }

    private func hangUp(_ why: String = "Signed out.") {
        listening?.cancel()
        pinger?.cancel()
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        connected = false
        failAll(RelayError(message: why))
    }

    private func failAll(_ e: Error) {
        let waiting = pending
        pending = [:]
        for (_, c) in waiting { c.resume(throwing: e) }
    }

    private func received(_ text: String) {
        heardAt = Date()
        guard let m = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any], let t = m["t"] as? String else { return }
        switch t {
        case "hello", "presence":
            online = Set(m["online"] as? [String] ?? [])
            if t == "hello" {
                connected = true
                backoff = 1
                retried = false
                Task { await refreshDevices() }
            }
            onChange()
        case "devices":
            Task { await refreshDevices() }
        case "offline":
            if let id = m["id"] as? String, let c = pending.removeValue(forKey: id) { c.resume(throwing: RelayError.macOffline) }
        case "msg":
            guard let from = m["from"] as? String, let data = m["data"] as? String else { return }
            let id = m["id"] as? String ?? ""
            guard let whole = parts.add("\(from)\n\(id)", data), let me = deviceId, let key = sharedKey(from) else { return }
            // Messages are handled in the order they came: a screen's stream breaks if a big part overtakes a small one.
            if whole.utf8.count < RelayInbox.bigChars, reading == 0 {
                if let said = RelayInbox.read(key, whole, from: from, to: me, id: id) { heard(said, id: id) }
            } else {
                let before = lastRead
                reading += 1
                lastRead = Task { [weak self] in
                    let big = whole.utf8.count >= RelayInbox.bigChars
                    let said = big
                        ? await Task.detached(priority: .userInitiated) { RelayInbox.read(key, whole, from: from, to: me, id: id) }.value
                        : RelayInbox.read(key, whole, from: from, to: me, id: id)
                    await before?.value
                    guard let self else { return }
                    self.reading -= 1
                    if let said { self.heard(said, id: id) }
                }
            }
        default:
            break
        }
    }

    private func heard(_ said: RelayInbox.Said, id: String) {
        switch said {
        case .event(let what): onEvent(what)
        case .answer(let status, let headers, let body): pending.removeValue(forKey: id)?.resume(returning: (status, headers, body))
        case .screen(let plain):
            if let j = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any] { onScreen(j) }
        case .live(let words): onLive(words)
        }
    }

    private func sharedKey(_ device: String) -> SymmetricKey? {
        if let k = keys[device] { return k }
        guard let key, let d = peers.first(where: { $0.id == device }), let k = try? RelayCrypto.sharedKey(mine: key, theirs: d.publicKey) else { return nil }
        keys[device] = k
        return k
    }

    /// A message for the Mac with the time it was made ("ts", ms since 1970) inside what gets sealed, so the Mac can
    /// refuse one that is replayed later (it answers 400). Each message also has an id of its own.
    nonisolated static func stamped(_ inside: [String: Any], now: Date = Date()) -> [String: Any] {
        var out = inside
        out["ts"] = Int(now.timeIntervalSince1970 * 1000)
        return out
    }

    /// One message to the Mac, sealed, with no answer to wait for (a sandbox screen's stream). Sent in order.
    /// False when it couldn't go: not connected, or the Mac is offline.
    @discardableResult
    func post(to mac: String, _ inside: [String: Any]) -> Bool {
        guard let ws = socket, connected, online.contains(mac), let me = deviceId, let key = sharedKey(mac),
              let plain = try? JSONSerialization.data(withJSONObject: Self.stamped(inside)) else { return false }
        let id: String = "x" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16)
        guard let sealed = try? RelayCrypto.seal(key, plain, from: me, to: mac, id: id) else { return false }
        for part in RelayCrypto.split(sealed) {
            guard let msg = try? JSONSerialization.data(withJSONObject: ["t": "send", "to": mac, "id": id, "data": part]) else { return false }
            // URLSessionWebSocketTask sends in the order asked, so the screen's input stays in order.
            ws.send(.string(String(decoding: msg, as: UTF8.self))) { _ in }
        }
        return true
    }

    /// One call to the Mac, sealed: the same method, path, headers and body it would take over HTTP.
    /// sent: called as the parts of a big body go out, with how much has gone, 0 to 1.
    func request(to mac: String, _ method: String, _ path: String, headers: [String: String] = [:], body: Data? = nil, timeout: Double = 20, sent: (@MainActor @Sendable (Double) -> Void)? = nil) async throws -> (Int, [String: String], Data) {
        guard let ws = socket, connected, let me = deviceId else { throw RelayError(message: "Not connected yet. Trying again.") }
        guard online.contains(mac) else { throw RelayError.macOffline }
        guard let key = sharedKey(mac) else { throw RelayError(message: "This iPhone doesn't know your \(Desktop.word)'s key yet. Try again in a moment.") }
        let id: String = "r" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16)
        let make = { @Sendable () throws -> [String] in
            var req = Self.stamped(["t": "req", "method": method, "path": path, "headers": headers])
            req["body"] = body.map { $0.base64EncodedString() } ?? NSNull()
            return try RelayCrypto.sendMessages(key, req, from: me, to: mac, id: id)
        }
        callsOut += 1
        defer { callsOut -= 1 }
        // A big body (an attached file) is encoded, sealed and split off the main thread, as big answers are opened.
        let msgs = (body?.count ?? 0) > RelayCrypto.bigBody ? try await Task.detached(priority: .userInitiated, operation: make).value : try make()
        let slow = timeout > Self.pingEvery
        if slow { slowCalls += 1 }
        defer { if slow { slowCalls -= 1 } }
        return try await withCheckedThrowingContinuation { done in
            pending[id] = done
            Task { [weak self] in
                do {
                    for (n, msg) in msgs.enumerated() {
                        try await ws.send(.string(msg))
                        if let sent, msgs.count > 1 { await sent(Double(n + 1) / Double(msgs.count)) }
                    }
                } catch {
                    self?.pending.removeValue(forKey: id)?.resume(throwing: RelayError(message: "Couldn't send that. Check your internet connection."))
                }
                try? await Task.sleep(for: .seconds(timeout))
                self?.pending.removeValue(forKey: id)?.resume(throwing: RelayError(message: "Your \(Desktop.word) didn't answer in time."))
            }
        }
    }
}

/// Where the Google sign-in sheet is shown: the app's own window.
final class SignInAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow } ?? ASPresentationAnchor()
        }
    }
}

/// Apple's own sheet without its button, for "Link" in Settings: asks for nothing but who you are.
@MainActor
final class AppleSheet: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var done: CheckedContinuation<String?, Error>?
    private var keep: AppleSheet?

    /// Apple's ID token, or nil when you closed the sheet.
    static func token(nonce hashed: String) async throws -> String? {
        let sheet = AppleSheet()
        sheet.keep = sheet
        defer { sheet.keep = nil }
        return try await withCheckedThrowingContinuation { done in
            sheet.done = done
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.nonce = hashed
            let c = ASAuthorizationController(authorizationRequests: [request])
            c.delegate = sheet
            c.presentationContextProvider = sheet
            c.performRequests()
        }
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        let token = (authorization.credential as? ASAuthorizationAppleIDCredential)?.identityToken.flatMap { String(data: $0, encoding: .utf8) }
        MainActor.assumeIsolated {
            if let token { done?.resume(returning: token) } else { done?.resume(throwing: RelayError(message: "Apple didn't send anything. Try again.")) }
            done = nil
        }
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let canceled = (error as? ASAuthorizationError)?.code == .canceled
        MainActor.assumeIsolated {
            if canceled { done?.resume(returning: nil) } else { done?.resume(throwing: RelayError(message: "Sign in with Apple didn't finish. Try again.")) }
            done = nil
        }
    }

    nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow } ?? ASPresentationAnchor()
        }
    }
}
