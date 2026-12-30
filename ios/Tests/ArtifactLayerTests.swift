import SwiftUI
import WebKit
import XCTest
@testable import Surfers

/// The open artifact in a real window: full screen with × and picture in picture, then small over the app.
/// Set TEST_RUNNER_SURFERS_SHOTS=<folder> to keep screenshots.
@MainActor
final class ArtifactLayerTests: XCTestCase {
    private func shot(_ w: UIWindow, _ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"], !dir.isEmpty else { return }
        let image = UIGraphicsImageRenderer(bounds: w.bounds).image { _ in w.drawHierarchy(in: w.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }

    private struct Host: View {
        let store: AppStore
        var body: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(0..<14) { i in
                        Text(i % 2 == 0 ? "Here's the routing mock. Tell me what to change." : "Rename Save to Apply")
                            .padding(12).background(i % 2 == 0 ? Theme.raised : Theme.ink, in: RoundedRectangle(cornerRadius: 18))
                            .foregroundStyle(i % 2 == 0 ? Theme.ink : Theme.onInk)
                            .frame(maxWidth: .infinity, alignment: i % 2 == 0 ? .leading : .trailing)
                    }
                }
                .padding(16)
            }
            .screenBackground()
            .overlay { ArtifactLayer() }
            .environment(store)
        }
    }

    func testFullThenSmall() async throws {
        let json = #"{"id":"a1","projectId":"p","role":"artifact","text":"Server routing mock","at":1700000000000,"attachments":[{"id":"f1","name":"mock.html","size":2048}]}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        ThumbCache.shared.put("f1", .page("""
        <!doctype html><html><head><style>body{font:16px -apple-system;margin:20px}.row{display:flex;justify-content:space-between;padding:14px;background:#f2f2f0;border-radius:10px;margin:8px 0}button{background:#141518;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-weight:600}</style></head>
        <body><h2>Server routing</h2><p>Weights for each server in the Production tier.</p><div class="row"><b>gpu-sg-1</b>50%</div><div class="row"><b>gpu-sg-2</b>30%</div><div class="row"><b>gpu-my-1</b>20%</div><button>Save</button></body></html>
        """))
        let store = AppStore()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.rootViewController = UIHostingController(rootView: Host(store: store))
        w.makeKeyAndVisible()
        store.openArtifact = m
        try await Task.sleep(for: .seconds(3))
        shot(w, "artifact-full")
        XCTAssertFalse(store.artifactSmall)

        store.artifactSmall = true
        try await Task.sleep(for: .seconds(1))
        shot(w, "artifact-pip")
        // Small, the chat behind still takes touches: only the window's own corner is the artifact's.
        let hit = w.hitTest(CGPoint(x: 60, y: 300), with: nil)
        XCTAssertNotNil(hit)

        // Closing from small clears it and the next one opens full screen.
        store.openArtifact = nil
        XCTAssertFalse(store.artifactSmall)
        w.isHidden = true
    }

    /// At its card the page is as wide as the card, starts at its corner and shows as much as fits; at rest it is itself.
    func testThePageStartsOnItsCard() {
        let screen = CGSize(width: 400, height: 860)
        let page = CGRect(x: 0, y: 60, width: 400, height: 766)
        let card = CGRect(x: 16, y: 420, width: 320, height: 210)
        func look(_ t: Double, card: CGRect?, calm: Bool = false) -> FromCard.Look { .init(t: t, card: card, page: page, screen: screen, top: 60, calm: calm) }
        let on = look(1, card: card)
        XCTAssertEqual(on.scale, 0.8, accuracy: 0.001)
        XCTAssertEqual(on.x, 16, accuracy: 0.001)
        XCTAssertEqual(on.y, 420, accuracy: 0.001)
        XCTAssertEqual(on.height * on.scale, 210, accuracy: 0.001)
        XCTAssertEqual(on.corner * on.scale, Theme.Radius.card, accuracy: 0.001)
        XCTAssertEqual(on.cut, 60)
        XCTAssertEqual(on.opacity, 0)
        XCTAssertEqual(look(0, card: card), look(0, card: nil))
        XCTAssertEqual(look(0, card: card).height, 860)
        // Nothing travels with Reduce Motion, nor without a card to come from.
        XCTAssertEqual(look(0.5, card: nil, calm: true).scale, 1)
        XCTAssertEqual(look(0.5, card: nil).x, 0)
    }

    /// Opened from its card, closed again halfway, opened once more: each time it ends where the last tap says.
    /// With SURFERS_SHOTS a script films it while card.ready is there.
    func testOutOfItsCardAndBack() async throws {
        let json = #"{"id":"a9","projectId":"p","role":"artifact","text":"Server routing mock","at":1700000000000,"attachments":[{"id":"f9","name":"mock.html","size":2048}]}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        ThumbCache.shared.put("f9", .page("<!doctype html><html><head><style>body{font:16px -apple-system;margin:20px;background:#1c1c1e;color:#fff}.row{padding:14px;background:#333;border-radius:10px;margin:8px 0}</style></head><body><h2>Server routing</h2><p>Weights for each server.</p><div class=row>gpu-sg-1</div><div class=row>gpu-sg-2</div><div class=row>gpu-my-1</div></body></html>"))
        let store = AppStore()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.overrideUserInterfaceStyle = .dark
        w.rootViewController = UIHostingController(rootView: CardHost(store: store, message: m))
        w.makeKeyAndVisible()
        try await Task.sleep(for: .seconds(1.5))
        let card = try XCTUnwrap(CardSpots.rect("a9"))
        for _ in 0..<60 where ThumbCache.shared.picture(for: "f9", dark: true) == nil { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertGreaterThan(card.width, 200)
        let dir = ProcessInfo.processInfo.environment["SURFERS_SHOTS"] ?? ""
        let film = URL(fileURLWithPath: dir).appendingPathComponent("card.ready")
        if !dir.isEmpty { try Data().write(to: film); try await Task.sleep(for: .seconds(2.5)) }
        func pages(_ v: UIView) -> [WKWebView] { (v as? WKWebView).map { [$0] } ?? v.subviews.flatMap(pages) }
        let before = pages(w).count

        store.openArtifact = m
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(pages(w).count, before + 1)
        shot(w, "card-open")
        store.openArtifact = nil
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(pages(w).count, before, "closed, its page is gone")

        store.openArtifact = m
        try await Task.sleep(for: .milliseconds(140))
        store.openArtifact = nil
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertEqual(pages(w).count, before, "closed on the way, it goes back")
        XCTAssertNil(store.openArtifact)
        if !dir.isEmpty { try? FileManager.default.removeItem(at: film); try await Task.sleep(for: .seconds(1)) }
        w.isHidden = true
    }

    private struct CardHost: View {
        let store: AppStore
        let message: Message
        var body: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Make a page for the servers").padding(12).background(Theme.ink, in: RoundedRectangle(cornerRadius: 18))
                        .foregroundStyle(Theme.onInk).frame(maxWidth: .infinity, alignment: .trailing)
                    Text("Here's the routing mock. Tell me what to change.").padding(12).background(Theme.crew, in: RoundedRectangle(cornerRadius: 18))
                    ArtifactCard(message: message).padding(.trailing, 48)
                }
                .padding(16).padding(.top, 180)
            }
            .screenBackground()
            .overlay { ArtifactLayer() }
            .environment(store)
        }
    }

    private final class Catch: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var got: [[String: Any]] = []
        var loaded = false
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { if let b = m.body as? [String: Any] { got.append(b) } }
        func webView(_ w: WKWebView, didFinish n: WKNavigation!) { loaded = true }
    }

    /// Commenting, a tap on the page pins a note naming what's there and presses nothing; pins are drawn on the page.
    func testPageTapPinsANote() async throws {
        let c = Catch()
        let config = WKWebViewConfiguration()
        config.userContentController.add(c, name: PageFrame.handler)
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 600), configuration: config)
        web.navigationDelegate = c
        // In a window, as in the app. On GitHub's slow Macs, in no window and with only 5 s for the page to load, its
        // script calls failed (InvalidTransition idle → failed(deinit)): WebKit can hold back a page that isn't shown.
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = CGRect(x: 0, y: 0, width: 400, height: 600)
        let host = UIViewController()
        host.view.addSubview(web)
        w.rootViewController = host
        w.makeKeyAndVisible()
        defer { w.isHidden = true }
        // Kept until the end: the load's navigation goes when nothing holds it.
        let navigation = web.loadHTMLString(PageFrame.framed("<!doctype html><html><head></head><body style='margin:0'><p style='margin:0;height:40px'>Hi</p><button id=b style='width:120px;height:40px' onclick='window.pressed=1'>Save</button></body></html>"), baseURL: nil)
        defer { withExtendedLifetime(navigation) {} }
        // Up to 60 s: a cold web process on a slow Mac took far longer than the 5 s this used to allow.
        let loaded = await Wait.until(60) { c.loaded }
        XCTAssertTrue(loaded, "the page loaded")
        guard loaded else { return }
        _ = try await web.evaluateJavaScript(PageFrame.marks(commenting: true, pins: [ArtifactPin(n: 1, x: 0.5, y: 100, what: "", note: "")]))
        _ = try await web.evaluateJavaScript("document.getElementById('b').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 })); 1")
        await Wait.until(10) { !c.got.isEmpty }
        let pin = try XCTUnwrap(c.got.first { $0["surfersPage"] as? String == "pin" })
        XCTAssertEqual(pin["what"] as? String, "the \"Save\" button")
        XCTAssertEqual((pin["x"] as? NSNumber)?.doubleValue ?? 0, 0.15, accuracy: 0.01)
        XCTAssertEqual((pin["y"] as? NSNumber)?.doubleValue, 60)
        let pressed = try await web.evaluateJavaScript("window.pressed || 0") as? Int
        XCTAssertEqual(pressed, 0, "the button didn't press")
        let marks = try await web.evaluateJavaScript("document.querySelectorAll('#__surfers_pins div').length") as? Int
        XCTAssertEqual(marks, 1)
    }

    private struct PageHost: View {
        let store: AppStore
        let html: String
        var body: some View { PageView(html: html, projectId: "p", store: store) }
    }

    private func webView(in v: UIView) -> WKWebView? {
        if let web = v as? WKWebView { return web }
        for s in v.subviews { if let web = webView(in: s) { return web } }
        return nil
    }

    /// A page asks for a message, a link and data as it opens and from a press a script makes up. None of it counts as yours.
    func testAPageCannotPressForYou() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.frame = scene.screen.bounds
        w.rootViewController = UIHostingController(rootView: PageHost(store: AppStore(), html: """
        <!doctype html><html><head></head><body><button id="b">Ask</button><script>
          window.said = [];
          function ask(how) { window.surfers.prompt('Hi').then(function () { said.push(how + ' went'); }, function (e) { said.push(how + ': ' + e.message); }); }
          b.onclick = function () { ask('press'); };
          ask('open'); b.click();
          try { window.webkit.messageHandlers.surfersHands.postMessage('click'); said.push('reached'); } catch (e) { said.push('no hands here'); }
        </script></body></html>
        """))
        w.makeKeyAndVisible()
        defer { w.isHidden = true }
        let found = await Wait.until(20) { self.webView(in: w) != nil }
        XCTAssertTrue(found)
        let web = try XCTUnwrap(webView(in: w))
        var said: [String] = []
        for _ in 0..<120 where said.count < 3 {
            try await Task.sleep(for: .milliseconds(500))
            said = (try? await web.evaluateJavaScript("window.said || []") as? [String]) ?? []
        }
        XCTAssertEqual(Set(said), ["open: " + PagePress.needed, "press: " + PagePress.needed, "no hands here"])
    }

    /// The small window rests above a chat's message box, not on its Send button.
    func testPipRestsAboveTheDock() {
        let screen = CGSize(width: 440, height: 860)
        let pip = PipSpot().frame(in: PipSpot.area(screen))
        XCTAssertLessThanOrEqual(pip.maxY, screen.height - PipSpot.dock)
        XCTAssertEqual(pip.maxX, 440 - PipSpot.margin)
    }
}
