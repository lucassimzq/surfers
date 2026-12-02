import WebKit
import XCTest
@testable import Surfers

/// The sandbox screen through the relay: the address, the ticket, and the page's stand-in WebSocket.
@MainActor
final class ScreenRelayTests: XCTestCase {
    func testPageAddressAndTicket() {
        XCTAssertEqual(ScreenRelay.pageURL("/sbx/abcdefghij12/vnc.html?autoconnect=1&path=sbx/abcdefghij12/websockify")?.absoluteString,
                       "surfers-sbx://mac/sbx/abcdefghij12/vnc.html?autoconnect=1&path=sbx/abcdefghij12/websockify")
        XCTAssertNil(ScreenRelay.pageURL("https://example.com/vnc.html"))
        XCTAssertEqual(ScreenRelay.ticket(in: "ws://mac/sbx/Ab_c-defghij12/websockify"), "Ab_c-defghij12")
        XCTAssertNil(ScreenRelay.ticket(in: "ws://mac/other"))
        XCTAssertEqual(ScreenRelay.mime("js"), "text/javascript")
    }

    private final class Catcher: NSObject, WKScriptMessageHandler {
        var got: [[String: Any]] = []
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
            if let b = m.body as? [String: Any] { got.append(b) }
        }
    }

    /// What noVNC does with a WebSocket, against the stand-in: open, send a byte view, get bytes back, close.
    func testStandInWebSocketDoesWhatNoVNCNeeds() async throws {
        let catcher = Catcher()
        let config = WKWebViewConfiguration()
        config.userContentController.add(catcher, name: ScreenRelay.handler)
        config.userContentController.addUserScript(WKUserScript(source: ScreenRelay.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 100, height: 100), configuration: config)
        let nav = Loaded()
        web.navigationDelegate = nav
        web.loadHTMLString("<html><body></body></html>", baseURL: nil)
        try await nav.wait()

        _ = try await web.evaluateJavaScript("""
        window.log = [];
        const ws = new WebSocket('ws://mac/sbx/abcdefghij12/websockify', ['binary']);
        ws.binaryType = 'arraybuffer';
        for (const k of ['send', 'close', 'binaryType', 'onerror', 'onmessage', 'onopen', 'protocol', 'readyState']) if (!(k in ws)) log.push('missing ' + k);
        ws.onopen = () => { log.push('open ' + ws.protocol + ' ' + (ws.readyState === WebSocket.OPEN)); ws.send(new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4)); };
        ws.onmessage = (e) => log.push('msg ' + Array.from(new Uint8Array(e.data)).join(','));
        ws.addEventListener('close', (e) => log.push('close ' + e.code));
        window.ws = ws;
        1
        """)
        try await until { catcher.got.contains { $0["op"] as? String == "open" } }
        let open = catcher.got.first { $0["op"] as? String == "open" }!
        XCTAssertEqual(open["url"] as? String, "ws://mac/sbx/abcdefghij12/websockify")
        XCTAssertEqual(open["protocols"] as? [String], ["binary"])
        let id = open["id"] as! Int

        _ = try await web.evaluateJavaScript("__sbx.open(\(id), 'binary'); __sbx.data(\(id), '\(Data([7, 8, 255]).base64EncodedString())'); 1")
        try await until { catcher.got.contains { $0["op"] as? String == "send" } }
        let sent = catcher.got.first { $0["op"] as? String == "send" }!
        XCTAssertEqual(Data(base64Encoded: sent["data"] as! String), Data([1, 2, 3]))

        _ = try await web.evaluateJavaScript("__sbx.close(\(id)); 1")
        let log = try await web.evaluateJavaScript("log.join('|')") as? String
        XCTAssertEqual(log, "open binary true|msg 7,8,255|close 1000")
    }

    /// noVNC is ES modules importing each other: they must load from the custom scheme, like ScreenRelay serves them.
    func testModulesLoadFromTheCustomScheme() async throws {
        final class Files: NSObject, WKURLSchemeHandler {
            let files = [
                "/sbx/abcdefghij12/vnc.html": ("text/html", "<html><head><script type=\"module\" src=\"app/ui.js\"></script></head><body></body></html>"),
                "/sbx/abcdefghij12/app/ui.js": ("application/javascript", "import { word } from '../core/rfb.js'; window.loaded = word;"),
                "/sbx/abcdefghij12/core/rfb.js": ("application/javascript", "export const word = 'modules ok';"),
            ]
            func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
                let url = task.request.url!
                guard let (type, body) = files[url.path] else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
                task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type])!)
                task.didReceive(Data(body.utf8))
                task.didFinish()
            }
            func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
        }
        let files = Files()
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(files, forURLScheme: ScreenRelay.scheme)
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 100, height: 100), configuration: config)
        web.load(URLRequest(url: ScreenRelay.pageURL("/sbx/abcdefghij12/vnc.html?autoconnect=1")!))
        var word: String?
        for _ in 0..<150 where word == nil {
            try await Task.sleep(for: .milliseconds(20))
            word = try? await web.evaluateJavaScript("window.loaded || null") as? String
        }
        XCTAssertEqual(word, "modules ok")
    }

    private func until(_ ok: () -> Bool) async throws {
        for _ in 0..<100 {
            if ok() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("timed out")
    }

    private final class Loaded: NSObject, WKNavigationDelegate {
        private var done = false
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done = true }
        func wait() async throws {
            for _ in 0..<250 where !done { try await Task.sleep(for: .milliseconds(20)) }
        }
    }
}
