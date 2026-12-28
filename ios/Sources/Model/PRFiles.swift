import Foundation
import Observation

/// A pull request's files on the phone, as the Mac's pr-files.ts: opening it reads the list and then every file's diff
/// in one go, so going from file to file never waits. Binary files are never asked for; generated and very long ones
/// come when they are opened.
///
/// A diff is current only while its v is the one in the newest list. From the moment something may have changed until
/// the new one is here, it is marked old (isOld). All of it goes with the page that made it.
@MainActor @Observable
final class PRFiles {
    struct Source {
        var list: @MainActor () async throws -> RepoChanges
        var file: @MainActor (String) async throws -> DiffText
        var all: @MainActor () async throws -> DiffTexts
    }

    /// A file's diff, ready to draw.
    struct Diff: Equatable {
        let v: String
        var rows: [DiffRow] = []
        var binary = false
        var truncated = false
    }

    private(set) var list: RepoChanges?
    /// Why the newest look failed. What shows is from the look before.
    private(set) var error: String?
    private(set) var diffs: [String: Diff] = [:]
    /// Why a file couldn't be read.
    private(set) var failed: [String: String] = [:]
    /// Something changed (a push, a commit), and the new list isn't here yet.
    private(set) var suspect = false
    /// The line at the top of each file you left, so coming back is where you were.
    @ObservationIgnored var places: [String: Int] = [:]

    @ObservationIgnored private let source: Source
    @ObservationIgnored private var sig: String?
    /// What each file's diff is being asked for as, in the read of everything; and the ones being read on their own.
    @ObservationIgnored private var asking: [String: String] = [:]
    @ObservationIgnored private var opening: Set<String> = []
    /// Not in the read of everything (too much in all), by v.
    @ObservationIgnored private var later: [String: String] = [:]
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var again = false
    /// A Mac from before this can only send one file at a time.
    @ObservationIgnored private var oneByOne = false

    /// The most text one read of everything asks for: about 80 KB on the way, since the Mac packs it.
    static let most = 600_000

    init(_ source: Source) { self.source = source }

    /// The files by folder, as the page lists them, and in one row, which previous and next follow.
    private(set) var groups: [(folder: String, files: [ChangeFile])] = []
    private(set) var ordered: [ChangeFile] = []
    /// The file on screen: read again as soon as the list says it changed.
    @ObservationIgnored var showing: String?

    /// A pull request's files, from its task's copy on the Mac, or from the host once the copy is gone.
    convenience init(pr id: String, store: AppStore) {
        self.init(Source(
            list: { try await Self.api(store).get("/api/prs/\(id)/changes") },
            file: { try await Self.api(store).get("/api/prs/\(id)/file?" + MacAPI.query(["path": $0])) },
            all: { try await Self.api(store).get("/api/prs/\(id)/diffs?max=\(Self.most)") }))
    }

    /// Work in a task's copy that no pull request has yet.
    convenience init(task id: String, repo: RepoChanges, store: AppStore) {
        let folder = repo.folderName
        self.init(Source(
            list: {
                let all: TaskChanges = try await Self.api(store).get("/api/tasks/\(id)/changes")
                if let now = all.repos.first(where: { $0.folderName == folder }) { return now }
                var none = repo
                none.files = []
                return none
            },
            file: { try await Self.api(store).get("/api/tasks/\(id)/changes/file?" + MacAPI.query(["folder": folder, "path": $0])) },
            all: { try await Self.api(store).get("/api/tasks/\(id)/changes/diffs?" + MacAPI.query(["folder": folder, "max": "\(Self.most)"])) }))
    }

    private static func api(_ store: AppStore) throws -> MacAPI {
        guard let api = store.api else { throw URLError(.notConnectedToInternet) }
        return api
    }

    /// Looks at the list when what it depends on is new, and the first time.
    func sync(_ sig: String) {
        if sig == self.sig && (reading != nil || list != nil) { return }
        self.sig = sig
        refresh(suspect: list != nil)
    }

    /// Reads the list again. suspect: something is known to have changed, so what shows is marked until it's here.
    @discardableResult
    func refresh(suspect: Bool = false) -> Task<Void, Never> {
        if suspect && !self.suspect { self.suspect = true }
        if let reading {
            // That look may have begun before the change.
            if suspect { again = true }
            return reading
        }
        // Its own task, not the page's: opening a file covers the page, which would stop it halfway.
        let t = Task { [weak self] () -> Void in await self?.look() }
        reading = t
        return t
    }

    private func look() async {
        defer { reading = nil }
        repeat {
            again = false
            do {
                let new = try await source.list()
                error = nil
                if !again && suspect { suspect = false }
                take(new)
            } catch {
                self.error = MacAPI.why(error)
                return
            }
        } while again
    }

    private func take(_ new: RepoChanges) {
        // An older Mac doesn't say which files changed, so each one is read again.
        if new.source != "host", new.files.contains(where: { $0.v == nil }) { diffs = [:] } else if new == list { return }
        list = new
        groups = PRView.groups(new.files)
        ordered = groups.flatMap(\.files)
        let v = Dictionary(new.files.map { ($0.path, $0.v ?? "") }, uniquingKeysWith: { a, _ in a })
        diffs = diffs.filter { v[$0.key] != nil }
        later = later.filter { v[$0.key] == $0.value }
        failed = [:]
        if new.source == "host" {
            for f in new.files { diffs[f.path] = Diff(v: "", rows: DiffRow.rows(f.patch ?? ""), binary: f.binary == true || (f.patch == nil && f.added + f.removed == 0 && f.status != "R")) }
            return
        }
        for f in new.files where f.binary == true { diffs[f.path] = Diff(v: f.v ?? "", binary: true) }
        let need = new.files.filter { missing($0) && $0.big != true && later[$0.path] != ($0.v ?? "") && asking[$0.path] != ($0.v ?? "") }
        if !oneByOne && need.count > 3 { every(need) } else if !oneByOne { need.forEach { open($0.path) } }
        if let showing { open(showing) }
    }

    func file(_ path: String) -> ChangeFile? { ordered.first { $0.path == path } }
    private func missing(_ f: ChangeFile) -> Bool { diffs[f.path]?.v != (f.v ?? "") }

    private func every(_ need: [ChangeFile]) {
        for f in need { asking[f.path] = f.v ?? "" }
        Task { [weak self, source] in
            let got = try? await source.all()
            // Turned into rows off the main thread: a large pull request has thousands of lines.
            let rows = await Task.detached(priority: .userInitiated) { (got?.files ?? []).map { (one: $0, rows: DiffRow.rows($0.diff)) } }.value
            guard let self else { return }
            if got == nil { self.oneByOne = true }
            var ready = self.diffs
            for f in need where self.asking[f.path] == (f.v ?? "") { self.asking[f.path] = nil }
            for (one, lines) in rows {
                guard let f = need.first(where: { $0.path == one.path }), let now = self.file(one.path), self.missing(now) else { continue }
                ready[one.path] = Diff(v: f.v ?? "", rows: lines, truncated: one.truncated == true)
            }
            for f in need where ready[f.path]?.v != (f.v ?? "") { self.later[f.path] = f.v ?? "" }
            self.diffs = ready
        }
    }

    /// Reads one file when it isn't here: opened before the rest came, a big one, or one that didn't fit.
    func open(_ path: String) {
        guard let f = file(path), missing(f), list?.source != "host", !opening.contains(path) else { return }
        let v = f.v ?? ""
        opening.insert(path)
        failed[path] = nil
        Task { [weak self, source] in
            do {
                let text = try await source.file(path)
                let rows = await Task.detached(priority: .userInitiated) { DiffRow.rows(text.diff) }.value
                guard let self else { return }
                self.opening.remove(path)
                self.diffs[path] = Diff(v: v, rows: rows, binary: text.binary == true, truncated: text.truncated == true)
                // It changed while this one was on its way.
                if let now = self.file(path), self.missing(now) { self.open(path) }
            } catch {
                guard let self else { return }
                self.opening.remove(path)
                self.failed[path] = MacAPI.why(error)
            }
        }
    }

    /// Whether what shows for a file may no longer be its diff.
    func isOld(_ path: String) -> Bool {
        guard let d = diffs[path] else { return false }
        return suspect || d.v != (file(path)?.v ?? "")
    }
}

/// A row of a diff as it is drawn: a line of code, or the words between two parts of the file.
struct DiffRow: Equatable, Identifiable {
    enum Kind { case line, gap }
    let line: DiffLine
    let kind: Kind
    let text: String
    var id: Int { line.id }

    /// A diff's rows: the lines, "33 lines unchanged" instead of git's "@@" headings, and git's note on a missing last
    /// line break in plain words.
    nonisolated static func rows(_ raw: String) -> [DiffRow] {
        var next = 1
        return PRView.parse(raw).compactMap { l in
            switch l.kind {
            case .hunk:
                let words = PRView.gap(l.text, next: next)
                return words.map { DiffRow(line: l, kind: .gap, text: $0) }
            case .meta:
                return DiffRow(line: l, kind: .gap, text: "No line break at the end of the file")
            case .add, .del, .ctx:
                if let n = l.newNo { next = n + 1 }
                return DiffRow(line: l, kind: .line, text: l.text)
            }
        }
    }

    /// All added or all removed: plain code with an edge, not a wall of one colour.
    nonisolated static func whole(_ rows: [DiffRow]) -> DiffLine.Kind? {
        let lines = rows.filter { $0.kind == .line }
        guard let first = lines.first?.line.kind, first != .ctx, lines.allSatisfy({ $0.line.kind == first }) else { return nil }
        return first
    }
}
