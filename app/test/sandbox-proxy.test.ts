import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLEAN_STYLE, RETRY_SCRIPT, proxyHttp } from '../src/server/sandbox-proxy.js';

// A stand-in for the sandbox's websockify web server, and our proxy in front of it.
let upstream: http.Server;
let proxy: http.Server;
let base = '';

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const body = req.url?.startsWith('/vnc.html') ? '<html><head><title>noVNC</title></head><body><div id="x"></div></body></html>' : 'console.log(1)';
    res.writeHead(200, { 'content-type': req.url?.startsWith('/vnc.html') ? 'text/html' : 'text/javascript', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const port = (upstream.address() as AddressInfo).port;
  proxy = http.createServer((req, res) => proxyHttp(req, res, port, req.url || '/'));
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
afterAll(() => (upstream.close(), proxy.close()));

describe('sandbox screen proxy', () => {
  it('adds the keep-trying script to the noVNC page', async () => {
    const r = await fetch(base + '/vnc.html?autoconnect=1&path=x');
    const html = await r.text();
    expect(html).toContain(RETRY_SCRIPT + '</body>');
    // noVNC's own controls are hidden.
    expect(html).toContain(CLEAN_STYLE + '</head>');
    expect(CLEAN_STYLE).toContain('#noVNC_control_bar_anchor');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('passes other files through untouched', async () => {
    const r = await fetch(base + '/app/ui.js');
    expect(await r.text()).toBe('console.log(1)');
  });
});
