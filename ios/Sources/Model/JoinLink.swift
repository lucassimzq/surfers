import Foundation

/// The QR code in the Mac's Setup: `https://<relay>/join#c=<code>`, whose page opens `surfers://join?c=<code>`. The
/// phone claims the code with POST /v1/pair/claim and joins the Mac's account at once (docs/relay-api.md).
enum JoinLink {
    /// The relay makes 32 base64url characters. A little either way is let through, so a longer code later still works.
    static let lengths = 20...64

    /// The code in a join link, or nil for any other link (sign-in callbacks also come back on surfers://).
    static func code(from url: URL) -> String? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let found: String?
        switch parts.scheme?.lowercased() {
        case "surfers":
            guard parts.host?.lowercased() == "join" else { return nil }
            found = value("c", in: parts.percentEncodedQuery) ?? value("c", in: parts.percentEncodedFragment)
        case "https", "http":
            // The relay's own page, if it ever reaches the app: the code is after the #, so it never reaches a server.
            guard parts.path.split(separator: "/").last == "join" else { return nil }
            found = value("c", in: parts.percentEncodedFragment) ?? value("c", in: parts.percentEncodedQuery)
        default:
            return nil
        }
        guard let code = found, valid(code) else { return nil }
        return code
    }

    /// Base64url only, and about the right length.
    static func valid(_ code: String) -> Bool {
        lengths.contains(code.count) && code.unicodeScalars.allSatisfy { s in
            s.isASCII && (CharacterSet.alphanumerics.contains(s) || s == "-" || s == "_")
        }
    }

    /// "c=abc&x=1": the value of one name, from a query or a fragment written like one.
    private static func value(_ name: String, in text: String?) -> String? {
        guard let text else { return nil }
        for pair in text.split(separator: "&") {
            let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            if kv.count == 2, kv[0] == name { return String(kv[1]).removingPercentEncoding }
        }
        return nil
    }
}
