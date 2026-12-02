import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { SurfersNode, pairNumberOf } from '../src/node/daemon';
import type { NodeDriver } from '../src/node/protocol';
import { FakeEngine } from '../src/server/engine';
import { startApp } from '../src/server/main';
import { RelayLink } from '../src/server/relay-link';
import { RemoteSandboxes } from '../src/server/remote-sandboxes';
import { FileSecrets } from '../src/server/secrets';

interface MockDevice {
  id: string;
  name: string;
  kind: string;
  publicKey: string;
  state: 'approved' | 'waiting' | 'denied';
  createdAt: number;
  lastSeenAt: number;
  place?: string;
  osVersion?: string;
  model?: string;
}

/** Local Relay stand-in supporting /v1/pair, /v1/pair/claim, 2-digit approval, and E2E room forwarding. */
async function startMockRelay(opts: { requireApproval?: boolean } = {}) {
  const devices = new Map<string, MockDevice>();
  const pairs = new Map<string, { name: string | null; expiresAt: number; used: boolean }>();
  const sockets = new Map<string, WebSocket>();
  const seenFrames: string[] = [];
  let seq = 0;

  const broadcastPresence = () => {
    const online = [...sockets.keys()];
    const msg = JSON.stringify({ t: 'presence', online });
    for (const s of sockets.values()) if (s.readyState === WebSocket.OPEN) s.send(msg);
  };
  const broadcastDevices = () => {
    for (const s of sockets.values()) if (s.readyState === WebSocket.OPEN) s.send('{"t":"devices"}');
  };

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const json = (status: number, body?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const authId = /^Bearer ([\w-]+)\./.exec(req.headers.authorization || '')?.[1];
    const url = req.url || '/';

    if (url === '/' && req.method === 'GET') {
      return json(200, { service: 'surfers-relay', signIn: ['email'] });
    }
    if (url === '/v1/auth/email/start' && req.method === 'POST') {
      return json(200, { sent: true, testCode: '123456' });
    }
    if (url === '/v1/auth/email/verify' && req.method === 'POST') {
      const b = JSON.parse(raw);
      const id = 'mac1';
      devices.set(id, {
        id,
        name: b.device.name || 'Test Mac',
        kind: 'mac',
        publicKey: b.device.publicKey,
        state: 'approved',
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
      });
      return json(200, {
        status: 'signed_in',
        token: `${id}.tok`,
        account: { id: 'acc1', email: b.email, name: 'Lucas', methods: ['email'] },
        device: { id },
      });
    }
    if (url === '/v1/pair/claim' && req.method === 'POST') {
      const b = JSON.parse(raw);
      const code = String(b.code || '').replace(/\D/g, '');
      const pair = pairs.get(code);
      if (!pair || pair.used || pair.expiresAt < Date.now()) return json(404, { error: 'invalid_code' });
      pair.used = true;
      const id = `vps_${++seq}`;
      const state = opts.requireApproval ? 'waiting' : 'approved';
      const dev: MockDevice = {
        id,
        name: pair.name || b.device?.name || 'Linux VPS',
        kind: 'computer',
        publicKey: b.device.publicKey,
        state,
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        place: 'Frankfurt',
        osVersion: b.device.osVersion || 'Linux',
        model: b.device.model || 'linux x64',
      };
      devices.set(id, dev);
      broadcastDevices();
      return json(200, {
        status: state === 'waiting' ? 'waiting_for_approval' : 'signed_in',
        token: `${id}.tok`,
        device: { id, name: dev.name },
        ...(state === 'waiting' ? { number: pairNumberOf(dev.publicKey) } : {}),
      });
    }

    if (!authId || !devices.has(authId)) return json(401, { error: 'signed_out' });
    const caller = devices.get(authId)!;

    if (url === '/v1/me' && req.method === 'PUT') return json(204);
    if (url === '/v1/me' && req.method === 'GET') {
      if (caller.state !== 'approved') return json(200, { status: caller.state });
      return json(200, {
        status: 'approved',
        account: { id: 'acc1', email: 'lucas@example.com', name: 'Lucas' },
        devices: [...devices.values()],
      });
    }
    if (url === '/v1/pair' && req.method === 'POST') {
      const b = raw ? JSON.parse(raw) : {};
      const digits = String(100000 + ++seq);
      const formatted = `${digits.slice(0, 3)}-${digits.slice(3)}`;
      const expiresAt = Date.now() + 600_000;
      pairs.set(digits, { name: b.name || null, expiresAt, used: false });
      return json(200, { code: formatted, expiresAt });
    }
    const ans = /^\/v1\/devices\/([\w-]+)\/(allow|deny)$/.exec(url);
    if (ans && req.method === 'POST') {
      const target = devices.get(ans[1]);
      if (!target) return json(404, { error: 'not_found' });
      target.state = ans[2] === 'allow' ? 'approved' : 'denied';
      broadcastDevices();
      return json(200, { ok: true });
    }
    const del = /^\/v1\/devices\/([\w-]+)$/.exec(url);
    if (del && req.method === 'DELETE') {
      devices.delete(del[1]);
      sockets.get(del[1])?.close(4001, 'removed');
      sockets.delete(del[1]);
      broadcastDevices();
      broadcastPresence();
      return json(204);
    }
    return json(404, { error: 'not_found' });
  });

  const wss = new WebSocketServer({ server, path: '/v1/connect' });
  wss.on('connection', (ws, req) => {
    const id = /^Bearer ([\w-]+)\./.exec(req.headers.authorization || '')?.[1];
    const dev = id ? devices.get(id) : undefined;
    if (!id || !dev || dev.state !== 'approved') {
      ws.close(4001, 'unauth');
      return;
    }
    sockets.set(id, ws);
    ws.send(JSON.stringify({ t: 'hello', deviceId: id, online: [...sockets.keys()] }));
    broadcastPresence();

    ws.on('message', (buf) => {
      const raw = String(buf);
      seenFrames.push(raw);
      let m: { t?: string; to?: string; id?: string; data?: string };
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (m.t === 'ping') return ws.send('{"t":"pong"}');
      if (m.t === 'send' && m.to && typeof m.data === 'string') {
        const dest = sockets.get(m.to);
        if (!dest || dest.readyState !== WebSocket.OPEN) {
          ws.send(JSON.stringify({ t: 'offline', to: m.to, id: m.id }));
          return;
        }
        dest.send(JSON.stringify({ t: 'msg', from: id, id: m.id, data: m.data }));
      }
    });

    ws.on('close', () => {
      if (sockets.get(id) === ws) sockets.delete(id);
      broadcastPresence();
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    seenFrames,
    close: async () => {
      for (const s of sockets.values()) s.terminate();
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

async function waitFor(check: () => boolean, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

describe('Sandbox Phase 3A (BYO VPS + E2E Relay pairing)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it('pairs a remote VPS with 2-digit approval, runs E2E encrypted actions/shell/frame/downloads, enforces FIFO locks, and revokes cleanly', async () => {
    const relay = await startMockRelay({ requireApproval: true });
    cleanups.push(() => relay.close());

    const macDir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mac-p3-'));
    const vpsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-vps-p3-'));
    cleanups.push(() => fs.rmSync(macDir, { recursive: true, force: true }));
    cleanups.push(() => fs.rmSync(vpsDir, { recursive: true, force: true }));

    const secrets = new FileSecrets(macDir);
    const link = new RelayLink(macDir, secrets, relay.url);
    const remote = new RemoteSandboxes(link, macDir);
    cleanups.push(() => link.stop());

    await link.emailStart('lucas@example.com');
    await link.emailVerify('123456');
    await waitFor(() => link.view().connected);

    // 1. Mint a pairing code from the Mac
    const pair = await remote.createPair('Hetzner Frankfurt');
    expect(pair.code).toMatch(/^\d{3}-\d{3}$/);
    expect(pair.dockerCommand).toContain(`--pair ${pair.code}`);
    expect(pair.scriptCommand).toContain(`--pair ${pair.code}`);

    // 2. Build a deterministic mock NodeDriver for surfers-node
    const driverCalls: string[] = [];
    let currentShell = true;
    let currentViewport: '1440x900' | '1920x1080' | '390x844' = '1440x900';
    let inFlight = 0;
    let maxConcurrent = 0;
    const driver: NodeDriver = {
      info: async () => ({ name: 'Hetzner Frankfurt', os: 'Linux', arch: 'x64', shell: currentShell, viewport: currentViewport, hasDisplay: true }),
      act: async (action) => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        driverCalls.push(action.action);
        await new Promise((r) => setTimeout(r, 40));
        inFlight--;
        if (action.action === 'read_file') {
          return { text: 'Read file', file: Buffer.from('hello from vps').toString('base64') };
        }
        return { text: `ok:${action.action}`, image: Buffer.from('fakejpeg').toString('base64') };
      },
      execShell: async (command) => {
        driverCalls.push(`exec:${command}`);
        return { stdout: `ran: ${command}\n`, stderr: '', exitCode: 0 };
      },
      frame: async (quality) => {
        driverCalls.push(`frame:${quality}`);
        return { image: Buffer.from('frame-bytes').toString('base64'), width: 1440, height: 900 };
      },
      files: async () => [{ name: 'invoice.pdf', size: 1234 }],
      configure: async (patch) => {
        if (patch.shell !== undefined) currentShell = patch.shell;
        if (patch.viewport) currentViewport = patch.viewport;
        return { name: 'Hetzner Frankfurt', os: 'Linux', arch: 'x64', shell: currentShell, viewport: currentViewport, hasDisplay: true };
      },
    };

    const node = new SurfersNode({ relayUrl: relay.url, dataDir: vpsDir, driver, log: () => {} });
    cleanups.push(() => node.stop());

    // 3. Pair surfers-node — waits for 2-digit approval on the Mac
    const pairPromise = node.pair(pair.code, { pollMs: 30 });
    await waitFor(() => remote.list().some((s) => s.state === 'waiting'));
    const waiting = remote.list()[0]!;
    expect(waiting.name).toBe('Hetzner Frankfurt');
    expect(waiting.location).toBe('remote');
    expect(waiting.place).toBe('Frankfurt');
    expect(waiting.pairNumber).toBe(pairNumberOf(node.state!.keys.publicKey));

    // Approve on the Mac
    await remote.allow(waiting.id);
    const saved = await pairPromise;
    expect(saved.deviceId).toBe(waiting.id);

    // 4. Start surfers-node outbound WebSocket and wait for Online status on Mac
    await node.start();
    await waitFor(() => remote.list().some((s) => s.id === waiting.id && s.state === 'running'));

    // 5. Exercise E2E sealed RPC: act, execShell, frame, files, configure
    const secretCmd = 'echo SUPER_SECRET_TOKEN_98765';
    const sh = await remote.execShell(waiting.id, secretCmd);
    expect(sh.stdout).toBe(`ran: ${secretCmd}\n`);
    expect(sh.exitCode).toBe(0);

    // Verify Relay never observed plaintext!
    expect(relay.seenFrames.some((f) => f.includes('SUPER_SECRET_TOKEN_98765'))).toBe(false);

    const frame = await remote.frame(waiting.id, 60);
    expect(frame.width).toBe(1440);
    expect(Buffer.from(frame.image, 'base64').toString()).toBe('frame-bytes');

    const files = await remote.files(waiting.id);
    expect(files).toEqual([{ name: 'invoice.pdf', size: 1234 }]);

    // 6. Verify FIFO lock serializes concurrent crew actions
    const [a1, a2] = await Promise.all([
      remote.act(waiting.id, { action: 'screenshot' }, { projectId: 'p1', label: 'Crew A' }),
      remote.act(waiting.id, { action: 'click', x: 10, y: 20 }, { projectId: 'p2', label: 'Crew B' }),
    ]);
    expect(a1.text).toBe('ok:screenshot');
    expect(a2.text).toBe('ok:click');
    expect(maxConcurrent).toBe(1);
    expect(remote.activityOf(waiting.id)).toBeUndefined();

    // 7. Configure rename, viewport, and shell toggle
    const updated = await remote.configure(waiting.id, { name: 'Prod EU VPS', viewport: '390x844', shell: false });
    expect(updated.name).toBe('Prod EU VPS');
    expect(updated.viewport).toBe('390x844');
    expect(updated.shell).toBe(false);
    expect(currentViewport).toBe('390x844');
    expect(currentShell).toBe(false);
    await expect(remote.execShell(waiting.id, 'whoami')).rejects.toThrow(/Shell access is turned off/);

    // 8. Offline fast-fail when node disconnects
    node.stop();
    await waitFor(() => remote.list().some((s) => s.id === waiting.id && s.state === 'offline'));
    await expect(remote.act(waiting.id, { action: 'screenshot' })).rejects.toThrow(/offline/i);

    // 9. Disconnect / revoke from Mac
    await remote.remove(waiting.id);
    expect(remote.list()).toHaveLength(0);
  });

  it('accepts remote:<deviceId> project computer assignments in the app API', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-app-p3-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const app = await startApp({ dataDir: dir, port: 0, engine: new FakeEngine(), noMcpCheck: true, signInRequired: false });
    cleanups.push(() => app.close());

    const headers = { 'x-surfers-token': app.token, 'content-type': 'application/json' };
    const created = await fetch(`http://127.0.0.1:${app.port}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'VPS Crew', kind: 'bot', job: 'Test remote server' }),
    }).then((r) => r.json() as Promise<{ id: string }>);

    const patched = await fetch(`http://127.0.0.1:${app.port}/api/projects/${created.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ computer: 'remote:vps_abc123' }),
    });
    expect(patched.status).toBe(200);
    const body = (await patched.json()) as { computer?: string };
    expect(body.computer).toBe('remote:vps_abc123');

    const computers = await fetch(`http://127.0.0.1:${app.port}/api/computers`, { headers }).then((r) => r.json() as Promise<{ remote?: unknown[]; relaySignedIn?: boolean }>);
    expect(Array.isArray(computers.remote)).toBe(true);
    expect(typeof computers.relaySignedIn).toBe('boolean');
  });
});
