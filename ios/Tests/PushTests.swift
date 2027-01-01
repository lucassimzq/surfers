import CryptoKit
import UserNotifications
import XCTest
@testable import Surfers

/// Push notifications from the Mac: what they carry, where a tap goes, what the buttons do, and the token.
final class PushTests: XCTestCase {
    /// userInfo as iOS hands it over: the push's JSON, read by JSONSerialization.
    private func info(_ json: String) throws -> [AnyHashable: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }

    private func push(_ category: String, _ part: String) throws -> [AnyHashable: Any] {
        try info(#"{"aps": {"alert": {"title": "KL transit", "body": "Run npm test?"}, "sound": "default", "badge": 3, "thread-id": "p_1", "category": "\#(category)"}, "surfers": \#(part)}"#)
    }

    // MARK: Reading

    func testReadsAPermissionQuestion() throws {
        let p = try XCTUnwrap(Push.Payload(push("NEEDS_PERMISSION", #"{"kind": "needs", "projectId": "p_1", "taskId": "t_1", "askId": "q_1", "id": "n_1"}"#)))
        XCTAssertEqual(p, Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", askId: "q_1", id: "n_1", category: "NEEDS_PERMISSION"))
    }

    func testReadsNeedsWithoutATaskOrAsk() throws {
        let p = try XCTUnwrap(Push.Payload(push("NEEDS", #"{"kind": "needs", "projectId": "p_1", "id": "n_2"}"#)))
        XCTAssertEqual(p, Push.Payload(kind: "needs", projectId: "p_1", id: "n_2", category: "NEEDS"))
        XCTAssertNil(p.taskId)
        XCTAssertNil(p.askId)
    }

    func testReadsReadyAndDone() throws {
        let ready = try XCTUnwrap(Push.Payload(push("READY", #"{"kind": "ready", "projectId": "p_1", "taskId": "t_2", "id": "n_3"}"#)))
        XCTAssertEqual(ready, Push.Payload(kind: "ready", projectId: "p_1", taskId: "t_2", id: "n_3", category: "READY"))
        let done = try XCTUnwrap(Push.Payload(push("DONE", #"{"kind": "done", "projectId": "p_1", "taskId": "t_2", "id": "n_4"}"#)))
        XCTAssertEqual(done.kind, "done")
        XCTAssertEqual(done.category, "DONE")
    }

    func testEmptyOptionalIdsCountAsMissing() throws {
        let p = try XCTUnwrap(Push.Payload(push("NEEDS", #"{"kind": "needs", "projectId": "p_1", "taskId": "", "askId": "", "id": "n_5"}"#)))
        XCTAssertNil(p.taskId)
        XCTAssertNil(p.askId)
    }

    func testIgnoresPushesThatArentTheMacs() throws {
        XCTAssertNil(Push.Payload(try info(#"{"aps": {"alert": "hi"}}"#)))
        XCTAssertNil(Push.Payload(try info(#"{"ao": {"kind": "needs", "id": "n_1"}}"#)), "no projectId")
        XCTAssertNil(Push.Payload(try info(#"{"ao": {"kind": "needs", "projectId": "p_1"}}"#)), "no id")
        XCTAssertNil(Push.Clear(try push("NEEDS", #"{"kind": "needs", "projectId": "p_1", "id": "n_1"}"#)))
    }

    func testReadsAClearPush() throws {
        let userInfo = try info(#"{"aps": {"content-available": 1, "badge": 1}, "ao": {"clear": ["n_1", "n_3"]}}"#)
        XCTAssertEqual(Push.Clear(userInfo), Push.Clear(ids: ["n_1", "n_3"], badge: 1))
        XCTAssertNil(Push.Payload(userInfo), "a clear push is not a notification to act on")
        let noBadge = try info(#"{"aps": {"content-available": 1}, "ao": {"clear": []}}"#)
        XCTAssertEqual(Push.Clear(noBadge), Push.Clear(ids: [], badge: nil))
    }

    // MARK: Where a tap goes

    private let tap = UNNotificationDefaultActionIdentifier

    /// Ids from a notification go into the Mac's API paths: anything but a plain id does nothing at all.
    func testIdsThatArentPlainDoNothing() {
        XCTAssertTrue(Push.safeId("t_708d719932c0"))
        XCTAssertTrue(Push.safeId("p-1_A"))
        for bad in ["", "t_1/../../state", "t_1?x=1", "t 1", "t%2F1", "t_1#", "tâ"] { XCTAssertFalse(Push.safeId(bad), bad) }
        let bad = Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1/../../projects/p_1", askId: "q_1", id: "n")
        XCTAssertEqual(Push.route(bad, action: Push.Action.allow), .nothing)
        XCTAssertEqual(Push.route(bad, action: Push.Action.merge), .nothing)
        XCTAssertEqual(Push.route(bad, action: tap), .nothing)
        XCTAssertEqual(Push.route(Push.Payload(kind: "needs", projectId: "p_1?x", id: "n"), action: tap), .nothing)
        XCTAssertEqual(Push.route(Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", askId: "q/1", id: "n"), action: Push.Action.deny), .nothing)
        XCTAssertEqual(Push.route(Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", askId: "q_1", id: "n"), action: Push.Action.allow), .answer(task: "t_1", ask: "q_1", with: "Allow"))
    }

    func testTapsOpenTheRightScreen() {
        XCTAssertEqual(Push.route(Push.Payload(kind: "needs", projectId: "p_1", id: "n"), action: tap), .open(.chat(project: "p_1")))
        XCTAssertEqual(Push.route(Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", id: "n"), action: tap), .open(.task(project: "p_1", task: "t_1")))
        XCTAssertEqual(Push.route(Push.Payload(kind: "ready", projectId: "p_1", taskId: "t_1", id: "n"), action: tap), .open(.review(project: "p_1", task: "t_1")))
        XCTAssertEqual(Push.route(Push.Payload(kind: "done", projectId: "p_1", taskId: "t_1", id: "n"), action: tap), .open(.task(project: "p_1", task: "t_1")))
        XCTAssertEqual(Push.route(Push.Payload(kind: "done", projectId: "p_1", id: "n"), action: tap), .open(.chat(project: "p_1")))
        XCTAssertEqual(Push.route(Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", id: "n"), action: Push.Action.open), .open(.task(project: "p_1", task: "t_1")))
        XCTAssertEqual(Push.route(Push.Payload(kind: "needs", projectId: "p_1", id: "n"), action: UNNotificationDismissActionIdentifier), .nothing)
    }

    // MARK: Buttons

    func testAllowAndDenyAnswerTheQuestion() {
        let p = Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", askId: "q_1", id: "n", category: "NEEDS_PERMISSION")
        XCTAssertEqual(Push.route(p, action: Push.Action.allow), .answer(task: "t_1", ask: "q_1", with: "Allow"))
        XCTAssertEqual(Push.route(p, action: Push.Action.deny), .answer(task: "t_1", ask: "q_1", with: "Deny"))
    }

    func testAllowWithoutAnAskOpensTheTaskInstead() {
        let p = Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", id: "n")
        XCTAssertEqual(Push.route(p, action: Push.Action.allow), .open(.task(project: "p_1", task: "t_1")))
    }

    func testReviewAndMerge() {
        let p = Push.Payload(kind: "ready", projectId: "p_1", taskId: "t_1", id: "n", category: "READY")
        XCTAssertEqual(Push.route(p, action: Push.Action.review), .open(.review(project: "p_1", task: "t_1")))
        XCTAssertEqual(Push.route(p, action: Push.Action.merge), .merge(task: "t_1"))
        let noTask = Push.Payload(kind: "ready", projectId: "p_1", id: "n")
        XCTAssertEqual(Push.route(noTask, action: Push.Action.merge), .open(.chat(project: "p_1")))
    }

    @MainActor
    func testCategoriesAndTheirButtons() throws {
        let cats = Dictionary(uniqueKeysWithValues: NoteButtons.fixed.map { ($0.identifier, $0) })
        let perm = try XCTUnwrap(cats["NEEDS_PERMISSION"])
        XCTAssertEqual(perm.actions.map(\.title), ["Allow", "Deny", "Open"])
        XCTAssertFalse(perm.actions[0].options.contains(.foreground), "Allow answers without opening the app")
        XCTAssertTrue(perm.actions[0].options.contains(.authenticationRequired), "but only on an unlocked phone (P18)")
        XCTAssertTrue(perm.actions[1].options.contains(.destructive))
        XCTAssertTrue(perm.actions[2].options.contains(.foreground))
        XCTAssertEqual(cats["NEEDS"]?.actions.map(\.title), ["Open"])
        let ready = try XCTUnwrap(cats["READY"])
        XCTAssertEqual(ready.actions.map(\.title), ["Review", "Merge"])
        XCTAssertTrue(ready.actions[1].options.contains(.authenticationRequired))
        XCTAssertEqual(cats["DONE"]?.actions.count, 0)
        // With words to type: the phone unlocked for those too, and never without the buttons it had.
        XCTAssertEqual(cats["NEEDS_REPLY"]?.actions.map(\.title), ["Type an answer…", "Open"])
        XCTAssertEqual(cats["READY_REPLY"]?.actions.map(\.title), ["Review", "Merge", "Reply"])
        XCTAssertEqual(cats["DONE_REPLY"]?.actions.map(\.title), ["Reply"])
        for c in NoteButtons.fixed {
            for a in c.actions where a is UNTextInputNotificationAction { XCTAssertTrue(a.options.contains(.authenticationRequired), c.identifier) }
        }
    }

    // MARK: Answering from the notification

    private func ask(_ answers: String, reply: String = "true", id: String = "needs:t_1:q_1", ask: String? = "q_1") throws -> Push.Payload {
        let asks = ask.map { #""askId": "\#($0)","# } ?? ""
        return try XCTUnwrap(Push.Payload(push("NEEDS", #"{"kind": "needs", "projectId": "p_1", "taskId": "t_1", \#(asks) "id": "\#(id)", "answers": \#(answers), "reply": \#(reply)}"#)))
    }

    func testAQuestionsAnswersAreItsButtons() throws {
        let p = try ask(#"["No refund", "Half back", "Full refund"]"#)
        let c = try XCTUnwrap(NoteButtons.category("NEEDS", for: p))
        XCTAssertTrue(c.identifier.hasPrefix("ASK."))
        XCTAssertEqual(c.actions.map(\.title), ["No refund", "Half back", "Full refund", "Type an answer…"])
        XCTAssertTrue(c.actions.allSatisfy { $0.options.contains(.authenticationRequired) }, "only on an unlocked phone")
        XCTAssertEqual(Push.route(p, action: c.actions[1].identifier), .answer(task: "t_1", ask: "q_1", with: "Half back"))
        XCTAssertEqual(Push.route(p, action: Push.Action.reply, text: "  Ask them first \n"), .say(project: "p_1", task: "t_1", text: "Ask them first"))
        XCTAssertEqual(Push.route(p, action: Push.Action.reply, text: " "), .nothing)
        XCTAssertEqual(Push.route(p, action: "ANSWER.7"), .open(.task(project: "p_1", task: "t_1")), "not one of them: it opens")
        // The same answers are the same kind, others another one.
        XCTAssertEqual(NoteButtons.category("NEEDS", for: p)?.identifier, c.identifier)
        XCTAssertNotEqual(NoteButtons.category("NEEDS", for: try ask(#"["Yes", "No"]"#))?.identifier, c.identifier)
    }

    func testAChoiceCardsPickIsAMessage() throws {
        let p = try ask(#"["A · Drag only", "B · Button"]"#, id: "needs:choose:m_1", ask: nil)
        XCTAssertEqual(NoteButtons.category("NEEDS", for: p)?.actions.map(\.title), ["Drag only", "Button", "Type an answer…"])
        let picked = Push.route(p, action: "ANSWER.0")
        XCTAssertEqual(picked, .say(project: "p_1", task: "t_1", text: "A · Drag only"), "said as a tap on it in the chat says it")
        XCTAssertEqual(picked.said, "Drag only")
    }

    func testWhereWordsAnswerNothingThereIsNothingToType() throws {
        XCTAssertEqual(NoteButtons.category("NEEDS", for: try ask("[]", reply: "false"))?.actions.map(\.title), ["Open"])
        // An older Mac says nothing about it: by what the notification is about.
        func older(_ category: String, _ id: String) throws -> [String]? {
            let p = try XCTUnwrap(Push.Payload(push(category, #"{"kind": "\#(category.lowercased())", "projectId": "p_1", "id": "\#(id)"}"#)))
            return NoteButtons.category(category, for: p)?.actions.map(\.title)
        }
        XCTAssertEqual(try older("NEEDS", "needs:t_1:q_1"), ["Type an answer…", "Open"])
        XCTAssertEqual(try older("NEEDS", "needs:signin:m_1"), ["Open"])
        XCTAssertEqual(try older("DONE", "done:reply:m_1"), ["Reply"])
        XCTAssertEqual(try older("DONE", "group:p_1:abc"), [])
        XCTAssertEqual(try older("READY", "ready:t_1:5"), ["Review", "Merge", "Reply"])
    }

    func testAnswersStayKnownWhileTheirNotificationShows() throws {
        let first = try XCTUnwrap(NoteButtons.category("NEEDS", for: try ask(#"["Yes", "No"]"#)))
        let second = try XCTUnwrap(NoteButtons.category("NEEDS", for: try ask(#"["Now", "Later"]"#)))
        let one = NoteButtons.all([], shown: [], adding: first)
        XCTAssertEqual(one.count, NoteButtons.fixed.count + 1)
        XCTAssertEqual(NoteButtons.all(one, shown: [first.identifier], adding: second).count, NoteButtons.fixed.count + 2)
        XCTAssertEqual(NoteButtons.all(one, shown: [], adding: second).filter { $0.identifier.hasPrefix("ASK.") }.map(\.identifier), [second.identifier])
        XCTAssertEqual(NoteButtons.all(one, shown: [first.identifier], adding: nil).count, NoteButtons.fixed.count + 1, "the app starting keeps them")
        XCTAssertEqual(NoteButtons.all([], shown: [], adding: NoteButtons.fixed.first).count, NoteButtons.fixed.count)
    }

    // MARK: Banners in the app

    func testNoBannerForTheChatOnScreen() {
        let lead = Push.Payload(kind: "needs", projectId: "p_1", id: "n")
        let task = Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", id: "n")
        XCTAssertTrue(Push.isOnScreen(lead, screen: "p:p_1"))
        XCTAssertFalse(Push.isOnScreen(lead, screen: "p:p_2"))
        XCTAssertFalse(Push.isOnScreen(lead, screen: nil))
        XCTAssertTrue(Push.isOnScreen(task, screen: "t:t_1"))
        XCTAssertFalse(Push.isOnScreen(task, screen: "p:p_1"), "the lead's chat doesn't show the task's question")
    }

    // MARK: Token

    func testTokenIsLowerCaseHex() {
        XCTAssertEqual(Push.hex(Data([0x00, 0x0f, 0xab, 0xff, 0x10])), "000fabff10")
        XCTAssertEqual(Push.hex(Data()), "")
        XCTAssertEqual(Push.hex(Data(repeating: 0xa1, count: 32)).count, 64)
    }

    func testDebugBuildsUseTheSandbox() {
        #if DEBUG
        XCTAssertEqual(Push.environment, "sandbox")
        #else
        XCTAssertEqual(Push.environment, "production")
        #endif
    }

    // MARK: Sealed pushes from the relay

    private func sealPair() throws -> (macKey: Curve25519.KeyAgreement.PrivateKey, phoneKey: Curve25519.KeyAgreement.PrivateKey, shared: SymmetricKey, peers: Push.Peers) {
        let macKey = Curve25519.KeyAgreement.PrivateKey()
        let phoneKey = Curve25519.KeyAgreement.PrivateKey()
        let macPub = B64URL.encode(macKey.publicKey.rawRepresentation)
        let phonePub = B64URL.encode(phoneKey.publicKey.rawRepresentation)
        let shared = try RelayCrypto.sharedKey(mine: macKey, theirs: phonePub)
        return (macKey, phoneKey, shared, Push.Peers(deviceId: "phone_1", peers: ["mac_1": macPub]))
    }

    func testOpensSealedAlertFromRelay() throws {
        let (_, phoneKey, shared, peers) = try sealPair()
        let inside: [String: Any] = [
            "t": "notify",
            "title": "Fix login button",
            "body": "Needs you: npm test",
            "category": "NEEDS_PERMISSION",
            "threadId": "p_1",
            "ao": ["kind": "needs", "projectId": "p_1", "taskId": "t_1", "askId": "q_1", "id": "needs:t_1:q_1"],
        ]
        let sealed = try RelayCrypto.seal(shared, try JSONSerialization.data(withJSONObject: inside), from: "mac_1", to: "phone_1", id: "n_seal1")
        let userInfo: [AnyHashable: Any] = [
            "aps": ["alert": ["title": "Surfers", "body": "Open to see what's new."], "sound": "default", "badge": 2, "mutable-content": 1],
            "ao": ["from": "mac_1", "id": "n_seal1", "sealed": sealed],
        ]

        let opened = try XCTUnwrap(Push.openAlert(userInfo, key: phoneKey, peers: peers))
        XCTAssertEqual(opened.title, "Fix login button")
        XCTAssertEqual(opened.body, "Needs you: npm test")
        XCTAssertEqual(opened.category, "NEEDS_PERMISSION")
        XCTAssertEqual(opened.threadId, "p_1")
        XCTAssertNil(opened.sender, "older Macs send no sender: the plain notification shows")
        var want = Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", askId: "q_1", id: "needs:t_1:q_1", category: "NEEDS_PERMISSION")
        want.mac = "mac_1"
        XCTAssertEqual(opened.payload, want, "with the computer it came from")

        // Fallback resolution in the app also works if the extension didn't put the opened part in userInfo["surfers"].
        XCTAssertEqual(Push.resolvePayload(userInfo, key: phoneKey, peers: peers), opened.payload)
        // Wrong sender or wrong recipient is refused.
        let wrongPeers = Push.Peers(deviceId: "phone_2", peers: peers.peers)
        XCTAssertNil(Push.openAlert(userInfo, key: phoneKey, peers: wrongPeers))
    }

    func testOpensSenderFromNewerMacs() throws {
        let (_, phoneKey, shared, peers) = try sealPair()
        let inside: [String: Any] = [
            "t": "notify", "title": "Fix login button", "body": "Ready: done", "category": "READY", "threadId": "p_1",
            "sender": ["name": "Surfers Dev", "avatar": "calico"],
            "surfers": ["kind": "ready", "projectId": "p_1", "taskId": "t_1", "id": "ready:t_1:1"],
        ]
        let sealed = try RelayCrypto.seal(shared, try JSONSerialization.data(withJSONObject: inside), from: "mac_1", to: "phone_1", id: "n_seal2")
        let userInfo: [AnyHashable: Any] = ["surfers": ["from": "mac_1", "id": "n_seal2", "sealed": sealed]]
        let opened = try XCTUnwrap(Push.openAlert(userInfo, key: phoneKey, peers: peers))
        XCTAssertEqual(opened.sender, Push.Sender(name: "Surfers Dev", avatar: "calico"))
    }

    func testOpensSealedClearFromRelay() throws {
        let (_, phoneKey, shared, peers) = try sealPair()
        let inside: [String: Any] = ["t": "clear", "ids": ["needs:t_1:q_1", "ready:t_2:1"]]
        let sealed = try RelayCrypto.seal(shared, try JSONSerialization.data(withJSONObject: inside), from: "mac_1", to: "phone_1", id: "n_clr1")
        let userInfo: [AnyHashable: Any] = [
            "aps": ["content-available": 1, "badge": 0],
            "ao": ["from": "mac_1", "id": "n_clr1", "sealed": sealed],
        ]

        let clear = try XCTUnwrap(Push.openClear(userInfo, key: phoneKey, peers: peers))
        XCTAssertEqual(clear, Push.Clear(ids: ["needs:t_1:q_1", "ready:t_2:1"], badge: 0))
        XCTAssertNil(Push.openAlert(userInfo, key: phoneKey, peers: peers), "a clear push must not open as an alert")
    }

    // MARK: "surfers" now, "ao" from an older relay or Mac

    func testReadsPlainPushesUnderEitherKey() throws {
        for key in ["surfers", "ao"] {
            let p = try XCTUnwrap(Push.Payload(try info(#"{"aps": {"category": "NEEDS"}, "\#(key)": {"kind": "needs", "projectId": "p_1", "taskId": "t_1", "id": "n_1"}}"#)), key)
            XCTAssertEqual(p, Push.Payload(kind: "needs", projectId: "p_1", taskId: "t_1", id: "n_1", category: "NEEDS"), key)
            let clear = try info(#"{"aps": {"content-available": 1, "badge": 2}, "\#(key)": {"clear": ["n_1"]}}"#)
            XCTAssertEqual(Push.Clear(clear), Push.Clear(ids: ["n_1"], badge: 2), key)
            XCTAssertEqual(Push.allowDevice(try info(#"{"\#(key)": {"allow": "d_9"}}"#)), "d_9", key)
        }
    }

    func testPrefersSurfersOverAo() throws {
        let userInfo = try info(#"{"surfers": {"kind": "ready", "projectId": "p_new", "id": "n_new"}, "ao": {"kind": "needs", "projectId": "p_old", "id": "n_old"}}"#)
        XCTAssertEqual(Push.Payload(userInfo)?.projectId, "p_new")
    }

    func testOpensSealedAlertsUnderEitherKey() throws {
        let (_, phoneKey, shared, peers) = try sealPair()
        for (outer, innerKey) in [("surfers", "surfers"), ("ao", "ao"), ("surfers", "ao"), ("ao", "surfers")] {
            let inside: [String: Any] = [
                "t": "notify", "title": "Done", "body": "Fixed it", "category": "DONE", "threadId": "p_1",
                innerKey: ["kind": "done", "projectId": "p_1", "taskId": "t_1", "id": "done:t_1"],
            ]
            let sealed = try RelayCrypto.seal(shared, try JSONSerialization.data(withJSONObject: inside), from: "mac_1", to: "phone_1", id: "n_s")
            let userInfo: [AnyHashable: Any] = ["aps": ["mutable-content": 1], outer: ["from": "mac_1", "id": "n_s", "sealed": sealed]]
            var want = Push.Payload(kind: "done", projectId: "p_1", taskId: "t_1", id: "done:t_1", category: "DONE")
            want.mac = "mac_1"
            let opened = try XCTUnwrap(Push.openAlert(userInfo, key: phoneKey, peers: peers), "\(outer)/\(innerKey)")
            XCTAssertEqual(opened.payload, want)
            XCTAssertEqual(Push.resolvePayload(userInfo, key: phoneKey, peers: peers), want)

            // What the extension does: the opened part goes under "surfers", next to an older relay's "ao" envelope.
            var shown = userInfo
            shown[Push.key] = opened.inner
            var plain = want
            plain.category = nil
            XCTAssertEqual(Push.resolvePayload(shown, key: nil, peers: nil), plain, "\(outer)/\(innerKey)")
        }
    }

    func testOpensSealedClearUnderSurfers() throws {
        let (_, phoneKey, shared, peers) = try sealPair()
        let sealed = try RelayCrypto.seal(shared, try JSONSerialization.data(withJSONObject: ["t": "clear", "ids": ["n_1"]]), from: "mac_1", to: "phone_1", id: "n_c")
        let userInfo: [AnyHashable: Any] = ["aps": ["content-available": 1, "badge": 0], "surfers": ["from": "mac_1", "id": "n_c", "sealed": sealed]]
        XCTAssertEqual(Push.openClear(userInfo, key: phoneKey, peers: peers), Push.Clear(ids: ["n_1"], badge: 0))
    }
}
