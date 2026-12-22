import XCTest
@testable import Surfers

/// Crews and Projects: which list a crew is in, the order of a project's jobs, and the Projects list's lines
/// (the Mac's app/test/spaces.test.ts, kept in step).
@MainActor
final class SpacesTests: XCTestCase {
    private func bot(_ id: String, git: Bool = false, at: Double = 0) throws -> Project {
        let folders = git ? #"[{"path":"/code/\#(id)","name":"\#(id)","isGit":true}]"# : #"[{"path":"/notes","name":"notes","isGit":false}]"#
        return try JSONDecoder().decode(Project.self, from: Data(#"{"id":"\#(id)","name":"\#(id)","face":"a","lastActivity":\#(at),"lastLine":"","leadBusy":false,"folders":\#(folders)}"#.utf8))
    }

    private func job(_ id: String, _ status: String, created: Double, updated: Double, project: String = "p") throws -> AgentTask {
        try JSONDecoder().decode(AgentTask.self, from: Data(#"{"id":"\#(id)","projectId":"\#(project)","title":"\#(id)","brief":"","model":"","effort":"medium","status":"\#(status)","busy":false,"line":"","createdAt":\#(created),"updatedAt":\#(updated)}"#.utf8))
    }

    func testACrewWithARepoIsAProjectAndGroupsAreCrews() throws {
        let chat = try bot("movie"), code = try bot("surfers", git: true)
        XCTAssertEqual(Spaces.of(chat), .crews)
        XCTAssertEqual(Spaces.of(code), .projects)
        XCTAssertEqual(Spaces.of(nil), .crews)
        let group = try JSONDecoder().decode(ChatGroup.self, from: Data(#"{"id":"g","name":"Trip","members":["movie","surfers"],"createdAt":0,"lastActivity":5,"lastLine":""}"#.utf8))
        let rows: [SideRow] = [.group(group), .bot(code), .bot(chat)]
        XCTAssertEqual(Spaces.rows(rows, in: .crews).map(\.id), ["g", "movie"])
        XCTAssertEqual(Spaces.rows(rows, in: .projects).map(\.id), ["surfers"])
    }

    func testOpenJobsAreNeedsYouThenWorkingThenReady() throws {
        let tasks = [
            try job("r1", "ready", created: 1, updated: 10),
            try job("w1", "working", created: 2, updated: 90),
            try job("d1", "done", created: 3, updated: 95),
            try job("n1", "needs", created: 4, updated: 20),
            try job("w2", "working", created: 5, updated: 30),
            try job("r2", "ready", created: 6, updated: 40),
        ]
        // Working: newest started first (not by its last step). Ready: the one that changed last first.
        XCTAssertEqual(Spaces.projectJobs(tasks).map(\.id), ["n1", "w2", "w1", "r2", "r1"])
    }

    func testResolvedJobsAreLatestResolvedFirst() throws {
        let tasks = [
            try job("a", "done", created: 1, updated: 10),
            try job("open", "ready", created: 2, updated: 99),
            try job("b", "done", created: 3, updated: 30),
            try job("c", "done", created: 4, updated: 30),
        ]
        XCTAssertEqual(Spaces.resolvedJobs(tasks).map(\.id), ["c", "b", "a"])
    }

    func testTheListShowsHeadingsJobsAndResolvedBehindOneLine() throws {
        let a = try bot("a", git: true), b = try bot("b", git: true)
        var own: [String: [AgentTask]] = [
            "a": [try job("a-ready", "ready", created: 1, updated: 5, project: "a"), try job("a-needs", "needs", created: 2, updated: 6, project: "a")],
            "b": [try job("b-work", "working", created: 1, updated: 5, project: "b")],
        ]
        for i in 0..<24 { own["a"]!.append(try job("a-done\(i)", "done", created: Double(i), updated: Double(100 + i), project: "a")) }
        func ids(folded: Set<String> = [], open: Set<String> = [], all: Set<String> = []) -> [String] {
            Spaces.items([a, b], tasks: { own[$0] ?? [] }, folded: folded, resolvedOpen: open, showAll: all).map(\.id)
        }
        XCTAssertEqual(ids(), ["head:a", "a-needs", "a-ready", "resolved:a", "head:b", "b-work"])
        // Folded, a project is its heading alone, which counts its open jobs and says one needs you.
        XCTAssertEqual(ids(folded: ["a"]), ["head:a", "head:b", "b-work"])
        let folded = Spaces.items([a], tasks: { own[$0] ?? [] }, folded: ["a"], resolvedOpen: [], showAll: [])
        XCTAssertEqual(folded, [.head(a, folded: true, open: 2, needs: true)])
        // Opened, Resolved shows the latest 20 and "Show all"; then all 24.
        let opened = ids(open: ["a"])
        XCTAssertEqual(opened.count, 4 + 20 + 1 + 2)
        XCTAssertEqual(opened[4], "a-done23")
        XCTAssertEqual(opened[24], "more:a")
        XCTAssertEqual(ids(open: ["a"], all: ["a"]).count, 4 + 24 + 2)
    }

    func testFoldedProjectsAreKeptAsText() {
        XCTAssertEqual(Spaces.folded(""), [])
        XCTAssertEqual(Spaces.folded(Spaces.raw(["p_b", "p_a"])), ["p_a", "p_b"])
        XCTAssertEqual(Spaces.raw(["p_b", "p_a"]), "p_a,p_b")
    }

    func testATabIsAListOrSearch() {
        XCTAssertEqual(HomeTab(.projects), .projects)
        XCTAssertEqual(HomeTab.crews.space, .crews)
        XCTAssertNil(HomeTab.search.space)
    }
}
