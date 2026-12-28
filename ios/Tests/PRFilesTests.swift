import SwiftUI
import XCTest
@testable import Surfers

/// A pull request's files on the phone (PRFiles.swift): all read when it opens, never an old diff as if it were current,
/// and what one file's page shows. The Mac's test/pr-files.test.ts checks the same rules there.
@MainActor
final class PRFilesTests: XCTestCase {
    /// A pull request whose files can change, and whose answers can be held back.
    private final class Fake {
        var files: [ChangeFile]
        var asked: [String] = []
        var hold = false
        var fails = false
        var noAll = false
        var leaveOut: Set<String> = []
        init(_ files: [ChangeFile]) { self.files = files }

        func wait() async throws {
            while hold { try? await Task.sleep(for: .milliseconds(5)) }
            if fails { throw URLError(.timedOut) }
        }
        func words(_ path: String) -> String { "@@ -0,0 +1 @@\n+\(path) v\(files.first { $0.path == path }?.v ?? "")" }

        @MainActor var store: PRFiles {
            PRFiles(.init(
                list: { [self] in asked.append("list"); let now = files; try await wait(); return RepoChanges(source: "copy", taskId: "t", folderName: "app", baseBranch: "main", files: now) },
                file: { [self] path in asked.append(path); let now = words(path); try await wait(); return DiffText(diff: now) },
                all: { [self] in
                    asked.append("all")
                    let now = files.filter { $0.binary != true && $0.big != true && !leaveOut.contains($0.path) }.map { DiffTexts.One(path: $0.path, diff: words($0.path)) }
                    try await wait()
                    if noAll { throw URLError(.fileDoesNotExist) }
                    return DiffTexts(files: now)
                }))
        }
    }

    private func file(_ path: String, _ v: String? = "1", binary: Bool? = nil, big: Bool? = nil) -> ChangeFile {
        ChangeFile(path: path, added: 1, removed: 0, status: "M", v: v, binary: binary, big: big)
    }
    private func until(_ what: String, _ ok: () -> Bool) async throws {
        for _ in 0..<400 where !ok() { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(ok(), what)
    }
    private func says(_ s: PRFiles, _ path: String) -> String? { s.diffs[path]?.rows.first?.text }

    func testReadsEveryFileInOneGoAndThenAsksNothing() async throws {
        let f = Fake(["b/two.ts", "a.ts", "b/one.ts", "c.ts", "d.ts"].map { file($0) })
        let s = f.store
        s.sync("1")
        try await until("all here") { s.diffs.count == 5 }
        XCTAssertEqual(f.asked, ["list", "all"])
        XCTAssertEqual(s.ordered.map(\.path), ["a.ts", "c.ts", "d.ts", "b/two.ts", "b/one.ts"], "in the list's order")
        for x in s.ordered { s.open(x.path); XCTAssertEqual(says(s, x.path), "\(x.path) v1") }
        s.sync("1")
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(f.asked, ["list", "all"])
    }

    func testABinaryOneIsNeverAskedForAndABigOneWhenItIsOpened() async throws {
        let f = Fake([file("a.ts"), file("b.ts"), file("c.ts"), file("d.ts"), file("logo.png", binary: true), file("yarn.lock", big: true)])
        let s = f.store
        s.sync("1")
        try await until("the small ones") { s.diffs["a.ts"] != nil }
        XCTAssertEqual(s.diffs["logo.png"]?.binary, true)
        XCTAssertNil(s.diffs["yarn.lock"])
        s.open("yarn.lock")
        try await until("the big one") { self.says(s, "yarn.lock") == "yarn.lock v1" }
        XCTAssertEqual(f.asked, ["list", "all", "yarn.lock"])
    }

    func testAnOldDiffIsMarkedUntilTheNewOneIsHere() async throws {
        let f = Fake([file("a.ts"), file("b.ts"), file("c.ts"), file("d.ts")])
        let s = f.store
        s.sync("1")
        try await until("all here") { s.diffs.count == 4 }
        s.showing = "a.ts"
        XCTAssertFalse(s.isOld("a.ts"))
        f.files[0] = file("a.ts", "2")
        f.hold = true
        s.sync("2")
        XCTAssertTrue(s.isOld("a.ts") && s.isOld("b.ts"), "nothing counts as current until the list says so")
        f.hold = false
        try await until("the new one") { self.says(s, "a.ts") == "a.ts v2" }
        XCTAssertFalse(s.isOld("a.ts") || s.isOld("b.ts"))
        XCTAssertEqual(f.asked, ["list", "all", "list", "a.ts"], "only the one that changed was read again")
    }

    func testStaysMarkedWhenTheLookFails() async throws {
        let f = Fake([file("a.ts")])
        let s = f.store
        s.sync("1")
        try await until("here") { s.diffs["a.ts"] != nil }
        f.fails = true
        s.sync("2")
        try await until("says so") { s.error != nil }
        XCTAssertTrue(s.isOld("a.ts"))
        f.fails = false
        await s.refresh().value
        XCTAssertNil(s.error)
        XCTAssertFalse(s.isOld("a.ts"))
    }

    func testAnOlderMacIsAskedOneFileAtATimeAndEveryLookReadsAgain() async throws {
        let f = Fake([file("a.ts", nil), file("b.ts", nil), file("c.ts", nil), file("d.ts", nil)])
        f.noAll = true
        let s = f.store
        s.sync("1")
        try await until("asked for all") { f.asked.contains("all") }
        s.showing = "b.ts"
        s.open("b.ts")
        try await until("b on its own") { s.diffs["b.ts"] != nil }
        await s.refresh().value
        try await until("b again") { f.asked.filter { $0 == "b.ts" }.count == 2 && s.diffs["b.ts"] != nil }
        XCTAssertEqual(f.asked.filter { $0 == "all" }.count, 1)
    }

    func testRowsSayWhatIsBetweenThePartsAndWhatIsAllNew() {
        let rows = DiffRow.rows("@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -40 +40 @@ func x() {\n-c\n+C\n\\ No newline at end of file")
        XCTAssertEqual(rows.map(\.text), ["a", "b", "B", "37 lines unchanged · func x() {", "c", "C", "No line break at the end of the file"])
        XCTAssertNil(DiffRow.whole(rows))
        XCTAssertEqual(DiffRow.whole(DiffRow.rows("@@ -0,0 +1,2 @@\n+a\n+b")), .add)
        XCTAssertEqual(DiffRow.whole(DiffRow.rows("@@ -1,2 +0,0 @@\n-a\n-b")), .del)
        XCTAssertEqual(PRView.shortDir("app/src/server/integrations/third-party-providers"), "app/…/third-party-providers")
        XCTAssertEqual(PRView.shortDir("app/src/server"), "app/src/server")
    }

    /// A file's page in a real window: the first lines, then with your place kept. TEST_RUNNER_SURFERS_SHOTS=<dir> saves it.
    func testAFileOpensWhereYouLeftIt() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let long = "@@ -0,0 +1,600 @@\n" + (1...600).map { "+const line\($0) = 'a value that is long enough to wrap on a phone, more than once';" }.joined(separator: "\n")
        let edit = FileRowCentreTests.patch
        let list = [ChangeFile(path: "app/src/ui/ui.tsx", added: 5, removed: 4, status: "M", v: "1"), ChangeFile(path: "app/src/ui/values.ts", added: 600, removed: 0, status: "A", v: "1")]
        let s = PRFiles(.init(list: { RepoChanges(source: "copy", taskId: "t", folderName: "surfers", baseBranch: "main", files: list) }, file: { DiffText(diff: $0.hasSuffix("ui.tsx") ? edit : long) }, all: { DiffTexts(files: []) }))
        s.sync("1")
        try await until("both here") { s.diffs.count == 2 }
        let shots = ProcessInfo.processInfo.environment["SURFERS_SHOTS"]
        let note = PrComment(id: "1", user: "miatan", body: "Ten minutes is long for a sign-in window. Could it close itself after two?", at: 0, path: "app/src/ui/ui.tsx", line: 45, side: "new")
        s.places["app/src/ui/values.ts"] = 300
        for style in [UIUserInterfaceStyle.light, .dark] {
            for path in list.map(\.path) {
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { FileDiffView(files: s, path: path, comments: [note], ask: { _ in }) }.environment(AppStore()))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .milliseconds(900))
                let scroll = try XCTUnwrap(Self.scroll(in: w))
                if path.hasSuffix("values.ts") { XCTAssertGreaterThan(scroll.contentOffset.y, 3000, "opens at line 300") } else { XCTAssertLessThan(scroll.contentOffset.y, 5, "opens at its top") }
                if let shots, !shots.isEmpty {
                    let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                    try? image.pngData()?.write(to: URL(fileURLWithPath: shots).appendingPathComponent("diff-\(path.hasSuffix("values.ts") ? "new" : "edit")-\(style == .dark ? "dark" : "light").png"))
                }
                // Scrolled on, and left: that's the place kept.
                if path.hasSuffix("values.ts") {
                    let was = try XCTUnwrap(s.places[path])
                    try await Self.drag(scroll, by: 1500)
                    if style == .dark {
                        try await Self.drag(scroll, by: -scroll.contentOffset.y - scroll.adjustedContentInset.top)
                        XCTAssertLessThan(scroll.contentOffset.y, 5, "back at the top, and it stays there")
                    }
                    w.rootViewController = UIViewController()
                    try await until("the place is kept") { style == .dark ? (s.places[path] ?? 300) < 2 : (s.places[path] ?? 0) > was + 20 }
                    s.places[path] = 300
                }
                w.isHidden = true
            }
        }
    }

    /// Like a finger: SwiftUI only takes note of the line at the top while someone drags.
    private static func drag(_ s: UIScrollView, by: CGFloat) async throws {
        s.delegate?.scrollViewWillBeginDragging?(s)
        for _ in 1...5 {
            s.setContentOffset(CGPoint(x: 0, y: s.contentOffset.y + by / 5), animated: false)
            s.delegate?.scrollViewDidScroll?(s)
            try await Task.sleep(for: .milliseconds(16))
        }
        s.delegate?.scrollViewDidEndDragging?(s, willDecelerate: false)
        try await Task.sleep(for: .milliseconds(200))
    }

    private static func scroll(in v: UIView) -> UIScrollView? {
        if let s = v as? UIScrollView, s.contentSize.height > 200 { return s }
        for x in v.subviews { if let s = scroll(in: x) { return s } }
        return nil
    }
}
