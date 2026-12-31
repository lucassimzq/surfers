import SwiftUI
import XCTest
@testable import Surfers

/// Shots of the sidebar and of the chat it opens beside: both looks (SideStyle) and the switch between them, a crew's
/// list, projects with their tasks, folded sections, an update card, the computer asleep, a first launch, and the top
/// left button with each of its marks. Light and dark.
/// Only with TEST_RUNNER_SURFERS_SHOTS=<folder>; each shot leaves a <name>.ready file there for a few seconds, so a
/// script can take the simulator's own screenshot (drawHierarchy doesn't show the status bar or the glass).
@MainActor
final class SideShotsTests: XCTestCase {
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
            bot("p_cards", "Cards", "tuxedo", ago: day, line: "Your statement is due on the 28th", more: ["seenAt": now - 2 * day]),
            bot("p_trip", "Trip Planner", "orange-tabby", ago: 2 * day, line: "Flights to Tokyo are 15% lower this week"),
            bot("p_surfers", "Surfers", "british-shorthair", ago: 2 * min, line: "Started a task for it", repo: true),
            bot("p_harbour", "Harbour", "bengal", ago: 40 * min, line: "Map zoom is on its way", repo: true),
            bot("p_lantern", "Lantern", "siamese", ago: 5 * hour, line: "Label printer needs a pick", repo: true),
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
            task("t_wallet", "p_harbour", "Map zoom", "working", ago: 4 * min),
            task("t_lobby", "p_harbour", "Login reconnect", "ready", ago: hour, more: ["readyAt": now - hour, "seenAt": now - 2 * hour]),
            task("t_print", "p_lantern", "Label printer", "needs", ago: 30 * min, more: ["question": ["id": "q_2", "kind": "question", "text": "Epson or Star?", "options": ["Epson", "Star"]]]),
            task("t_tax", "p_lantern", "Tax rounding", "ready", ago: 3 * hour, more: ["readyAt": now - 3 * hour]),
        ]
        tasks += [
            task("t_ship", "p_surfers", "Ship 2.4 to TestFlight", "needs", ago: 2 * hour, more: ["question": ["id": "q_3", "kind": "error", "text": "The signing profile has expired.", "options": ["Continue"]]]),
            task("t_links", "p_surfers", "Smart links in chat", "ready", ago: day, more: ["settled": ["kind": "merged", "at": now - day]]),
            task("t_win", "p_surfers", "Windows installer icon", "needs", ago: 61 * day, more: ["question": ["id": "q_4", "kind": "question", "text": "Do you have a Windows machine?", "options": ["Yes", "No"]]]),
        ]
        for i in 0..<24 { tasks.append(task("t_done\(i)", "p_surfers", "Resolved job \(i + 1)", "done", ago: Double(i + 1) * day)) }
        return ["projects": projects, "groups": [group], "tasks": tasks, "messages": []]
    }

    /// A made-up Mac: twelve crew members and a group, two of them pinned.
    static func crew(pins: Bool = true, needs: Bool = false, now: Double = Date().timeIntervalSince1970 * 1000) -> [String: Any] {
        let min = 60_000.0, hour = 3_600_000.0, day = 86_400_000.0
        func bot(_ id: String, _ name: String, _ face: String, ago: Double, line: String, more: [String: Any] = [:]) -> [String: Any] {
            var p: [String: Any] = ["id": id, "kind": "bot", "name": name, "face": "k", "avatar": face, "avatarAccessory": "none",
                                    "leadBusy": false, "lastActivity": now - ago, "lastLine": line, "seenAt": now]
            for (k, v) in more { p[k] = v }
            return p
        }
        var projects: [[String: Any]] = [
            bot("p_dev", "Dev", "british-shorthair", ago: 2 * min, line: "PR #121 is ready to merge", more: ["seenAt": now - hour]),
            bot("p_budget", "Budget", "calico", ago: 3 * day, line: "Added 42.50 for lunch"),
            bot("p_movie", "Movie", "maine-coon", ago: 26 * min, line: "", more: ["leadBusy": true, "leadStep": "Checking showtimes"]),
            bot("p_trip", "Trip Planner", "orange-tabby", ago: 2 * hour, line: "Flights to Tokyo are 15% lower this week"),
            bot("p_recipes", "Recipes", "siamese", ago: 5 * hour, line: "Two dinners from what is in the fridge", more: ["muted": true]),
            bot("p_reading", "Reading", "tuxedo", ago: day + hour, line: "Three books like the last one you liked"),
            bot("p_deals", "Deals", "bombay", ago: 2 * day, line: "The headphones dropped to 899"),
            bot("p_subs", "Subscriptions", "ragdoll", ago: 4 * day, line: "Music renews in three days"),
            bot("p_fit", "Fitness", "silver-tabby", ago: 6 * day, line: "Here is the plan for next week"),
            bot("p_garden", "Garden", "bengal", ago: 8 * day, line: "Water the tomatoes tomorrow"),
            bot("p_photos", "Photos", "abyssinian", ago: 12 * day, line: "Sorted 240 photos from the trip"),
            bot("p_notes", "Notes", "snow-white", ago: 20 * day, line: "Saved the meeting notes"),
        ]
        var launch: [String: Any] = ["id": "g_launch", "name": "Launch", "members": ["p_dev", "p_movie", "p_deals"], "createdAt": now - 30 * day,
                                     "lastActivity": now - 40 * min, "lastLine": "Posted the teaser to X and Reddit", "seenAt": now]
        if pins {
            projects[0]["pinnedAt"] = now - 9 * day
            projects[1]["pinnedAt"] = now - 8 * day
            launch["pinnedAt"] = now - 7 * day
        }
        let messages: [[String: Any]] = [
            ["id": "m_1", "projectId": "p_dev", "role": "user", "text": "Open the pull request", "at": now - 10 * min, "delivery": "read"],
            ["id": "m_2", "projectId": "p_dev", "role": "assistant", "text": "PR #121 is ready to merge", "at": now - 2 * min],
        ]
        // Two things waiting on you, one with answers and one that opens a form.
        func task(_ id: String, _ project: String, _ title: String, ago: Double, _ question: [String: Any]) -> [String: Any] {
            ["id": id, "projectId": project, "title": title, "brief": title, "model": "", "effort": "medium", "status": "needs", "busy": false,
             "line": "", "createdAt": now - hour, "updatedAt": now - ago, "question": question]
        }
        let tasks: [[String: Any]] = !needs ? [] : [
            task("t_ask", "p_trip", "Book the hotel", ago: 9 * min, ["id": "q_1", "kind": "question", "text": "Saturday or Sunday?", "options": ["Saturday", "Sunday"]]),
            task("t_form", "p_reading", "Order the books", ago: 5 * min, ["id": "q_2", "kind": "form", "text": "Three details for the delivery", "options": [], "formId": "m_form"]),
        ]
        return ["projects": projects, "groups": [launch], "tasks": tasks, "messages": messages]
    }

    private struct Shot {
        let name: String
        var state: [String: Any]
        /// The chat on screen.
        var chat: String
        var open = true
        var reach = AppStore.Reach.live
        var folded = ""
        var style = SideStyle.classic
        /// The Settings page instead, with the switch between the two looks.
        var settings = false
    }

    func testSideShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let only = ProcessInfo.processInfo.environment["SURFERS_ONLY"].flatMap { $0.isEmpty ? nil : $0 }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        defer { for key in ["surfers.sideFolded", SideStyle.key] { UserDefaults.standard.removeObject(forKey: key) } }
        let offer: [String: Any] = ["kind": "offer", "title": "2 updates", "act": "Update all", "later": true, "short": "Update 2"]
        let shots = [
            Shot(name: "side-classic", state: Self.crew(needs: true), chat: "p_movie"),
            Shot(name: "side-classic-projects", state: Self.state(), chat: "p_surfers"),
            Shot(name: "side-settings", state: Self.crew(), chat: "p_movie", settings: true),
            Shot(name: "side-projects", state: Self.state(), chat: "p_surfers", style: .compact),
            Shot(name: "side-crew", state: Self.crew(needs: true), chat: "p_movie", style: .compact),
            Shot(name: "side-folded", state: Self.state(), chat: "p_movie", folded: "projects", style: .compact),
            Shot(name: "side-update", state: Self.crew(needs: true).merging(["updateCard": offer]) { $1 }, chat: "p_dev"),
            Shot(name: "side-asleep", state: Self.state(), chat: "p_budget", reach: .down),
            Shot(name: "chat-needs", state: Self.state(), chat: "p_budget", open: false),
            Shot(name: "chat-new", state: Self.crew(), chat: "p_budget", open: false),
            Shot(name: "chat-quiet", state: Self.crew(), chat: "p_dev", open: false),
            Shot(name: "chat-asleep", state: Self.state(), chat: "p_budget", open: false, reach: .down),
            Shot(name: "chat-group", state: Self.state(), chat: "g_trip", open: false),
            Shot(name: "first", state: ["projects": [], "tasks": [], "messages": []], chat: "", open: false),
            Shot(name: "side-first", state: ["projects": [], "tasks": [], "messages": []], chat: ""),
        ]
        for style in [UIUserInterfaceStyle.dark, .light] {
            for shot in shots where only == nil || only!.split(separator: ",").contains(Substring(shot.name)) {
                UserDefaults.standard.set(shot.folded, forKey: "surfers.sideFolded")
                UserDefaults.standard.set(shot.style.rawValue, forKey: SideStyle.key)
                let store = AppStore()
                store.preview(BigChat.snapshot(shot.state))
                store.setReachForTests(shot.reach)
                let w = UIWindow(windowScene: scene)
                w.frame = scene.screen.bounds
                w.overrideUserInterfaceStyle = style
                let screen = shot.settings ? AnyView(SettingsSheet()) : AnyView(HomeView(side: Side(recent: [shot.chat], open: shot.open)))
                w.rootViewController = UIHostingController(rootView: screen.environment(store).tint(Theme.ink))
                w.makeKeyAndVisible()
                try await Task.sleep(for: .seconds(1.5))
                let file = "\(shot.name)-\(style == .dark ? "dark" : "light")"
                let ready = URL(fileURLWithPath: dir).appendingPathComponent(file + ".ready")
                try? Data().write(to: ready)
                try await Task.sleep(for: .seconds(2.5))
                try? FileManager.default.removeItem(at: ready)
                w.isHidden = true
            }
        }
    }
}
