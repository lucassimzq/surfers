import SwiftUI
import XCTest
@testable import Surfers

/// Shots of Home with a crew list the size of a real one: two pinned chats under Pinned, the rest under Latest, with
/// a group, something new, a muted one and one working, and once more with two yellow cards over the list. Only with TEST_RUNNER_SURFERS_SHOTS=<folder>; each shot leaves
/// a <name>.ready file there for a few seconds, so a script can take the simulator's own screenshot (as HomeShotsTests).
@MainActor
final class HomePinsShotsTests: XCTestCase {
    /// A made-up Mac: twelve crew members and a group, two of them pinned.
    static func state(pins: Bool = true, needs: Bool = false, now: Double = Date().timeIntervalSince1970 * 1000) -> [String: Any] {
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
        // Two things waiting on you: Home's yellow cards, one with answers and one that opens a form.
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

    func testHomePinsShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for style in [UIUserInterfaceStyle.dark, .light] {
            for (name, pins, needs) in [("pins", true, false), ("no-pins", false, false), ("pins-needs", true, true)] {
                let store = AppStore()
                store.preview(BigChat.snapshot(Self.state(pins: pins, needs: needs)))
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
                w.isHidden = true
            }
        }
    }
}
