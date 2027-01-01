import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
import WebSocket, { WebSocketServer } from 'ws';
import { startApp } from '../src/server/main';
import { RelayLink, encodeAnswer, pairNumber } from '../src/server/relay-link';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { FRESH_MS, PART_CHARS, Parts, Replays, firstKeys, newKeyPair, open, seal, sharedKey, split } from '../src/server/relay-crypto';

describe('sealing', () => {
  it('gives both devices the same key, and opens only what was sealed for this sender, receiver and id', () => {
    const mac = newKeyPair();
    const phone = newKeyPair();
    const k1 = sharedKey(mac, phone.publicKey);
    const k2 = sharedKey(phone, mac.publicKey);
    expect(k1.equals(k2)).toBe(true);
    const box = seal(k1, { hello: 'Mac' }, 'phone', 'mac', 'r1');
    expect(open(k2, box, 'phone', 'mac', 'r1')).toEqual({ hello: 'Mac' });
    // Bounced back, relabelled or tampered with: refused.
    expect(open(k2, box, 'mac', 'phone', 'r1')).toBeNull();
    expect(open(k2, box, 'phone', 'mac', 'r2')).toBeNull();
    const bad = Buffer.from(box, 'base64url');
    bad[20] ^= 1;
    expect(open(k2, bad.toString('base64url'), 'phone', 'mac', 'r1')).toBeNull();
    expect(open(sharedKey(newKeyPair(), mac.publicKey), box, 'phone', 'mac', 'r1')).toBeNull();
  });

  it('matches the fixed vector the iPhone tests check too', () => {
    // Same keys and nonce as RelayCryptoTests.swift in the iPhone repo.
    const a = { publicKey: '', privateKey: Buffer.alloc(32, 1).toString('base64url') };
    const b = { publicKey: '', privateKey: Buffer.alloc(32, 2).toString('base64url') };
    const pub = (k: typeof a) => {
      const pk = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(k.privateKey, 'base64url')]), format: 'der', type: 'pkcs8' });
      return crypto.createPublicKey(pk).export({ format: 'jwk' }).x!;
    };
    a.publicKey = pub(a);
    b.publicKey = pub(b);
    const key = sharedKey(a, b.publicKey).toString('hex');
    expect(key).toBe(sharedKey(b, a.publicKey).toString('hex'));
    expect(a.publicKey).toBe('pOCSkrZRwni5dyxWn1-puxPZBrRqtoyd-dwrRAn4ogk');
    expect(b.publicKey).toBe('zo060cy2M-x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVk');
    expect(key).toBe('97379b7670b4e3ad821238d5be9b62eac3a60ae7ab032542c2fd0a0ce68c1ee5');
    const box = 'xQtDieAAEy_aI4Oj_jj0_nDeQZ6W4HXwMRDoWgv10-LD8rxm3Gb15ArFnaGkz9r3u6k2EeSkaB4GMA';
    expect(open(sharedKey(b, a.publicKey), box, 'macA', 'phoneB', 'e1')).toEqual({ t: 'event', what: 'changed' });
  });

  it('keeps the key each device was first seen with, removed ones too', () => {
    const at = (id: string, publicKey: string) => ({ id, publicKey, name: id });
    const one = firstKeys([at('mac', 'k1'), at('phone', 'k2')]);
    expect(one.devices).toEqual([at('mac', 'k1'), at('phone', 'k2')]);
    // Another key under an id we know, and a new device.
    const two = firstKeys([at('phone', 'other'), at('new', 'k3')], one.known);
    expect(two.devices).toEqual([at('phone', 'k2'), at('new', 'k3')]);
    // Gone for a while, then back with another key: still the first.
    const three = firstKeys([at('mac', 'other')], firstKeys([], two.known).known);
    expect(three.devices).toEqual([at('mac', 'k1')]);
    expect(three.known).toEqual([['mac', 'k1'], ['phone', 'k2'], ['new', 'k3']]);
    // An id that is a word of JavaScript's own is an id like any other.
    expect(firstKeys([at('__proto__', 'k')], firstKeys([at('__proto__', 'first')]).known).devices[0].publicKey).toBe('first');
  });

  it('splits big messages into parts and puts them back together', () => {
    const big = 'x'.repeat(PART_CHARS * 2 + 10);
    const parts = split(big);
    expect(parts).toHaveLength(3);
    const p = new Parts();
    expect(p.add('a', parts[0])).toBeNull();
    expect(p.add('a', parts[1])).toBeNull();
    expect(p.add('a', parts[2])).toBe(big);
    // Out of order or malformed: dropped.
    expect(p.add('b', parts[1])).toBeNull();
    expect(p.add('b', 'nonsense')).toBeNull();
    expect(new Parts().add('c', split('small')[0])).toBe('small');
  });

  it('runs each request once, and not one sealed more than two minutes ago', () => {
    const r = new Replays();
    const now = 1_800_000_000_000;
    expect(r.check('phone', 'r1', now, now)).toBe('ok');
    // The relay sends the recorded message again: at once, or later.
    expect(r.check('phone', 'r1', now, now + 5)).toBe('seen');
    expect(r.check('phone', 'r1', now, now + FRESH_MS)).toBe('seen');
    expect(r.check('phone', 'r1', now, now + FRESH_MS + 1)).toBe('stale');
    expect(r.check('phone', 'r1', now, now + 3_600_000)).toBe('stale');
    // The same id from another device is another request.
    expect(r.check('mac2', 'r1', now, now)).toBe('ok');
    // A clock a little off is fine, either way; far off is not.
    expect(r.check('phone', 'r2', now - 90_000, now)).toBe('ok');
    expect(r.check('phone', 'r3', now + 90_000, now)).toBe('ok');
    expect(r.check('phone', 'r3', now + 90_000, now + 200_000)).toBe('seen');
    expect(r.check('phone', 'r3', now + 90_000, now + 90_000 + FRESH_MS + 1)).toBe('stale');
    expect(r.check('phone', 'r4', now - FRESH_MS - 1, now)).toBe('stale');
    expect(r.check('phone', 'r5', now + FRESH_MS + 1, now)).toBe('stale');
    // An app from before `ts`: still once, for as long as the id is remembered (10 minutes).
    expect(r.check('phone', 'old1', undefined, now)).toBe('ok');
    expect(r.check('phone', 'old1', undefined, now + 9 * 60_000)).toBe('seen');
    expect(r.check('phone', 'old1', 'yesterday', now + 9 * 60_000)).toBe('seen');
  });
});

/**
 * A stand-in relay: sign-in finishes on the second ask, /v1/me lists the Mac and one phone, and the room passes
 * messages between connected devices like relay/src/room.ts.
 */
function fakeRelay() {
  const phoneKeys = newKeyPair();
  let macKey = '';
  let finishes = 0;
  const removed = new Set<string>();
  // Notifications: the phone signed up with the relay, and what the Mac asked the relay to push.
  const pushes: any[] = [];
  const sockets = new Map<string, WebSocket>();
  // Sign-up: email codes, a Mac that waits to be allowed, a phone that asks to join, counts and deleted accounts.
  // `code`: this relay sends the browser back with a one-time code; empty, it's one from before that.
  const o = { code: '', starts: [] as any[], gh: [] as any[], macWaits: false, macState: 'waiting' as string, phoneState: 'approved' as string, phoneKind: 'iphone' as string, phoneKey: '', counts: [] as any[], deleted: 0, offline: false, linkTaken: false, linkAsks: 0, macWaitUntil: null as number | null, waits: 0, phoneWaitUntil: null as number | null, phoneLetInAt: null as number | null, can: undefined as string[] | undefined, live: [] as any[], liveStatus: 200 };
  // Ways in on the account (Settings, Ways to sign in).
  let logins: { provider: string; email: string | null }[] = [{ provider: 'email', email: 'lucas@example.com' }];
  const account = () => ({ id: 'acc', email: 'lucas@example.com', name: 'Lucas', methods: [...new Set(logins.map((l) => l.provider))].sort(), logins });
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = (status: number, b?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(b === undefined ? '' : JSON.stringify(b));
    };
    const who = /^Bearer (\w+)\./.exec(req.headers.authorization || '')?.[1];
    if (o.offline) return void req.socket.destroy();
    if (req.url === '/' && req.method === 'GET') return json(200, { service: 'surfers-relay', signIn: ['apple', 'google', 'email', 'test'] });
    if (req.url === '/v1/auth/email/start') return json(200, { sent: true, testCode: '123456' });
    if (req.url === '/v1/auth/email/verify') {
      const b = JSON.parse(body);
      if (b.code === '000000') return json(410, { error: 'expired' });
      if (b.code !== '123456') return json(400, { error: 'wrong_code', triesLeft: 4 });
      macKey = b.device.publicKey;
      const account = { id: 'acc', email: b.email, name: 'Lucas', methods: ['email'] };
      return json(200, { status: o.macWaits ? 'waiting_for_approval' : 'signed_in', token: 'mac1.secret', account, device: { id: 'mac1' }, ...(o.macWaits ? { number: '00' } : {}) });
    }
    /** The answer to a finish call this relay can't give the result to yet, or null. */
    const notYet = () => {
      const given = JSON.parse(body).code;
      if (!o.code || given === o.code) return false;
      return given === undefined ? json(202, { status: 'waiting' }) : json(403, { error: 'wrong_code' }), true;
    };
    if (req.url === '/v1/auth/start') return o.starts.push(JSON.parse(body)), json(200, { flow: 'f1', url: 'https://accounts.example/sign-in', expiresAt: Date.now() + 60_000 });
    if (req.url === '/v1/auth/finish') {
      if (notYet() || (!o.code && ++finishes < 2 && !json(202, { status: 'waiting' }))) return;
      macKey = JSON.parse(body).device.publicKey;
      return json(200, { status: 'signed_in', token: 'mac1.secret', account: { id: 'acc', email: 'lucas@example.com', name: 'Lucas' }, device: { id: 'mac1' } });
    }
    if (!who || removed.has(who)) return json(401, { error: 'signed_out' });
    if (req.url === '/v1/me' && req.method === 'PUT') return o.counts.push(JSON.parse(body)), json(204);
    if (req.url === '/v1/github/app') return json(200, { configured: true, slug: 'surfers-pr', installations: o.gh });
    if (req.url === '/v1/github/app/install') return o.starts.push(JSON.parse(body)), json(200, { state: 'g1', url: 'https://github.com/apps/surfers-pr/installations/new?state=g1', expiresAt: Date.now() + 60_000 });
    if (req.url === '/v1/github/app/finish') {
      if (notYet()) return;
      o.gh = [{ installationId: '7', accountLogin: 'lucas', repos: ['lucas/surfers'], updatedAt: 1 }];
      return json(200, { configured: true, installations: o.gh });
    }
    if (req.url === '/v1/account/link/start') return o.starts.push(JSON.parse(body)), json(200, { flow: 'l1', url: 'https://accounts.example/link', expiresAt: Date.now() + 60_000 });
    if (req.url === '/v1/account/link/finish') {
      if (notYet() || (!o.code && ++o.linkAsks < 2 && !json(202, { status: 'waiting' }))) return;
      if (o.linkTaken) return json(409, { error: 'taken', message: 'work@gmail.com already has its own Surfers account. Pick another, or sign in with it and delete that account first.' });
      logins = [...logins, { provider: 'google', email: 'work@gmail.com' }];
      return json(200, { account: account() });
    }
    const unlink = /^\/v1\/account\/logins\/(\w+)$/.exec(req.url || '');
    if (unlink && req.method === 'DELETE') {
      if (logins.length < 2) return json(409, { error: 'last_login', message: 'This is your only way to sign in. Link another one first.' });
      logins = logins.filter((l) => l.provider !== unlink[1]);
      return json(200, { account: account() });
    }
    if (req.url === '/v1/me/wait' && req.method === 'POST') return o.waits++, json(200, { waitUntil: (o.macWaitUntil ??= Date.now() + 86_400_000) });
    if (req.url === '/v1/me' && o.macWaits && o.macState !== 'approved') return json(200, { status: o.macState, account: { id: 'acc', email: 'lucas@example.com', name: 'Lucas' }, device: { id: 'mac1', waitUntil: o.macWaitUntil } });
    if (req.url === '/v1/me') {
      return json(200, {
        account: account(),
        devices: [
          { id: 'mac1', name: 'MacBook Pro', kind: 'mac', publicKey: macKey, createdAt: 1, lastSeenAt: 1 },
          ...(removed.has('phone1') ? [] : [{ id: 'phone1', name: 'Lucas’s iPhone', kind: o.phoneKind, publicKey: o.phoneKey || phoneKeys.publicKey, createdAt: 2, lastSeenAt: 2, push: true, state: o.phoneState, model: 'iPhone Air', place: 'Singapore', waitUntil: o.phoneWaitUntil, letInAt: o.phoneLetInAt }]),
        ],
        ...(o.can ? { can: o.can } : {}),
      });
    }
    if (req.url === '/v1/push/live' && req.method === 'POST') return o.live.push(JSON.parse(body)), json(o.liveStatus, o.liveStatus === 200 ? { sent: true } : { error: 'no_push_token' });
    const answer = /^\/v1\/devices\/(\w+)\/(allow|deny)$/.exec(req.url || '');
    if (answer && req.method === 'POST') {
      o.phoneState = answer[2] === 'allow' ? 'approved' : 'denied';
      for (const s of sockets.values()) s.send('{"t":"devices"}');
      return json(200, { ok: true });
    }
    if (req.url === '/v1/account' && req.method === 'DELETE') return o.deleted++, removed.add(who), json(204);
    const del = /^\/v1\/devices\/(\w+)$/.exec(req.url || '');
    if (del && req.method === 'DELETE') {
      removed.add(del[1]);
      sockets.get(del[1])?.close(4001, 'removed');
      for (const s of sockets.values()) s.send('{"t":"devices"}');
      return json(204);
    }
    if (req.url === '/v1/signout') return removed.add(who), json(204);
    if (req.url === '/v1/push/send' && req.method === 'POST') return pushes.push({ from: who, ...JSON.parse(body) }), json(200, { sent: true });
    json(404, { error: 'not_found' });
  });
  const wss = new WebSocketServer({ noServer: true });
  const online = () => [...sockets.keys()].sort();
  server.on('upgrade', (req, socket, head) => {
    const who = /^Bearer (\w+)\./.exec(req.headers.authorization || '')?.[1];
    if (!who || removed.has(who)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.set(who, ws);
      ws.send(JSON.stringify({ t: 'hello', you: who, online: online() }));
      for (const [id, s] of sockets) if (id !== who) s.send(JSON.stringify({ t: 'presence', online: online() }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.t !== 'send') return;
        const to = sockets.get(m.to);
        if (!to) return ws.send(JSON.stringify({ t: 'offline', to: m.to, id: m.id }));
        to.send(JSON.stringify({ t: 'msg', from: who, id: m.id, data: m.data }));
      });
      ws.on('close', () => {
        if (sockets.get(who) === ws) sockets.delete(who);
        for (const s of sockets.values()) s.send(JSON.stringify({ t: 'presence', online: online() }));
      });
    });
  });
  const shut = () => {
    for (const c of wss.clients) c.terminate();
    server.closeAllConnections();
  };
  const tell = (m: unknown) => sockets.get('mac1')?.send(JSON.stringify(m));
  return { server, phoneKeys, macKey: () => macKey, shut, pushes, o, tell };
}

/** The iPhone, as far as the relay and the Mac can tell. */
async function phone(base: string, keys: ReturnType<typeof newKeyPair>, macKey: string) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/v1/connect', { headers: { authorization: 'Bearer phone1.secret' } });
  const key = sharedKey(keys, macKey);
  const inbox: any[] = [];
  const parts = new Parts();
  let closed = 0;
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t !== 'msg') return inbox.push(m);
    const whole = parts.add(m.id, m.data);
    if (whole) inbox.push({ id: m.id, ...(open(key, whole, 'mac1', 'phone1', m.id) as object) });
  });
  ws.on('close', (code) => (closed = code));
  await new Promise((r) => ws.once('open', r));
  const next = async (match: (m: any) => boolean) => {
    for (let i = 0; i < 100; i++) {
      const at = inbox.findIndex(match);
      if (at >= 0) return inbox.splice(at, 1)[0];
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('nothing arrived');
  };
  let n = 0;
  /** Seals `inside` for the Mac under `id` and sends it, as often as asked: a relay can repeat what it carried. */
  const sendSealed = (id: string, inside: unknown, times = 1) => {
    const parts = split(seal(key, inside, 'phone1', 'mac1', id));
    for (let i = 0; i < times; i++) for (const part of parts) ws.send(JSON.stringify({ t: 'send', to: 'mac1', id, data: part }));
  };
  const answers = (id: string) => inbox.filter((m) => m.id === id && m.t === 'res');
  const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const id = 'r' + ++n;
    const b = body === undefined ? null : Buffer.isBuffer(body) ? body.toString('base64') : Buffer.from(JSON.stringify(body)).toString('base64');
    const h = body === undefined || Buffer.isBuffer(body) ? headers : { 'content-type': 'application/json', ...headers };
    for (const part of split(seal(key, { t: 'req', method, path: p, headers: h, body: b }, 'phone1', 'mac1', id))) ws.send(JSON.stringify({ t: 'send', to: 'mac1', id, data: part }));
    const res = await next((m) => m.id === id && m.t === 'res');
    return { status: res.status as number, headers: res.headers as Record<string, string>, body: Buffer.from(res.body, 'base64') };
  };
  return { ws, call, next, sendSealed, answers, closed: () => closed };
}

let tmp: string;
let app: Awaited<ReturnType<typeof startApp>>;
let relay: ReturnType<typeof fakeRelay>;
let base: string;
let opened: string[];
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-relay-'));
  relay = fakeRelay();
  await new Promise<void>((r) => relay.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(relay.server.address() as { port: number }).port}`;
  opened = [];
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', relayUrl: base, openUrl: (u) => opened.push(u), noMcpCheck: true, away: async () => true, notifyGroupMs: 50 });
  api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
});

afterEach(async () => {
  await app.close();
  relay.shut();
  await new Promise((r) => relay.server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const until = async <T>(fn: () => Promise<T | false | undefined | null>, ms = 10_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
};

async function signIn() {
  expect((await api('GET', '/api/relay')).signedIn).toBe(false);
  const v = await api('POST', '/api/relay/sign-in');
  expect(v.signingIn).toEqual({ url: 'https://accounts.example/sign-in', method: 'google' });
  expect(opened).toEqual(['https://accounts.example/sign-in']);
  return until(async () => {
    const x = await api('GET', '/api/relay');
    return x.connected && x.devices.length === 2 && x;
  });
}

describe('deflated answers for the phone', () => {
  const json = (n: number) => ({ status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, body: Buffer.from(JSON.stringify({ text: 'hello '.repeat(n) })) });
  it('deflates JSON and text when asked, and leaves everything else alone', async () => {
    const big = json(1000);
    const out = await encodeAnswer(big, 'deflate');
    expect(out.headers).toEqual({ 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'deflate' });
    expect(zlib.inflateRawSync(out.body).equals(big.body)).toBe(true);
    expect(await encodeAnswer(big, 'gzip, deflate')).toHaveProperty('headers.content-encoding', 'deflate');
    // Not asked, asked for something else, too small to bother, or a file: as it was.
    expect(await encodeAnswer(big, undefined)).toBe(big);
    expect(await encodeAnswer(big, 'gzip')).toBe(big);
    expect(await encodeAnswer(json(2), 'deflate')).toEqual(json(2));
    const png = { status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.alloc(5000, 1) };
    expect(await encodeAnswer(png, 'deflate')).toBe(png);
  });
});

describe('your iPhone through the relay', () => {
  it('signs in with the browser, then answers sealed requests from your phone and tells it about changes', { timeout: 20_000 }, async () => {
    const v = await signIn();
    expect(v.account).toMatchObject({ id: 'acc', email: 'lucas@example.com', name: 'Lucas' });
    expect(v.devices.map((d: any) => [d.name, d.me])).toEqual([['MacBook Pro', true], ['Lucas’s iPhone', false]]);
    // The token and private key are secrets; relay.json only says who and which device.
    const saved = fs.readFileSync(path.join(tmp, 'data', 'relay.json'), 'utf8');
    expect(saved).not.toContain('secret');
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'secrets.json'), 'utf8'))['relay-token']).toBe('mac1.secret');

    const p = await phone(base, relay.phoneKeys, relay.macKey());
    await until(async () => (await api('GET', '/api/relay')).devices.find((d: any) => !d.me).online);

    const state = await p.call('GET', '/api/state');
    expect(state.status).toBe(200);
    expect(JSON.parse(state.body.toString()).projects).toEqual([]);

    // A change on the Mac reaches the phone as a sealed event.
    const made = await p.call('POST', '/api/projects', { name: 'From the phone' });
    expect(made.status).toBe(200);
    expect((await p.next((m) => m.t === 'event' && m.what === 'changed')).what).toBe('changed');
    expect((await api('GET', '/api/state')).projects.map((x: any) => x.name)).toEqual(['From the phone']);

    // A phone that asks gets the state deflated; the same JSON once inflated. Without asking, plain as before.
    await api('POST', '/api/notes', { projectId: (await api('GET', '/api/state')).projects[0].id, text: 'Remember this. '.repeat(200) });
    const squeezed = await p.call('GET', '/api/state', undefined, { 'accept-encoding': 'deflate' });
    expect(squeezed.headers['content-encoding']).toBe('deflate');
    const unsqueezed = await p.call('GET', '/api/state');
    expect(unsqueezed.headers['content-encoding']).toBeUndefined();
    expect(squeezed.body.length).toBeLessThan(unsqueezed.body.length / 4);
    expect(JSON.parse(zlib.inflateRawSync(squeezed.body).toString())).toEqual(JSON.parse(unsqueezed.body.toString()));

    // Only the phone's routes. Secrets, sign-ins and the device list stay on the Mac.
    expect((await p.call('GET', '/api/relay')).status).toBe(404);
    expect((await p.call('POST', '/api/accounts/claude', { key: 'x' })).status).toBe(404);
    expect((await p.call('GET', '/api/events')).status).toBe(404);
    const accounts = JSON.parse((await p.call('GET', '/api/accounts')).body.toString());
    expect(accounts).toEqual({ claude: { set: false }, github: { set: false, login: undefined }, bitbucket: { set: false, login: undefined } });

    // A file bigger than one room message comes across in parts, byte for byte.
    const project = (await api('GET', '/api/state')).projects[0];
    const file = Buffer.alloc(700 * 1024, 7);
    const up = await p.call('POST', `/api/projects/${project.id}/uploads`, file, { 'content-type': 'application/octet-stream', 'x-surfers-name': 'big.bin' });
    expect(up.status).toBe(200);
    const att = JSON.parse(up.body.toString());
    const down = await p.call('GET', `/api/projects/${project.id}/files/${att.id}/big.bin`);
    expect(down.status).toBe(200);
    expect(down.body.equals(file)).toBe(true);
    p.ws.close();
  });

  it('sends the words being written to a phone, in the chat it has open and no other', { timeout: 20_000 }, async () => {
    await signIn();
    const p = await phone(base, relay.phoneKeys, relay.macKey());
    await until(async () => (await api('GET', '/api/relay')).devices.find((d: any) => !d.me).online);
    const said = () => p.next((m) => m.t === 'live').then((m) => m.ev);

    // Nothing is sent before it asks. Then it gets what is there already, and only what is new after that.
    const turn = app.orch.live.turn('lead:p1');
    turn.delta('Let me look');
    const open = await p.call('POST', '/api/live/watch', { key: 'lead:p1' });
    expect(open.status).toBe(200);
    const { now } = JSON.parse(open.body.toString());
    expect(now).toMatchObject([{ key: 'lead:p1', at: 0, add: 'Let me look' }]);
    app.orch.live.turn('task:t1').delta('Another chat');
    turn.delta(' at the fares');
    expect(await said()).toEqual({ key: 'lead:p1', turn: now[0].turn, at: 11, add: ' at the fares' });

    // Another chat takes over; closing it ends the words.
    const other = JSON.parse((await p.call('POST', '/api/live/watch', { key: 'task:t1' })).body.toString());
    expect(other.now).toMatchObject([{ key: 'task:t1', at: 0, add: 'Another chat' }]);
    expect(JSON.parse((await p.call('POST', '/api/live/watch', { key: null })).body.toString())).toEqual({ now: [] });
    expect((await p.call('GET', '/api/pages/writing/' + 'a'.repeat(24))).status).toBe(404);
    p.ws.close();
  });

  it('moves the work a phone shows on its Lock Screen along, when the relay can', { timeout: 20_000 }, async () => {
    await signIn();
    const p = await phone(base, relay.phoneKeys, relay.macKey());
    await until(async () => (await api('GET', '/api/relay')).devices.find((d: any) => !d.me).online);
    const project = await api('POST', '/api/projects', { name: 'Garden shop' });
    const what = { id: 'a1', key: `lead:${project.id}`, token: 'ab'.repeat(40), environment: 'sandbox', since: Date.now() };
    const body = async (path: string, b: unknown) => {
      const r = await p.call('POST', path, b);
      return { status: r.status, ...JSON.parse(r.body.toString()) };
    };
    // An older relay: the phone isn't told it can, and is refused if it asks anyway.
    expect(await body('/api/live/watch', { key: null })).toEqual({ status: 200, now: [] });
    expect((await body('/api/live/work', what)).status).toBe(501);

    relay.o.can = ['live'];
    relay.tell({ t: 'devices' });
    await until(async () => (await body('/api/live/watch', { key: null })).work);
    expect((await body('/api/live/work', { ...what, key: 'lead:gone' })).status).toBe(400);
    const data = app.store.data;
    const mine = data.projects.find((x) => x.id === project.id)!;
    mine.leadBusy = true;
    expect(await body('/api/live/work', what)).toEqual({ status: 200, state: 'working' });
    mine.leadBusy = false;
    app.store.changed();
    const end = await until(async () => relay.o.live.find((x) => x.event === 'end'));
    expect(end).toMatchObject({ to: 'phone1', token: what.token, environment: 'sandbox', state: 'done', goneIn: 1800, now: true });
    expect(JSON.stringify(relay.o.live)).not.toContain('Garden');

    // Swiped away on the phone, or the app said so: nothing more is sent.
    mine.leadBusy = true;
    await body('/api/live/work', { ...what, id: 'a2' });
    expect(await body('/api/live/work', {})).toEqual({ status: 200 });
    const before = relay.o.live.length;
    mine.leadBusy = false;
    app.store.changed();
    await new Promise((r) => setTimeout(r, 200));
    expect(relay.o.live).toHaveLength(before);
    p.ws.close();
  });

  it('streams a sandbox screen to your phone, sealed, with a ticket only that phone can use', { timeout: 20_000 }, async () => {
    await signIn();
    // A stand-in for the sandbox's noVNC server: the page, a script, and a websocket that echoes and talks first.
    const vnc = http.createServer((req, res) => {
      if (req.url?.startsWith('/vnc.html')) return res.writeHead(200, { 'content-type': 'text/html' }), res.end('<html><head></head><body>noVNC</body></html>');
      if (req.url === '/app/ui.js') return res.writeHead(200, { 'content-type': 'application/javascript' }), res.end('export {}');
      res.writeHead(404).end();
    });
    const wss = new WebSocketServer({ server: vnc, path: '/websockify', handleProtocols: (ps) => (ps.has('binary') ? 'binary' : false) });
    const got: Buffer[] = [];
    wss.on('connection', (ws) => {
      ws.send(Buffer.from('RFB 003.008\n'));
      // Lots of small updates close together go to the phone in a few room messages, not one each.
      for (let i = 0; i < 50; i++) ws.send(Buffer.alloc(100, i));
      ws.on('message', (d: Buffer) => (got.push(d), ws.send(Buffer.concat([Buffer.from('echo:'), d]))));
    });
    await new Promise<void>((r) => vnc.listen(0, '127.0.0.1', r));
    const vncPort = (vnc.address() as { port: number }).port;
    const tickets = new Map<string, { id: string; who: string }>();
    let healed = 0;
    (app.relayLink as any).screens = {
      viewTicket: async (id: string, who: string) => {
        const ticket = crypto.randomBytes(18).toString('base64url');
        tickets.set(ticket, { id, who });
        return { ticket, password: 'pw' };
      },
      checkTicket: (t: string) => tickets.get(t) || null,
      target: async () => ({ port: vncPort }),
      healScreen: async () => void healed++,
    };
    const p = await phone(base, relay.phoneKeys, relay.macKey());
    await until(async () => (await api('GET', '/api/relay')).devices.find((d: any) => !d.me).online);

    const screen = await p.call('POST', '/api/computers/sbx1/screen');
    expect(screen.status).toBe(200);
    const { url, relay: viaRelay } = JSON.parse(screen.body.toString());
    expect(viaRelay).toBe(true);
    const ticket = /^\/sbx\/([\w-]+)\/vnc\.html\?/.exec(url)![1];
    expect([...tickets.values()]).toEqual([{ id: 'sbx1', who: 'device:phone1' }]);
    // The page comes cleaned up like on the Mac; its files come as they are.
    const page = await p.call('GET', url);
    expect(page.status).toBe(200);
    expect(page.body.toString()).toContain('noVNC_status');
    expect((await p.call('GET', `/sbx/${ticket}/app/ui.js`)).headers['content-type']).toBe('application/javascript');
    expect((await p.call('GET', '/sbx/notaticket123/app/ui.js')).status).toBe(403);
    // The Mac's own address has no screens: the window's are on the frames' address, for its own tickets only (frame-server.test.ts).
    expect(await (await fetch(`http://127.0.0.1:${app.port}${url}`)).text()).not.toContain('noVNC_status');

    // The websocket rides sealed messages.
    const send = (inside: object) => {
      const id = 'x' + crypto.randomBytes(6).toString('hex');
      const key = sharedKey(relay.phoneKeys, relay.macKey());
      for (const part of split(seal(key, inside, 'phone1', 'mac1', id))) p.ws.send(JSON.stringify({ t: 'send', to: 'mac1', id, data: part }));
    };
    send({ t: 'sbx_open', sid: 's1', ticket: 'wrong-ticket-123', protocols: ['binary'] });
    expect((await p.next((m) => m.t === 'sbx_closed' && m.sid === 's1')).reason).toMatch(/Expired/);
    send({ t: 'sbx_open', sid: 's2', ticket, protocols: ['binary'] });
    expect((await p.next((m) => m.t === 'sbx_opened' && m.sid === 's2')).protocol).toBe('binary');
    let all = Buffer.alloc(0);
    let messages = 0;
    while (all.length < 12 + 5000) {
      const m = await p.next((x) => x.t === 'sbx_data' && x.sid === 's2');
      all = Buffer.concat([all, Buffer.from(m.data, 'base64')]);
      messages++;
    }
    expect(all.subarray(0, 12).toString()).toBe('RFB 003.008\n');
    expect(all.length).toBe(12 + 5000);
    expect(messages).toBeLessThan(10);
    expect(healed).toBe(1);
    send({ t: 'sbx_send', sid: 's2', data: Buffer.from('click').toString('base64') });
    const echo = await p.next((m) => m.t === 'sbx_data' && m.sid === 's2');
    expect(Buffer.from(echo.data, 'base64').toString()).toBe('echo:click');
    expect(Buffer.concat(got).toString()).toBe('click');
    // Closing from the phone closes the sandbox's end.
    send({ t: 'sbx_close', sid: 's2' });
    await until(async () => wss.clients.size === 0 && (app.relayLink as any).streams.size === 0);

    // A phone that leaves the room has its screens closed.
    send({ t: 'sbx_open', sid: 's3', ticket });
    await p.next((m) => m.t === 'sbx_opened' && m.sid === 's3');
    p.ws.close();
    await until(async () => wss.clients.size === 0 && (app.relayLink as any).streams.size === 0);
    for (const c of wss.clients) c.terminate();
    vnc.closeAllConnections();
    await new Promise((r) => vnc.close(r));
  });

  it('ignores a request sealed with a key the relay does not list', { timeout: 20_000 }, async () => {
    await signIn();
    const stranger = await phone(base, newKeyPair(), relay.macKey());
    await expect(Promise.race([stranger.call('GET', '/api/state'), new Promise((_, no) => setTimeout(() => no(new Error('no answer')), 1500))])).rejects.toThrow('no answer');
    stranger.ws.close();
  });

  it('goes on using the key a device was first seen with, after a restart too', { timeout: 20_000 }, async () => {
    await signIn();
    const p = await phone(base, relay.phoneKeys, relay.macKey());
    expect((await p.call('GET', '/api/state')).status).toBe(200);
    // The same phone, now listed with another key: its own still works, the other one opens nothing.
    const other = newKeyPair();
    relay.o.phoneKey = other.publicKey;
    relay.tell({ t: 'devices' });
    await new Promise((r) => setTimeout(r, 200));
    expect((await p.call('GET', '/api/state')).status).toBe(200);
    p.ws.close();
    const asks = async () => {
      const q = await phone(base, other, relay.macKey());
      q.sendSealed('x1', { t: 'req', method: 'GET', path: '/api/state', headers: {}, body: null, ts: Date.now() });
      await new Promise((r) => setTimeout(r, 500));
      const got = q.answers('x1').length;
      q.ws.close();
      return got;
    };
    expect(await asks()).toBe(0);
    await app.close();
    const data = path.join(tmp, 'data');
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', relayUrl: base, noMcpCheck: true });
    await until(async () => (await api('GET', '/api/relay')).connected);
    expect(await asks()).toBe(0);
    const again = await phone(base, relay.phoneKeys, relay.macKey());
    expect((await again.call('GET', '/api/state')).status).toBe(200);
  });

  it('never answers a remote computer, which only this Mac drives', { timeout: 20_000 }, async () => {
    // The same device and key, but the relay lists it as a paired server (surfers-node), not a phone.
    relay.o.phoneKind = 'computer';
    await signIn();
    const server = await phone(base, relay.phoneKeys, relay.macKey());
    await until(async () => (await api('GET', '/api/relay')).connected);
    server.sendSealed('c1', { t: 'req', method: 'GET', path: '/api/state', headers: {}, body: null, ts: Date.now() });
    server.sendSealed('c2', { t: 'req', method: 'POST', path: '/api/projects', headers: { 'content-type': 'application/json' }, body: Buffer.from('{"name":"From a server"}').toString('base64'), ts: Date.now() });
    server.sendSealed('c3', { t: 'sbx_open', sid: 's1', ticket: 'nope' });
    await new Promise((r) => setTimeout(r, 1200));
    expect(server.answers('c1')).toEqual([]);
    expect(server.answers('c2')).toEqual([]);
    expect((await api('GET', '/api/state')).projects).toEqual([]);
    server.ws.close();
  });

  it('runs a request the relay repeats only once, and refuses one sealed long ago', { timeout: 20_000 }, async () => {
    await signIn();
    const p = await phone(base, relay.phoneKeys, relay.macKey());
    await until(async () => (await api('GET', '/api/relay')).devices.find((d: any) => !d.me).online);
    const make = (name: string, ts?: number) => ({ t: 'req', method: 'POST', path: '/api/projects', headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ name })).toString('base64'), ...(ts === undefined ? {} : { ts }) });
    const names = async () => (await api('GET', '/api/state')).projects.map((x: any) => x.name).sort();

    // A new phone puts its clock inside the seal. Sent three times: made once, answered once.
    p.sendSealed('dup1', make('Once', Date.now()), 3);
    expect((await p.next((m) => m.id === 'dup1' && m.t === 'res')).status).toBe(200);
    // A phone from before `ts` sends none: still only once.
    p.sendSealed('dup2', make('Old phone'), 2);
    expect((await p.next((m) => m.id === 'dup2' && m.t === 'res')).status).toBe(200);
    await new Promise((r) => setTimeout(r, 600));
    expect(p.answers('dup1')).toEqual([]);
    expect(p.answers('dup2')).toEqual([]);
    expect(await names()).toEqual(['Old phone', 'Once']);

    // Recorded an hour ago and sent now: refused, and the phone is told why.
    p.sendSealed('late1', make('Too late', Date.now() - 3_600_000));
    const late = await p.next((m) => m.id === 'late1' && m.t === 'res');
    expect(late.status).toBe(400);
    expect(JSON.parse(Buffer.from(late.body, 'base64').toString()).error).toMatch(/too old/);
    expect(await names()).toEqual(['Old phone', 'Once']);
    p.ws.close();
  });

  it('refuses a path that climbs out of a sandbox screen, and a webhook without its token', async () => {
    const link = new RelayLink(path.join(tmp, 'bare'), new FileSecrets(path.join(tmp, 'data')), base);
    const asked: string[] = [];
    link.local = async (method, p) => (asked.push(`${method} ${p}`), { status: 200, headers: {}, body: Buffer.from('{}') });
    for (const climbing of ['/sbx/aaaaaaaaaaaa/../../api/state', '/sbx/aaaaaaaaaaaa/%2e%2e/%2E./api/state', '/api/projects/../state?x=1', '/sbx/aaaaaaaaaaaa\\..\\..\\api\\state']) {
      expect([climbing, (await link.answer('GET', climbing, {}, null, 'phone1')).status]).toEqual([climbing, 400]);
    }
    expect(asked).toEqual([]);
    // Dots inside a name are a name, not a climb.
    expect((await link.answer('GET', '/api/projects/p1/files/f_1/notes..final.txt', {}, null, 'phone1')).status).toBe(200);
    expect((await link.answer('GET', '/api/state?since=..', {}, null, 'phone1')).status).toBe(200);
    expect(asked).toEqual(['GET /api/projects/p1/files/f_1/notes..final.txt', 'GET /api/state?since=..']);

    // The relay's webhook messages are not sealed: one without the hook's token is dropped here.
    const hooks: any[] = [];
    link.onHook = (ev) => void hooks.push(ev);
    const hear = (m: unknown) => (link as unknown as { onMessage(raw: string): Promise<void> }).onMessage(JSON.stringify(m));
    await hear({ t: 'hook', routineId: 'rt_1', body: 'run me' });
    expect(hooks).toEqual([]);
    await hear({ t: 'hook', routineId: 'rt_1', token: 'hk_0123456789abcdef', body: 'ok' });
    expect(hooks).toEqual([{ t: 'hook', routineId: 'rt_1', token: 'hk_0123456789abcdef', body: 'ok' }]);
  });

  it('removes your phone at once, and signs out', { timeout: 20_000 }, async () => {
    await signIn();
    const p = await phone(base, relay.phoneKeys, relay.macKey());
    const v = await api('DELETE', '/api/relay/devices/phone1');
    expect(v.devices.map((d: any) => d.name)).toEqual(['MacBook Pro']);
    await until(async () => p.closed() === 4001);
    const out = await api('POST', '/api/relay/sign-out');
    expect(out).toMatchObject({ signedIn: false, devices: [] });
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'secrets.json'), 'utf8'))['relay-token']).toBeUndefined();
  });

  it('pushes notifications to your phone through the relay, sealed so only the phone can read them', { timeout: 20_000 }, async () => {
    const v = await signIn();
    expect(v.devices.map((d: any) => [d.name, d.push])).toEqual([['MacBook Pro', false], ['Lucas’s iPhone', true]]);
    const key = sharedKey(relay.phoneKeys, relay.macKey());
    const opened = (p: any) => open(key, p.sealed, 'mac1', 'phone1', p.id) as any;

    // A repo, so the task has something to merge and stops at Ready.
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'README.md'), '# r\n');
    g('add', '.');
    g('commit', '-q', '-m', 'init');
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [repo] });
    await api('POST', `/api/projects/${p.id}/seen`);
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    const alert = await until(async () => relay.pushes.find((x) => x.type === 'alert' && opened(x)?.category === 'READY'));
    const s = await api('GET', '/api/state');
    expect(alert).toMatchObject({ from: 'mac1', to: 'phone1', badge: 0 });
    expect(alert.collapseId).toMatch(/^[\w-]{22}$/);
    // The relay only gets a sealed blob: no title, no task id.
    expect(JSON.stringify(alert)).not.toContain(s.tasks[0].title);
    expect(JSON.stringify(alert)).not.toContain(s.tasks[0].id);
    expect(opened(alert)).toEqual({
      t: 'notify',
      title: s.tasks[0].title,
      body: expect.stringMatching(/^Ready: /),
      category: 'READY',
      threadId: p.id,
      // The bot it's from, so the phone shows it as a message with the bot's face.
      sender: { name: 'KL', avatar: s.projects.find((x: any) => x.id === p.id).avatar },
      surfers: { kind: 'ready', projectId: p.id, taskId: s.tasks[0].id, id: `ready:${s.tasks[0].id}:${s.tasks[0].readyAt}`, reply: true },
    });
    // Opened on the Mac: the phone is told to take it away.
    await api('POST', `/api/tasks/${s.tasks[0].id}/seen`);
    const clear = await until(async () => relay.pushes.find((x) => x.type === 'clear' && opened(x)?.ids?.includes(opened(alert).surfers.id)));
    expect(opened(clear)).toEqual({ t: 'clear', ids: [opened(alert).surfers.id] });
    // The phone can't reach any push setup on the Mac: there is none.
    const ph = await phone(base, relay.phoneKeys, relay.macKey());
    expect((await ph.call('POST', '/api/phone/push-token', { token: 'ab'.repeat(32), environment: 'sandbox' })).status).toBe(404);
    expect((await ph.call('POST', '/api/viewing', { looking: true, projectId: 'x' })).status).toBe(404);
    ph.ws.close();
  });

  it('can stop waiting for the browser', async () => {
    await api('POST', '/api/relay/sign-in');
    const v = await api('POST', '/api/relay/sign-in/cancel');
    expect(v.signingIn).toBeUndefined();
    expect(v.signedIn).toBe(false);
  });
});

describe('signing up', () => {
  it('signs in with an email code, says what is wrong with a bad one, and counts this Mac', { timeout: 20_000 }, async () => {
    const first = await api('GET', '/api/relay');
    expect(first).toMatchObject({ signedIn: false, required: false });
    await until(async () => (await api('GET', '/api/relay')).reachable === true);
    expect((await api('GET', '/api/relay')).offers).toEqual(['apple', 'google', 'email']);
    await expect(api('POST', '/api/relay/email', { email: 'nope' })).rejects.toThrow('doesn’t look like an email');
    const sent = await api('POST', '/api/relay/email', { email: 'lucas@example.com' });
    expect(sent.email).toEqual({ address: 'lucas@example.com', testCode: '123456' });
    await expect(api('POST', '/api/relay/email/verify', { code: '111111' })).rejects.toThrow('That code isn’t right. 4 tries left.');
    await expect(api('POST', '/api/relay/email/verify', { code: '000000' })).rejects.toThrow('That code ran out');
    const v = await api('POST', '/api/relay/email/verify', { code: '123456' });
    expect(v).toMatchObject({ signedIn: true, account: { email: 'lucas@example.com', methods: ['email'] } });
    expect(v.email).toBeUndefined();
    await until(async () => relay.o.counts.length > 0);
    expect(relay.o.counts[0]).toMatchObject({ ais: expect.any(Array) });
    expect(Object.keys(relay.o.counts[0]).every((k) => ['appVersion', 'osVersion', 'model', 'ais'].includes(k))).toBe(true);
  });

  it('waits for another device to allow this Mac, with the number from its key', { timeout: 20_000 }, async () => {
    relay.o.macWaits = true;
    await api('POST', '/api/relay/email', { email: 'lucas@example.com' });
    const v = await api('POST', '/api/relay/email/verify', { code: '123456' });
    expect(v.signedIn).toBe(false);
    expect(v.waiting).toEqual({ number: pairNumber(relay.macKey()) });
    relay.o.macState = 'approved';
    const in_ = await until(async () => {
      const x = await api('GET', '/api/relay');
      return x.signedIn && x.connected && x;
    });
    expect(in_.waiting).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'relay.json'), 'utf8')).waiting).toBeUndefined();
  });

  it('asks to get in without the other device, and shows the time the relay has', { timeout: 20_000 }, async () => {
    await expect(api('POST', '/api/relay/wait')).rejects.toThrow(/isn't waiting/);
    relay.o.macWaits = true;
    await api('POST', '/api/relay/email', { email: 'lucas@example.com' });
    const before = await api('POST', '/api/relay/email/verify', { code: '123456' });
    expect(before.waiting.until).toBeUndefined();
    const v = await api('POST', '/api/relay/wait');
    expect(relay.o.waits).toBe(1);
    expect(v).toMatchObject({ signedIn: false, waiting: { number: pairNumber(relay.macKey()), until: relay.o.macWaitUntil } });
    // The time comes back from the relay too, so a restart of the app shows it again.
    relay.o.macWaitUntil = Date.now() + 5_000;
    await until(async () => (await api('GET', '/api/relay')).waiting?.until === relay.o.macWaitUntil);
  });

  it('warns about a device that got in without your Allow, until you say it is yours', { timeout: 20_000 }, async () => {
    relay.o.phoneLetInAt = Date.now();
    const phoneIn = (v: any) => v.devices.find((d: any) => !d.me);
    expect(phoneIn(await signIn())).toMatchObject({ gotIn: true });
    const v = await api('POST', '/api/relay/devices/phone1/mine');
    expect(phoneIn(v).gotIn).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'relay.json'), 'utf8')).mine).toEqual(['phone1']);
    await expect(api('POST', '/api/relay/devices/nobody/mine')).rejects.toThrow();
  });

  it('says when a waiting device gets in by itself', { timeout: 20_000 }, async () => {
    relay.o.phoneState = 'waiting';
    relay.o.phoneWaitUntil = Date.now() + 3600_000;
    expect((await signIn()).devices.find((d: any) => !d.me)).toMatchObject({ waiting: true, waitUntil: relay.o.phoneWaitUntil });
  });

  it('shows a refusal, and starts over from it', { timeout: 20_000 }, async () => {
    relay.o.macWaits = true;
    relay.o.macState = 'denied';
    await api('POST', '/api/relay/email', { email: 'lucas@example.com' });
    await api('POST', '/api/relay/email/verify', { code: '123456' });
    const v = await until(async () => {
      const x = await api('GET', '/api/relay');
      return x.refused && x;
    });
    expect(v).toMatchObject({ refused: 'denied', signedIn: false });
    const out = await api('POST', '/api/relay/start-over');
    expect(out.refused).toBeUndefined();
    expect(out.signedIn).toBe(false);
  });

  it('lets a phone that asks to join in only once you allow it here', { timeout: 20_000 }, async () => {
    relay.o.phoneState = 'waiting';
    const v = await signIn();
    const asking = v.devices.find((d: any) => !d.me);
    expect(asking).toMatchObject({ waiting: true, number: pairNumber(relay.phoneKeys.publicKey), model: 'iPhone Air', place: 'Singapore', online: false });
    // Until it's allowed, the Mac doesn't answer it.
    const p = await phone(base, relay.phoneKeys, relay.macKey());
    await expect(Promise.race([p.call('GET', '/api/state'), new Promise((_, no) => setTimeout(() => no(new Error('no answer')), 1500))])).rejects.toThrow('no answer');
    const allowed = await api('POST', '/api/relay/devices/phone1/allow');
    expect(allowed.devices.find((d: any) => !d.me).waiting).toBeUndefined();
    expect((await p.call('GET', '/api/state')).status).toBe(200);
    p.ws.close();
  });

  it('drops a phone you refused from the list', { timeout: 20_000 }, async () => {
    relay.o.phoneState = 'waiting';
    await signIn();
    const v = await api('POST', '/api/relay/devices/phone1/deny');
    expect(v.devices.map((d: any) => d.name)).toEqual(['MacBook Pro']);
  });

  it('deletes your account and signs this Mac out', { timeout: 20_000 }, async () => {
    await signIn();
    const v = await api('DELETE', '/api/relay/account');
    expect(relay.o.deleted).toBe(1);
    expect(v).toMatchObject({ signedIn: false, devices: [] });
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'secrets.json'), 'utf8'))['relay-token']).toBeUndefined();
  });

  it('uses offline without an account, keeps that after a restart, and forgets it once you sign in', { timeout: 20_000 }, async () => {
    const v = await api('POST', '/api/relay/skip');
    expect(v).toMatchObject({ skipped: true, signedIn: false, devices: [] });
    const file = path.join(tmp, 'data', 'relay.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).local).toBe(true);
    // A restart reads it back, so the welcome doesn't come back.
    const again = new RelayLink(path.join(tmp, 'data'), new FileSecrets(path.join(tmp, 'data')), 'http://127.0.0.1:9');
    expect(again.view().skipped).toBe(true);
    await api('POST', '/api/relay/email', { email: 'lucas@example.com' });
    const signed = await api('POST', '/api/relay/email/verify', { code: '123456' });
    expect(signed).toMatchObject({ signedIn: true });
    expect(signed.skipped).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).local).toBeUndefined();
  });

  it('links Google from Settings, says when it already has its own account, and removes a way in', { timeout: 20_000 }, async () => {
    await api('POST', '/api/relay/email', { email: 'lucas@example.com' });
    await api('POST', '/api/relay/email/verify', { code: '123456' });
    await until(async () => (await api('GET', '/api/relay')).connected);
    relay.o.linkTaken = true;
    const started = await api('POST', '/api/relay/link', { method: 'google' });
    expect(started.linking).toEqual({ url: 'https://accounts.example/link', method: 'google' });
    expect(opened).toContain('https://accounts.example/link');
    const taken = await until(async () => (await api('GET', '/api/relay')).linkProblem);
    expect(taken).toEqual({ method: 'google', message: expect.stringContaining('work@gmail.com already has its own Surfers account') });
    // Still signed in: a refused link is a 409, never a sign-out.
    expect((await api('GET', '/api/relay')).signedIn).toBe(true);

    relay.o.linkTaken = false;
    relay.o.linkAsks = 0;
    const again = await api('POST', '/api/relay/link', { method: 'google' });
    expect(again.linkProblem).toBeUndefined();
    const v = await until(async () => {
      const x = await api('GET', '/api/relay');
      return !x.linking && x.account.logins.length === 2 && x;
    });
    expect(v.account.logins).toEqual([{ method: 'email', email: 'lucas@example.com' }, { method: 'google', email: 'work@gmail.com' }]);

    const removed = await api('DELETE', '/api/relay/logins/email');
    expect(removed.account.logins).toEqual([{ method: 'google', email: 'work@gmail.com' }]);
    await expect(api('DELETE', '/api/relay/logins/google')).rejects.toThrow();
  });

  it('loads saved credentials before startApp resolves and notifies listeners immediately', { timeout: 20_000 }, async () => {
    await signIn();
    await app.close();
    const dataDir = path.join(tmp, 'data');
    const link = new RelayLink(dataDir, new FileSecrets(dataDir), 'http://127.0.0.1:9');
    let changes = 0;
    link.onChange = () => changes++;
    await link.start();
    try {
      expect(link.view().signedIn).toBe(true);
      expect(changes).toBeGreaterThan(0);
    } finally {
      link.stop();
    }
    const restarted = await startApp({
      dataDir,
      port: 0,
      engine: new FakeEngine(),
      secrets: new FileSecrets(dataDir),
      relayUrl: 'http://127.0.0.1:9',
      noMcpCheck: true,
    });
    app = restarted;
    expect(restarted.relayLink.view().signedIn).toBe(true);
  });

  it('finishes a sign-in, a linked way in and a GitHub install with the code the browser brings back', { timeout: 20_000 }, async () => {
    relay.o.code = 'right';
    /** The relay sends the browser back to the address the app gave it. */
    const browser = async (flow: string, code: string) => {
      const { returnTo, port } = relay.o.starts.at(-1);
      expect(returnTo).toBe('local');
      return (await fetch(`http://127.0.0.1:${port}/back?flow=${flow}&code=${code}`)).text();
    };
    await api('POST', '/api/relay/sign-in');
    expect(opened).toEqual(['https://accounts.example/sign-in']);
    // Done in the browser, but it hasn't come back here: this Mac isn't signed in by it.
    await new Promise((r) => setTimeout(r, 300));
    expect((await api('GET', '/api/relay')).signedIn).toBe(false);
    expect(await browser('f1', 'right')).toContain('You’re signed in');
    expect((await api('GET', '/api/relay')).signedIn).toBe(true);

    await api('POST', '/api/relay/link', { method: 'google' });
    expect((await api('GET', '/api/relay')).linking).toMatchObject({ method: 'google', url: 'https://accounts.example/link' });
    expect(await browser('l1', 'right')).toContain('Linked');
    const v = await api('GET', '/api/relay');
    expect(v.linking).toBeUndefined();
    expect(v.account.logins).toContainEqual({ method: 'google', email: 'work@gmail.com' });

    expect((await api('GET', '/api/github/app')).installations).toEqual([]);
    const { url } = await api('POST', '/api/github/app/install');
    expect(url).toBe('https://github.com/apps/surfers-pr/installations/new?state=g1');
    expect(opened.at(-1)).toBe(url);
    expect(await browser('g1', 'right')).toContain('Instant PR updates are on');
    expect(app.relayLink.isRepoCoveredByWebhook('lucas', 'surfers')).toBe(app.relayLink.view().connected);
    expect((await api('GET', '/api/github/app')).installations).toHaveLength(1);
  });

  it('says so when a sign-in comes back with the wrong code, and starts over cleanly', { timeout: 20_000 }, async () => {
    relay.o.code = 'right';
    await api('POST', '/api/relay/sign-in');
    const { port } = relay.o.starts.at(-1);
    expect(await (await fetch(`http://127.0.0.1:${port}/back?flow=f1&code=nope`)).text()).toContain('That didn’t work');
    const v = await api('GET', '/api/relay');
    expect(v.signingIn).toBeUndefined();
    expect(v.problem).toBeTruthy();
    // Starting again closes the last address, and cancelling closes this one.
    await api('POST', '/api/relay/sign-in');
    await api('POST', '/api/relay/sign-in');
    const [, one, two] = relay.o.starts.map((s: any) => s.port);
    await expect(fetch(`http://127.0.0.1:${one}/back?flow=f1&code=right`)).rejects.toThrow();
    await api('POST', '/api/relay/sign-in/cancel');
    await expect(fetch(`http://127.0.0.1:${two}/back?flow=f1&code=right`)).rejects.toThrow();
    expect((await api('GET', '/api/relay')).signedIn).toBe(false);
  });

  it('works out the same number as the relay', () => {
    const keys = newKeyPair();
    const h = crypto.createHash('sha256').update(Buffer.from(keys.publicKey, 'base64url')).digest();
    expect(pairNumber(keys.publicKey)).toBe(String(((h[0] << 8) | h[1]) % 100).padStart(2, '0'));
    expect(pairNumber(keys.publicKey)).toMatch(/^\d\d$/);
  });
});
