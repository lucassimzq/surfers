import CryptoKit
import XCTest
@testable import Surfers

/// The same keys and sealed message as app/test/relay-link.test.ts in the Mac repo, so both sides are known to agree.
final class RelayCryptoTests: XCTestCase {
    /// Every sealed message to the Mac carries when it was made, as a number of milliseconds, so a replay is refused.
    func testMessagesToTheMacCarryTheirTime() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000.5)
        let req = RelayLink.stamped(["t": "req", "method": "GET", "path": "/api/state"], now: now)
        XCTAssertEqual(req["ts"] as? Int, 1_800_000_000_500)
        XCTAssertEqual(req["t"] as? String, "req")
        let json = String(decoding: try JSONSerialization.data(withJSONObject: RelayLink.stamped(["t": "sbx_close", "sid": "s1"], now: now)), as: UTF8.self)
        XCTAssertTrue(json.contains("\"ts\":1800000000500"), json)
        let fresh = RelayLink.stamped(["t": "req"])["ts"] as? Int ?? 0
        XCTAssertLessThan(abs(Double(fresh) - Date().timeIntervalSince1970 * 1000), 5000)
    }

    private let a = try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 1, count: 32))
    private let b = try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 2, count: 32))

    func testPublicKeysAndSharedKeyMatchTheMac() throws {
        XCTAssertEqual(B64URL.encode(a.publicKey.rawRepresentation), "pOCSkrZRwni5dyxWn1-puxPZBrRqtoyd-dwrRAn4ogk")
        XCTAssertEqual(B64URL.encode(b.publicKey.rawRepresentation), "zo060cy2M-x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVk")
        let key = try RelayCrypto.sharedKey(mine: a, theirs: B64URL.encode(b.publicKey.rawRepresentation))
        let hex = key.withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(hex, "97379b7670b4e3ad821238d5be9b62eac3a60ae7ab032542c2fd0a0ce68c1ee5")
    }

    func testOpensWhatTheMacSealed() throws {
        let key = try RelayCrypto.sharedKey(mine: b, theirs: B64URL.encode(a.publicKey.rawRepresentation))
        let box = "xQtDieAAEy_aI4Oj_jj0_nDeQZ6W4HXwMRDoWgv10-LD8rxm3Gb15ArFnaGkz9r3u6k2EeSkaB4GMA"
        let plain = try XCTUnwrap(RelayCrypto.open(key, box, from: "macA", to: "phoneB", id: "e1"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: plain) as? [String: String])
        XCTAssertEqual(json, ["t": "event", "what": "changed"])
        // Relabelled or bounced back: refused.
        XCTAssertNil(RelayCrypto.open(key, box, from: "phoneB", to: "macA", id: "e1"))
        XCTAssertNil(RelayCrypto.open(key, box, from: "macA", to: "phoneB", id: "e2"))
    }

    func testSealsAndOpensBothWays() throws {
        let k1 = try RelayCrypto.sharedKey(mine: a, theirs: B64URL.encode(b.publicKey.rawRepresentation))
        let k2 = try RelayCrypto.sharedKey(mine: b, theirs: B64URL.encode(a.publicKey.rawRepresentation))
        let sealed = try RelayCrypto.seal(k1, Data("hi".utf8), from: "p", to: "m", id: "r1")
        XCTAssertEqual(RelayCrypto.open(k2, sealed, from: "p", to: "m", id: "r1"), Data("hi".utf8))
    }

    /// The split as it was, by an array of characters: the new one must cut exactly the same parts (P10).
    private func oldSplit(_ sealed: String) -> [String] {
        let chars = Array(sealed)
        let n = max(1, (chars.count + RelayCrypto.partChars - 1) / RelayCrypto.partChars)
        return (0..<n).map { i in
            let slice = chars[(i * RelayCrypto.partChars)..<min(chars.count, (i + 1) * RelayCrypto.partChars)]
            return "\(i + 1)/\(n)/" + String(slice)
        }
    }

    func testSplitCutsTheSamePartsAsBefore() throws {
        let edge = RelayCrypto.partChars
        var samples = ["", "a", String(repeating: "x", count: edge), String(repeating: "x", count: edge + 1)]
        // Real sealed text: base64url.
        samples.append(B64URL.encode(Data((0..<(edge * 2)).map { UInt8($0 % 251) })))
        // Characters of several bytes, and of several scalars, right at the edges of parts.
        for odd in ["é", "€", "😀", "👩‍💻", "🇲🇾"] {
            samples.append(String(repeating: "x", count: edge - 1) + odd + String(repeating: "y", count: edge) + odd + "z")
            samples.append(String(repeating: odd, count: edge + 3))
        }
        for s in samples {
            let parts = RelayCrypto.split(s)
            XCTAssertEqual(parts, oldSplit(s), "\(s.prefix(3))… of \(s.count) characters")
            var p = RelayParts()
            var joined: String?
            for part in parts { joined = p.add("k", part) }
            XCTAssertEqual(joined, s, "joins back")
        }
        // What a 3 MB file seals to.
        let big = B64URL.encode(Data((0..<(4 * 1024 * 1024)).map { UInt8($0 % 251) }))
        var at = CFAbsoluteTimeGetCurrent()
        let now = RelayCrypto.split(big)
        let tookNow = CFAbsoluteTimeGetCurrent() - at
        at = CFAbsoluteTimeGetCurrent()
        let before = oldSplit(big)
        let tookBefore = CFAbsoluteTimeGetCurrent() - at
        XCTAssertEqual(now, before)
        print("RELAY split of \(big.utf8.count / 1024) KB: \(Int(tookBefore * 1000)) ms before, \(Int(tookNow * 1000)) ms now")
        XCTAssertLessThan(tookNow, tookBefore)
    }

    /// A request's room messages open back to the request, and making them for a 3 MB file is quick.
    func testSendMessagesOpenBackToTheRequest() throws {
        let key = SymmetricKey(size: .bits256)
        let file = Data((0..<(3 * 1024 * 1024)).map { UInt8($0 % 253) })
        let req: [String: Any] = ["t": "req", "method": "POST", "path": "/api/projects/p/uploads", "headers": [:] as [String: String], "body": file.base64EncodedString()]
        let at = CFAbsoluteTimeGetCurrent()
        let msgs = try RelayCrypto.sendMessages(key, req, from: "phone", to: "mac", id: "r1")
        print("RELAY 3 MB request made in \(Int((CFAbsoluteTimeGetCurrent() - at) * 1000)) ms, \(msgs.count) parts")
        var p = RelayParts()
        var sealed: String?
        for m in msgs {
            let j = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(m.utf8)) as? [String: String])
            XCTAssertEqual(j["t"], "send")
            XCTAssertEqual(j["to"], "mac")
            XCTAssertEqual(j["id"], "r1")
            sealed = p.add("r1", try XCTUnwrap(j["data"]))
        }
        let plain = try XCTUnwrap(RelayCrypto.open(key, try XCTUnwrap(sealed), from: "phone", to: "mac", id: "r1"))
        let back = try XCTUnwrap(JSONSerialization.jsonObject(with: plain) as? [String: Any])
        XCTAssertEqual(back["body"] as? String, file.base64EncodedString())
    }

    func testPartsSplitAndJoin() {
        let big = String(repeating: "x", count: RelayCrypto.partChars * 2 + 10)
        let parts = RelayCrypto.split(big)
        XCTAssertEqual(parts.count, 3)
        var p = RelayParts()
        XCTAssertNil(p.add("a", parts[0]))
        XCTAssertNil(p.add("a", parts[1]))
        XCTAssertEqual(p.add("a", parts[2]), big)
        XCTAssertNil(p.add("b", parts[1]))
        XCTAssertEqual(p.add("c", "1/1/small"), "small")
    }

    /// Made by Node's zlib.deflateRawSync, as the Mac's encodeAnswer does.
    func testUnpacksADeflatedAnswerFromTheMac() throws {
        let packed = try XCTUnwrap(Data(base64Encoded: "q1bKSM3JyVeyUirPL8pJURglR8lRcpQc/KRSLQA="))
        let said = RelayInbox.unpacked(status: 200, headers: ["content-type": "application/json", "content-encoding": "deflate"], body: packed)
        guard case .answer(let status, let headers, let body) = said else { return XCTFail("not an answer") }
        XCTAssertEqual(status, 200)
        XCTAssertEqual(headers, ["content-type": "application/json"])
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json, ["hello": String(repeating: "world ", count: 200)])
        // Plain answers pass through; a broken one says so instead of hanging.
        XCTAssertEqual(RelayInbox.unpacked(status: 200, headers: [:], body: Data("hi".utf8)), .answer(status: 200, headers: [:], body: Data("hi".utf8)))
        guard case .answer(let bad, _, _) = RelayInbox.unpacked(status: 200, headers: ["content-encoding": "deflate"], body: Data("nope".utf8)) else { return XCTFail() }
        XCTAssertEqual(bad, 502)
    }

    func testReadsASealedDeflatedAnswer() throws {
        let k1 = try RelayCrypto.sharedKey(mine: a, theirs: B64URL.encode(b.publicKey.rawRepresentation))
        let k2 = try RelayCrypto.sharedKey(mine: b, theirs: B64URL.encode(a.publicKey.rawRepresentation))
        let res: [String: Any] = ["t": "res", "status": 200, "headers": ["content-encoding": "deflate"], "body": "q1bKSM3JyVeyUirPL8pJURglR8lRcpQc/KRSLQA="]
        let sealed = try RelayCrypto.seal(k1, JSONSerialization.data(withJSONObject: res), from: "m", to: "p", id: "r1")
        guard case .answer(200, [:], let body) = RelayInbox.read(k2, sealed, from: "m", to: "p", id: "r1") else { return XCTFail() }
        XCTAssertEqual(body.count, 1212)
        let event = try RelayCrypto.seal(k1, Data(#"{"t":"event","what":"changed"}"#.utf8), from: "m", to: "p", id: "e1")
        XCTAssertEqual(RelayInbox.read(k2, event, from: "m", to: "p", id: "e1"), .event("changed"))
    }
}

/// Coming back to the app reconnects at once (P07).
final class RelayReturnTests: XCTestCase {
    func testTheFirstRetryGoesAtOnce() {
        XCTAssertEqual(RelayLink.retryWait(retried: false, backoff: 1), 0)
        XCTAssertEqual(RelayLink.retryWait(retried: true, backoff: 4), 4)
    }

    func testComingBackDropsAConnectionLikelyGone() {
        XCTAssertTrue(RelayLink.dropsOnReturn(holding: true, connected: true, away: 60, age: 100), "away a minute: iOS closed it")
        XCTAssertFalse(RelayLink.dropsOnReturn(holding: true, connected: true, away: 1, age: 100), "a glance away keeps a live one")
        XCTAssertFalse(RelayLink.dropsOnReturn(holding: true, connected: false, away: nil, age: 0.3), "one still being made at launch is left to finish")
        XCTAssertTrue(RelayLink.dropsOnReturn(holding: true, connected: false, away: nil, age: 30), "one stuck for a while")
        XCTAssertTrue(RelayLink.dropsOnReturn(holding: true, connected: false, away: 2, age: 3), "one not through when the app went away")
        XCTAssertFalse(RelayLink.dropsOnReturn(holding: false, connected: false, away: 60, age: 0), "nothing held: just connect")
    }
}
