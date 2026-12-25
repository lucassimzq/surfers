import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { newKeyPair } from '../src/server/relay-crypto';
import { isHostTooOld } from '../src/server/remote-accounts';
import { resolveRemoteStatus } from '../src/shared/remote-status';

interface FakeRelayDevice {
  id: string;
  accountId: string;
  name: string;
  kind: string;
  publicKey: string;
  token: string;
  createdAt: number;
  lastSeenAt: number;
  state: 'approved' | 'waiting' | 'denied';
  appVersion?: string | null;
  osVersion?: string | null;
  model?: string | null;
  waitUntil?: number;
}

/** Minimal in-process relay supporting email OTP, /v1/me, /v1/devices/:id, /v1/signout, and Room WebSockets. */
async function startFakeRelay() {
  const devices = new Map<string, FakeRelayDevice>();
  const byToken = new Map<string, FakeRelayDevice>();
  const codes = new Map<string, string>();
  const sockets = new Map<string, WebSocket>();
  const accountFor = (email: string) => 'acc_' + crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 12);
  const emails = new Map<string, string>();
  const o = { waits: false };

  const onlineFor = (accountId: string) =>
    [...sockets.keys()].filter((id) => devices.get(id)?.accountId === accountId && sockets.get(id)?.readyState === WebSocket.OPEN).sort();

  const broadcast = (accountId: string, msg: unknown, except?: string) => {
    const raw = JSON.stringify(msg);
    for (const [id, ws] of sockets) {
      if (id !== except && devices.get(id)?.accountId === accountId && ws.readyState === WebSocket.OPEN) ws.send(raw);
    }
  };

  const readJson = (req: http.IncomingMessage) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch {
          resolve({});
        }
      });
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const auth = () => {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      return m ? byToken.get(m[1]) || null : null;
    };
    if (url.pathname === '/' && req.method === 'GET') return json(200, { service: 'surfers-relay', signIn: ['email', 'test'] });
    if (url.pathname === '/v1/auth/email/start' && req.method === 'POST') {
      const b = await readJson(req);
      const email = String(b.email || '').trim().toLowerCase();
      const code = '482916';
      codes.set(email, code);
      return json(200, { sent: true, expiresAt: Date.now() + 600_000, testCode: code });
    }
    if (url.pathname === '/v1/auth/email/verify' && req.method === 'POST') {
      const b = await readJson(req);
      const email = String(b.email || '').trim().toLowerCase();
      const code = String(b.code || '');
      if (codes.get(email) !== code) return json(400, { error: 'wrong_code', message: 'That code isn’t right.' });
      codes.delete(email);
      const dev = b.device as { name: string; kind: string; publicKey: string; appVersion?: string; osVersion?: string; model?: string };
      const accountId = accountFor(email);
      emails.set(accountId, email);
      const id = 'dev_' + crypto.randomBytes(6).toString('hex');
      const tok = `${id}.${crypto.randomBytes(12).toString('base64url')}`;
      const row: FakeRelayDevice = {
        id,
        accountId,
        name: dev.name,
        kind: dev.kind,
        publicKey: dev.publicKey,
        token: tok,
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        state: o.waits ? 'waiting' : 'approved',
        appVersion: dev.appVersion ?? null,
        osVersion: dev.osVersion ?? null,
        model: dev.model ?? null,
      };
      devices.set(id, row);
      byToken.set(tok, row);
      broadcast(accountId, { t: 'devices' }, id);
      return json(200, {
        status: o.waits ? 'waiting_for_approval' : 'signed_in',
        token: tok,
        account: { id: accountId, email, name: 'Personal' },
        device: { id, name: row.name, kind: row.kind, publicKey: row.publicKey },
      });
    }
    const me = auth();
    if (!me) return json(401, { error: 'signed_out' });
    if (url.pathname === '/v1/me/wait' && req.method === 'POST') return json(200, { waitUntil: (me.waitUntil ??= Date.now() + 86_400_000) });
    if (url.pathname === '/v1/me' && req.method === 'GET' && me.state !== 'approved') return json(200, { status: me.state, device: { id: me.id, waitUntil: me.waitUntil ?? null } });
    if (url.pathname === '/v1/me' && req.method === 'GET') {
      const list = [...devices.values()]
        .filter((d) => d.accountId === me.accountId && d.state !== 'denied')
        .map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          publicKey: d.publicKey,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
          state: d.state,
          appVersion: d.appVersion ?? null,
          osVersion: d.osVersion,
          model: d.model,
        }));
      return json(200, {
        status: 'approved',
        account: { id: me.accountId, email: emails.get(me.accountId) || null, name: 'Personal' },
        device: { id: me.id, name: me.name, kind: me.kind, publicKey: me.publicKey },
        devices: list,
      });
    }
    if (url.pathname === '/v1/me' && req.method === 'PUT') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === '/v1/signout' && req.method === 'POST') {
      devices.delete(me.id);
      byToken.delete(me.token);
      sockets.get(me.id)?.close(4001, 'removed');
      sockets.delete(me.id);
      broadcast(me.accountId, { t: 'devices' });
      res.writeHead(204);
      res.end();
      return;
    }
    const delM = /^\/v1\/devices\/([\w-]+)$/.exec(url.pathname);
    if (delM && req.method === 'DELETE') {
      const target = devices.get(delM[1]);
      if (!target || target.accountId !== me.accountId) return json(404, { error: 'no_such_device' });
      devices.delete(target.id);
      byToken.delete(target.token);
      sockets.get(target.id)?.close(4001, 'removed');
      sockets.delete(target.id);
      broadcast(me.accountId, { t: 'devices' });
      res.writeHead(204);
      res.end();
      return;
    }
    json(404, { error: 'not_found' });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const me = m ? byToken.get(m[1]) : null;
    if (!me) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.set(me.id, ws);
      const online = onlineFor(me.accountId);
      ws.send(JSON.stringify({ t: 'hello', you: me.id, online }));
      broadcast(me.accountId, { t: 'presence', online }, me.id);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { t?: string; to?: string; id?: string; data?: string };
        if (msg.t === 'ping') return ws.send(JSON.stringify({ t: 'pong' }));
        if (msg.t === 'send' && msg.to && typeof msg.data === 'string') {
          const target = sockets.get(msg.to);
          if (!target || target.readyState !== WebSocket.OPEN) {
            return ws.send(JSON.stringify({ t: 'offline', to: msg.to, id: msg.id }));
          }
          target.send(JSON.stringify({ t: 'msg', from: me.id, id: msg.id, data: msg.data }));
        }
      });
      ws.on('close', () => {
        if (sockets.get(me.id) === ws) sockets.delete(me.id);
        broadcast(me.accountId, { t: 'presence', online: onlineFor(me.accountId) }, me.id);
      });
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    devices,
    o,
    close: async () => {
      for (const ws of sockets.values()) ws.close();
      wss.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

async function waitFor<T>(fn: () => Promise<T | false | null | undefined>, timeoutMs = 5000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('waitFor timed out');
}

describe('remote desktop accounts (two computers)', () => {
  let root = '';
  let relay: Awaited<ReturnType<typeof startFakeRelay>>;
  let home: Awaited<ReturnType<typeof startApp>>;
  let work: Awaited<ReturnType<typeof startApp>>;
  let prevAppVersion: string | undefined;

  beforeEach(async () => {
    prevAppVersion = process.env.SURFERS_APP_VERSION;
    process.env.SURFERS_APP_VERSION = '0.2.0';
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-remote-acct-'));
    relay = await startFakeRelay();
    const homeDir = path.join(root, 'home');
    const workDir = path.join(root, 'work');
    home = await startApp({
      dataDir: homeDir,
      port: 0,
      token: 'home-tok',
      engine: new FakeEngine(),
      secrets: new FileSecrets(homeDir),
      relayUrl: relay.url,
      signInRequired: false,
      deferChores: true,
    });
    work = await startApp({
      dataDir: workDir,
      port: 0,
      token: 'work-tok',
      engine: new FakeEngine(),
      secrets: new FileSecrets(workDir),
      relayUrl: relay.url,
      signInRequired: false,
      deferChores: true,
    });
  });

  afterEach(async () => {
    if (prevAppVersion === undefined) delete process.env.SURFERS_APP_VERSION;
    else process.env.SURFERS_APP_VERSION = prevAppVersion;
    await work?.close();
    await home?.close();
    await relay?.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const callApp = async (app: { port: number; token: string }, method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, {
      method,
      headers: { 'x-surfers-token': app.token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, body: j };
  };

  it('lets a remote account ask to get in without the other device', async () => {
    relay.o.waits = true;
    await callApp(work, 'POST', '/api/remote-accounts/email/start', { email: 'lost@example.com' });
    const { body: acct } = await callApp(work, 'POST', '/api/remote-accounts/email/verify', { email: 'lost@example.com', code: '482916', label: 'Personal' });
    expect(acct.waiting.number).toMatch(/^\d\d$/);
    expect(acct.waiting.until).toBeUndefined();
    const asked = await callApp(work, 'POST', `/api/remote-accounts/${acct.id}/wait`);
    expect(asked.status).toBe(200);
    const dev = [...relay.devices.values()][0]!;
    expect(asked.body.waiting).toEqual({ number: acct.waiting.number, until: dev.waitUntil });
    expect((await callApp(work, 'POST', '/api/remote-accounts/ra_nope/wait')).status).toBe(404);
    // Its time came: the relay lets it in, and the app opens the account by itself.
    dev.waitUntil = Date.now();
    dev.state = 'approved';
    expect((await callApp(work, 'POST', `/api/remote-accounts/${acct.id}/reconnect`)).status).toBe(200);
    await waitFor(async () => (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0]?.connected, 12_000);
  }, 20_000);

  it('signs Work PC into Personal via email OTP, proxies state & mutations E2E to Home PC with zero local data, handles offline and 1-click revoke', async () => {
    // 1. Home PC signs in to personal@example.com as a host ('mac') and creates a personal crew.
    await home.relayLink.emailStart('personal@example.com');
    await home.relayLink.emailVerify('482916');
    await waitFor(async () => home.relayLink.view().connected);
    const createdHome = await callApp(home, 'POST', '/api/projects', { name: 'Side Project' });
    expect(createdHome.status).toBe(200);

    // Toggle keepAwake on Home PC settings.
    const setRes = await callApp(home, 'PATCH', '/api/settings', { keepAwake: true });
    expect(setRes.status).toBe(200);
    expect(setRes.body.keepAwake).toBe(true);

    // 2. Work PC signs in to personal@example.com as a remote 'viewer' via email + 6-digit OTP.
    const startOtp = await callApp(work, 'POST', '/api/remote-accounts/email/start', { email: 'personal@example.com' });
    expect(startOtp.status).toBe(200);
    expect(startOtp.body.testCode).toBe('482916');

    const verifyOtp = await callApp(work, 'POST', '/api/remote-accounts/email/verify', {
      email: 'personal@example.com',
      code: '482916',
      label: 'Personal',
      muteNotifications: true,
    });
    expect(verifyOtp.status).toBe(200);
    const remoteId = verifyOtp.body.id as string;
    expect(remoteId).toMatch(/^ra_/);
    expect(verifyOtp.body.label).toBe('Personal');
    expect(verifyOtp.body.muteNotifications).toBe(true);

    // Wait until Work PC sees Home PC online over the Relay Room.
    const listView = await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      const acct = r.body.accounts?.find((a: { id: string; host?: { online?: boolean } }) => a.id === remoteId);
      return acct?.host?.online ? acct : null;
    });
    expect(listView.host.online).toBe(true);

    // Home PC sees Work PC in Devices as kind 'viewer'.
    const homeDevices = await waitFor(async () => {
      const devs = home.relayLink.view().devices;
      return devs.find((d) => d.kind === 'viewer') || null;
    });
    expect(homeDevices.kind).toBe('viewer');
    expect(homeDevices.online).toBe(true);

    // 3. Work PC proxies GET /api/r/:id/state/window (deflated E2E) and sees Home PC's "Side Project".
    const proxiedState = await callApp(work, 'GET', `/api/r/${remoteId}/state/window`);
    expect(proxiedState.status).toBe(200);
    expect(proxiedState.body.state.projects.some((p: { name: string }) => p.name === 'Side Project')).toBe(true);

    // Work PC proxies POST /api/r/:id/projects — creates a crew on Home PC, NOT on Work PC.
    const proxiedCreate = await callApp(work, 'POST', `/api/r/${remoteId}/projects`, { name: 'Weekend App' });
    expect(proxiedCreate.status).toBe(200);
    expect(home.store.data.projects.some((p) => p.name === 'Weekend App')).toBe(true);
    expect(work.store.data.projects.some((p) => p.name === 'Weekend App')).toBe(false);

    // Verify ZERO personal project names or chats are saved on Work PC's disk.
    const workFiles = fs.readdirSync(path.join(root, 'work'));
    const savedRemoteMeta = fs.readFileSync(path.join(root, 'work', 'remote-accounts.json'), 'utf8');
    expect(savedRemoteMeta).not.toContain('Side Project');
    expect(savedRemoteMeta).not.toContain('Weekend App');
    expect(workFiles).not.toContain('personal-state.json');

    // Secret / destructive local-only routes are refused by Home PC over the proxy (404).
    const secretAttempt = await callApp(work, 'POST', `/api/r/${remoteId}/delete-everything`, { confirm: 'delete' });
    expect(secretAttempt.status).toBe(404);

    // Update label and mute setting on Work PC.
    const patched = await callApp(work, 'PATCH', `/api/remote-accounts/${remoteId}`, { label: 'Home Personal', muteNotifications: false });
    expect(patched.status).toBe(200);
    expect(patched.body.label).toBe('Home Personal');
    expect(patched.body.muteNotifications).toBe(false);

    // 4. Home PC goes offline -> Work PC gets clean 503 offline response.
    home.relayLink.stop();
    await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      return r.body.accounts?.[0]?.host?.online === false;
    });
    const offlineState = await callApp(work, 'GET', `/api/r/${remoteId}/state/window`);
    expect(offlineState.status).toBe(503);
    expect(offlineState.body.offline).toBe(true);

    // 5. Home PC comes back and revokes Work PC in 1 click -> Work PC forgets the remote account immediately.
    await home.relayLink.start();
    await waitFor(async () => home.relayLink.view().connected);
    await home.relayLink.removeDevice(homeDevices.id);

    await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      return Array.isArray(r.body.accounts) && r.body.accounts.length === 0;
    });
    const afterRevoke = await callApp(work, 'GET', `/api/r/${remoteId}/state/window`);
    expect(afterRevoke.status).toBe(404);
  });

  /** Home signed in as the host, Work joined as a viewer and sees it online. */
  const join = async () => {
    await home.relayLink.emailStart('personal@example.com');
    await home.relayLink.emailVerify('482916');
    await waitFor(async () => home.relayLink.view().connected);
    await callApp(work, 'POST', '/api/remote-accounts/email/start', { email: 'personal@example.com' });
    const joined = await callApp(work, 'POST', '/api/remote-accounts/email/verify', { email: 'personal@example.com', code: '482916' });
    const id = joined.body.id as string;
    await waitFor(async () => {
      const r = await callApp(work, 'GET', '/api/remote-accounts');
      return r.body.accounts?.find((a: { id: string; host?: { online?: boolean } }) => a.id === id)?.host?.online;
    });
    return id;
  };

  it('opens a file of the other computer by its address, without this computer’s token ever leaving it', async () => {
    const id = await join();
    const made = await callApp(home, 'POST', '/api/projects', { name: 'Side Project' });
    const up = await fetch(`http://127.0.0.1:${home.port}/api/projects/${made.body.id}/uploads`, {
      method: 'POST',
      headers: { 'x-surfers-token': home.token, 'x-surfers-name': 'notes.png', 'content-type': 'image/png' },
      body: Buffer.from('89504e470d0a1a0a', 'hex'),
    });
    const file = (await up.json()) as { id: string; name: string };
    const asked: string[] = [];
    const local = home.relayLink.local;
    home.relayLink.local = (method, p, headers, body) => (asked.push(p, JSON.stringify(headers)), local(method, p, headers, body));

    const r = await fetch(`http://127.0.0.1:${work.port}/api/r/${id}/projects/${made.body.id}/files/${file.id}/${file.name}?v=2&t=${work.token}`);
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).toString('hex')).toBe('89504e470d0a1a0a');
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(asked[0]).toContain('v=2');
    expect(asked.join('\n')).not.toContain(work.token);
  });

  it('sets the safety headers itself, whatever the other computer answers', async () => {
    const id = await join();
    const answerWith = (headers: Record<string, string>, status = 200) => {
      home.relayLink.local = async () => ({ status, headers, body: Buffer.from('<p>hello</p>') });
    };
    const get = () => fetch(`http://127.0.0.1:${work.port}/api/r/${id}/tasks/t_1/files/raw?path=a&t=${work.token}`);

    answerWith({ 'content-type': 'text/html', 'set-cookie': 'a=b', 'access-control-allow-origin': '*', 'content-security-policy': 'default-src *' });
    let r = await get();
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(r.headers.get('cache-control')).toBe('no-store');

    // A picture that is also a document keeps its type, locked down like this computer's own files.
    answerWith({ 'content-type': 'image/svg+xml', 'content-disposition': 'inline' });
    r = await get();
    expect(r.headers.get('content-type')).toBe('image/svg+xml');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");

    // A status or header Node can't send is an error for this one request, not a crash.
    answerWith({ 'content-type': 'image/png', 'content-disposition': 'inline\r\nx-evil: 1' }, 99);
    r = await get();
    expect(r.status).toBe(502);
    expect(r.headers.get('x-evil')).toBeNull();
    expect((await callApp(work, 'GET', '/api/remote-accounts')).status).toBe(200);
  });

  it('cuts a removed device off at once, even when the device list can’t be read again', async () => {
    await join();
    const viewer = await waitFor(async () => home.relayLink.view().devices.find((d) => d.kind === 'viewer'));
    const link = home.relayLink as unknown as { refreshDevices: () => Promise<void>; keyFor: (id: string) => Promise<Buffer | null> };
    expect(await link.keyFor(viewer.id)).not.toBeNull();
    link.refreshDevices = async () => undefined;
    await home.relayLink.removeDevice(viewer.id);
    expect(home.relayLink.view().devices.some((d) => d.id === viewer.id)).toBe(false);
    expect(await link.keyFor(viewer.id)).toBeNull();
  });

  it('goes on using the key the other computer was first seen with', async () => {
    const id = await join();
    const ask = async () => (await callApp(work, 'GET', `/api/r/${id}/state`)).status;
    expect(await ask()).toBe(200);
    const host = [...relay.devices.values()].find((d) => d.kind === 'mac')!;
    const own = host.publicKey;
    host.publicKey = newKeyPair().publicKey;
    const link = work.remoteAccounts.get(id) as unknown as { refreshDevices(): Promise<void>; devices: { id: string; publicKey: string }[] };
    await link.refreshDevices();
    expect(link.devices.find((d) => d.id === host.id)!.publicKey).toBe(own);
    expect(await ask()).toBe(200);
  });

  it('passes an event on as one event, even with line breaks in it', async () => {
    const id = await join();
    const ctl = new AbortController();
    const r = await fetch(`http://127.0.0.1:${work.port}/api/r/${id}/events?t=${work.token}`, { signal: ctl.signal });
    const reader = r.body!.getReader();
    let got = '';
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        got += Buffer.from(value).toString('utf8');
      }
    })().catch(() => undefined);
    home.relayLink.event('changed\n\ndata: made-up');
    await waitFor(async () => got.includes('made-up'));
    ctl.abort();
    await reading;
    expect(got).toContain('data: changed data: made-up\n\n');
    expect(got).not.toContain('\ndata: made-up');
  });

  it('marks a remote account live only after the host actually answers, flags pre-0.2.0 hosts, and cancels hung proxies on abort', async () => {
    expect(isHostTooOld('0.1.9')).toBe(true);
    expect(isHostTooOld('0.0.1')).toBe(true);
    expect(isHostTooOld('0.2.0')).toBe(false);
    expect(isHostTooOld('0.2.1')).toBe(false);
    expect(isHostTooOld(null)).toBe(false);
    expect(isHostTooOld('dev')).toBe(false);

    const id = await join();

    // Before any proxied request succeeds, host is online but NOT yet live.
    const before = (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0];
    expect(before.host.online).toBe(true);
    expect(before.live).toBe(false);

    // Once a proxied request succeeds, live becomes true.
    const state = await callApp(work, 'GET', `/api/r/${id}/state/window`);
    expect(state.status).toBe(200);
    const after = (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0];
    expect(after.live).toBe(true);

    // If the host reports an older version (< 0.2.0), proxy fails immediately with tooOld instead of hanging.
    const homeDev = [...relay.devices.values()].find((d) => d.kind === 'mac')!;
    homeDev.appVersion = '0.1.9';
    await callApp(work, 'POST', `/api/remote-accounts/${id}/reconnect`);
    await waitFor(async () => (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0]?.host?.tooOld === true);
    const tooOldRes = await callApp(work, 'GET', `/api/r/${id}/state/window`);
    expect(tooOldRes.status).toBe(503);
    expect(tooOldRes.body.tooOld).toBe(true);

    // Restore modern version, then simulate an unresponsive host (silently drops requests, like an older dev build).
    homeDev.appVersion = null;
    await callApp(work, 'POST', `/api/remote-accounts/${id}/reconnect`);
    await waitFor(async () => {
      const a = (await callApp(work, 'GET', '/api/remote-accounts')).body.accounts[0];
      return a?.host?.online && !a?.host?.tooOld;
    });
    const prevLocal = home.relayLink.local;
    home.relayLink.local = () => new Promise(() => undefined); // never answers

    // Client disconnecting (aborting fetch, e.g. switching back to Work) cancels the proxy cleanly right away.
    const ac = new AbortController();
    const startMs = Date.now();
    const abortedReq = fetch(`http://127.0.0.1:${work.port}/api/r/${id}/state/window`, {
      headers: { 'x-surfers-token': work.token },
      signal: ac.signal,
    }).catch(() => 'aborted');
    setTimeout(() => ac.abort(), 80);
    expect(await abortedReq).toBe('aborted');
    expect(Date.now() - startMs).toBeLessThan(2000);

    // Direct proxy timeout returns 504 with timeout + maybeOldVersion.
    const link = work.remoteAccounts.get(id)!;
    const timedOut = await link.proxy('GET', '/api/state/window', {}, null, 200);
    expect(timedOut.status).toBe(504);
    const timedBody = JSON.parse(timedOut.body.toString('utf8'));
    expect(timedBody.timeout).toBe(true);
    expect(timedBody.maybeOldVersion).toBe(true);

    home.relayLink.local = prevLocal;
  });

  it('resolves all seven remote account UI states unambiguously', () => {
    const base = {
      id: 'ra_1',
      label: 'Personal',
      muteNotifications: true,
      connected: true,
      hosts: [{ id: 'h1', name: 'Home Mac', online: true, lastSeenAt: Date.now() }],
      host: { id: 'h1', name: 'Home Mac', online: true, lastSeenAt: Date.now() },
    };
    expect(resolveRemoteStatus({ ...base, waiting: { number: '42' } }, { hasSnap: false, offline: false, err: null })).toBe('waiting');
    expect(resolveRemoteStatus({ ...base, refused: 'denied' }, { hasSnap: false, offline: false, err: null })).toBe('refused');
    expect(resolveRemoteStatus({ ...base, host: { ...base.host, tooOld: true } }, { hasSnap: false, offline: false, err: null })).toBe('too_old');
    expect(resolveRemoteStatus({ ...base, host: { ...base.host, online: false } }, { hasSnap: false, offline: false, err: null })).toBe('offline');
    expect(resolveRemoteStatus(base, { hasSnap: false, offline: false, err: null })).toBe('loading');
    expect(resolveRemoteStatus(base, { hasSnap: false, offline: false, err: { message: 'Timed out', timeout: true } })).toBe('error');
    expect(resolveRemoteStatus(base, { hasSnap: true, offline: false, err: null })).toBe('live');
  });
});
