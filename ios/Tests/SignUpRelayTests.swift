import CryptoKit
import SwiftUI
import XCTest
@testable import Surfers

/// The whole sign-up against a relay running on this Mac (`make relay-dev` in the Mac repo, with
/// `--var DEVICE_APPROVAL:1` for the approval part). Skipped when no relay answers on 127.0.0.1:8787.
@MainActor
final class SignUpRelayTests: XCTestCase {
    private let base = "http://127.0.0.1:8787"
    private var savedURL: String?

    override func setUp() async throws {
        var r = URLRequest(url: URL(string: base + "/")!)
        r.timeoutInterval = 2
        guard let (data, _) = try? await URLSession.shared.data(for: r),
              let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (j["signIn"] as? [String])?.contains("email") == true else { throw XCTSkip("No relay on \(base)") }
        savedURL = UserDefaults.standard.string(forKey: "relayURL")
        UserDefaults.standard.set(base, forKey: "relayURL")
    }

    override func tearDown() async throws {
        if let savedURL { UserDefaults.standard.set(savedURL, forKey: "relayURL") } else { UserDefaults.standard.removeObject(forKey: "relayURL") }
    }

    /// A second device, by hand: signs in with the same email and a key of its own.
    private func otherDevice(_ email: String) async throws -> (status: String, token: String, key: String) {
        let code = try await call("POST", "/v1/auth/email/start", ["email": email])["testCode"] as? String
        let key = B64URL.encode(Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation)
        let got = try await call("POST", "/v1/auth/email/verify", ["email": email, "code": try XCTUnwrap(code), "device": ["name": "Test Mac", "kind": "mac", "publicKey": key, "model": "Mac mini"]])
        return (got["status"] as? String ?? "", got["token"] as? String ?? "", key)
    }

    private func call(_ method: String, _ path: String, _ body: [String: Any]? = nil, token: String? = nil) async throws -> [String: Any] {
        var r = URLRequest(url: URL(string: base + path)!)
        r.httpMethod = method
        if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, _) = try await URLSession.shared.data(for: r)
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    func testEmailSignUpThenAllowAMac() async throws {
        let relay = RelayLink()
        if relay.signedIn { await relay.signOut() }
        let email = "phone\(Int(Date().timeIntervalSince1970 * 1000))@example.com"

        // Email code: a wrong one says how many tries are left, the right one signs in.
        let sent = try await relay.sendCode(to: email)
        let code = try XCTUnwrap(sent, "the test relay sends the code back")
        do {
            try await relay.verify(email: email, code: code == "000000" ? "111111" : "000000")
            XCTFail("a wrong code signed in")
        } catch let e as RelayCodeError {
            XCTAssertFalse(e.expired)
            XCTAssertTrue(e.message.contains("tries left"), e.message)
        }
        try await relay.verify(email: email, code: code)
        XCTAssertTrue(relay.signedIn)
        XCTAssertEqual(relay.standing, .approved, "the first device on an account is in at once")
        XCTAssertEqual(relay.account?.methods, ["email"])
        XCTAssertNil(relay.mac, "no Mac yet: Now set up your Mac")
        await relay.sendCounts()

        // A Mac signs in with the same email and waits; this iPhone sees it asking, with the same number.
        let mac = try await otherDevice(email)
        guard mac.status == "waiting_for_approval" else {
            try await relay.deleteAccount()
            throw XCTSkip("This relay doesn't ask to allow new devices (run it with --var DEVICE_APPROVAL:1)")
        }
        await relay.refreshDevices()
        let asking = try XCTUnwrap(relay.asking.first)
        XCTAssertEqual(asking.model, "Mac mini")
        XCTAssertEqual(asking.number, RelayLink.pairNumber(mac.key), "the relay's number matches the one worked out here")
        XCTAssertNil(relay.mac, "a Mac that is still waiting isn't talked to")

        try await relay.answer(asking, allow: true)
        XCTAssertTrue(relay.asking.isEmpty)
        XCTAssertEqual(relay.mac?.id, asking.id)
        let macMe = try await call("GET", "/v1/me", token: mac.token)
        XCTAssertEqual(macMe["status"] as? String, "approved")

        try await relay.deleteAccount()
        XCTAssertFalse(relay.signedIn)
    }

    /// This iPhone joins an account that already has a Mac: it waits, then is refused, and Try again signs out.
    func testWaitingThenRefused() async throws {
        let email = "mac\(Int(Date().timeIntervalSince1970 * 1000))@example.com"
        let mac = try await otherDevice(email)
        XCTAssertEqual(mac.status, "signed_in")
        let relay = RelayLink()
        if relay.signedIn { await relay.signOut() }
        let sent = try await relay.sendCode(to: email)
        let code = try XCTUnwrap(sent)
        try await relay.verify(email: email, code: code)
        guard relay.standing == .waiting else {
            try await relay.deleteAccount()
            throw XCTSkip("This relay doesn't ask to allow new devices (run it with --var DEVICE_APPROVAL:1)")
        }
        let me = try XCTUnwrap(relay.deviceId)
        let macView = try await call("GET", "/v1/me", token: mac.token)
        let mine = try XCTUnwrap((macView["devices"] as? [[String: Any]])?.first { $0["id"] as? String == me })
        XCTAssertEqual(mine["number"] as? String, relay.number, "the Mac sees the number shown on the waiting screen")

        XCTAssertNil(relay.waitUntil)
        try await relay.askToWait()
        XCTAssertEqual(try XCTUnwrap(relay.waitUntil).timeIntervalSinceNow, 86_400, accuracy: 60, "in after 24 hours without the Mac")
        XCTAssertEqual(relay.standing, .waiting)

        _ = try await call("POST", "/v1/devices/\(me)/deny", token: mac.token)
        await relay.refreshDevices()
        XCTAssertEqual(relay.standing, .denied)
        await relay.signOut()
        XCTAssertFalse(relay.signedIn)
        XCTAssertEqual(relay.standing, .approved)
        _ = try await call("DELETE", "/v1/account", token: mac.token)
    }

    /// Pictures of getting in without your other device, light and dark. Only with TEST_RUNNER_SURFERS_SHOTS=<folder>.
    func testShotsOfGettingInWithoutTheOtherDevice() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let email = "shots\(Int(Date().timeIntervalSince1970 * 1000))@example.com"
        let mac = try await otherDevice(email)
        let store = AppStore()
        if store.relay.signedIn { await store.relay.signOut() }
        let sent = try await store.relay.sendCode(to: email)
        try await store.relay.verify(email: email, code: try XCTUnwrap(sent))
        guard store.relay.standing == .waiting else { throw XCTSkip("Run the relay with --var DEVICE_APPROVAL:1") }
        try await shoot(WaitingView(), store, "wait-1", dir)
        try await shoot(WaitingView(without: true), store, "wait-2", dir)
        try await store.relay.askToWait()
        try await shoot(WaitingView(), store, "wait-3", dir)
        var d = RelayDevice(id: "d", name: "MacBook Air", kind: "mac", publicKey: mac.key, createdAt: Date().timeIntervalSince1970 * 1000, lastSeenAt: nil, push: nil)
        d.osVersion = "macOS 27.3"
        d.place = "Kuala Lumpur, MY"
        d.state = "waiting"
        d.waitUntil = Date().addingTimeInterval(86_400).timeIntervalSince1970 * 1000
        try await shoot(ApproveSheet(device: d) {}, store, "wait-4", dir)
        d.state = "approved"
        try await shoot(ApproveSheet(device: d) {}, store, "wait-5", dir)
        await store.relay.signOut()
        _ = try await call("DELETE", "/v1/account", token: mac.token)
    }

    private func shoot(_ view: some View, _ store: AppStore, _ name: String, _ dir: String) async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: view.environment(store))
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(1))
            let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
            try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(style == .dark ? "dark" : "light").png"))
            w.isHidden = true
        }
    }

    /// The Mac's QR code: the phone joins the Mac's account at once, already allowed and knowing the Mac. The code
    /// works once.
    func testJoinFromTheMacsQRCode() async throws {
        let email = "qr\(Int(Date().timeIntervalSince1970 * 1000))@example.com"
        let mac = try await otherDevice(email)
        XCTAssertEqual(mac.status, "signed_in")
        let made = try await call("POST", "/v1/pair", ["for": "iphone"], token: mac.token)
        guard let code = made["code"] as? String else {
            _ = try await call("DELETE", "/v1/account", token: mac.token)
            throw XCTSkip("This relay doesn't make iPhone codes yet")
        }
        XCTAssertNotNil(JoinLink.code(from: URL(string: "surfers://join?c=\(code)")!), "the app reads the relay's code")

        let relay = RelayLink()
        if relay.signedIn { await relay.signOut() }
        try await relay.join(code: code)
        XCTAssertTrue(relay.signedIn)
        XCTAssertEqual(relay.standing, .approved, "no number to check: the Mac made the code")
        XCTAssertEqual(relay.account?.email, email)
        XCTAssertNotNil(relay.mac, "the Mac is known at once, so Now set up your Mac doesn't show")
        await relay.signOut()

        do {
            try await relay.join(code: code)
            XCTFail("a used code joined again")
        } catch {
            XCTAssertFalse(MacAPI.why(error).isEmpty)
        }
        XCTAssertFalse(relay.signedIn)
        _ = try await call("DELETE", "/v1/account", token: mac.token)
    }
}
