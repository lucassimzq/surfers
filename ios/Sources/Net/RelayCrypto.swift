import CryptoKit
import Foundation

/// base64url without padding, as the relay and the Mac write keys and sealed messages.
enum B64URL {
    static func encode(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func decode(_ s: String) -> Data? {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.count % 4 != 0 { t += "=" }
        return Data(base64Encoded: t)
    }
}

/// Sealing messages between your devices, so the relay passes them along without reading them. The Mac does the same
/// in app/src/server/relay-crypto.ts (contract: docs/relay-api.md in the Mac repo, "What the apps put inside data").
enum RelayCrypto {
    /// Sealed text longer than this goes in several room messages (the room takes 512 KB at most).
    static let partChars = 256 * 1024

    struct BadKey: Error {}

    /// The key this phone shares with one device: X25519, then HKDF-SHA256. The Mac gets the same key from its side.
    static func sharedKey(mine: Curve25519.KeyAgreement.PrivateKey, theirs: String) throws -> SymmetricKey {
        guard let raw = B64URL.decode(theirs), raw.count == 32 else { throw BadKey() }
        let secret = try mine.sharedSecretFromKeyAgreement(with: Curve25519.KeyAgreement.PublicKey(rawRepresentation: raw))
        let me = mine.publicKey.rawRepresentation
        let info = me.lexicographicallyPrecedes(raw) ? me + raw : raw + me
        return secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("ao-relay-v1".utf8), sharedInfo: info, outputByteCount: 32)
    }

    /// Ties a message to who sent it, who it's for and its id, so the relay can't bounce it back or relabel it.
    private static func aad(_ from: String, _ to: String, _ id: String) -> Data {
        Data("ao1\n\(from)\n\(to)\n\(id)".utf8)
    }

    /// base64url(nonce ‖ ciphertext ‖ tag).
    static func seal(_ key: SymmetricKey, _ plain: Data, from: String, to: String, id: String) throws -> String {
        B64URL.encode(try ChaChaPoly.seal(plain, using: key, authenticating: aad(from, to, id)).combined)
    }

    /// The message, or nil when it wasn't sealed with this key for this sender, receiver and id.
    static func open(_ key: SymmetricKey, _ sealed: String, from: String, to: String, id: String) -> Data? {
        guard let d = B64URL.decode(sealed), d.count >= 28, let box = try? ChaChaPoly.SealedBox(combined: d) else { return nil }
        return try? ChaChaPoly.open(box, using: key, authenticating: aad(from, to, id))
    }

    /// Room messages for one sealed text: "<part>/<parts>/<text>", counting from 1, `partChars` characters a part.
    /// Sealed text is base64url, so each character is one byte: it is cut by byte offsets. Turning a 3 MB upload into
    /// an array of characters to cut it held the main thread for 273 ms. Any other text is cut by characters, as before.
    static func split(_ sealed: String) -> [String] {
        let bytes = sealed.utf8
        let ascii = bytes.allSatisfy { $0 < 0x80 }
        let count = ascii ? bytes.count : sealed.count
        let n = max(1, (count + partChars - 1) / partChars)
        var out: [String] = []
        out.reserveCapacity(n)
        var from = sealed.startIndex
        for i in 0..<n {
            let to = ascii
                ? bytes.index(from, offsetBy: partChars, limitedBy: sealed.endIndex) ?? sealed.endIndex
                : sealed.index(from, offsetBy: partChars, limitedBy: sealed.endIndex) ?? sealed.endIndex
            out.append("\(i + 1)/\(n)/" + sealed[from..<to])
            from = to
        }
        return out
    }

    /// The room messages that carry one sealed request to a device: sealed, then split, each wrapped as a "send".
    /// Pure, so a big one (a file being attached, up to 30 MB) is made off the main thread.
    static func sendMessages(_ key: SymmetricKey, _ inside: [String: Any], from: String, to: String, id: String) throws -> [String] {
        let sealed = try seal(key, try JSONSerialization.data(withJSONObject: inside), from: from, to: to, id: id)
        return try split(sealed).map { part in
            String(decoding: try JSONSerialization.data(withJSONObject: ["t": "send", "to": to, "id": id, "data": part]), as: UTF8.self)
        }
    }

    /// Bodies bigger than this are sealed, encoded and split off the main thread.
    static let bigBody = 64 * 1024
}

/// Puts parts back together, in the order they arrive.
struct RelayParts {
    private var open: [String: (chunks: [String], n: Int)] = [:]

    /// The whole sealed text once the last part is in, else nil. Drops anything malformed.
    mutating func add(_ key: String, _ data: String) -> String? {
        let bits = data.split(separator: "/", maxSplits: 2, omittingEmptySubsequences: false)
        guard bits.count == 3, let i = Int(bits[0]), let n = Int(bits[1]), n >= 1, i >= 1, i <= n, n <= 200 else { return nil }
        let text = String(bits[2])
        if n == 1 { return text }
        if i == 1 { open[key] = ([], n) }
        guard var p = open[key], p.n == n, p.chunks.count == i - 1 else {
            open[key] = nil
            return nil
        }
        p.chunks.append(text)
        if p.chunks.count < n {
            open[key] = p
            return nil
        }
        open[key] = nil
        return p.chunks.joined()
    }
}

/// What one sealed message from the Mac says. Pure, so a big answer (the whole state, megabytes) can be opened,
/// read and unpacked off the main thread, where it used to hold the screen for a fifth of a second.
enum RelayInbox {
    enum Said: Sendable, Equatable {
        case event(String)
        case answer(status: Int, headers: [String: String], body: Data)
        /// A sandbox screen's stream (sbx_opened, sbx_data, sbx_closed), as JSON.
        case screen(Data)
        /// A reply being written in the chat this phone has open (LiveReply).
        case live(LiveWords)
    }

    /// Sealed text longer than this is opened off the main thread. Small ones stay in order on it.
    static let bigChars = 64 * 1024

    static func read(_ key: SymmetricKey, _ sealed: String, from: String, to: String, id: String) -> Said? {
        guard let plain = RelayCrypto.open(key, sealed, from: from, to: to, id: id),
              let j = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any] else { return nil }
        if j["t"] as? String == "event", let what = j["what"] as? String { return .event(what) }
        if (j["t"] as? String)?.hasPrefix("sbx_") == true { return .screen(plain) }
        if j["t"] as? String == "live" { return (j["ev"] as? [String: Any]).flatMap(LiveWords.init).map { .live($0) } }
        guard j["t"] as? String == "res" else { return nil }
        let status = j["status"] as? Int ?? 0
        let headers = j["headers"] as? [String: String] ?? [:]
        let body = (j["body"] as? String).flatMap { Data(base64Encoded: $0) } ?? Data()
        return unpacked(status: status, headers: headers, body: body)
    }

    /// The Mac deflates big answers when asked (accept-encoding: deflate). Raw DEFLATE, which Apple calls zlib.
    static func unpacked(status: Int, headers: [String: String], body: Data) -> Said {
        guard headers["content-encoding"]?.lowercased() == "deflate" else { return .answer(status: status, headers: headers, body: body) }
        var rest = headers
        rest["content-encoding"] = nil
        guard let plain = try? (body as NSData).decompressed(using: .zlib) as Data else {
            return .answer(status: 502, headers: rest, body: Data(#"{"error":"Couldn't unpack your computer's answer. Try again."}"#.utf8))
        }
        return .answer(status: status, headers: rest, body: plain)
    }
}

/// What the Mac says of a reply being written in the chat this phone has open (app/src/server/phone-live.ts).
struct LiveWords: Equatable, Sendable {
    /// The page being written for a card. `id`: where to read it so far (/api/pages/writing/<id>).
    struct Page: Equatable, Sendable {
        let title: String
        var id: String? = nil
    }

    enum What: Equatable, Sendable {
        /// More words, from `at` on: UTF-16 units into this text, 0 for a new one. `saved`: the message it became.
        case words(at: Int, add: String, saved: String?)
        /// It became a step's note, or the turn ended without it.
        case gone
        /// Nil: the page is written, or was dropped.
        case page(Page?)
    }

    /// "lead:<crew member>" or "task:<task>".
    let key: String
    let turn: String
    let what: What

    init(key: String, turn: String, what: What) {
        self.key = key
        self.turn = turn
        self.what = what
    }

    init?(_ j: [String: Any]) {
        guard let key = j["key"] as? String, let turn = j["turn"] as? String else { return nil }
        self.key = key
        self.turn = turn
        if j.keys.contains("page") {
            let p = j["page"] as? [String: Any]
            what = .page(p.map { Page(title: $0["title"] as? String ?? "", id: $0["id"] as? String) })
        } else if j["clear"] as? Bool == true {
            what = .gone
        } else if let at = j["at"] as? Int, let add = j["add"] as? String {
            what = .words(at: at, add: add, saved: j["replacedBy"] as? String)
        } else {
            return nil
        }
    }

    /// A chat on the phone ("p:<crew member>", "t:<task>") as the Mac names it. Nil: nothing is written live there.
    static func key(of chat: String) -> String? {
        if chat.hasPrefix("p:") { return "lead:" + chat.dropFirst(2) }
        if chat.hasPrefix("t:") { return "task:" + chat.dropFirst(2) }
        return nil
    }
}
