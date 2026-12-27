import XCTest
@testable import Surfers

/// Crews and Projects: which list a crew is in, and the order of a project's jobs (the Mac's app/test/spaces.test.ts, kept in step).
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

    func testTasksAreSortedIntoSectionsTheLatestReplyOnTop() throws {
        let day: Double = 86_400_000
        let now: Double = 100 * day
        let tasks = [
            try job("r-old", "ready", created: 1, updated: now - 5 * day),
            try job("w1", "working", created: 2, updated: now),
            try job("n1", "needs", created: 3, updated: now - 3 * day),
            try job("w2", "working", created: 5, updated: 30),
            try job("n2", "needs", created: 4, updated: now - 1),
            try job("n-idle", "needs", created: 4, updated: now - 14 * day),
            try job("d1", "done", created: 3, updated: 10),
            try job("d2", "done", created: 3, updated: 20),
            try job("r-new", "ready", created: 6, updated: now - day),
        ]
        let split = TaskSections.split(tasks, now: now).mapValues { $0.map(\.id) }
        XCTAssertEqual(split, [.needs: ["n2", "n1"], .ready: ["r-new", "r-old"], .working: ["w2", "w1"], .idle: ["n-idle"], .resolved: ["d2", "d1"]])
        XCTAssertEqual(TaskSections.mark(tasks[5], now: now), .waiting)
        XCTAssertFalse(TaskSections.needsNow(tasks[5], now: now))
    }

    func testAMergedTaskIsIdleAndAFinishedOneStaysReady() throws {
        var t = try job("a", "ready", created: 1, updated: 5)
        t.settled = TaskSettled(kind: "merged", at: 5)
        XCTAssertEqual(TaskSections.section(t, now: 10), .idle)
        XCTAssertEqual(TaskSections.finished([t], prs: { _ in [] }).map(\.id), ["a"])
        t.settled = TaskSettled(kind: "finished", at: 5)
        XCTAssertEqual(TaskSections.section(t, now: 10), .ready)
        let asks = try job("b", "needs", created: 1, updated: 5)
        XCTAssertTrue(TaskSections.finished([asks], prs: { _ in [] }).isEmpty, "one that waits for you is never offered")
    }

    func testAgesAreShort() {
        let now: Double = 1_798_120_500_000
        let ages: [Double] = [0, 4 * 60_000, 5 * 3_600_000, 6 * 86_400_000]
        XCTAssertEqual(ages.map { TaskSections.age(now - $0, now: now) }, ["now", "4m", "5h", "6d"])
        XCTAssertFalse(TaskSections.age(now - 34 * 86_400_000, now: now).hasSuffix("d"))
    }
}
