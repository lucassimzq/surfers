import UIKit
import XCTest
@testable import Surfers

/// Signing up: the 2-digit number, devices asking to join, the approval push and the Settings account line.
/// Contract: docs/relay-api.md in the Mac repo.
@MainActor
final class SignUpTests: XCTestCase {
    /// The same numbers the relay works out (pairNumber in relay/src), checked with Node's SHA-256.
    func testPairNumberMatchesTheRelay() {
        XCTAssertEqual(RelayLink.pairNumber("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA"), "77")
        XCTAssertEqual(RelayLink.pairNumber("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), "16")
        XCTAssertEqual(RelayLink.pairNumber("not base64 !"), "--")
    }

    /// The sheet comes back with a one-time code, and only the code finishes a sign-in or a link (docs/relay-api.md,
    /// "Back to the app").
    func testComesBackWithTheCode() throws {
        XCTAssertEqual(RelayLink.backHere["returnTo"] as? String, "app")
        XCTAssertEqual(RelayLink.backHere["returnCode"] as? Bool, true)
        func returned(_ link: String) throws -> [String: String]? {
            RelayLink.returned(try XCTUnwrap(URL(string: link))) as? [String: String]
        }
        XCTAssertEqual(try returned("surfers://signed-in?flow=f1&code=a-b_c"), ["code": "a-b_c"])
        XCTAssertEqual(try returned("surfers://signed-in?flow=f1"), [:], "a relay from before the code")
        XCTAssertNil(try returned("surfers://signed-in?flow=f1&error=1"))
    }

    func testReadsDeviceStates() throws {
        let json = #"""
        [{"id":"d_1","name":"Mac","kind":"mac","publicKey":"k","createdAt":1,"lastSeenAt":2,"push":false,"state":"approved","model":"MacBook Pro","appVersion":"0.1.0","osVersion":"macOS 26.1","place":"Austin, US"},
         {"id":"d_2","name":"New Mac","kind":"mac","publicKey":"k","createdAt":1,"lastSeenAt":null,"push":false,"state":"waiting","model":"Mac mini","place":null,"number":"42"},
         {"id":"d_3","name":"Old relay","kind":"iphone","publicKey":"k","createdAt":1}]
        """#
        let ds = try JSONDecoder().decode([RelayDevice].self, from: Data(json.utf8))
        XCTAssertEqual(ds.map(\.approved), [true, false, true], "a relay from before approval sends no state: approved")
        XCTAssertEqual(ds.map(\.waiting), [false, true, false])
        XCTAssertEqual(ds[0].place, "Austin, US")
        XCTAssertEqual(ds[1].number, "42")
        XCTAssertEqual(ds[0].kindName, "Mac", "it said it runs macOS")
        XCTAssertEqual(ds[1].kindName, "computer", "a desktop that didn't say its system could be a Mac or a PC")
        XCTAssertEqual(ds[2].kindName, "iPhone")
    }

    func testKeepsTheKeyADeviceWasFirstSeenWith() {
        func at(_ id: String, _ key: String) -> RelayDevice {
            RelayDevice(id: id, name: id, kind: "mac", publicKey: key, createdAt: 1, lastSeenAt: nil, push: nil)
        }
        var known: [String: String] = [:]
        XCTAssertEqual(RelayLink.firstKeys([at("mac", "k1"), at("phone", "k2")], known: &known), [at("mac", "k1"), at("phone", "k2")])
        XCTAssertEqual(RelayLink.firstKeys([at("mac", "other"), at("new", "k3")], known: &known), [at("mac", "k1"), at("new", "k3")])
        XCTAssertEqual(RelayLink.firstKeys([], known: &known), [])
        XCTAssertEqual(RelayLink.firstKeys([at("phone", "other")], known: &known), [at("phone", "k2")], "gone for a while, then back")
        XCTAssertEqual(known, ["mac": "k1", "phone": "k2", "new": "k3"])
    }

    func testReadsTheAccountWithItsWaysIn() throws {
        let a = try JSONDecoder().decode(RelayAccount.self, from: Data(#"{"id":"a","email":"you@example.com","name":"Alex","createdAt":5,"methods":["apple","email"]}"#.utf8))
        XCTAssertEqual(SettingsSheet.accountLine(a), "you@example.com")
        let old = try JSONDecoder().decode(RelayAccount.self, from: Data(#"{"id":"a","email":"you@example.com","name":null}"#.utf8))
        XCTAssertEqual(SettingsSheet.accountLine(old), "", "the email is already the name")
    }

    func testWaysToSignIn() throws {
        typealias W = SettingsSheet.WayIn
        let json = #"{"id":"a","email":"you@example.com","name":null,"methods":["email"],"logins":[{"provider":"email","email":"you@example.com"}]}"#
        let one = try JSONDecoder().decode(RelayAccount.self, from: Data(json.utf8))
        XCTAssertEqual(SettingsSheet.waysIn(one, offers: ["google", "email"]), [
            W(provider: "email", detail: "you@example.com", action: .none),
            W(provider: "google", detail: "Not linked", action: .link),
        ], "the only way in can't be removed; Apple isn't offered")

        let two = RelayAccount(id: "a", email: "you@example.com", name: nil, logins: [RelayLogin(provider: "email", email: "you@example.com"), RelayLogin(provider: "google", email: "work@gmail.com")])
        XCTAssertEqual(SettingsSheet.waysIn(two, offers: ["apple", "google", "email"]), [
            W(provider: "email", detail: "you@example.com", action: .remove),
            W(provider: "google", detail: "work@gmail.com", action: .remove),
            W(provider: "apple", detail: "Not linked", action: .link),
        ])

        let sameEmail = RelayAccount(id: "a", email: "you@gmail.com", name: nil, logins: [RelayLogin(provider: "google", email: "you@gmail.com"), RelayLogin(provider: "email", email: "you@gmail.com")])
        XCTAssertEqual(SettingsSheet.waysIn(sameEmail, offers: ["google", "email"]).map(\.action), [.none, .none], "the relay joins ways in that share an email anyway")

        let googleOnly = RelayAccount(id: "a", email: "you@gmail.com", name: "You", logins: [RelayLogin(provider: "google", email: "you@gmail.com")])
        XCTAssertEqual(SettingsSheet.waysIn(googleOnly, offers: ["google", "email"]).first, W(provider: "email", detail: "Codes to you@gmail.com work too", action: .none))
    }

    func testJoinLine() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        var d = RelayDevice(id: "d", name: "Mac", kind: "mac", publicKey: "k", createdAt: (1_000_000 - 30) * 1000, lastSeenAt: nil, push: nil)
        d.model = "MacBook Pro"
        d.place = "Singapore, SG"
        XCTAssertEqual(ApproveSheet.joinLine(d, now: now), "MacBook Pro · Singapore, SG · just now")
        d.place = nil
        XCTAssertEqual(ApproveSheet.joinLine(d, now: now), "MacBook Pro · just now")
    }

    func testWordsForGettingInWithoutYourOtherDevice() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .current
        let now = cal.date(from: DateComponents(year: 2026, month: 12, day: 16, hour: 15, minute: 40))!
        XCTAssertTrue(JoinWait.dayAndTime(now.addingTimeInterval(3600), now: now).hasPrefix("today at "))
        XCTAssertTrue(JoinWait.dayAndTime(now.addingTimeInterval(86_400), now: now).hasPrefix("tomorrow at "))
        XCTAssertEqual(JoinWait.left(now.addingTimeInterval(86_400), now: now), "24 hours left")
        XCTAssertEqual(JoinWait.left(now.addingTimeInterval(3600), now: now), "1 hour left")
        XCTAssertEqual(JoinWait.left(now.addingTimeInterval(-5), now: now), "1 minute left")

        var d = RelayDevice(id: "d", name: "Mac", kind: "iphone", publicKey: "k", createdAt: 1, lastSeenAt: nil, push: nil)
        d.state = "waiting"
        XCTAssertEqual(ApproveSheet.title(d), "Allow a new iPhone?")
        d.waitUntil = now.addingTimeInterval(86_400).timeIntervalSince1970 * 1000
        XCTAssertEqual(ApproveSheet.title(d), "A new iPhone wants in")
        XCTAssertTrue(ApproveSheet.detail(d, now: now).contains("it gets in tomorrow at "))
        XCTAssertTrue(ApproveSheet.detail(d, now: now.addingTimeInterval(90_000)).contains("the next time Surfers opens there"))
        d.state = "approved"
        XCTAssertEqual(ApproveSheet.title(d), "A new iPhone got in")
    }

    /// The relay's own plain alert when a device asks to join (approvalPayload in relay/src/push.ts).
    func testReadsTheApprovalPush() throws {
        let json = #"{"aps":{"alert":{"title":"Allow this Mac?","body":"“Mac” wants to join your Surfers account. Check the number is 42."},"sound":"default","category":"ALLOW_DEVICE"},"ao":{"allow":"d_9"}}"#
        let info = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(Push.allowDevice(info), "d_9")
        XCTAssertNil(Push.Payload(info), "not one of the Mac's")
        XCTAssertNil(Push.allowDevice(["ao": ["kind": "needs", "projectId": "p", "id": "n"]]))
    }

    func testTheApprovalCategoryHasNoButtons() throws {
        let c = try XCTUnwrap(AppDelegate.categories.first { $0.identifier == Push.Category.allowDevice })
        XCTAssertTrue(c.actions.isEmpty, "allowing means checking the number in the app")
    }

    func testCountsWhatTheDocsSay() {
        let c = RelayLink.counts
        XCTAssertTrue(c["osVersion"]?.hasPrefix("iOS ") == true)
        XCTAssertFalse(c["model"]?.isEmpty ?? true)
        XCTAssertEqual(Set(c.keys).subtracting(["appVersion", "osVersion", "model"]), [])
    }

    func testAppleNonceIsHashedAsHex() {
        XCTAssertEqual(SignInView.sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        XCTAssertGreaterThanOrEqual(SignInView.randomNonce().count, 16)
    }

    func testPacificoIsBundled() {
        XCTAssertNotNil(UIFont(name: "Pacifico-Regular", size: 20), "UIAppFonts in project.yml")
    }
}
