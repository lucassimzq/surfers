import XCTest
@testable import Surfers

final class StateDeltaTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: [String: Any]) throws -> T {
        let data = try JSONSerialization.data(withJSONObject: json)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func testAppliesFullUnchangedAndIncrementalDeltas() throws {
        let full = try decode(StateDeltaResponse.self, [
            "full": true,
            "cursor": "ep_1:1",
            "state": [
                "projects": [["id": "p1", "name": "Alpha", "face": "k", "leadBusy": false, "lastActivity": 1000, "lastLine": ""]],
                "tasks": [],
                "messages": [
                    ["id": "m1", "projectId": "p1", "role": "user", "text": "Hi", "at": 1000],
                    ["id": "run1", "projectId": "p1", "role": "run", "text": "", "at": 1001],
                ],
                "prs": [],
                "notes": [],
            ],
        ])
        var snap = Snapshot().applying(full)
        XCTAssertEqual(snap.projects.map(\.id), ["p1"])
        XCTAssertEqual(snap.messages.map(\.id), ["m1", "run1"])

        // Unchanged keeps everything identical
        let same = try decode(StateDeltaResponse.self, ["full": false, "cursor": "ep_1:1", "unchanged": true])
        snap = snap.applying(same)
        XCTAssertEqual(snap.messages.map(\.id), ["m1", "run1"])

        // Upsert m2 + edit m1 + moveToEnd run1 + update sideOrder
        let inc = try decode(StateDeltaResponse.self, [
            "full": false,
            "cursor": "ep_1:2",
            "collections": [
                "messages": [
                    "upsert": [
                        ["id": "m1", "projectId": "p1", "role": "user", "text": "Hi edited", "at": 1000],
                        ["id": "m2", "projectId": "p1", "role": "assistant", "text": "Done", "at": 1002],
                    ],
                    "moveToEnd": ["run1"],
                ],
            ],
            "sideOrder": ["p1"],
        ])
        snap = snap.applying(inc)
        XCTAssertEqual(snap.messages.map(\.id), ["m1", "m2", "run1"])
        XCTAssertEqual(snap.messages.first?.text, "Hi edited")
        XCTAssertEqual(snap.sideOrder, ["p1"])

        // Remove m1 and clear sideOrder with explicit null
        let del = try decode(StateDeltaResponse.self, [
            "full": false,
            "cursor": "ep_1:3",
            "collections": [
                "messages": ["remove": ["m1"]],
            ],
            "sideOrder": NSNull(),
        ])
        snap = snap.applying(del)
        XCTAssertEqual(snap.messages.map(\.id), ["m2", "run1"])
        XCTAssertNil(snap.sideOrder)
    }

    @MainActor
    func testStateIndexPartitionsChatsAndArtifactVersions() throws {
        let snap = try decode(Snapshot.self, [
            "projects": [
                ["id": "p1", "name": "Alpha", "face": "k", "leadBusy": false, "lastActivity": 1000, "lastLine": "", "seenAt": 500],
                ["id": "p2", "name": "Beta", "face": "r", "leadBusy": true, "lastActivity": 2000, "lastLine": "", "seenAt": 500],
            ],
            "tasks": [
                ["id": "t1", "projectId": "p1", "title": "Fix", "brief": "b", "branch": "fix/a", "model": "sonnet", "effort": "medium", "status": "working", "line": "", "busy": true, "createdAt": 1000, "updatedAt": 1000],
            ],
            "messages": [
                ["id": "m1", "projectId": "p1", "role": "assistant", "text": "Hello", "at": 1000],
                ["id": "a1", "projectId": "p1", "role": "artifact", "text": "Report", "at": 1001],
                ["id": "a2", "projectId": "p1", "role": "artifact", "text": "Report", "at": 1002],
                ["id": "tm1", "projectId": "p1", "taskId": "t1", "role": "assistant", "text": "Task msg", "at": 1003],
            ],
            "prs": [],
            "notes": [],
        ])
        let idx = StateIndex()
        idx.apply(StateIndex.compute(snap))

        XCTAssertEqual(idx.chat("p:p1").messages.map(\.id), ["m1", "a1", "a2"])
        XCTAssertEqual(idx.chat("t:t1").messages.map(\.id), ["tm1"])
        XCTAssertEqual(idx.artifactVersion(of: snap.messages[1]), 1)
        XCTAssertEqual(idx.artifactVersion(of: snap.messages[2]), 2)
        XCTAssertEqual(idx.project("p1").leadUnread, 1)
        XCTAssertTrue(idx.project("p1").busy)
        XCTAssertTrue(idx.project("p2").busy)
        XCTAssertEqual(idx.workingCount, 2)
    }

    func testReplyCachePrewarmsAndMatchesDirectFormatting() {
        let text = "**Short answer.**\n\n## Details\n- One **bold** item\n- Two :unchecked[claim]"
        let directBlocks = ReplyFormat.blocks(text)
        let cachedBlocks = ReplyCache.shared.blocks(text)
        XCTAssertEqual(cachedBlocks, directBlocks)
        let cachedInline = ReplyCache.shared.inline("Hello **world**")
        XCTAssertEqual(cachedInline, ReplyCache.buildInline("Hello **world**"))
    }
}
