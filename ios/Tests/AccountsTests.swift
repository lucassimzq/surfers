import CryptoKit
import XCTest
@testable import Surfers

/// Two accounts on one phone: each with its own place, one in front, never mixed (Accounts, AccountPlace).
@MainActor
final class AccountsTests: XCTestCase {
    private let defaults = UserDefaults(suiteName: "accounts-tests")!
    private var made: [String] = []

    /// Nobody answers there: signed in, and never through to a real relay. For the whole class: a store can outlive its
    /// test for a moment, and a real relay's "signed out" then took the next test's account with it.
    nonisolated(unsafe) private static var relay: String?
    override class func setUp() {
        relay = UserDefaults.standard.string(forKey: "relayURL")
        UserDefaults.standard.set("http://127.0.0.1:9", forKey: "relayURL")
    }

    override class func tearDown() { UserDefaults.standard.set(relay, forKey: "relayURL") }

    override func setUp() async throws {
        defaults.removePersistentDomain(forName: "accounts-tests")
        Keychain.fake = [:]
    }

    override func tearDown() async throws {
        for id in made {
            AccountPlace(id).erase()
        }
        Keychain.fake = nil
        AccountPlace.front = .first
        GlanceAccounts.save([])
        defaults.removePersistentDomain(forName: "accounts-tests")
    }

    /// As if this account had signed in on this phone before.
    @discardableResult
    private func seed(_ id: String, _ email: String, mac: String) throws -> Curve25519.KeyAgreement.PrivateKey {
        made.append(id)
        let place = AccountPlace(id)
        let key = Curve25519.KeyAgreement.PrivateKey()
        let computer = Curve25519.KeyAgreement.PrivateKey()
        func device(_ d: String, _ kind: String, _ k: Curve25519.KeyAgreement.PrivateKey) -> [String: Any] {
            ["id": d, "name": kind == "mac" ? mac : "iPhone", "kind": kind, "publicKey": B64URL.encode(k.publicKey.rawRepresentation), "createdAt": 1]
        }
        let saved: [String: Any] = [
            "account": ["id": "acc_" + id, "email": email], "deviceId": "d_phone_" + id,
            "devices": [device("d_phone_" + id, "iphone", key), device("d_mac_" + id, "mac", computer)],
        ]
        place.defaults.set(try JSONSerialization.data(withJSONObject: saved), forKey: "relay")
        Keychain.write("token_" + id, service: PushSecrets.service, account: place.secret("token"))
        Keychain.write(B64URL.encode(key.rawRepresentation), service: PushSecrets.service, account: place.secret("key"))
        return computer
    }

    private func two() throws -> Accounts {
        try seed("workaa", "sam@harbourdesign.example", mac: "Studio Mac")
        try seed("homebb", "sam@gmail.com", mac: "Home PC")
        defaults.set(try JSONEncoder().encode([Accounts.One(id: "workaa"), .init(id: "homebb")]), forKey: Accounts.listKey)
        return Accounts(defaults: defaults)
    }

    private func said(_ accounts: Accounts) -> String? { accounts.said(accounts.front.place.id) }

    func testALongAddressFitsOneLineOfTheMenu() {
        XCTAssertEqual(Accounts.short("sam@gmail.com"), "sam@gmail.com")
        XCTAssertEqual(Accounts.short("christopher.longname@gmail.com"), "christopher…@gmail.com")
        XCTAssertEqual(Accounts.short("sam@harbourdesign.example"), "harbourdesign.example")
        XCTAssertEqual(Accounts.short("sam@a-very-long-company-name.example"), "a-very-long-company-n…")
    }

    func testAnAddressAnyoneCanGetIsPersonal() {
        for mail in ["a@gmail.com", "a@ICLOUD.com", "x1@privaterelay.appleid.com", "a@yahoo.co.uk", "a@outlook.de", nil, "nothing"] {
            XCTAssertEqual(Accounts.word(mail), "Personal", mail ?? "none")
        }
        for mail in ["sam@harbourdesign.example", "sam@mail.studio.co", "sam@gmail.com.studio.co"] { XCTAssertEqual(Accounts.word(mail), "Work", mail) }
    }

    func testTheFirstAccountKeepsTheNamesEverythingHad() {
        let first = AccountPlace.first
        XCTAssertEqual(first.secret("token"), "token")
        XCTAssertTrue(first.defaults === UserDefaults.standard)
        XCTAssertTrue(first.files === FileCache.shared)
        XCTAssertEqual(Glance.file(), "glance.json")
        XCTAssertEqual(WorkLink.url("task:t1"), URL(string: "surfers://work/task/t1"))
    }

    func testOnePhoneWithOneAccountSaysNothingAboutAccounts() {
        let accounts = Accounts(defaults: defaults)
        XCTAssertEqual(accounts.list, [.init(id: "")])
        XCTAssertNil(said(accounts))
        XCTAssertNil(accounts.back)
        XCTAssertEqual(SearchSheet.prompt(in: said(accounts)), "Search")
        XCTAssertNil(defaults.data(forKey: Accounts.listKey), "nothing written until there are two")
        XCTAssertNil(GlanceAccounts.load())
    }

    func testEachKeepsItsOwnAndOnlyOneIsAwake() throws {
        let accounts = try two()
        let work = accounts.front
        XCTAssertEqual(said(accounts), "Work")
        XCTAssertEqual(accounts.name("homebb"), "Personal")
        XCTAssertEqual(Desktop.word, "computer")
        work.drafts["p:p1"] = "Invoice for the harbour job"
        work.enqueueOffline(projectId: "p1", taskId: nil, text: "Send it on Monday")
        XCTAssertFalse(work.resting)

        accounts.go(to: "homebb", fromSide: true)
        let home = accounts.front
        XCTAssertFalse(home === work)
        XCTAssertEqual(said(accounts), "Personal")
        XCTAssertTrue(accounts.sideOpen, "you picked it in the sidebar: that stays")
        XCTAssertTrue(work.resting)
        XCTAssertFalse(home.resting)
        XCTAssertEqual(home.macName, "Home PC")
        XCTAssertTrue(home.drafts.isEmpty && home.outbox.isEmpty, "nothing of work is here")
        home.drafts["p:p1"] = "Book the ferry"

        accounts.go(to: "workaa")
        XCTAssertTrue(accounts.front === work, "the same store, with what it showed")
        XCTAssertEqual(work.drafts["p:p1"], "Invoice for the harbour job")
        XCTAssertEqual(work.outbox.map(\.text), ["Send it on Monday"])
        XCTAssertFalse(accounts.sideOpen)

        // The next launch: the same two, the one you were in, and each with its own words.
        let again = Accounts(defaults: defaults)
        XCTAssertEqual(again.list.map(\.id), ["workaa", "homebb"])
        XCTAssertEqual(again.front.place.id, "workaa")
        XCTAssertEqual(again.front.drafts["p:p1"], "Invoice for the harbour job")
        again.go(to: "homebb")
        XCTAssertEqual(again.front.drafts["p:p1"], "Book the ferry")
    }

    func testNamesAreYoursToChange() throws {
        let accounts = try two()
        accounts.call("workaa", "  Harbour Design ")
        XCTAssertEqual(accounts.name("workaa"), "Harbour Design")
        XCTAssertEqual(SearchSheet.prompt(in: said(accounts)), "Search Harbour Design")
        XCTAssertEqual(GlanceAccounts.load()?.list.map(\.name), SharedBox.dir == nil ? nil : ["Harbour Design", "Personal"])
        accounts.call("workaa", " ")
        XCTAssertEqual(accounts.name("workaa"), "Work", "nothing typed: back to the word its email gives")
        accounts.call("workaa", "Personal")
        XCTAssertEqual(accounts.name("homebb"), "Personal 2")
    }

    func testComingBackWithoutSigningInLeavesNothing() throws {
        let accounts = try two()
        accounts.add()
        let new = accounts.front.place.id
        made.append(new)
        XCTAssertFalse(accounts.list.contains { $0.id == new }, "not one of them until it is signed in")
        XCTAssertFalse(accounts.front.signedIn)
        XCTAssertNil(said(accounts))
        XCTAssertEqual(accounts.back?.id, "workaa")
        XCTAssertEqual(defaults.string(forKey: Accounts.frontKey), "workaa", "closed here, the app opens in the one before")
        accounts.go(to: "workaa")
        XCTAssertNil(accounts.adding)
        XCTAssertEqual(accounts.list.map(\.id), ["workaa", "homebb"])
        XCTAssertFalse(accounts.front.resting)
    }

    func testSigningOutOfOneGoesToTheOther() async throws {
        let accounts = try two()
        let work = accounts.front
        work.drafts["p:p1"] = "Half a thought"
        await work.signOut()
        XCTAssertEqual(accounts.list.map(\.id), ["homebb"])
        XCTAssertEqual(accounts.front.place.id, "homebb")
        XCTAssertNil(said(accounts), "one left: nothing to tell apart")
        XCTAssertNil(accounts.front.shown, "you did it yourself")
        XCTAssertNil(Keychain.read(service: PushSecrets.service, account: "token.workaa"))
        XCTAssertTrue(AppStore.loadDrafts(AccountPlace("workaa").defaults).isEmpty)
        XCTAssertNotNil(Keychain.read(service: PushSecrets.service, account: "token.homebb"))
        XCTAssertEqual(PushSecrets.places, ["homebb"])
        XCTAssertEqual(Accounts(defaults: defaults).front.place.id, "homebb")
        // And the last one: whoever signs in next starts without your name for it.
        accounts.call("homebb", "Home")
        XCTAssertEqual(accounts.list.first?.called, "Home")
        await accounts.front.signOut()
        XCTAssertEqual(accounts.list, [Accounts.One(id: "homebb")])
        XCTAssertFalse(accounts.front.signedIn)
    }

    /// A suggestion waits two seconds with Undo. Going to the other account in that time sends it, and the connection
    /// stays until it got there.
    func testWhatYouJustTappedStillGoes() async throws {
        let accounts = try two()
        let work = accounts.front
        var go: CheckedContinuation<Bool, Never>?
        work.tap(Tap(chat: "p:p1", key: "k", label: "Take screenshots") { _ in await withCheckedContinuation { go = $0 } })
        accounts.go(to: "homebb")
        XCTAssertFalse(work.relay.resting)
        for _ in 0..<100 where go == nil { try await Task.sleep(for: .milliseconds(20)) }
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertFalse(work.relay.resting, "still on its way")
        // It didn't get there, and you are told where you are now.
        work.fail("Can't reach Studio Mac")
        XCTAssertNil(work.shown)
        XCTAssertEqual(accounts.front.shown?.text, "Work: Can't reach Studio Mac")
        XCTAssertEqual(accounts.front.shown?.kind, .error)
        try XCTUnwrap(go).resume(returning: false)
        for _ in 0..<100 where !work.relay.resting { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(work.relay.resting)
    }

    /// "Your answers go when Studio Mac is back", whichever account you are in by then.
    func testAnswersThatWaitKeepTheConnection() throws {
        let accounts = try two()
        let work = accounts.front
        let d = work.place.defaults
        FormDrafts.set("f1", FormDrafts.Kept(draft: [:], step: 0, send: true), d)
        accounts.go(to: "homebb")
        XCTAssertFalse(work.relay.resting)
        accounts.go(to: "workaa")
        // Half filled in, it waits for you and not for the computer.
        FormDrafts.set("f1", FormDrafts.Kept(draft: [:], step: 0), d)
        accounts.go(to: "homebb")
        XCTAssertTrue(work.relay.resting)
        accounts.go(to: "workaa")
        _ = work.liveCache.enqueue(projectId: "p1", payload: ["op": "set"])
        accounts.go(to: "homebb")
        XCTAssertFalse(work.relay.resting, "a change in an App waits too")
    }

    /// You added an account you were signed in to already: it goes again, and your notifications and badge stay.
    func testOneThatNeverJoinedTakesNothingWithIt() {
        XCTAssertEqual(PushSecrets.badge(without: ""), 0, "the only one")
        XCTAssertNil(PushSecrets.badge(without: "again1"))
        PushSecrets.places = ["workaa", "homebb"]
        PushSecrets.note(badge: 3, "workaa")
        PushSecrets.note(badge: 2, "homebb")
        XCTAssertNil(PushSecrets.badge(without: "again1"))
        XCTAssertEqual(PushSecrets.badge(without: "homebb"), 3)
    }

    /// Refused, or the wrong address: you wanted this account, so its sign-in comes back, with the other one behind it.
    func testStartingOverStaysOnTheAccountYouWereAdding() async throws {
        let accounts = try two()
        await accounts.startOver()
        XCTAssertEqual(accounts.front.place.id, "workaa")
        XCTAssertFalse(accounts.front.signedIn)
        XCTAssertEqual(accounts.adding, "workaa")
        XCTAssertEqual(accounts.list.map(\.id), ["homebb"])
        accounts.go(to: try XCTUnwrap(accounts.back).id)
        XCTAssertEqual(accounts.front.place.id, "homebb")
        XCTAssertNil(accounts.adding)
    }

    /// The extension has only the Keychain: the account that knows the sending computer is the one it is for.
    func testANotificationFindsItsAccount() throws {
        let accounts = try two()
        func sealed(from: String) -> [AnyHashable: Any] { ["surfers": ["from": from, "id": "n_1", "sealed": "x"]] }
        XCTAssertEqual(PushSecrets.load(for: sealed(from: "d_mac_homebb"))?.place, "homebb")
        XCTAssertEqual(PushSecrets.load(for: sealed(from: "d_mac_workaa"))?.place, "workaa")
        XCTAssertNil(PushSecrets.load(for: sealed(from: "d_someone")))
        XCTAssertEqual(Push.account(["surfers": ["kind": "needs"], "account": "homebb"]), "homebb")

        // The badge is both together, and your face says when something waits in the other one.
        XCTAssertEqual(PushSecrets.badge(after: 2, "workaa"), 2)
        XCTAssertEqual(PushSecrets.badge(after: 1, "homebb"), 3)
        accounts.look()
        XCTAssertTrue(accounts.needsYou(otherThan: "workaa"))
        XCTAssertEqual(accounts.line("homebb"), "1 needs you")
        XCTAssertEqual(accounts.line("workaa"), "harbourdesign.example")
        XCTAssertEqual(PushSecrets.badge(after: 0, "homebb"), 2)
        accounts.look()
        XCTAssertFalse(accounts.needsYou(otherThan: "workaa"))
    }

    func testATapOpensItsAccountAndAnAnswerDoesnt() async throws {
        let accounts = try two()
        let note = Push.Payload(kind: "needs", projectId: "p1", taskId: "t1", id: "n1")
        _ = await accounts.perform(.open(.task(project: "p1", task: "t1")), from: note, in: "homebb")
        XCTAssertEqual(accounts.front.place.id, "homebb")
        XCTAssertEqual(accounts.front.openTarget, .task(project: "p1", task: "t1"))
        let did = await accounts.perform(.nothing, from: note, in: "workaa")
        XCTAssertTrue(did)
        XCTAssertEqual(accounts.front.place.id, "homebb", "dismissing it leaves you where you are")
        let gone = await accounts.perform(.open(.chat(project: "p1")), from: note, in: "gone")
        XCTAssertFalse(gone, "an account no longer on this phone opens nothing")

        accounts.open(work: "task:t9", in: "workaa")
        XCTAssertEqual(accounts.front.place.id, "workaa")
        XCTAssertEqual(accounts.front.openTarget, .work("task:t9"))
    }

    func testWhatYouShareGoesToTheAccountYouPicked() throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("share-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: base) }
        ShareInbox.add(target: "p1", group: false, targetName: "Trips", text: "A beach", files: [], id: "a", at: 1, base: base)
        ShareInbox.add(target: "p1", group: false, targetName: "Invoices", text: "A bill", files: [], id: "b", at: 2, account: "workaa", base: base)
        XCTAssertEqual(ShareInbox.all(base: base).filter { $0.isFor("") }.map(\.id), ["a"])
        XCTAssertEqual(ShareInbox.all(base: base).filter { $0.isFor("workaa") }.map(\.id), ["b"])
        ShareInbox.clear("workaa", base: base)
        XCTAssertEqual(ShareInbox.all(base: base).map(\.id), ["a"], "signed out of work: what was for home still goes")
    }

    func testWorkOnTheLockScreenKnowsItsAccount() throws {
        let url = try XCTUnwrap(WorkLink.url("task:t1", account: "homebb"))
        XCTAssertEqual(WorkLink.key(url), "task:t1")
        XCTAssertEqual(WorkLink.account(url), "homebb")
        XCTAssertEqual(WorkLink.account(try XCTUnwrap(WorkLink.url("task:t1"))), "")
    }
}
