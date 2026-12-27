import SwiftUI
import XCTest
@testable import Surfers

/// Buttons measured where they really are: real screens in a real window, with the system's own top bar around them.
///
/// IconCentreTests draws each icon in a bare frame. A toolbar isn't one: it hands its items a larger symbol scale, and
/// every ⋯ sat 3pt right and 3pt low in its glass circle while those tests passed (2026-12-23).
@MainActor
final class ButtonCentreTests: XCTestCase {
    /// A made-up Mac with something on every screen: a dark cat with unread work, a group with a thread, a pull request.
    static func state(now: Double = Date().timeIntervalSince1970 * 1000) -> [String: Any] {
        var s = SideShotsTests.state(now: now)
        var projects = s["projects"] as! [[String: Any]]
        projects.append(["id": "p_night", "kind": "bot", "name": "Night Shift", "face": "k", "avatar": "bombay", "avatarAccessory": "none", "leadBusy": false,
                         "lastActivity": now, "lastLine": "Rendered", "seenAt": now, "folders": [["path": "/code/night", "name": "night", "isGit": true]]])
        s["projects"] = projects
        var tasks = s["tasks"] as! [[String: Any]]
        func task(_ id: String, _ title: String, _ status: String, seen: Double) -> [String: Any] {
            ["id": id, "projectId": "p_night", "title": title, "brief": title, "model": "", "effort": "medium", "status": status, "busy": false, "line": "",
             "createdAt": now - 9_000_000, "updatedAt": now - 60_000, "readyAt": now - 60_000, "seenAt": seen]
        }
        tasks.append(task("t_render", "Please build and render the teaser", "done", seen: now))
        tasks.append(task("t_other", "Cut the captions", "ready", seen: now - 8_000_000))
        s["tasks"] = tasks
        s["threads"] = [["id": "th_1", "groupId": "g_trip", "title": "Book the hotel", "createdAt": now - 90_000, "lastActivity": now - 60_000, "lastLine": "Done", "seenAt": now, "coordSessionId": "c1"]]
        s["messages"] = [
            ["id": "m_1", "projectId": "p_night", "taskId": "t_render", "role": "user", "text": "Render it", "at": now - 80_000],
            ["id": "m_2", "projectId": "p_night", "taskId": "t_render", "role": "assistant", "text": "It's rendered.", "at": now - 70_000],
            ["id": "m_3", "projectId": "p_night", "role": "user", "text": "Morning", "at": now - 80_000],
            ["id": "m_4", "projectId": "g_trip", "groupId": "g_trip", "threadId": "th_1", "role": "user", "text": "Book the hotel", "at": now - 90_000],
        ]
        s["prs"] = [["id": "pr_1", "taskId": "t_render", "projectId": "p_night", "url": "https://github.com/a/b/pull/7", "number": 7, "folderName": "night", "repo": "a/b", "state": "open",
                     "checks": "pass", "branch": "fix/teaser", "base": "main", "title": "Render the teaser", "createdAt": now, "updatedAt": now]]
        return s
    }

    /// The icon in each top bar's round buttons is in the middle of the glass circle, within half a 3x pixel both ways,
    /// in the dark and the light look. The system's own back arrow isn't ours to move, so it isn't checked.
    func testTopBarIconsSitInTheMiddleOfTheirCircles() async throws {
        guard #available(iOS 26, *) else { throw XCTSkip("no glass circles before iOS 26") }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let snap = BigChat.snapshot(Self.state())
        // Nothing waiting anywhere: a mark on the two lines' corner is ink of its own, and not what is centred.
        let quiet = BigChat.snapshot(Self.state().merging(["tasks": [[String: Any]](), "prs": [[String: Any]]()]) { $1 })
        spoken(true)
        defer { spoken(false) }
        var log: [String] = []
        for style in [UIUserInterfaceStyle.dark, .light] {
            for (name, view) in try Self.screens(snap) where ["home", "side", "task", "chat", "group", "thread", "pr", "file"].contains(name) {
                let w = show(view, name == "home" ? quiet : snap, style, scene)
                try await Task.sleep(for: .seconds(1))
                let label = name == "home" ? "Chats" : name == "side" ? "New" : "More"
                let button = try await button(label, in: w, name)
                let at = CGPoint(x: button.accessibilityFrame.midX, y: button.accessibilityFrame.midY)
                // The nearest: iOS 26.5 keeps a hidden 44pt view at the very edge of the bar, which can hold the point too.
                let near = circles(in: w).filter { $0.contains(at) }.min { hypot($0.midX - at.x, $0.midY - at.y) < hypot($1.midX - at.x, $1.midY - at.y) }
                let circle = try XCTUnwrap(near, "\(name): no glass circle around \(label)")
                let o = try offset(in: circle, of: draw(w))
                log.append("\(name) \(style == .dark ? "dark" : "light"): dx \(o.dx) dy \(o.dy)")
                XCTAssertLessThanOrEqual(abs(o.dx), 0.5, "\(name) \(label) is \(o.dx) px (3x) off centre across")
                XCTAssertLessThanOrEqual(abs(o.dy), 0.5, "\(name) \(label) is \(o.dy) px (3x) off centre down")
                // The sidebar's foot: your face and + on one line, as far from the sidebar's two edges.
                if name == "side" {
                    let you = try XCTUnwrap(elements(w).first { ($0.accessibilityLabel ?? "").hasPrefix("You, ") }?.accessibilityFrame, "side: no You")
                    XCTAssertEqual(you.midY, at.y, accuracy: 0.5, "your face and + are on one line")
                    let room = w.bounds.inset(by: w.safeAreaInsets)
                    XCTAssertEqual(you.midX - room.minX, room.minX + SideLook.width(room.width) - at.x, accuracy: 0.5, "your face and + are as far from their edges")
                }
                w.isHidden = true
            }
        }
        print("TOPBAR " + log.joined(separator: " | "))
    }

    /// The two lines keep their place when a mark comes in beside them: the glass grows, they don't move.
    func testTheTwoLinesStayWhereTheyAre() async throws {
        guard #available(iOS 26, *) else { throw XCTSkip("no glass before iOS 26") }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        spoken(true)
        defer { spoken(false) }
        var left: [Int] = []
        var bar: CGFloat = 0
        for snap in [BigChat.snapshot(Self.state().merging(["tasks": [[String: Any]]()]) { $1 }), BigChat.snapshot(Self.state())] {
            let w = show(AnyView(HomeView(side: Side(recent: ["p_night"]))), snap, .light, scene)
            try await Task.sleep(for: .seconds(1))
            let button = try await button("Chats", in: w, "home").accessibilityFrame
            if left.isEmpty { bar = try XCTUnwrap(circles(in: w).first { $0.contains(CGPoint(x: button.midX, y: button.midY)) }, "a glass circle").height }
            // One row of pixels through the upper line, from the edge of the screen to the button's middle.
            let y = button.midY - SideLines.apart / 2
            let cg = try XCTUnwrap(draw(w).cgImage?.cropping(to: CGRect(x: 0, y: (y * 3).rounded(), width: (button.minX + 24) * 3, height: 1)))
            let n = cg.width
            var px = [UInt8](repeating: 0, count: n)
            let ctx = try XCTUnwrap(CGContext(data: &px, width: n, height: 1, bitsPerComponent: 8, bytesPerRow: n, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: n, height: 1))
            left.append(try XCTUnwrap(px.firstIndex { $0 < 90 }, "the line, in \(button)"))
            w.isHidden = true
        }
        // An iPhone Duo's bar is 48pt tall, not 44: its circle has 2pt more on each side of the lines, and the wide one not.
        XCTAssertEqual(left[0] - left[1], bar > 46 ? 6 : 0, "pixels at 3x from the edge of the screen, without a mark and with one")
    }

    /// Asked again until it is there: right after the switch, a slow simulator has nothing to read out yet.
    private func button(_ label: String, in w: UIWindow, _ screen: String) async throws -> NSObject {
        var found: NSObject?
        await Wait.until(10) {
            found = elements(w).first { $0.accessibilityLabel == label }
            return found != nil
        }
        return try XCTUnwrap(found, "\(screen): no \(label) button")
    }

    private func show(_ view: AnyView, _ snap: Snapshot, _ style: UIUserInterfaceStyle, _ scene: UIWindowScene, artifact: Message? = nil, draft: String? = nil) -> UIWindow {
        let store = AppStore()
        store.preview(snap)
        store.setReachForTests(.live)
        store.openArtifact = artifact
        if let draft { store.drafts["t_render"] = draft; store.drafts["t:t_render"] = draft }
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.overrideUserInterfaceStyle = style
        w.rootViewController = UIHostingController(rootView: view.environment(store).tint(Theme.ink))
        w.makeKeyAndVisible()
        return w
    }

    /// At 3x whatever the simulator.
    private func draw(_ w: UIWindow) -> UIImage {
        let f = UIGraphicsImageRendererFormat()
        f.scale = 3
        return UIGraphicsImageRenderer(bounds: w.bounds, format: f).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
    }

    /// The round glass buttons: square views of 44pt (48 on the iPhone Duo), in the window.
    private func circles(in w: UIWindow) -> [CGRect] {
        func all(_ v: UIView) -> [UIView] { [v] + v.subviews.flatMap(all) }
        return all(w).map { $0.convert($0.bounds, to: nil) }
            .filter { $0.width > 43.5 && $0.width < 48.5 && abs($0.width - $0.height) < 0.5 }
    }

    /// How far the ink inside a circle is from its middle, in 3x pixels: what differs most from the glass, away from the rim.
    private func offset(in circle: CGRect, of image: UIImage) throws -> (dx: Double, dy: Double) {
        let n = Int((circle.width * 3).rounded())
        let box = CGRect(x: (circle.minX * 3).rounded(), y: (circle.minY * 3).rounded(), width: CGFloat(n), height: CGFloat(n))
        let cg = try XCTUnwrap(image.cgImage?.cropping(to: box))
        var px = [UInt8](repeating: 0, count: n * n)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: n, height: n))
        let glass = Int(px.sorted()[px.count / 2])
        var ink = px.map { UInt8(min(255, abs(Int($0) - glass))) }
        let mid = Double(n) / 2
        for y in 0..<n { for x in 0..<n where hypot(Double(x) + 0.5 - mid, Double(y) + 0.5 - mid) > mid - 10 { ink[y * n + x] = 0 } }
        let floor = (ink.max() ?? 0) / 4
        XCTAssertGreaterThan(floor, 20, "an icon to measure")
        for i in ink.indices where ink[i] < floor { ink[i] = 0 }
        let b = try XCTUnwrap(Ink.box(alpha: ink, width: n, height: n))
        return (Double(b.midX) - mid, Double(b.midY) - mid)
    }

    /// Shots of every kind of screen, light and dark. Only with TEST_RUNNER_SURFERS_SHOTS=<folder>; each shot comes
    /// with a <name>.json that says where every button is, for measuring it.
    func testButtonShots() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let folder = URL(fileURLWithPath: dir)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let snap = BigChat.snapshot(Self.state())
        let only = ProcessInfo.processInfo.environment["SURFERS_ONLY"]
        spoken(true)
        defer { spoken(false) }
        // SURFERS_STYLE=dark or light: one look per simulator, so two can shoot side by side.
        let look = ProcessInfo.processInfo.environment["SURFERS_STYLE"]
        for style in [UIUserInterfaceStyle.dark, .light] where look == nil || look == (style == .dark ? "dark" : "light") {
            for (name, view) in try Self.screens(snap) where only == nil || only!.split(separator: ",").contains(Substring(name)) {
                let w = show(view, snap, style, scene, artifact: name == "artifact" ? try Self.artifact() : nil, draft: name == "task-typing" ? "Hello" : nil)
                try await Task.sleep(for: .seconds(1.3))
                let file = "\(name)-\(style == .dark ? "dark" : "light")"
                let buttons = elements(w).filter { $0.accessibilityTraits.contains(.button) }.map { e -> [String: Any] in
                    let f = e.accessibilityFrame
                    return ["label": e.accessibilityLabel ?? "", "x": f.minX, "y": f.minY, "w": f.width, "h": f.height]
                }
                try JSONSerialization.data(withJSONObject: buttons).write(to: folder.appendingPathComponent(file + ".json"))
                try draw(w).pngData()?.write(to: folder.appendingPathComponent(file + ".png"))
                w.isHidden = true
            }
        }
    }

    private static func artifact() throws -> Message {
        ThumbCache.shared.put("f_mock", .page("<!doctype html><body style='font:16px -apple-system;margin:20px'><h2>Mock</h2></body>"))
        return try JSONDecoder().decode(Message.self, from: Data(#"{"id":"a1","projectId":"p_night","role":"artifact","text":"Teaser mock","at":1700000000000,"attachments":[{"id":"f_mock","name":"mock.html","size":2048}]}"#.utf8))
    }

    static func screens(_ snap: Snapshot) throws -> [(String, AnyView)] {
        func pushed<V: View>(_ v: V) -> AnyView {
            // On a stack with something under it, so the system's back button shows as it does in the app.
            AnyView(NavigationStack(path: .constant([1])) { Color.clear.navigationDestination(for: Int.self) { _ in v } })
        }
        let night = try XCTUnwrap(snap.projects.first { $0.id == "p_night" })
        let surfers = try XCTUnwrap(snap.projects.first { $0.id == "p_surfers" })
        let pr = try XCTUnwrap(snap.prs.first)
        let report = try JSONDecoder().decode(ReportFile.self, from: Data(#"{"path":"notes/plan.md","size":1200}"#.utf8))
        return [
            ("home", AnyView(HomeView(side: Side(recent: ["p_night"])))),
            ("side", AnyView(HomeView(side: Side(recent: ["p_night"], open: true)))),
            ("task", pushed(TaskView(id: "t_render"))),
            ("task-typing", pushed(TaskView(id: "t_render"))),
            ("task-needs", pushed(TaskView(id: "t_search"))),
            ("chat", pushed(ProjectView(id: "p_night"))),
            ("group", pushed(GroupView(id: "g_trip"))),
            ("thread", pushed(ThreadView(id: "th_1"))),
            ("pr", pushed(PRDetailView(pr: pr))),
            ("file", pushed(FileViewerScreen(taskId: "t_render", files: [report], index: 0))),
            ("artifact", AnyView(Color.clear.screenBackground().overlay { ArtifactLayer() })),
            ("board", pushed(GlobalBoardView(filter: .constant(nil)) { _ in }.screenBackground().topFade())),
            ("tasks", AnyView(TaskSheet(projectId: "p_surfers", current: "t_air", pick: { _ in }, close: {}))),
            ("new-bot", AnyView(NewBotSheet { _ in })),
            ("bot-settings", AnyView(ProjectSettings(project: surfers) {})),
            ("bot-settings-night", AnyView(ProjectSettings(project: night) {})),
            ("settings", AnyView(SettingsSheet())),
        ]
    }

    /// SwiftUI only builds what VoiceOver reads once something asks for it (see SideViewTests).
    private func spoken(_ on: Bool) {
        guard let lib = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW), let sym = dlsym(lib, "_AXSSetAutomationEnabled") else { return }
        typealias Set = @convention(c) (Int32) -> Void
        unsafeBitCast(sym, to: Set.self)(on ? 1 : 0)
    }

    private func elements(_ root: NSObject, depth: Int = 0) -> [NSObject] {
        guard depth < 40 else { return [] }
        var out: [NSObject] = [root]
        var kids: [Any] = root.accessibilityElements ?? []
        let n = root.accessibilityElementCount()
        if kids.isEmpty, n > 0, n != NSNotFound { kids = (0..<n).compactMap { root.accessibilityElement(at: $0) } }
        if kids.isEmpty { kids = (root as? UIView)?.subviews ?? [] }
        for k in kids { if let o = k as? NSObject { out += elements(o, depth: depth + 1) } }
        return out
    }
}
