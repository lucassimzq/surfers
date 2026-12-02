import XCTest
@testable import Surfers

/// Apps: artifacts that keep their data and belong to their bot (the Mac's app/src/shared/apps.ts).
final class AppsTests: XCTestCase {
    private func messages() throws -> [Message] {
        func art(_ id: String, _ title: String, task: String? = nil, app: Bool = true, icon: String? = nil, at: Double, group: String? = nil) -> [String: Any] {
            var info: [String: Any] = app ? ["app": true] : [:]
            if let icon { info["icon"] = icon }
            var m: [String: Any] = ["id": id, "projectId": group ?? "b1", "role": "artifact", "text": title, "at": at, "artifact": info,
                                    "attachments": [["id": "f" + id, "name": "x.html", "size": 10]]]
            if let task { m["taskId"] = task }
            if let group { m["groupId"] = group; m["threadId"] = "th" }
            return m
        }
        let list: [[String: Any]] = [
            art("1", "Surf log", icon: "🏄", at: 1),
            art("2", "Q3 report", app: false, at: 2),
            art("3", "Habit log", at: 3),
            art("4", "Surf log", task: "t1", at: 4),
            art("5", "Group app", at: 5, group: "g1"),
        ]
        return try JSONDecoder().decode([Message].self, from: JSONSerialization.data(withJSONObject: list))
    }

    func testBotAppsAreNewestPerTitleAcrossChats() throws {
        let ms = try messages()
        let apps = Apps.of("b1", in: ms)
        XCTAssertEqual(apps.map(\.title), ["Surf log", "Habit log"])
        XCTAssertEqual(apps[0].message.id, "4")
        XCTAssertEqual(apps[0].version, 2)
        // An update without an icon keeps the last one.
        XCTAssertEqual(apps[0].icon, "🏄")
        XCTAssertEqual(Apps.icon(of: ms[3], in: ms), "🏄")
        XCTAssertEqual(Apps.newest(of: ms[0], in: ms)?.id, "4")
        XCTAssertEqual(Apps.version(of: ms[0], in: ms), 1)
        XCTAssertEqual(Apps.version(of: ms[3], in: ms), 2)
        XCTAssertFalse(Apps.isApp(ms[1]))
    }

    func testColoursMatchTheMac() {
        // From appTint in the Mac's shared/apps.ts.
        XCTAssertEqual(Apps.tint("Surf log"), 0x2F5BFF)
        XCTAssertEqual(Apps.tint("Spending tracker"), 0xB42318)
        XCTAssertEqual(Apps.tint("Habit log"), 0x0B6A5D)
        XCTAssertEqual(Apps.tint("Été"), 0x2F8FCB)
        XCTAssertEqual(Apps.letter(" surf"), "S")
    }
}
