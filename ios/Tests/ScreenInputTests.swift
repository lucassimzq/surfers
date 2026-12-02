import WebKit
import XCTest
@testable import Surfers

/// The phone's own clicks, scrolls and keys on the sandbox screen, and where noVNC drew it.
@MainActor
final class ScreenInputTests: XCTestCase {
    func testPointerAndKeyMessages() {
        XCTAssertEqual([UInt8](RFB.pointer(x: 300, y: 2, buttons: 1)), [5, 1, 1, 44, 0, 2])
        XCTAssertEqual([UInt8](RFB.pointer(x: -5, y: 70000, buttons: 0)), [5, 0, 0, 0, 255, 255])
        XCTAssertEqual([UInt8](RFB.key(0xFF0D, down: true)), [4, 1, 0, 0, 0, 0, 0xFF, 0x0D])
        // A click: move there, press, release.
        XCTAssertEqual(RFB.click(x: 1, y: 1).count, 18)
        XCTAssertEqual([UInt8](RFB.click(x: 1, y: 1, button: RFB.Button.right))[7], 4)
    }

    func testChordsWrapTheKey() {
        let d = [UInt8](RFB.press(0x6C, with: [RFB.Key.ctrl]))
        // ctrl down, l down, l up, ctrl up
        XCTAssertEqual(d.count, 32)
        XCTAssertEqual(Array(d[0..<2]), [4, 1]); XCTAssertEqual(Array(d[6..<8]), [0xFF, 0xE3])
        XCTAssertEqual(Array(d[8..<2 + 8]), [4, 1]); XCTAssertEqual(d[15], 0x6C)
        XCTAssertEqual(Array(d[24..<26]), [4, 0]); XCTAssertEqual(Array(d[30..<32]), [0xFF, 0xE3])
    }

    func testTypingKeysyms() {
        XCTAssertEqual(RFB.keysym("a"), 0x61)
        XCTAssertEqual(RFB.keysym("é"), 0xE9)
        XCTAssertEqual(RFB.keysym("€"), 0x0100_20AC)
        // Enter for a new line, two presses per character.
        let d = [UInt8](RFB.type("a\n"))
        XCTAssertEqual(d.count, 32)
        XCTAssertEqual(Array(d[20..<24]), [0, 0, 0xFF, 0x0D])
    }

    func testWheelDirections() {
        let down = [UInt8](RFB.wheel(x: 0, y: 0, dy: 2))
        XCTAssertEqual(down.count, 6 * 5)
        XCTAssertEqual(down[7], RFB.Button.wheelDown)
        XCTAssertEqual([UInt8](RFB.wheel(x: 0, y: 0, dy: -1))[7], RFB.Button.wheelUp)
        XCTAssertEqual([UInt8](RFB.wheel(x: 0, y: 0, dx: 1))[7], RFB.Button.wheelRight)
    }

    func testFingerUpScrollsThePageDownAndKeepsTheRest() {
        var rest = CGPoint.zero
        // 25 points up at 10 points a click: two clicks down, 5 points kept.
        let a = ScreenMotion.wheelSteps(rest: &rest, delta: CGPoint(x: 0, y: -25), pointsPerStep: 10)
        XCTAssertEqual(a.dy, 2)
        XCTAssertEqual(rest.y, -5, accuracy: 0.001)
        let b = ScreenMotion.wheelSteps(rest: &rest, delta: CGPoint(x: 0, y: -5), pointsPerStep: 10)
        XCTAssertEqual(b.dy, 1)
        let c = ScreenMotion.wheelSteps(rest: &rest, delta: CGPoint(x: 0, y: 12), pointsPerStep: 10)
        XCTAssertEqual(c.dy, -1)
        XCTAssertLessThan(ScreenMotion.gain(speed: 0), ScreenMotion.gain(speed: 2000))
    }

    func testFrameMapsPointsToSandboxPixels() {
        // noVNC drew a 1440x900 screen 360 points wide, 10 points down; the page is laid out at the view's width.
        let f = ScreenFrame.from(["w": 1440, "h": 900, "x": 0, "y": 10, "cw": 360, "ch": 225, "iw": 360], viewWidth: 360)!
        XCTAssertEqual(f.pxPerPoint, 4)
        XCTAssertEqual(f.remote(CGPoint(x: 180, y: 122.5)), CGPoint(x: 720, y: 450))
        // Off the screen stays on its edge.
        XCTAssertEqual(f.remote(CGPoint(x: -20, y: 400)), CGPoint(x: 0, y: 899))
        XCTAssertEqual(f.local(CGPoint(x: 720, y: 450)), CGPoint(x: 180, y: 122.5))
        // A page laid out wider than the view (no viewport tag) is scaled down to points.
        let g = ScreenFrame.from(["w": 1440, "h": 900, "x": 0, "y": 0, "cw": 980, "ch": 612.5, "iw": 980], viewWidth: 490)!
        XCTAssertEqual(g.rect.width, 490)
        XCTAssertNil(ScreenFrame.from(["w": 0, "h": 900, "x": 0, "y": 0, "cw": 1, "ch": 1], viewWidth: 1))
    }

    private final class Catcher: NSObject, WKScriptMessageHandler {
        var got: [[String: Any]] = []
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
            if let b = m.body as? [String: Any] { got.append(b) }
        }
    }

    private final class Loaded: NSObject, WKNavigationDelegate {
        var done = false
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done = true }
    }

    /// The page tells the phone the canvas size and where it is, and noVNC's own side bar is hidden.
    func testPageReportsWhereTheScreenIs() async throws {
        let catcher = Catcher()
        let config = WKWebViewConfiguration()
        config.userContentController.add(catcher, name: ScreenRelay.handler)
        config.userContentController.addUserScript(WKUserScript(source: ScreenRelay.frameScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 400), configuration: config)
        let nav = Loaded()
        web.navigationDelegate = nav
        web.loadHTMLString("""
        <html><head><meta name="viewport" content="width=device-width"></head><body style="margin:0">
        <div id="noVNC_control_bar_anchor">bar</div>
        <div id="noVNC_container"><canvas width="1440" height="900" style="width:320px;height:200px;display:block"></canvas></div>
        </body></html>
        """, baseURL: nil)
        for _ in 0..<150 where catcher.got.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        let m = try XCTUnwrap(catcher.got.first)
        XCTAssertEqual(m["op"] as? String, "frame")
        let f = try XCTUnwrap(ScreenFrame.from(m, viewWidth: 320))
        XCTAssertEqual(f.width, 1440)
        XCTAssertEqual(f.height, 900)
        XCTAssertEqual(f.rect.width, 320, accuracy: 0.5)
        let hidden = try await web.evaluateJavaScript("getComputedStyle(document.getElementById('noVNC_control_bar_anchor')).display") as? String
        XCTAssertEqual(hidden, "none")
    }
}
