/** Forwards a sandbox's noVNC page and its websocket from the frames' own server (frame-server.ts) to the container. */
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';

/** Matches /sbx/<ticket>/<rest>. */
export const SBX_PATH = /^\/sbx\/([\w-]{10,})(\/.*)?$/;

/**
 * noVNC gives up for good after one failed connection: its own "reconnect" setting only covers
 * clean disconnects, so a screen that wasn't ready yet, or a dropped link, leaves "Failed to
 * connect to server" and a Connect button until someone clicks it. This keeps trying instead,
 * waiting a little longer each time (up to 10 s), and starts over once a connection holds.
 */
export const RETRY_SCRIPT = `<script>(() => {
  const html = document.documentElement;
  let tries = 0, timer = 0;
  // After a failed or dropped connection noVNC is in none of its busy states and shows its Connect panel.
  const down = () => !/noVNC_(connecting|connected|disconnecting|reconnecting)/.test(html.className) && !!document.querySelector('#noVNC_connect_dlg.noVNC_open');
  const again = () => {
    timer = 0;
    const b = document.getElementById('noVNC_connect_button');
    if (b && down()) { tries++; b.click(); }
  };
  // The app's pane counts drops (a connection that ended or never held), so it can stop after a few quick ones.
  let was = '';
  const tell = () => {
    const c = html.className;
    const now = /noVNC_connected/.test(c) ? 'connected' : /noVNC_connecting/.test(c) ? 'connecting' : /noVNC_reconnecting/.test(c) ? 'reconnecting' : 'down';
    if (now === was) return;
    if ((was === 'connected' || was === 'connecting') && (now === 'down' || now === 'reconnecting') && parent !== window) parent.postMessage({ surfersScreen: 'drop' }, '*');
    if (now === 'connected' && parent !== window) parent.postMessage({ surfersScreen: 'connected' }, '*');
    was = now;
  };
  new MutationObserver(() => {
    tell();
    if (html.classList.contains('noVNC_connected')) tries = 0;
    else if (down() && !timer) timer = setTimeout(again, Math.min(10000, 1000 * 2 ** tries));
  }).observe(html, { attributes: true, subtree: true, attributeFilter: ['class'] });
})();</script>`;

/**
 * noVNC's own controls (its side bar with settings, clipboard and extra keys, the status pop-ups,
 * the big Connect panel) are hidden, so the pane shows only the sandbox's screen. Until a
 * connection holds it says "Connecting…" on black, instead of noVNC's grey page and logo.
 * On touch screens (the iPhone) the side bar stays for now: its keyboard button is the only way to type there.
 */
export const CLEAN_STYLE = `<style>
#noVNC_status, #noVNC_connect_dlg { display: none !important; }
@media (pointer: fine) { #noVNC_control_bar_anchor, #noVNC_hint_anchor { display: none !important; } }
html, body { background: #000 !important; }
#noVNC_transition { background: #000 !important; color: rgba(255, 255, 255, 0.55) !important; font: 13px -apple-system, BlinkMacSystemFont, system-ui, sans-serif !important; }
#noVNC_transition .noVNC_spinner { display: none !important; }
html:not(.noVNC_connected) #noVNC_transition { opacity: 1 !important; visibility: visible !important; }
</style>`;

/** The noVNC page with our style and retry script in it. */
export function cleanPage(html: string): string {
  const styled = html.includes('</head>') ? html.replace('</head>', CLEAN_STYLE + '</head>') : CLEAN_STYLE + html;
  return styled.includes('</body>') ? styled.replace('</body>', RETRY_SCRIPT + '</body>') : styled + RETRY_SCRIPT;
}

/** `add` are headers of ours that go over the container's own. */
export function proxyHttp(req: http.IncomingMessage, res: http.ServerResponse, port: number, rest: string, add: Record<string, string> = {}) {
  const page = /^\/vnc\.html(\?|$)/.test(rest);
  // The page is rewritten, so ask for it uncompressed.
  const headers = { ...req.headers, host: `127.0.0.1:${port}`, ...(page ? { 'accept-encoding': 'identity' } : {}) };
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: rest || '/', headers }, (r) => {
    if (page && r.statusCode === 200) {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => {
        const body = cleanPage(Buffer.concat(parts).toString('utf8'));
        const h = { ...r.headers, ...add, 'cache-control': 'no-store' };
        delete h['content-length'];
        res.writeHead(200, h);
        res.end(body);
      });
      return;
    }
    res.writeHead(r.statusCode || 502, { ...r.headers, ...add, 'cache-control': 'no-store' });
    r.pipe(res);
  });
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('The sandbox did not answer. It may still be starting.');
  });
  req.pipe(up);
}

export function proxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, port: number, rest: string) {
  const up = net.connect(port, '127.0.0.1', () => {
    const lines = [`${req.method} ${rest || '/'} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      lines.push(`${k}: ${k.toLowerCase() === 'host' ? `127.0.0.1:${port}` : req.rawHeaders[i + 1]}`);
    }
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const end = () => (up.destroy(), socket.destroy());
  up.on('error', (e) => (console.warn(`sandbox screen: no answer on port ${port}: ${e.message}`), end()));
  socket.on('error', end);
  socket.on('close', () => up.destroy());
}

export function refuse(socket: Duplex, status = 403) {
  socket.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : status === 400 ? 'Bad Request' : 'Not Found'}\r\nConnection: close\r\n\r\n`);
}

/** The noVNC page for a ticket, relative to whichever server serves /sbx. */
export function screenPath(ticket: string, password: string) {
  const q = new URLSearchParams({ autoconnect: '1', resize: 'scale', reconnect: '1', reconnect_delay: '1000', path: `sbx/${ticket}/websockify`, password });
  return `/sbx/${ticket}/vnc.html?${q}`;
}
