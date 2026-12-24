import SwiftUI
import XCTest
@testable import Surfers

/// Shots of Home's two lists behind the tab bar: Crews (who you talk to) and Projects (each project with its jobs
/// under it), light and dark, and Projects once more with a project folded and Idle opened. Only with
/// TEST_RUNNER_SURFERS_SHOTS=<folder>; each shot leaves a <name>.ready file there for a few seconds, so a script can
/// take the simulator's own screenshot (as HomeShotsTests).
@MainActor
final class SpacesShotsTests: XCTestCase {
    /// A made-up Mac: four crew you chat with, a group, and three projects with jobs in every status.
    static func state(now: Double = Date().timeIntervalSince1970 * 1000) -> [String: Any] {
        let min = 60_000.0, hour = 3_600_000.0, day = 86_400_000.0
        func bot(_ id: String, _ name: String, _ face: String, ago: Double, line: String, repo: Bool = false, more: [String: Any] = [:]) -> [String: Any] {
            var p: [String: Any] = ["id": id, "kind": "bot", "name": name, "face": "k", "avatar": face, "avatarAccessory": "none",
                                    "leadBusy": false, "lastActivity": now - ago, "lastLine": line, "seenAt": now]
            if repo { p["folders"] = [["path": "/code/\(id)", "name": id, "isGit": true]] }
            for (k, v) in more { p[k] = v }
            return p
        }
        let projects: [[String: Any]] = [
            bot("p_movie", "Movie", "maine-coon", ago: 26 * min, line: "Three picks, all under two hours", more: ["pinnedAt": now - 9 * day]),
            bot("p_budget", "Spending Tracker", "calico", ago: 3 * hour, line: "Logged 42.50 for lunch"),
            bot("p_cards", "Carddy", "tuxedo", ago: day, line: "Your statement is due on the 28th", more: ["seenAt": now - 2 * day]),
            bot("p_trip", "Trip Planner", "orange-tabby", ago: 2 * day, line: "Flights to Tokyo are 15% lower this week"),
            bot("p_surfers", "Surfers", "british-shorthair", ago: 2 * min, line: "Started a task for it", repo: true),
            bot("p_midway", "Midway", "bengal", ago: 40 * min, line: "Wallet limits is on its way", repo: true),
            bot("p_kiosk", "Kioskuno", "siamese", ago: 5 * hour, line: "Receipt printer needs a pick", repo: true),
        ]
        let group: [String: Any] = ["id": "g_trip", "name": "Family trip", "members": ["p_cards", "p_trip"], "createdAt": now - 30 * day,
                                    "lastActivity": now - 50 * min, "lastLine": "Planner: flights are booked", "seenAt": now]
        func task(_ id: String, _ project: String, _ title: String, _ status: String, ago: Double, more: [String: Any] = [:]) -> [String: Any] {
            var t: [String: Any] = ["id": id, "projectId": project, "title": title, "brief": title, "model": "", "effort": "medium", "status": status,
                                    "busy": status == "working", "line": "", "createdAt": now - day - ago, "updatedAt": now - ago, "seenAt": now]
            for (k, v) in more { t[k] = v }
            return t
        }
        var tasks: [[String: Any]] = [
            task("t_search", "p_surfers", "Sidebar search", "needs", ago: 9 * min, more: ["question": ["id": "q_1", "kind": "question", "text": "Messages too, or only names?", "options": ["Messages too", "Only names"]]]),
            task("t_air", "p_surfers", "Pinned row air", "working", ago: 3 * min),
            task("t_long", "p_surfers", "A job with a very long title that has to be cut off before the edge of the list", "working", ago: 6 * min),
            task("t_pin", "p_surfers", "Fix the pin order", "ready", ago: 20 * min, more: ["readyAt": now - 20 * min, "seenAt": now - hour]),
            task("t_deps", "p_surfers", "Bump deps", "ready", ago: 2 * hour, more: ["readyAt": now - 2 * hour]),
            task("t_wallet", "p_midway", "Wallet limits", "working", ago: 4 * min),
            task("t_lobby", "p_midway", "Lobby reconnect", "ready", ago: hour, more: ["readyAt": now - hour, "seenAt": now - 2 * hour]),
            task("t_print", "p_kiosk", "Receipt printer", "needs", ago: 30 * min, more: ["question": ["id": "q_2", "kind": "question", "text": "Epson or Star?", "options": ["Epson", "Star"]]]),
            task("t_tax", "p_kiosk", "Tax rounding", "ready", ago: 3 * hour, more: ["readyAt": now - 3 * hour]),
        ]
        tasks += [
            task("t_ship", "p_surfers", "Ship 2.4 to TestFlight", "needs", ago: 2 * hour, more: ["question": ["id": "q_3", "kind": "error", "text": "The signing profile has expired.", "options": ["Continue"]]]),
            task("t_links", "p_surfers", "Smart links in chat", "ready", ago: day, more: ["settled": ["kind": "merged", "at": now - day]]),
            task("t_win", "p_surfers", "Windows installer icon", "needs", ago: 61 * day, more: ["question": ["id": "q_4", "kind": "question", "text": "Do you have a Windows machine?", "options": ["Yes", "No"]]]),
        ]
        for i in 0..<24 { tasks.append(task("t_done\(i)", "p_surfers", "Resolved job \(i + 1)", "done", ago: Double(i + 1) * day)) }
        return ["projects": projects, "groups": [group], "tasks": tasks, "messages": []]
    }

    func testSpacesShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let keep = UserDefaults.standard
        defer {
            keep.removeObject(forKey: "surfers-space")
            keep.removeObject(forKey: "surfers-projects-folded")
            keep.removeObject(forKey: "surfers-sections")
        }
        for style in [UIUserInterfaceStyle.dark, .light] {
            for (name, space, folded) in [("crews", "crews", ""), ("projects", "projects", ""), ("projects-folded", "projects", "p_kiosk")] {
                keep.set(space, forKey: "surfers-space")
                keep.set(folded, forKey: "surfers-projects-folded")
                // Folded away: what needs you and Ready, so Idle, opened, is on screen.
                keep.set(folded.isEmpty ? "" : "p_surfers:needs,p_surfers:ready,p_surfers:idle", forKey: "surfers-sections")
                let store = AppStore()
                store.preview(BigChat.snapshot(Self.state()))
                store.setReachForTests(.live)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                w.rootViewController = UIHostingController(rootView: HomeView().environment(store))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(2))
                let file = "\(name)-\(style == .dark ? "dark" : "light")"
                let ready = URL(fileURLWithPath: dir).appendingPathComponent(file + ".ready")
                try? Data().write(to: ready)
                try await Task.sleep(for: .seconds(4))
                try? FileManager.default.removeItem(at: ready)
                // Once, a press on the tab bar's round Search button, sent to the button itself as a finger's is
                // (picking the tab in code doesn't open the field): the bar turns into the search field.
                if name == "crews", let bar = Self.tabs(in: w.rootViewController),
                   let search = Self.controls(in: bar.tabBar).max(by: { $0.convert($0.bounds, to: nil).midX < $1.convert($1.bounds, to: nil).midX }) {
                    search.sendActions(for: .touchUpInside)
                    try await Task.sleep(for: .seconds(2))
                    let ready = URL(fileURLWithPath: dir).appendingPathComponent("search-\(style == .dark ? "dark" : "light").ready")
                    try? Data().write(to: ready)
                    try await Task.sleep(for: .seconds(4))
                    try? FileManager.default.removeItem(at: ready)
                }
                w.isHidden = true
            }
        }
    }

    private static func controls(in view: UIView) -> [UIControl] {
        (view as? UIControl).map { [$0] } ?? view.subviews.flatMap { controls(in: $0) }
    }

    /// The UIKit tab bar controller SwiftUI's TabView draws with.
    private static func tabs(in vc: UIViewController?) -> UITabBarController? {
        guard let vc else { return nil }
        if let t = vc as? UITabBarController { return t }
        for child in vc.children {
            if let t = tabs(in: child) { return t }
        }
        return nil
    }

}
