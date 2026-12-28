import Foundation

// The PR workspace on the phone, mirroring the Mac's (app/src/ui/pr-workspace.tsx, words in app/src/shared/pr-view.ts):
// a pull request's checks, files and reviews. Changes come straight from the task's copy on the Mac, so they show at
// once; checks, reviews and comments come from the host through the Mac (GET /api/prs/:id/details).
// Keep the words and rules here in step with pr-view.ts. What the files say is kept in PRFiles.swift.

/// A CI check on a pull request's latest commit. state: queued, running, pass, fail, skipped or neutral.
struct PrCheck: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    var app: String?
    let state: String
    var startedAt: Double?
    var finishedAt: Double?
    var url: String?
    var summary: String?
    /// A GitHub Actions job: its log can be read and it can be re-run.
    var job: Int?

    var isRunning: Bool { state == "running" || state == "queued" }

    /// "2m 14s", "41s", or "1m 05s…" while it runs.
    func took(now: Double = Date().timeIntervalSince1970 * 1000) -> String {
        guard let startedAt else { return "" }
        let s = max(0, Int((((finishedAt ?? now) - startedAt) / 1000).rounded()))
        let t = s < 60 ? "\(s)s" : "\(s / 60)m \(String(format: "%02d", s % 60))s"
        return finishedAt == nil ? t + "…" : t
    }
}

/// A review. state: approved, changes, commented or dismissed.
struct PrReview: Decodable, Identifiable, Hashable {
    let id: String
    let user: String
    let state: String
    let at: Double
    var body: String?
    var url: String?
}

/// A comment on a line of a file (path, line, side "old" or "new"), or on the whole pull request.
struct PrComment: Decodable, Identifiable, Hashable {
    let id: String
    let user: String
    let body: String
    let at: Double
    var path: String?
    var line: Int?
    var side: String?
    var url: String?
    var outdated: Bool?
}

/// GET /api/prs/:id/details
struct PrDetails: Decodable, Hashable {
    let prId: String
    var body: String?
    var author: String?
    var createdAt: Double?
    var additions: Int?
    var deletions: Int?
    var changedFiles: Int?
    var commits: Int?
    var behindBy: Int?
    var checks: [PrCheck]
    var reviews: [PrReview]
    var comments: [PrComment]
    var error: String?
}

/// One changed file. status: A added, M modified, D deleted, R renamed. patch: the host's diff, for a pull request
/// with no copy on the Mac.
struct ChangeFile: Decodable, Identifiable, Hashable {
    let path: String
    let added: Int
    let removed: Int
    var status: String?
    var from: String?
    var patch: String?
    /// Changes whenever the file's diff may have: a diff loaded for another v is an old one. Missing on older Macs.
    var v: String?
    var binary: Bool?
    /// Generated or very long: read when it's opened.
    var big: Bool?
    var id: String { path }
    var name: String { path.split(separator: "/").last.map(String.init) ?? path }
    var folder: String { path.contains("/") ? String(path[..<path.lastIndex(of: "/")!]) : "" }
}

/// GET /api/prs/:id/changes (source copy or host) and one repo of GET /api/tasks/:id/changes.
struct RepoChanges: Decodable, Hashable {
    var source: String?
    let taskId: String
    let folderName: String
    var branch: String?
    var baseBranch: String
    var files: [ChangeFile]
    var uncommitted: Int?
    var behind: Int?
    var merged: Bool?
    var inPlace: Bool?
}

struct TaskChanges: Decodable, Hashable {
    let taskId: String
    let repos: [RepoChanges]
}

/// One file's unified diff.
struct DiffText: Decodable, Hashable {
    var diff: String
    var binary: Bool?
    var truncated: Bool?
}

/// Every file's diff in one go (GET /api/prs/:id/diffs, /api/tasks/:id/changes/diffs). Binary and big ones are left
/// out, and so is what's past the size asked for.
struct DiffTexts: Decodable {
    struct One: Decodable {
        let path: String
        let diff: String
        var truncated: Bool?
    }
    var files: [One]
}

/// A line of a unified diff, numbered like the Mac's parseUnifiedDiff.
struct DiffLine: Hashable, Identifiable {
    enum Kind { case hunk, add, del, ctx, meta }
    let id: Int
    let kind: Kind
    var oldNo: Int?
    var newNo: Int?
    let text: String
}

enum PRView {
    /// git's header lines come before the first hunk; inside one, "--- x" is a removed "-- x".
    static func parse(_ raw: String) -> [DiffLine] {
        var out: [DiffLine] = []
        var old = 0, new = 0, inHunk = false
        let hunk = try! NSRegularExpression(pattern: #"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@"#)
        for line in raw.components(separatedBy: "\n") {
            if line.hasPrefix("diff --git ") { inHunk = false }
            let ns = line as NSString
            if line.hasPrefix("@@ "), let m = hunk.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) {
                old = Int(ns.substring(with: m.range(at: 1))) ?? 0
                new = Int(ns.substring(with: m.range(at: 2))) ?? 0
                inHunk = true
                out.append(DiffLine(id: out.count, kind: .hunk, text: line))
                continue
            }
            guard inHunk else { continue }
            if line.hasPrefix("+") {
                out.append(DiffLine(id: out.count, kind: .add, newNo: new, text: String(line.dropFirst())))
                new += 1
            } else if line.hasPrefix("-") {
                out.append(DiffLine(id: out.count, kind: .del, oldNo: old, text: String(line.dropFirst())))
                old += 1
            } else if line.hasPrefix(" ") {
                out.append(DiffLine(id: out.count, kind: .ctx, oldNo: old, newNo: new, text: String(line.dropFirst())))
                old += 1
                new += 1
            } else if line.hasPrefix("\\") {
                out.append(DiffLine(id: out.count, kind: .meta, text: line))
            }
        }
        return out
    }

    /// Whether a diff row gets the faint zebra band: unchanged lines at an odd position in the file's list, the same
    /// rule as the Mac's zebraRow in app/src/shared/pr-view.ts, so both stripe the same lines.
    static func zebra(_ l: DiffLine) -> Bool { l.kind == .ctx && l.id % 2 == 1 }

    /// The changed files by folder, folders in path order, as the Mac's fileTree. Previous and next follow it.
    static func groups(_ files: [ChangeFile]) -> [(folder: String, files: [ChangeFile])] {
        Dictionary(grouping: files, by: \.folder).sorted { $0.key < $1.key }.map { (folder: $0.key, files: $0.value) }
    }

    /// A folder's path cut in the middle when it's long: "app/…/third-party", as the Mac's shortDir.
    static func shortDir(_ dir: String, max: Int = 36) -> String {
        let parts = dir.split(separator: "/")
        return dir.count <= max || parts.count < 3 ? dir : "\(parts[0])/…/\(parts[parts.count - 1])"
    }

    /// What a hunk's heading says instead of "@@ -41,7 +41,8 @@": "33 lines unchanged · const PATHS…". Nothing at a
    /// file's start. next: the new line that would follow what came before.
    static func gap(_ heading: String, next: Int) -> String? {
        let hunk = try! NSRegularExpression(pattern: #"^@@ -\d+(?:,\d+)? \+(\d+)(,0)?(?:,\d+)? @@ ?(.*)$"#)
        let ns = heading as NSString
        guard let m = hunk.firstMatch(in: heading, range: NSRange(location: 0, length: ns.length)) else { return nil }
        // A side with no lines is written as the line before it: "+12,0".
        let at = (Int(ns.substring(with: m.range(at: 1))) ?? 0) + (m.range(at: 2).location == NSNotFound ? 0 : 1)
        let n = Swift.max(0, at - next)
        let place = ns.substring(with: m.range(at: 3))
        if n == 0 && next == 1 { return nil }
        return (n > 0 ? "\(n.formatted(.number.locale(Locale(identifier: "en_US")))) line\(n == 1 ? "" : "s") unchanged" : "More") + (place.isEmpty ? "" : " · " + place)
    }

    /// The comments under a diff line: on the new side by its new number, on the old side by its old one.
    static func comments(at l: DiffLine, _ all: [PrComment]) -> [PrComment] {
        if l.kind == .hunk || l.kind == .meta { return [] }
        return all.filter { c in
            guard let line = c.line else { return false }
            return c.side == "old" ? (l.kind == .del && l.oldNo == line) : (l.kind != .del && l.newNo == line)
        }
    }

    /// "1 failed · 2 running · 2 passed", leaving out what's zero.
    static func checkCounts(_ checks: [PrCheck]) -> String {
        func n(_ s: [String]) -> Int { checks.filter { s.contains($0.state) }.count }
        let parts: [(Int, String)] = [(n(["fail"]), "failed"), (n(["running", "queued"]), "running"), (n(["pass"]), "passed"), (n(["skipped", "neutral"]), "skipped")]
        let s = parts.filter { $0.0 > 0 }.map { "\($0.0) \($0.1)" }.joined(separator: " · ")
        return s.isEmpty ? "No checks" : s
    }

    /// Each reviewer's latest say: approved or asked for changes win over later plain comments. tone: ready, fail, wait, quiet.
    static func verdict(_ reviews: [PrReview]) -> (tone: String, text: String) {
        var last: [String: PrReview] = [:]
        var order: [String] = []
        for r in reviews.sorted(by: { $0.at < $1.at }) where r.state != "commented" || last[r.user] == nil {
            if last[r.user] == nil { order.append(r.user) }
            last[r.user] = r
        }
        let said = order.compactMap { last[$0] }
        let changes = said.filter { $0.state == "changes" }.map(\.user)
        let ok = said.filter { $0.state == "approved" }.map(\.user)
        if !changes.isEmpty { return ("fail", "\(changes.joined(separator: ", ")) asked for changes") }
        if !ok.isEmpty { return ("ready", "Approved by \(ok.joined(separator: ", "))") }
        if !said.isEmpty { return ("wait", "Comments, no approval yet") }
        return ("quiet", "No reviews yet")
    }

    /// Most autofix tries a pull request gets in a row, as the Mac's AUTOFIX_TRIES.
    static let autofixTries = 3

    /// The autofix chip on a pull request, as the Mac's autofixLabel: its words, its tone (wait amber with a spinner,
    /// quiet outline, fail red) and the longer reason shown under it.
    static func autofixLabel(_ af: PrAutofix) -> (text: String, tone: String, tip: String?) {
        let of = "try \(af.tries) of \(autofixTries)"
        switch af.state {
        case "fixing":
            let failed = af.failed ?? []
            return ("Autofix · \(of)", "wait", failed.isEmpty ? nil : "Fixing " + failed.joined(separator: ", "))
        case "pushed":
            return ("Autofix pushed a fix · \(of)", "quiet", nil)
        default:
            let after = af.tries >= autofixTries && (af.why ?? "").range(of: #"after \d+ tries"#, options: .regularExpression) != nil
            return (after ? "Autofix stopped after \(af.tries) tries" : "Autofix stopped", "fail", af.why)
        }
    }

    /// Autofix is off for this pull request: in Settings for all of them, or in its own ⋯ menu.
    static func autofixOff(_ pr: PullRequest, setting: Bool?) -> Bool { setting == false || pr.autofixOff == true }

    /// The ⋯ menu's autofix item, as the Mac's.
    static func autofixMenuTitle(_ pr: PullRequest) -> String {
        pr.autofixOff == true ? "Turn on autofix for this PR" : "Turn off autofix for this PR"
    }

    /// What a tap on an "Ask crew" button says to the crew, in the Mac's words (pr-workspace.tsx).
    enum Ask {
        static func merge(_ pr: PullRequest) -> String { "Merge \(pr.label) (\(pr.url))." }
        static func close(_ pr: PullRequest) -> String { "Close \(pr.label) without merging (\(pr.url))." }
        static func fix(_ pr: PullRequest, _ check: PrCheck?, failing: [PrCheck]) -> String {
            if let check { return "The check \"\(check.name)\" failed on \(pr.label). Read its log, fix it and push." }
            return "Checks are failing on \(pr.label)\(failing.isEmpty ? "" : ": " + failing.map(\.name).joined(separator: ", ")). Fix them and push."
        }
        static func conflicts(_ pr: PullRequest, base: String) -> String { "\(pr.label) has conflicts with \(base). Update it from \(base), sort out the conflicts and push." }
        static func update(_ pr: PullRequest, base: String) -> String { "Update \(pr.label) from \(base) and push." }
        static func answer(_ pr: PullRequest, user: String, body: String?, path: String? = nil, line: Int? = nil) -> String {
            let at = path.map { " (\($0)\(line.map { ":\($0)" } ?? ""))" } ?? ""
            let said = (body ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(400)
            return "Answer \(user)'s review on \(pr.label)\(at): \"\(said)\". Make the change if it's right, and reply on the pull request either way."
        }
        static func openPr(folder: String) -> String { "Open a pull request for your changes in \(folder)." }
    }
}
