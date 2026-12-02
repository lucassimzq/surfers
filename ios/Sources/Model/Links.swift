import Foundation

/// Links in agent messages, the same rules as the Mac (app/src/shared/links.ts).
enum Links {
    /// "repo #12" for a GitHub or Bitbucket pull request or issue link, "repo !12" for a GitLab merge request. Nil for any other link.
    static func short(_ href: String) -> String? {
        guard let u = URL(string: href), let host0 = u.host else { return nil }
        let host = host0.hasPrefix("www.") ? String(host0.dropFirst(4)) : host0
        let parts = u.path.split(separator: "/").map(String.init)
        let num = { (s: String) in !s.isEmpty && s.allSatisfy(\.isNumber) }
        if host == "github.com", parts.count >= 4, parts[2] == "pull" || parts[2] == "issues", num(parts[3]) { return "\(parts[1]) #\(parts[3])" }
        if host == "bitbucket.org", parts.count >= 4, parts[2] == "pull-requests" || parts[2] == "issues", num(parts[3]) { return "\(parts[1]) #\(parts[3])" }
        if let dash = parts.firstIndex(of: "-"), dash >= 1, parts.count > dash + 2, num(parts[dash + 2]), parts[dash + 1] == "merge_requests" || parts[dash + 1] == "issues" {
            return "\(parts[dash - 1]) \(parts[dash + 1] == "issues" ? "#" : "!")\(parts[dash + 2])"
        }
        return nil
    }

    private static let bare = try! NSRegularExpression(pattern: #"(?<![\(\[<])https?://[^\s<>()\[\]`]+"#)

    /// Turns bare web addresses into Markdown links so they can be tapped, with short names for PR and issue links.
    /// Leaves inline code and links that are already written as links alone.
    static func linkify(_ text: String) -> String {
        guard text.contains("http") else { return text }
        let pieces = text.components(separatedBy: "`")
        return pieces.enumerated().map { i, piece in
            i % 2 == 1 ? piece : linkifyPlain(piece)
        }.joined(separator: "`")
    }

    private static func linkifyPlain(_ s: String) -> String {
        let ns = s as NSString
        var out = ""
        var last = 0
        for m in bare.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            var url = ns.substring(with: m.range)
            // A full stop or comma after the address belongs to the sentence.
            while let c = url.last, ".,;:!?'\"".contains(c) { url.removeLast() }
            let end = m.range.location + (url as NSString).length
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            let label = (short(url) ?? url).replacingOccurrences(of: "[", with: "\\[").replacingOccurrences(of: "]", with: "\\]")
            out += "[\(label)](\(url))"
            last = end
        }
        out += ns.substring(from: last)
        return out
    }
}
