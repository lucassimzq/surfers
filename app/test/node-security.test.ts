// surfers-node (the helper on a paired server or Windows PC): who it takes requests from, that each runs once,
// and that --no-shell holds. Security audit findings R2, R6 and N1.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { SurfersNode, type NodeSaved } from '../src/node/daemon';
import type { NodeDriver, NodeInfo } from '../src/node/protocol';
import { WindowsDesktopDriver, winOpenLine } from '../src/node/win-driver';
import { Parts, newKeyPair, open, seal, sharedKey, split, type KeyPair } from '../src/server/relay-crypto';

const NODE_ID = 'vps1';
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A stand-in relay: GET /v1/me lists the devices it was given, and the room passes messages along like room.ts. */
async function fakeRelay(devices: Array<{ id: string; name: string; kind: string; publicKey: string; state?: string }>) {
  const sockets = new Map<string, WebSocket>();
  const server = http.createServer((req, res) => {
    const who = /^Bearer ([\w-]+)\./.exec(req.headers.authorization || '')?.[1];
    if (!who || req.url !== '/v1/me') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'approved', devices }));
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const who = /^Bearer ([\w-]+)\./.exec(req.headers.authorization || '')?.[1];
    if (!who) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.set(who, ws);
      ws.send(JSON.stringify({ t: 'hello', you: who, online: [...sockets.keys()] }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.t === 'send') sockets.get(m.to)?.send(JSON.stringify({ t: 'msg', from: who, id: m.id, data: m.data }));
      });
      ws.on('close', () => sockets.get(who) === ws && sockets.delete(who));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(async () => {
    for (const c of wss.clients) c.terminate();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, online: () => [...sockets.keys()] };
}

/** One device of the account talking to the node through the room. */
async function peer(base: string, id: string, keys: KeyPair, nodeKey: string) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/v1/connect', { headers: { authorization: `Bearer ${id}.tok` } });
  const key = sharedKey(keys, nodeKey);
  const inbox: Array<{ id: string; ok?: boolean; data?: any; error?: string; status?: number }> = [];
  const parts = new Parts();
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t !== 'msg') return;
    const whole = parts.add(m.id, m.data);
    if (whole) inbox.push({ id: m.id, ...(open(key, whole, NODE_ID, id, m.id) as object) });
  });
  await new Promise((r) => ws.once('open', r));
  cleanups.push(() => ws.terminate());
  /** Seals a request for the node and sends it `times` times, as a relay that recorded it could. */
  const send = (msgId: string, inside: Record<string, unknown>, times = 1) => {
    const sealed = split(seal(key, { t: 'node_req', ...inside }, id, NODE_ID, msgId));
    for (let i = 0; i < times; i++) for (const part of sealed) ws.send(JSON.stringify({ t: 'send', to: NODE_ID, id: msgId, data: part }));
  };
  const answer = async (msgId: string, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const at = inbox.findIndex((m) => m.id === msgId);
      if (at >= 0) return inbox.splice(at, 1)[0];
      await new Promise((r) => setTimeout(r, 20));
    }
    return undefined;
  };
  return { send, answer, answers: (msgId: string) => inbox.filter((m) => m.id === msgId) };
}

/** A driver that only counts what it was asked. */
function countingDriver() {
  const calls: string[] = [];
  const info: NodeInfo = { name: 'VPS', os: 'Linux', arch: 'x64', viewport: '1440x900', shell: true, hasDisplay: true };
  const driver: NodeDriver = {
    info: async () => (calls.push('info'), info),
    act: async () => (calls.push('act'), { text: 'done' }),
    execShell: async (command) => (calls.push(`exec ${command}`), { exitCode: 0, stdout: 'ran', stderr: '' }),
    frame: async () => (calls.push('frame'), { image: '', width: 1, height: 1 }),
    files: async () => (calls.push('files'), []),
    configure: async () => (calls.push('configure'), info),
  };
  return { driver, calls };
}

/** A paired node's data folder, as `surfers-node --pair` leaves it. */
function pairedDir(base: string, keys: KeyPair, shell = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-node-sec-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const saved: NodeSaved = { relayUrl: base, deviceId: NODE_ID, token: `${NODE_ID}.tok`, keys, name: 'VPS', shell, viewport: '1440x900' };
  fs.writeFileSync(path.join(dir, 'node.json'), JSON.stringify(saved));
  return dir;
}

async function startNode(base: string, dir: string, opts: { driver?: NodeDriver; shell?: boolean } = {}) {
  const node = new SurfersNode({ relayUrl: base, dataDir: dir, log: () => undefined, ...opts });
  const online = new Promise<void>((r) => (node.onState = (s) => s === 'online' && r()));
  await node.start();
  cleanups.push(() => node.stop());
  await online;
  return node;
}

describe('surfers-node: who may drive it', () => {
  it('goes on using the key your Mac was first seen with, after a restart too', async () => {
    const [nodeKeys, mac, other] = [newKeyPair(), newKeyPair(), newKeyPair()];
    const listed = [
      { id: NODE_ID, name: 'VPS', kind: 'computer', publicKey: nodeKeys.publicKey },
      { id: 'mac1', name: 'MacBook', kind: 'mac', publicKey: mac.publicKey },
    ];
    const relay = await fakeRelay(listed);
    const dir = pairedDir(relay.base, nodeKeys);
    const first = await startNode(relay.base, dir, { driver: countingDriver().driver });
    first.stop();

    listed[1].publicKey = other.publicKey;
    const { driver, calls } = countingDriver();
    await startNode(relay.base, dir, { driver });
    const swapped = await peer(relay.base, 'mac1', other, nodeKeys.publicKey);
    swapped.send('a1', { op: 'exec', command: 'id', ts: Date.now() });
    expect(await swapped.answer('a1', 500)).toBeUndefined();
    expect(calls).toEqual([]);
    const theMac = await peer(relay.base, 'mac1', mac, nodeKeys.publicKey);
    theMac.send('a2', { op: 'exec', command: 'id', ts: Date.now() });
    expect(await theMac.answer('a2')).toMatchObject({ ok: true });
  });

  it('runs requests from a Mac of the account, and from no other kind of device', async () => {
    const nodeKeys = newKeyPair();
    const [mac, phone, other] = [newKeyPair(), newKeyPair(), newKeyPair()];
    const relay = await fakeRelay([
      { id: NODE_ID, name: 'VPS', kind: 'computer', publicKey: nodeKeys.publicKey, state: 'approved' },
      { id: 'mac1', name: 'MacBook', kind: 'mac', publicKey: mac.publicKey, state: 'approved' },
      { id: 'phone1', name: 'iPhone', kind: 'iphone', publicKey: phone.publicKey, state: 'approved' },
      { id: 'vps2', name: 'Another server', kind: 'computer', publicKey: other.publicKey, state: 'approved' },
    ]);
    const { driver, calls } = countingDriver();
    await startNode(relay.base, pairedDir(relay.base, nodeKeys), { driver });

    // Another paired server (or whoever took one over) and a phone hold real keys of the account. Still no.
    const server2 = await peer(relay.base, 'vps2', other, nodeKeys.publicKey);
    server2.send('n1', { op: 'exec', command: 'id', ts: Date.now() });
    const iphone = await peer(relay.base, 'phone1', phone, nodeKeys.publicKey);
    iphone.send('n2', { op: 'exec', command: 'id', ts: Date.now() });
    expect(await server2.answer('n1', 800)).toBeUndefined();
    expect(await iphone.answer('n2', 200)).toBeUndefined();
    expect(calls).toEqual([]);

    const theMac = await peer(relay.base, 'mac1', mac, nodeKeys.publicKey);
    theMac.send('n3', { op: 'exec', command: 'id', ts: Date.now() });
    expect(await theMac.answer('n3')).toMatchObject({ ok: true, data: { stdout: 'ran' } });
    expect(calls).toEqual(['exec id']);
  });

  it('runs a request the relay repeats only once, and refuses one sealed long ago', async () => {
    const nodeKeys = newKeyPair();
    const mac = newKeyPair();
    const relay = await fakeRelay([
      { id: NODE_ID, name: 'VPS', kind: 'computer', publicKey: nodeKeys.publicKey },
      { id: 'mac1', name: 'MacBook', kind: 'mac', publicKey: mac.publicKey },
    ]);
    const { driver, calls } = countingDriver();
    await startNode(relay.base, pairedDir(relay.base, nodeKeys), { driver });
    const theMac = await peer(relay.base, 'mac1', mac, nodeKeys.publicKey);

    theMac.send('a1', { op: 'exec', command: 'make deploy', ts: Date.now() }, 3);
    expect(await theMac.answer('a1')).toMatchObject({ ok: true });
    // A Mac from before `ts` sends none: still once.
    theMac.send('a2', { op: 'exec', command: 'old mac' }, 2);
    expect(await theMac.answer('a2')).toMatchObject({ ok: true });
    await new Promise((r) => setTimeout(r, 400));
    expect(theMac.answers('a1')).toEqual([]);
    expect(theMac.answers('a2')).toEqual([]);
    expect(calls).toEqual(['exec make deploy', 'exec old mac']);

    theMac.send('a3', { op: 'exec', command: 'recorded an hour ago', ts: Date.now() - 3_600_000 });
    const late = await theMac.answer('a3');
    expect(late).toMatchObject({ ok: false, status: 400 });
    expect(late!.error).toMatch(/too old/);
    expect(calls).toHaveLength(2);
  });
});

describe('surfers-node --no-shell', () => {
  const setUp = async (flag: boolean | undefined) => {
    const nodeKeys = newKeyPair();
    const mac = newKeyPair();
    const relay = await fakeRelay([
      { id: NODE_ID, name: 'VPS', kind: 'computer', publicKey: nodeKeys.publicKey },
      { id: 'mac1', name: 'MacBook', kind: 'mac', publicKey: mac.publicKey },
    ]);
    // Paired with shell on, as the saved setting says.
    const dir = pairedDir(relay.base, nodeKeys, true);
    await startNode(relay.base, dir, flag === undefined ? {} : { shell: flag });
    const theMac = await peer(relay.base, 'mac1', mac, nodeKeys.publicKey);
    const savedShell = () => (JSON.parse(fs.readFileSync(path.join(dir, 'node.json'), 'utf8')) as NodeSaved).shell;
    return { theMac, savedShell };
  };

  it.skipIf(process.platform === 'win32')('beats the saved setting, and a paired device cannot turn shell back on', async () => {
    const { theMac, savedShell } = await setUp(false);
    theMac.send('s1', { op: 'exec', command: 'echo should-not-run', ts: Date.now() });
    expect(await theMac.answer('s1')).toMatchObject({ ok: false, status: 403 });

    theMac.send('s2', { op: 'configure', shell: true, ts: Date.now() });
    expect(await theMac.answer('s2', 8000)).toMatchObject({ ok: true, data: { shell: false } });
    theMac.send('s3', { op: 'exec', command: 'echo should-not-run', ts: Date.now() });
    expect(await theMac.answer('s3')).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/turned off/) });
    // What was chosen at pairing is left alone, for a later start without the flag.
    expect(savedShell()).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('leaves the saved setting in charge without the flag', async () => {
    const { theMac, savedShell } = await setUp(true);
    theMac.send('s1', { op: 'info', ts: Date.now() });
    expect(await theMac.answer('s1', 8000)).toMatchObject({ ok: true, data: { shell: true } });
    theMac.send('s2', { op: 'configure', shell: false, ts: Date.now() });
    expect(await theMac.answer('s2', 8000)).toMatchObject({ ok: true, data: { shell: false } });
    expect(savedShell()).toBe(false);
  });

  it('holds on Windows too', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-node-sec-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const ran: string[] = [];
    const bridge = { size: async () => ({ srcW: 1, srcH: 1, width: 1, height: 1 }), close() {} } as never;
    const driver = new WindowsDesktopDriver({ name: 'PC', shell: true, shellLocked: true, viewport: '1440x900', dataDir: dir, bridge, runShell: async (c) => (ran.push(c), { exitCode: 0, stdout: '', stderr: '' }) });
    expect((await driver.info()).shell).toBe(false);
    expect((await driver.configure({ shell: true })).shell).toBe(false);
    await expect(driver.execShell('whoami')).rejects.toThrow(/turned off/);
    expect(ran).toEqual([]);
  });
});

describe('opening a file or address on Windows', () => {
  it('never puts the name into a command line', () => {
    // `cmd /c start "" x&calc.exe` ran calc.exe. Now the value travels in the environment, and no cmd.exe is used.
    for (const [target, kind] of [['C:\\Users\\me\\Downloads\\x&calc.exe', 'file'], ['C:\\Users\\me\\Downloads\\a|b^c%PATH%.txt', 'file'], ['https://example.com/?a=1&b=2|calc', 'url']] as const) {
      const line = winOpenLine(target, kind);
      expect(line.file.toLowerCase()).toBe('powershell.exe');
      expect(line.args.join(' ')).not.toMatch(/cmd|start ""|calc|example|Downloads/i);
      expect(line.args.at(-1)).toMatch(/^(Invoke-Item -LiteralPath|Start-Process -FilePath) \$env:SURFERS_OPEN_TARGET$/);
      expect(line.env).toEqual({ SURFERS_OPEN_TARGET: target });
    }
    expect(winOpenLine('C:\\x.pdf', 'file').args).toEqual(['-NoProfile', '-NonInteractive', '-Command', 'Invoke-Item -LiteralPath $env:SURFERS_OPEN_TARGET']);
  });
});
