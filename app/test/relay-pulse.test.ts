import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { newKeyPair } from '../src/server/relay-crypto';
import { RelayLink } from '../src/server/relay-link';
import { keepPulse } from '../src/server/relay-pulse';
import { FileSecrets } from '../src/server/secrets';

/*
 * A connection to the relay can die without a word: a sleep, another network, a router that forgot it. Measured before
 * this: five pings unanswered, and 105 seconds later the Mac still said it was connected.
 */
const QUICK = { look: 20, every: 40, within: 80, slept: 60_000 };

/** A relay with one device on it. `answers`: it answers pings. Without, it holds the connection and says nothing more. */
function standIn() {
  const o = { answers: true, joined: [] as WebSocket[], pings: 0 };
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/v1/me' ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ account: { id: 'acc', email: null, name: 'Lucas' }, devices: [] }));
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    o.joined.push(ws);
    ws.send('{"t":"hello","online":["mac1"]}');
    ws.on('message', (m) => {
      if (String(m) !== '{"t":"ping"}') return;
      o.pings++;
      if (o.answers) ws.send('{"t":"pong"}');
    });
  });
  const base = async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  };
  const shut = async () => {
    for (const c of wss.clients) c.terminate();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  };
  return { o, base, shut };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; !fn(); await wait(10)) if (Date.now() > end) throw new Error('timed out');
};

let relay: ReturnType<typeof standIn>;
let base: string;
beforeEach(async () => {
  relay = standIn();
  base = await relay.base();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await relay.shut();
});

describe('a connection to the relay', () => {
  const open = async (woke = () => {}) => {
    const ws = new WebSocket(base.replace('http', 'ws'));
    const quiet = keepPulse(ws, woke, QUICK);
    let code = 0;
    ws.on('close', (c) => (code = c));
    await new Promise((r) => ws.once('open', r));
    return { ws, code: () => code, end: () => (quiet(), ws.terminate()) };
  };

  it('stays while the relay answers, and is cut once a ping goes unanswered', async () => {
    const c = await open();
    await until(() => relay.o.pings >= 4);
    expect(c.code()).toBe(0);
    relay.o.answers = false;
    await until(() => c.code() !== 0);
    expect(c.code()).toBe(1006);
    c.end();
  });

  it('stays while anything moves on it: on a slow line an answer waits behind a big file', async () => {
    relay.o.answers = false;
    const c = await open();
    // One message coming in a bit at a time, never whole.
    const raw = (relay.o.joined[0] as unknown as { _socket: { write: (b: Buffer) => void } })._socket;
    raw.write(Buffer.from([0x81, 126, 0x10, 0x00]));
    const drip = setInterval(() => raw.write(Buffer.from('x')), 15);
    await wait(500);
    expect(c.code()).toBe(0);
    clearInterval(drip);
    await until(() => c.code() === 1006);
    c.end();
  });

  it('says when the computer slept, also between a drop and the next try', async () => {
    let woke = 0;
    const c = await open(() => woke++);
    const real = Date.now.bind(Date);
    let slept = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + slept);
    await wait(60);
    expect(woke).toBe(0);
    slept = 3600_000;
    await until(() => woke === 1);
    await wait(60);
    expect(woke).toBe(1);
    c.ws.terminate();
    slept *= 2;
    await until(() => woke === 2);
    c.end();
  });
});

describe('the Mac’s link', () => {
  let dir: string;
  let link: RelayLink;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-pulse-'));
    const secrets = new FileSecrets(dir);
    const keys = newKeyPair();
    await secrets.set('relay-token', 'mac1.secret');
    await secrets.set('relay-key', `${keys.publicKey}.${keys.privateKey}`);
    fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ deviceId: 'mac1' }));
    link = new RelayLink(dir, secrets, base);
    link.pulse = QUICK;
    await link.start();
    await until(() => link.view().connected);
  });
  afterEach(() => {
    link.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('comes back by itself after its connection went dead', async () => {
    relay.o.answers = false;
    await until(() => !link.view().connected);
    relay.o.answers = true;
    await until(() => link.view().connected);
    expect(relay.o.joined).toHaveLength(2);
    await until(() => relay.o.pings >= 6);
    expect(relay.o.joined).toHaveLength(2);
  });

  it('connects again at once after a sleep, without waiting to find the old connection dead', async () => {
    const real = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 3600_000);
    await until(() => relay.o.joined.length === 2 && link.view().connected, 900);
  });

  it('stays quiet when another copy of the app took its place, and once it is stopped', async () => {
    relay.o.joined[0].close(4002, 'replaced');
    await until(() => !link.view().connected);
    const real = Date.now.bind(Date);
    let slept = 3600_000;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + slept);
    await wait(100);
    expect(relay.o.joined).toHaveLength(1);
    link.reconnect();
    await until(() => link.view().connected);
    link.stop();
    slept *= 2;
    await wait(100);
    expect(relay.o.joined).toHaveLength(2);
  });
});
