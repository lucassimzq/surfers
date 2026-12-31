import SwiftUI
import XCTest
@testable import Surfers

/// Screenshots of a bot's own chat in the friend-like look (CrewChat), for a look and pixel checks. Runs only with
/// TEST_RUNNER_SURFERS_SHOTS=<dir> and TEST_RUNNER_SURFERS_CREW=<dir of snapshot JSON files>; each file is a
/// Snapshot with one bot, drawn as its chat in dark and light.
@MainActor
final class CrewChatShotsTests: XCTestCase {
    func testCrewChatShots() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["SURFERS_SHOTS"], !dir.isEmpty, let fixtures = env["SURFERS_CREW"], !fixtures.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let files = try FileManager.default.contentsOfDirectory(atPath: fixtures).filter { $0.hasSuffix(".json") }.sorted()
        for file in files {
            let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: URL(fileURLWithPath: fixtures).appendingPathComponent(file)))
            let id = try XCTUnwrap(snap.projects.first?.id)
            for style in [UIUserInterfaceStyle.dark, .light] {
                let store = AppStore()
                store.preview(snap)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: NavigationStack { ProjectView(id: id) }.environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2.5))
                let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
                let name = file.replacingOccurrences(of: ".json", with: "") + "-" + (style == .dark ? "dark" : "light") + ".png"
                try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
                w.isHidden = true
            }
        }
    }

    /// A task's quieter lines: a pull request's one line, a turn's data changes, and one that needs you.
    func testQuietLinesShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let json = #"""
        {"projects":[{"id":"p","name":"Otter","face":"k","leadBusy":false,"lastActivity":1,"lastLine":""}],"prs":[],"notes":[],"tasks":[{"id":"t","projectId":"p","title":"Fix the login button","brief":"Fix it","model":"m","effort":"medium","status":"ready","busy":false,"line":"","branch":"b","createdAt":1,"updatedAt":1,"steps":[],"worktrees":[],"report":{"files":[],"notes":0}}],"messages":[
        {"id":"1","projectId":"p","taskId":"t","role":"assistant","text":"Found it: the button had a fixed width.","at":1},
        {"id":"2","projectId":"p","taskId":"t","role":"system","text":"#42 Merged","pr":{"id":"a","head":"#42"},"at":2},
        {"id":"3","projectId":"p","taskId":"t","role":"data","text":"","dataChange":{"entryId":"e","collection":"launch","summary":"Login button","rev":1},"at":3},
        {"id":"4","projectId":"p","taskId":"t","role":"data","text":"","dataChange":{"entryId":"f","collection":"launch","summary":"Login tests","rev":2},"at":4},
        {"id":"5","projectId":"p","taskId":"t","role":"assistant","text":"Done. It fits every screen size now.","at":5},
        {"id":"6","projectId":"p","taskId":"t","role":"system","text":"#43 needs you. No fix pushed: GitHub never gave the job a machine.","pr":{"id":"b","head":"#43 needs you.","more":"No fix pushed: GitHub never gave the job a machine. I looked at three runs.","needs":true},"at":6}]}
        """#
        let store = AppStore()
        store.preview(try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8)))
        for style in [UIUserInterfaceStyle.dark, .light] {
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: NavigationStack { TaskView(id: "t") }.environment(store))
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(2.5))
            let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
            try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("quiet-lines-\(style == .dark ? "dark" : "light").png"))
            w.isHidden = true
        }
    }

    /// Memory's Recent changes, with one of each kind. Needs only TEST_RUNNER_SURFERS_SHOTS.
    func testMemoryChangesShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let now = Date().timeIntervalSince1970 * 1000
        let json = """
        {"projects":[],"tasks":[],"prs":[],"messages":[],"notes":[{"id":"n1","projectId":"p","text":"Send short cover letters, about 150 words.","source":"From chat, 3 Dec","status":"kept","at":1}],"changes":[
        {"id":"c1","projectId":"p","kind":"saved","noteId":"n1","text":"Send short cover letters, about 150 words.","path":"jobs/letters.md","from":"From chat, 3 Dec","at":\(now),"canUndo":true,"canEdit":true},
        {"id":"c2","projectId":"p","kind":"updated","noteId":"n2","text":"Staging runs on port 5000.","was":"Staging runs on port 4000.","path":"server/staging.md","from":"From Move staging, 2 Dec","at":\(now - 9e6),"canUndo":true,"canEdit":false},
        {"id":"c3","projectId":"p","kind":"removed","noteId":"n3","text":"Fridays are for reviews.","path":"you.md","shared":true,"from":"You","at":\(now - 2e8),"canUndo":true,"canEdit":false},
        {"id":"c4","projectId":"p","kind":"saved","noteId":"n4","text":"The build needs Node 20.","path":"build.md","undone":true,"from":"From Fix the build, 30 Nov","at":\(now - 3e8),"canUndo":false,"canEdit":false}]}
        """
        let store = AppStore()
        store.preview(try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8)))
        let changes = try JSONDecoder().decode(MemoryChanged.self, from: Data(json.utf8)).changes
        for style in [UIUserInterfaceStyle.dark, .light] {
            let w = UIWindow(windowScene: scene)
            w.frame = scene.screen.bounds
            w.overrideUserInterfaceStyle = style
            w.rootViewController = UIHostingController(rootView: NavigationStack { MemoryChanges(projectId: "p", given: changes) }.environment(store))
            w.makeKeyAndVisible()
            try await Task.sleep(for: .seconds(2))
            let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
            try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("memory-changes-\(style == .dark ? "dark" : "light").png"))
            w.isHidden = true
        }
    }
}
