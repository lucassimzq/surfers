import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { FakeEngine } from '../src/server/engine.js';
import { FACES, FrameServer, PAGE_MAX, windowPolicy, type ScreenHost } from '../src/server/frame-server.js';
import { startApp } from '../src/server/main.js';
import { FileSecrets } from '../src/server/secrets.js';
import { artifactTool } from '../src/server/artifacts.js';
import { usesLiveData } from '../src/shared/apps.js';
import { LIVE_PAGE_POLICY, PAGE_POLICY, framedPage, outOfReach, readsLiveData } from '../src/shared/page-frame.js';

const page = '<!doctype html><title>Plan</title><h1>Plan</h1>';
const live = '<h1>Jobs</h1><script>window.surfers.data.get("jobs")</script>';

/** Stands in for the container's screen server: a page, a file and a websocket that echoes. */
const container = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': req.url?.startsWith('/vnc.html') ? 'text/html' : 'text/javascript', 'content-security-policy': 'from-the-container' });
  res.end(req.url?.startsWith('/vnc.html') ? '<html><head></head><body>screen</body></html>' : 'file ' + req.url);
});
new WebSocketServer({ server: container }).on('connection', (ws) => ws.on('message', (d) => ws.send('echo ' + d)));
let containerPort = 0;
const healed: string[] = [];
const screens: ScreenHost = {
  checkTicket: (t) => (t === 'ticket-for-window' ? { id: 'box', who: 'local' } : t === 'ticket-for-phone1' ? { id: 'box', who: 'device:phone' } : t === 'ticket-for-stopped' ? { id: 'off', who: 'local' } : null),
  target: async (id) => {
    if (id === 'off') throw new Error('The sandbox is not running');
    return { port: containerPort };
  },
  healScreen: async (id) => void healed.push(id),
};
const frames = new FrameServer(screens, () => ['http://127.0.0.1:4317']);

beforeAll(async () => {
  await new Promise<void>((r) => container.listen(0, '127.0.0.1', r));
  containerPort = (container.address() as net.AddressInfo).port;
  await frames.listen();
});
afterAll(async () => {
  await frames.close();
  container.closeAllConnections();
  await new Promise((r) => container.close(r));
});

/** A request with the Host header written by hand, which fetch doesn't allow. */
const ask = (origin: string, at: string, host: string) =>
  new Promise<number>((resolve, reject) => http.get(origin + at, { headers: { host } }, (r) => (r.resume(), resolve(r.statusCode!))).on('error', reject));

describe('the frames’ own address', () => {
  it('serves a page it was given, sandboxed, and only to the app’s window', async () => {
    const url = frames.page(page);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/page\/[\w-]{43}$/);
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(framedPage(page));
    expect(r.headers.get('content-security-policy')).toBe('sandbox allow-scripts allow-forms; frame-ancestors http://127.0.0.1:4317');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('gives the same page the same address, and an unknown one nothing', async () => {
    expect(frames.page(page)).toBe(frames.page(page));
    expect(frames.page(page)).not.toBe(frames.page(live));
    expect((await fetch(`${frames.origin}/page/${'x'.repeat(43)}`)).status).toBe(404);
    for (const at of ['/', '/page/', '/api/state', '/index.html']) expect((await fetch(frames.origin + at)).status, at).toBe(404);
  });

  it('lets go of the pages shown longest ago once it holds too much', async () => {
    const f = new FrameServer(screens, () => []);
    await f.listen();
    const big = (n: number) => String(n).padEnd(50 * 1024 * 1024, 'x');
    const [a, b] = [f.page(big(1)), f.page(big(2))];
    expect((await fetch(a, { method: 'GET' })).status).toBe(200);
    // The first was just shown, so the second goes.
    f.page(big(3));
    expect((await fetch(a)).status).toBe(200);
    expect((await fetch(b)).status).toBe(404);
    await f.close();
  });

  it('passes a sandbox’s screen on for the window’s own ticket only', async () => {
    const at = (t: string, rest: string) => fetch(`${frames.origin}/sbx/${t}${rest}`);
    const r = await at('ticket-for-window', '/vnc.html?autoconnect=1');
    expect(await r.text()).toContain('screen');
    // Ours goes over whatever the container says.
    expect(r.headers.get('content-security-policy')).toBe('frame-ancestors http://127.0.0.1:4317');
    expect(await (await at('ticket-for-window', '/app/ui.js')).text()).toBe('file /app/ui.js');
    expect((await at('ticket-for-phone1', '/vnc.html')).status).toBe(403);
    expect((await at('ticket-nobody-has', '/vnc.html')).status).toBe(403);
    const off = await at('ticket-for-stopped', '/vnc.html');
    expect([off.status, await off.text()]).toEqual([409, 'The sandbox is not running']);
  });

  it('carries the screen’s websocket the same way', async () => {
    const open = (t: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`${frames.origin.replace('http', 'ws')}/sbx/${t}/websockify`);
        ws.on('open', () => ws.send('hi'));
        ws.on('message', (d) => (resolve(String(d)), ws.close()));
        ws.on('error', () => resolve('refused'));
      });
    expect(await open('ticket-for-window')).toBe('echo hi');
    expect(healed).toEqual(['box']);
    expect(await open('ticket-for-phone1')).toBe('refused');
    expect(await open('ticket-nobody-has')).toBe('refused');
  });

  it('refuses a websocket whose address it cannot read, and keeps running', async () => {
    const status = await new Promise((resolve, reject) => {
      const { port } = new URL(frames.origin);
      http.get({ host: '127.0.0.1', port, path: '//', headers: { Connection: 'Upgrade', Upgrade: 'websocket' } }, (r) => (r.resume(), resolve(r.statusCode))).on('error', reject);
    });
    expect(status).toBe(400);
    expect((await fetch(frames.page(page))).status).toBe(200);
  });

  it('answers only when asked by a local name', async () => {
    const at = new URL(frames.page(page)).pathname;
    expect(await ask(frames.origin, at, 'surfers.example:80')).toBe(403);
    expect(await ask(frames.origin, at, 'localhost:1')).toBe(200);
  });
});

describe('the app’s own address', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-frames-'));
  let app: Awaited<ReturnType<typeof startApp>>;
  let base = '';
  const post = (p: string, body: string, token = 'tok') => fetch(base + p, { method: 'POST', headers: { 'x-surfers-token': token }, body });
  beforeAll(async () => {
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
    base = `http://127.0.0.1:${app.port}`;
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(data, { recursive: true, force: true });
  });

  it('hands a page over and gets another address back', async () => {
    const r = await post('/api/pages', live);
    const { url } = (await r.json()) as { url: string };
    expect(new URL(url).port).not.toBe(String(app.port));
    const shown = await fetch(url);
    expect(await shown.text()).toBe(framedPage(live));
    expect(shown.headers.get('content-security-policy')).toContain(`frame-ancestors ${base} http://localhost:${app.port}`);
    expect((await post('/api/pages', live, 'wrong')).status).toBe(401);
    expect((await post('/api/pages', 'x'.repeat(PAGE_MAX + 1))).status).toBe(413);
  });

  it('serves the window its files under a policy that frames only the other address, and nothing of a sandbox', async () => {
    const { url } = (await (await post('/api/pages', page)).json()) as { url: string };
    const r = await fetch(base + '/sbx/ticket-for-window/vnc.html');
    // The window's own page, or "not built" when there is no build here: never a container's.
    expect(await r.text()).not.toContain('screen</body>');
    if (r.ok) expect(r.headers.get('content-security-policy')).toBe(windowPolicy(new URL(url).origin));
    const ws = new WebSocket(`${base.replace('http', 'ws')}/sbx/ticket-for-window/websockify`);
    expect(await new Promise((resolve) => (ws.on('open', () => resolve('open')), ws.on('error', () => resolve('refused'))))).toBe('refused');
  });
});

describe('the policies', () => {
  it('keeps the window to its own scripts and requests', () => {
    const p = windowPolicy('http://127.0.0.1:5555');
    expect(p).toContain("default-src 'none'");
    expect(p).toMatch(/script-src 'self' 'wasm-unsafe-eval';/);
    expect(p).toContain('frame-src http://127.0.0.1:5555;');
    expect(p).toMatch(/connect-src 'self' ipc: http:\/\/ipc\.localhost;/);
    // Pictures: ours, and the faces on pull request cards.
    expect(p).toContain(`img-src 'self' data: blob: ${FACES.join(' ')};`);
    expect(p).not.toMatch(/img-src[^;]* https:(\s|;)/);
  });

  it('gives a page its live data or the open web, not both', () => {
    for (const html of [
      'surfers.data.get()',
      'window.surfers?.data.onChange(draw)',
      "surfers['data']",
      'const S = window.surfers;',
      'const { data } = window.surfers',
      'if (window.surfers) start(window.surfers)',
      "self['surfers'].x",
    ]) {
      expect(readsLiveData(html), html).toBe(true);
      expect(framedPage(html), html).toContain(LIVE_PAGE_POLICY);
    }
    for (const html of ['<h1>Surfers</h1> heysurfers.com', 'window.surfers.prompt("Go")', 'surfers.prompt("Go")', 'window.surfers.onStatus(f)', page]) {
      expect(readsLiveData(html), html).toBe(false);
      expect(framedPage(html), html).toContain(PAGE_POLICY);
    }
  });

  it('counts every page that becomes an App by its data as one that reads it', () => {
    for (const html of ['surfers.data', 'window.surfers . data.get()', 'await window.surfers.data.get("x")']) expect([usesLiveData(html), readsLiveData(html)], html).toEqual([true, true]);
  });

  it('tells whoever wrote a page with live data what it will not get', async () => {
    const page = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><link href="https://styles.example/a.css" rel="stylesheet">
      <script src="https://cdn.jsdelivr.net/npm/chart.js"></script><script type="module">import x from 'https://esm.sh/x'; import('https://modules.example/y.js');
      const rows = await window.surfers.data.get('films'); fetch(\`https://api.example/v1?q=1\`);</script>
      <style>body { background: url(https://pictures.example/bg.png) }</style><img src="https://pictures.example/a.png"> <a href="https://links.example/">A link is fine</a>`;
    expect(outOfReach(page).sort()).toEqual(['api.example', 'modules.example', 'pictures.example', 'styles.example']);
    // The open web is there for a page without live data.
    expect(outOfReach(page.replace('window.surfers.data', 'store'))).toEqual([]);
    const tool = artifactTool(() => [], async () => ({ app: true }), true);
    const said = async (content: string) => String((await tool.run({ title: 'Films', content, format: 'html' })) as string);
    expect(await said(page)).toContain('gets nothing from');
    expect(await said(live)).not.toContain('gets nothing from');
  });

  it('leaves a page with live data no way to other sites but libraries and fonts', () => {
    const rule = (name: string) => LIVE_PAGE_POLICY.split('; ').find((d) => d.startsWith(name + ' '))!;
    expect(rule('connect-src')).toBe("connect-src 'none'");
    expect(rule('img-src')).toBe('img-src data: blob:');
    expect(rule('media-src')).toBe('media-src data: blob:');
    for (const name of ['script-src', 'style-src', 'font-src']) expect(rule(name), name).not.toMatch(/ https:( |$)/);
    expect(framedPage(live)).toContain('RTCPeerConnection');
    expect(framedPage(page)).not.toContain('RTCPeerConnection');
  });
});
