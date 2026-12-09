import Foundation
import WebKit

/// A sandbox's live screen through the relay (docs/relay-api.md, "Sandbox screens", in the Mac repo).
///
/// The noVNC page loads from `surfers-sbx://mac/sbx/<ticket>/…`: each file is a sealed GET to the Mac. The page's
/// WebSocket is swapped for a stand-in (ScreenRelay.script) that hands bytes to this class, which sends them to the
/// Mac as sealed sbx_ messages and passes the Mac's sbx_data back into the page.
@MainActor
final class ScreenRelay: NSObject, WKURLSchemeHandler, WKScriptMessageHandler {
    static let scheme = "surfers-sbx"
    static let handler = "surfersSbx"

    /// The page's address on the custom scheme, for the path the Mac sent ("/sbx/<ticket>/vnc.html?…").
    static func pageURL(_ path: String) -> URL? {
        guard path.hasPrefix("/sbx/") else { return nil }
        return URL(string: "\(scheme)://mac\(path)")
    }

    /// noVNC's own files don't change between opens, so they are kept for the app's run. Never the page itself.
    private static var cache: [String: (String, Data)] = [:]

    let api: MacAPI
    weak var web: WKWebView?
    private var running: Set<ObjectIdentifier> = []
    /// The page's sockets by stream id, and back.
    private var sockets: [String: Int] = [:]
    /// Input from the page, gathered for a moment so a finger drag doesn't send a message for every move.
    private var outgoing: [String: Data] = [:]
    private var flushing = false
    /// The stream that last opened: the phone's own clicks and keys go into it.
    private var current: String?
    /// When it opened: noVNC's handshake runs first, and a click in the middle of it would break the stream.
    private var openedAt = Date.distantPast
    /// Where noVNC drew the screen, each time it changes (the page reports it, see `frameScript`).
    var onFrame: (([String: Any]) -> Void)?

    init(api: MacAPI) {
        self.api = api
        super.init()
        api.relay.onScreen = { [weak self] m in self?.received(m) }
    }

    /// The screen went away: close its streams on the Mac and stop listening.
    func close() {
        for sid in sockets.keys { api.relay.post(to: api.mac, ["t": "sbx_close", "sid": sid]) }
        sockets = [:]
        current = nil
        api.relay.onScreen = { _ in }
    }

    // MARK: The page's files

    /// Whether a page may ask the Mac for this path (still percent-encoded): /sbx/<ticket>/ and plain file names under
    /// it. Nothing that steps out ("..") and no encoded slash or backslash, whatever their case.
    nonisolated static func allowed(_ path: String) -> Bool {
        let low = path.lowercased()
        guard !low.contains(".."), !low.contains("%2f"), !low.contains("%5c") else { return false }
        return path.range(of: "^/sbx/[A-Za-z0-9_-]{10,}(/[A-Za-z0-9_.~-]+)*/?$", options: .regularExpression) != nil
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        // The address as written, not decoded: url.path turns %2F into "/", so "/sbx/x%2F..%2F..%2Fapi%2Fstate" passed a
        // check of the decoded path and reached the Mac's own API.
        guard let url = task.request.url, let asked = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath, Self.allowed(asked) else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let path = asked + (url.query.map { "?" + $0 } ?? "")
        // The part after the ticket: the same file for every ticket.
        let rest = asked.split(separator: "/", maxSplits: 2).dropFirst(2).first.map(String.init) ?? ""
        let id = ObjectIdentifier(task)
        running.insert(id)
        Task { @MainActor in
            var type = "application/octet-stream"
            var status = 200
            var body = Data()
            if let hit = Self.cache[rest] {
                (type, body) = hit
            } else {
                do {
                    let (s, headers, data) = try await api.relay.request(to: api.mac, "GET", path, timeout: 30)
                    status = s
                    body = data
                    type = headers["content-type"] ?? Self.mime(url.pathExtension)
                    if s == 200, !rest.hasPrefix("vnc.html"), !rest.isEmpty { Self.cache[rest] = (type, data) }
                } catch {
                    guard running.remove(id) != nil else { return }
                    task.didFailWithError(error)
                    return
                }
            }
            guard running.remove(id) != nil else { return }
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": type, "Content-Length": String(body.count), "Cache-Control": "no-store",
            ])!
            task.didReceive(response)
            task.didReceive(body)
            task.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        running.remove(ObjectIdentifier(task))
    }

    static func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": "text/html"
        case "js", "mjs": "text/javascript"
        case "css": "text/css"
        case "json": "application/json"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        case "ico": "image/x-icon"
        default: "application/octet-stream"
        }
    }

    // MARK: The page's WebSocket

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let m = message.body as? [String: Any], let op = m["op"] as? String else { return }
        if op == "frame" {
            onFrame?(m)
            return
        }
        guard let js = m["id"] as? Int else { return }
        switch op {
        case "open":
            // noVNC asks for ws://…/sbx/<ticket>/websockify; the ticket is all the Mac needs.
            let url = m["url"] as? String ?? ""
            guard let ticket = Self.ticket(in: url) else { return emit("__sbx.close(\(js),'Bad screen address')") }
            let sid = "s\(js)-" + UUID().uuidString.prefix(8)
            sockets[sid] = js
            // Not connected right now: say so at once, so noVNC tries again instead of waiting forever.
            if !api.relay.post(to: api.mac, ["t": "sbx_open", "sid": sid, "ticket": ticket, "protocols": m["protocols"] as? [String] ?? []]) {
                sockets.removeValue(forKey: sid)
                emit("__sbx.close(\(js),'Not connected')")
            }
        case "send":
            guard let sid = sid(for: js), let b64 = m["data"] as? String, let data = Data(base64Encoded: b64) else { return }
            queue(data, on: sid)
        case "close":
            guard let sid = sid(for: js) else { return }
            flushOutgoing()
            sockets.removeValue(forKey: sid)
            if current == sid { current = nil }
            api.relay.post(to: api.mac, ["t": "sbx_close", "sid": sid])
        default:
            break
        }
    }

    /// The phone's own input (RFB messages) into the open stream, in order with noVNC's. False when no stream is open.
    @discardableResult
    func input(_ data: Data) -> Bool {
        guard let sid = current, sockets[sid] != nil, !data.isEmpty, Date().timeIntervalSince(openedAt) > 1.5 else { return false }
        queue(data, on: sid)
        return true
    }

    private func queue(_ data: Data, on sid: String) {
        outgoing[sid, default: Data()].append(data)
        guard !flushing else { return }
        flushing = true
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(20))
            flushOutgoing()
        }
    }

    private func flushOutgoing() {
        flushing = false
        let all = outgoing
        outgoing = [:]
        for (sid, data) in all where sockets[sid] != nil {
            api.relay.post(to: api.mac, ["t": "sbx_send", "sid": sid, "data": data.base64EncodedString()])
        }
    }

    private func sid(for js: Int) -> String? { sockets.first { $0.value == js }?.key }

    static func ticket(in url: String) -> String? {
        guard let r = url.range(of: #"sbx/([\w-]{10,})/websockify"#, options: .regularExpression) else { return nil }
        return String(url[r].dropFirst(4).dropLast("/websockify".count))
    }

    private func received(_ m: [String: Any]) {
        guard let sid = m["sid"] as? String, let js = sockets[sid] else { return }
        switch m["t"] as? String {
        case "sbx_opened":
            let p = (m["protocol"] as? String ?? "").filter { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" }
            current = sid
            openedAt = Date()
            emit("__sbx.open(\(js),'\(p)')")
        case "sbx_data":
            // Base64 has no quotes or backslashes, so it goes into the script as it is.
            guard let b64 = m["data"] as? String, !b64.contains("'"), !b64.contains("\\") else { return }
            emit("__sbx.data(\(js),'\(b64)')")
        case "sbx_closed":
            sockets.removeValue(forKey: sid)
            if current == sid { current = nil }
            emit("__sbx.close(\(js))")
        default:
            break
        }
    }

    private func emit(_ js: String) {
        web?.evaluateJavaScript(js, completionHandler: nil)
    }

    /// Reports where noVNC drew the screen whenever it changes, and hides noVNC's own side bar: the phone has its own controls.
    static let frameScript = """
    (() => {
      const style = document.createElement('style');
      style.textContent = '#noVNC_control_bar_anchor, #noVNC_control_bar_hint { display: none !important; }';
      (document.head || document.documentElement).appendChild(style);
      let last = '';
      setInterval(() => {
        const c = document.querySelector('#noVNC_container canvas') || document.querySelector('canvas');
        if (!c || !c.width || !c.height) return;
        const r = c.getBoundingClientRect();
        const m = { op: 'frame', w: c.width, h: c.height, x: r.left, y: r.top, cw: r.width, ch: r.height, iw: window.innerWidth };
        const k = JSON.stringify(m);
        if (k === last) return;
        last = k;
        window.webkit.messageHandlers.\(handler).postMessage(m);
      }, 400);
    })();
    """

    /// Put in the page before anything else: a WebSocket that goes through the app, with what noVNC uses.
    static let script = """
    (() => {
      const socks = {};
      let next = 0;
      const post = (m) => window.webkit.messageHandlers.\(handler).postMessage(m);
      const b64 = (bytes) => {
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return btoa(s);
      };
      class RelaySocket extends EventTarget {
        constructor(url, protocols) {
          super();
          this.url = String(url);
          this.readyState = 0;
          this.protocol = '';
          this.extensions = '';
          this.binaryType = 'blob';
          this.bufferedAmount = 0;
          this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null;
          this.id = ++next;
          socks[this.id] = this;
          const ps = protocols === undefined ? [] : Array.isArray(protocols) ? protocols : [protocols];
          post({ op: 'open', id: this.id, url: this.url, protocols: ps.map(String) });
        }
        send(d) {
          if (this.readyState !== 1) return;
          let bytes;
          if (typeof d === 'string') bytes = new TextEncoder().encode(d);
          else if (d instanceof ArrayBuffer) bytes = new Uint8Array(d);
          else if (ArrayBuffer.isView(d)) bytes = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
          else return;
          post({ op: 'send', id: this.id, data: b64(bytes) });
        }
        close() {
          if (this.readyState >= 2) return;
          post({ op: 'close', id: this.id });
          this._fire('close', 1000, '');
        }
        _emit(type, e) {
          const h = this['on' + type];
          if (typeof h === 'function') h.call(this, e);
          this.dispatchEvent(e);
        }
        _fire(type, code, reason) {
          if (this.readyState === 3) return;
          this.readyState = 3;
          delete socks[this.id];
          this._emit('close', new CloseEvent('close', { code, reason, wasClean: code === 1000 }));
        }
      }
      RelaySocket.CONNECTING = 0; RelaySocket.OPEN = 1; RelaySocket.CLOSING = 2; RelaySocket.CLOSED = 3;
      Object.assign(RelaySocket.prototype, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
      window.WebSocket = RelaySocket;
      window.__sbx = {
        open(id, protocol) {
          const s = socks[id];
          if (!s || s.readyState !== 0) return;
          s.readyState = 1;
          s.protocol = protocol || '';
          s._emit('open', new Event('open'));
        },
        data(id, b) {
          const s = socks[id];
          if (!s || s.readyState !== 1) return;
          const bin = atob(b);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const data = s.binaryType === 'arraybuffer' ? bytes.buffer : new Blob([bytes]);
          s._emit('message', new MessageEvent('message', { data }));
        },
        close(id, reason) {
          const s = socks[id];
          if (!s) return;
          if (reason) s._emit('error', new Event('error'));
          s._fire('close', reason ? 1006 : 1000, reason || '');
        },
      };
    })();
    """
}
