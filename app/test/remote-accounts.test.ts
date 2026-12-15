import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';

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
  osVersion?: string | null;
  model?: string | null;
}

/** Minimal in-process relay supporting email OTP, /v1/me, /v1/devices/:id, /v1/signout, and Room WebSockets. */
async function startFakeRelay() {
  const devices = new Map<string, FakeRelayDevice>();
  const byToken = new Map<string, FakeRelayDevice>();
  const codes = new Map<string, string>();
  const sockets = new Map<string, WebSocket>();
  const accountFor = (email: string) => 'acc_' + crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 12);
  const emails = new Map<string, string>();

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
      const dev = b.device as { name: string; kind: string; publicKey: string; osVersion?: string; model?: string };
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
        state: 'approved',
        osVersion: dev.osVersion ?? null,
        model: dev.model ?? null,
      };
      devices.set(id, row);
      byToken.set(tok, row);
      broadcast(accountId, { t: 'devices' }, id);
      return json(200, {
        status: 'signed_in',
        token: tok,
        account: { id: accountId, email, name: 'Personal' },
        device: { id, name: row.name, kind: row.kind, publicKey: row.publicKey },
      });
    }
    const me = auth();
    if (!me) return json(401, { error: 'signed_out' });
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

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-remote-acct-'));
    relay = await startFakeRelay();
    home = await startApp({
      dataDir: path.join(root, 'home'),
      port: 0,
      token: 'home-tok',
      engine: new FakeEngine(),
      fileSecrets: true,
      relayUrl: relay.url,
      signInRequired: false,
      deferChores: true,
    });
    work = await startApp({
      dataDir: path.join(root, 'work'),
      port: 0,
      token: 'work-tok',
      engine: new FakeEngine(),
      fileSecrets: true,
      relayUrl: relay.url,
      signInRequired: false,
      deferChores: true,
    });
  });

  afterEach(async () => {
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
});
