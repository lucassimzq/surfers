// What the security audit asked for (audit findings R1, R2, R7, R8, R9, R10): each test here fails on the code from
// before those fixes.
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { ADMIN_TRIES } from '../src/admin';
import { SENDS_PER_IP, WRONG_PER_DAY, WRONG_PER_DAY_ALL } from '../src/email';
import { receiveGitHubWebhook } from '../src/github-app';
import { SHORT_CODE_CLAIMS } from '../src/pair';
import { MAX_JSON_BYTES, b64url, readBody, readJson, sha256b64url, subnetOf } from '../src/util';
import { HOOK_POSTS_PER_MINUTE } from '../src/webhooks';

const BASE = 'http://relay.test';
type Json = Record<string, any>;
type Over = Partial<typeof env>;

let nextIp = 0;
/** A new IPv4 address each time, so the per-address limits only trip where a test means them to. */
const freshIp = () => `10.7.${Math.floor(++nextIp / 250) % 250}.${nextIp % 250}`;

const call = (path: string, init: RequestInit = {}, token?: string, over: Over = {}, base = BASE) =>
  worker.fetch(
    new Request(`${base}${path}`, {
      ...init,
      headers: {
        'cf-connecting-ip': freshIp(),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    }) as never,
    { ...env, ...over } as never,
  );
const post = (path: string, body: unknown, token?: string, over: Over = {}, headers: Record<string, string> = {}) =>
  call(path, { method: 'POST', body: JSON.stringify(body), headers }, token, over);
const key = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const from = (ip: string) => ({ 'cf-connecting-ip': ip });

async function signInMac(email: string): Promise<Json> {
  const start = (await (await post('/v1/auth/email/start', { email })).json()) as Json;
  const res = await post('/v1/auth/email/verify', { email, code: start.testCode, device: { name: 'MacBook', kind: 'mac', publicKey: key() } });
  expect(res.status).toBe(200);
  return res.json();
}

/** Adds a device of `kind` with a pairing code the Mac makes. */
async function join(mac: Json, kind: 'computer' | 'iphone'): Promise<Json> {
  const minted = (await (await post('/v1/pair', kind === 'iphone' ? { for: 'iphone' } : { name: 'VPS' }, mac.token)).json()) as Json;
  const res = await post('/v1/pair/claim', { code: minted.code, device: { name: kind, kind, publicKey: key() } });
  expect(res.status).toBe(200);
  return res.json();
}

/** A 6-digit code as the relay stored them before codes were long. */
async function oldShortCode(mac: Json, digits: string) {
  await env.DB.prepare('INSERT INTO computer_pairs (code_hash, account_id, name, created_by, created_at, expires_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(await sha256b64url(digits), mac.account.id, 'Old code', mac.device.id, Date.now(), Date.now() + 600_000, 'computer')
    .run();
}

type Msg = Record<string, unknown>;
async function connect(token: string) {
  const res = await call('/v1/connect', { headers: { upgrade: 'websocket' } }, token);
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const inbox: Msg[] = [];
  ws.addEventListener('message', e => void inbox.push(JSON.parse(e.data as string)));
  ws.accept();
  const got = async (match: (m: Msg) => boolean): Promise<Msg | undefined> => {
    for (let i = 0; i < 40; i++) {
      const m = inbox.find(match);
      if (m) return m;
      await new Promise(r => setTimeout(r, 5));
    }
    return undefined;
  };
  return { ws, inbox, got };
}

describe('R1: computer pairing codes', () => {
  it('makes a long code that a shell reads as one plain word', async () => {
    const mac = await signInMac('r1-long@example.com');
    for (let i = 0; i < 5; i++) {
      const minted = (await (await post('/v1/pair', { name: 'VPS' }, mac.token)).json()) as Json;
      expect(minted.code).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{31}$/);
    }
  });

  it('still takes a 6-digit code made before, but only so many of them from all addresses together', async () => {
    const mac = await signInMac('r1-short@example.com');
    await oldShortCode(mac, '849201');
    const first = await post('/v1/pair/claim', { code: '849-201', device: { name: 'vps', kind: 'computer', publicKey: key() } });
    expect(first.status).toBe(200);

    // Guesses, each from its own address: the per-address limit never trips, the shared one does.
    await oldShortCode(mac, '112233');
    const statuses = new Set<number>();
    for (let i = 0; i < SHORT_CODE_CLAIMS; i++) {
      const guess = String(500_000 + i);
      statuses.add((await post('/v1/pair/claim', { code: guess, device: { name: 'x', kind: 'computer', publicKey: key() } })).status);
    }
    expect([...statuses].every(s => s === 404 || s === 429)).toBe(true);
    const right = await post('/v1/pair/claim', { code: '112-233', device: { name: 'x', kind: 'computer', publicKey: key() } });
    expect(right.status).toBe(429);

    // Long codes can't be guessed, so that limit leaves them alone: nobody can stop pairing for everyone.
    const computer = await join(mac, 'computer');
    expect(computer.device.kind).toBe('computer');
  });

  it('counts a whole IPv6 /64 as one address', async () => {
    const junk = () => b64url(crypto.getRandomValues(new Uint8Array(24)));
    const claim = (ip: string) => post('/v1/pair/claim', { code: `a${junk()}`.slice(0, 32), device: { name: 'x', kind: 'computer', publicKey: key() } }, undefined, {}, from(ip));
    for (let i = 0; i < 20; i++) expect((await claim(`2001:db8:aa:bb::${(i + 1).toString(16)}`)).status).toBe(404);
    expect((await claim('2001:db8:aa:bb:ffff:1:2:3')).status).toBe(429);
    // The next /64 over is someone else.
    expect((await claim('2001:db8:aa:bc::1')).status).toBe(404);
  });

  it('writes an IPv6 address as its /64 and leaves IPv4 alone', () => {
    expect(subnetOf('192.0.2.7')).toBe('192.0.2.7');
    expect(subnetOf('2001:db8:aa:bb::1')).toBe('2001:db8:aa:bb::/64');
    expect(subnetOf('2001:0DB8:00aa:00bb:1:2:3:4')).toBe('2001:db8:aa:bb::/64');
    expect(subnetOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(subnetOf('::1')).toBe('0:0:0:0::/64');
    expect(subnetOf('fe80::1%en0')).toBe('fe80:0:0:0::/64');
    expect(subnetOf('::ffff:192.0.2.7')).toBe('192.0.2.7');
    expect(subnetOf('local')).toBe('local');
  });
});

describe('R2: a remote computer is not a full device', () => {
  it('lets a computer see the devices, connect and sign itself out, and nothing else', async () => {
    const mac = await signInMac('r2@example.com');
    const computer = await join(mac, 'computer');
    const t = computer.token as string;

    const me = await call('/v1/me', {}, t);
    expect(me.status).toBe(200);
    expect(((await me.json()) as Json).devices).toHaveLength(2);

    const refused: Array<[string, RequestInit]> = [
      ['/v1/pair', { method: 'POST', body: JSON.stringify({ for: 'iphone' }) }],
      ['/v1/pair', { method: 'POST', body: JSON.stringify({ name: 'another' }) }],
      ['/v1/me', { method: 'PUT', body: JSON.stringify({ appVersion: '9' }) }],
      ['/v1/account', { method: 'DELETE' }],
      ['/v1/account/link/start', { method: 'POST', body: JSON.stringify({ provider: 'test', challenge: 'x' }) }],
      ['/v1/account/logins/email', { method: 'DELETE' }],
      [`/v1/devices/${mac.device.id}`, { method: 'DELETE' }],
      [`/v1/devices/${mac.device.id}/allow`, { method: 'POST' }],
      [`/v1/devices/${mac.device.id}/deny`, { method: 'POST' }],
      ['/v1/push/send', { method: 'POST', body: JSON.stringify({ to: mac.device.id }) }],
      ['/v1/webhooks', { method: 'PUT', body: JSON.stringify({ routineId: 'rt_x', token: 'hk_abcdef0123456789abcdef' }) }],
      ['/v1/google/start', { method: 'POST', body: JSON.stringify({}) }],
      ['/v1/github/app/install', { method: 'POST' }],
      ['/v1/nothing-here', {}],
    ];
    for (const [path, init] of refused) {
      const res = await call(path, init, t);
      // 403, never 401: the apps read 401 as "signed out" and forget their sign-in.
      expect([path, res.status]).toEqual([path, 403]);
      expect(((await res.json()) as Json).error).toBe('not_for_computers');
    }
    // Nothing above went through: the Mac is still there, with the same two devices.
    expect(((await (await call('/v1/me', {}, mac.token)).json()) as Json).devices).toHaveLength(2);

    const room = await connect(t);
    expect(await room.got(m => m.t === 'hello')).toBeTruthy();
    room.ws.close();

    expect((await call('/v1/signout', { method: 'POST' }, t)).status).toBe(204);
    expect((await call('/v1/me', {}, t)).status).toBe(401);
  });

  it('leaves a Mac and an iPhone as they were', async () => {
    const mac = await signInMac('r2-phone@example.com');
    const phone = await join(mac, 'iphone');
    expect((await post('/v1/pair', { name: 'VPS' }, phone.token)).status).toBe(200);
    expect((await call('/v1/me', { method: 'PUT', body: JSON.stringify({ appVersion: '1.0' }) }, phone.token)).status).toBe(204);
    expect((await post('/v1/pair', { for: 'iphone' }, mac.token)).status).toBe(200);
  });
});

describe('R7: email code limits', () => {
  /** The live relay's host, where codes are emailed instead of answered. */
  const startLive = (email: string, over: Over, ip: string) =>
    worker.fetch(
      new Request('https://relay.example.com/v1/auth/email/start', { method: 'POST', body: JSON.stringify({ email }), headers: { 'content-type': 'application/json', ...from(ip) } }) as never,
      { ...env, ...over } as never,
    );
  const codeIn = (m: Json) => /^(\d{6}) /.exec(m.subject)![1]!;
  const device = () => ({ name: 'MacBook', kind: 'mac', publicKey: key() });

  it(`sends ${SENDS_PER_IP} codes an hour to one address, and one IPv6 /64 is one address`, async () => {
    const send = (i: number, ip: string) => post('/v1/auth/email/start', { email: `r7-ip${i}-${ip.length}@example.com` }, undefined, {}, from(ip));
    for (let i = 0; i < SENDS_PER_IP; i++) expect((await send(i, '198.51.100.9')).status).toBe(200);
    expect((await send(99, '198.51.100.9')).status).toBe(429);

    for (let i = 0; i < SENDS_PER_IP; i++) expect((await send(i, `2001:db8:7:7::${i + 1}`)).status).toBe(200);
    expect((await send(99, '2001:db8:7:7:abcd::1')).status).toBe(429);
    expect((await send(99, '2001:db8:7:8::1')).status).toBe(200);
  });

  it('keeps the code you are typing when someone else asks for your address, and still sends you a new one', async () => {
    const sent: Json[] = [];
    const over = { EMAIL: { send: async (m: Json) => void sent.push(m) } } as Over;
    const email = 'r7-live@example.com';
    const mine = await startLive(email, over, '203.0.113.5');
    const first = (await mine.json()) as Json;
    expect(sent).toHaveLength(1);

    // A stranger asks for the same address: the same answer, but nothing is sent and the code stays.
    const theirs = await startLive(email, over, '203.0.113.200');
    expect(theirs.status).toBe(200);
    expect(await theirs.json()).toEqual({ sent: true, expiresAt: first.expiresAt });
    expect(sent).toHaveLength(1);
    // Asking many times doesn't use up the address's own sends either.
    for (let i = 0; i < 4; i++) await startLive(email, over, `203.0.113.${100 + i}`);
    expect(sent).toHaveLength(1);

    // "Send again" from where the code was asked for: a new code, and the old one stops working.
    const again = await startLive(email, over, '203.0.113.5');
    expect(again.status).toBe(200);
    expect(sent).toHaveLength(2);
    const [oldCode, newCode] = [codeIn(sent[0]!), codeIn(sent[1]!)];
    if (oldCode !== newCode) expect((await post('/v1/auth/email/verify', { email, code: oldCode, device: device() })).status).toBe(400);
    expect((await post('/v1/auth/email/verify', { email, code: newCode, device: device() })).status).toBe(200);

    // Used up: the next ask, from anywhere, sends a new one.
    await startLive(email, over, '203.0.113.77');
    expect(sent).toHaveLength(3);
  });

  /** The test host: the answer has the code. Each call says where it comes from. */
  const askCode = async (email: string, ip: string) => {
    const res = await post('/v1/auth/email/start', { email }, undefined, {}, from(ip));
    return { status: res.status, code: ((await res.json()) as Json).testCode as string };
  };
  const type = (email: string, code: string, ip: string) => post('/v1/auth/email/verify', { email, code, device: device() }, undefined, {}, from(ip));
  const not = (code: string) => (code === '000000' ? '111111' : '000000');

  it(`stops one place after ${WRONG_PER_DAY} wrong codes for an address in a day, however many codes were sent`, async () => {
    const email = 'r7-wrong@example.com';
    const [guesser, me] = ['198.51.100.20', '203.0.113.21'];
    for (let n = 0; n < WRONG_PER_DAY; ) {
      const { code } = await askCode(email, guesser);
      for (let i = 0; i < 5 && n < WRONG_PER_DAY; i++, n++) expect((await type(email, not(code), guesser)).status).toBe(400);
    }
    // That place is done for the day: no right code, no new one.
    const { code } = await askCode(email, me);
    const theirs = await type(email, code, guesser);
    expect(theirs.status).toBe(429);
    expect(((await theirs.json()) as Json).message).toContain('Too many wrong codes');
    expect((await askCode(email, guesser)).status).toBe(429);
    // You, anywhere else, sign in as usual.
    expect((await type(email, code, me)).status).toBe(200);

    // A right code never counts, so signing in again and again is fine.
    for (let i = 0; i < 3; i++) {
      const again = await askCode('r7-right@example.com', me);
      expect((await type('r7-right@example.com', again.code, me)).status).toBe(200);
    }
  });

  it('keeps the code’s own tries for the place that asked for it', async () => {
    const email = 'r7-elsewhere@example.com';
    const [me, wifi] = ['203.0.113.31', '203.0.113.32'];
    const { code } = await askCode(email, me);
    const lefts: number[] = [];
    // Tries from other places share five, and then none of them can use this code.
    for (let i = 0; i < 5; i++) lefts.push(((await (await type(email, not(code), `198.51.100.${40 + i}`)).json()) as Json).triesLeft);
    expect(lefts).toEqual([4, 3, 2, 1, 0]);
    expect((await type(email, code, '198.51.100.60')).status).toBe(410);
    // The code still works where it was asked for, with all its tries.
    expect(((await (await type(email, not(code), me)).json()) as Json).triesLeft).toBe(4);
    expect((await type(email, code, me)).status).toBe(200);

    // Asked on mobile data, typed on Wi-Fi: fine.
    const next = await askCode(email, me);
    expect((await type(email, next.code, wifi)).status).toBe(200);
    expect((await type(email, next.code, wifi)).status).toBe(410);
  });

  it(`stops everyone after ${WRONG_PER_DAY_ALL} wrong codes for one address in a day`, async () => {
    const email = 'r7-everyone@example.com';
    let ip = 0;
    for (let n = 0; n < WRONG_PER_DAY_ALL; ) {
      const place = `192.0.2.${++ip}`;
      const { status, code } = await askCode(email, place);
      expect(status).toBe(200);
      for (let i = 0; i < 5; i++, n++) expect((await type(email, not(code), place)).status).toBe(400);
    }
    // Stopped by the wrong codes, not by the number of codes sent.
    await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(`send:email:${email}`).run();
    const next = await post('/v1/auth/email/start', { email }, undefined, {}, from('203.0.113.90'));
    expect(next.status).toBe(429);
    expect(((await next.json()) as Json).message).toContain('Too many wrong codes');
  });

  it('sends a new code again to whoever asked for the last one, for as long as that one lives', async () => {
    const sent: Json[] = [];
    const over = { EMAIL: { send: async (m: Json) => void sent.push(m) } } as Over;
    const email = 'r7-again@example.com';
    await startLive(email, over, '203.0.113.41');
    await startLive(email, over, '203.0.113.41');
    // The first ask is long ago; the second code is still live.
    await env.DB.prepare('UPDATE rate_limits SET window_start = window_start - 660000 WHERE key LIKE ?').bind(`%${email}%`).run();
    await startLive(email, over, '203.0.113.41');
    expect(sent).toHaveLength(3);
  });
});

describe('R8: webhooks', () => {
  const hook = (token: string, body = '{}') => call(`/v1/hook/${token}`, { method: 'POST', body });

  it(`takes ${HOOK_POSTS_PER_MINUTE} posts a minute per hook`, async () => {
    const mac = await signInMac('r8-rate@example.com');
    const token = 'hk_ratelimit0123456789abcdef';
    expect((await call('/v1/webhooks', { method: 'PUT', body: JSON.stringify({ routineId: 'rt_rate', token }) }, mac.token)).status).toBe(200);
    for (let i = 0; i < HOOK_POSTS_PER_MINUTE; i++) expect((await hook(token)).status).toBe(202);
    expect((await hook(token)).status).toBe(429);
    // Another hook has its own count.
    const other = 'hk_ratelimit_other_0123456789';
    await call('/v1/webhooks', { method: 'PUT', body: JSON.stringify({ routineId: 'rt_other', token: other }) }, mac.token);
    expect((await hook(other)).status).toBe(202);
  });

  it('keeps a delivery for the Mac when only the phone or a remote computer is connected', async () => {
    const mac = await signInMac('r8-queue@example.com');
    const phone = await join(mac, 'iphone');
    const computer = await join(mac, 'computer');
    const token = 'hk_queue0123456789abcdef0123';
    await call('/v1/webhooks', { method: 'PUT', body: JSON.stringify({ routineId: 'rt_queue', token }) }, mac.token);

    const phoneRoom = await connect(phone.token);
    const fired = (await (await hook(token, '{"n":1}')).json()) as Json;
    expect(fired).toMatchObject({ delivered: false, queued: true });
    // A computer that connects next doesn't take it out of the queue either.
    const computerRoom = await connect(computer.token);
    await computerRoom.got(m => m.t === 'hello');
    expect(phoneRoom.inbox.some(m => m.t === 'hook')).toBe(false);
    expect(computerRoom.inbox.some(m => m.t === 'hook')).toBe(false);

    // The Mac connects and gets it.
    const macRoom = await connect(mac.token);
    expect(await macRoom.got(m => m.t === 'hook' && m.body === '{"n":1}')).toMatchObject({ routineId: 'rt_queue', token });

    // Live from now on: to the Mac only.
    const live = (await (await hook(token, '{"n":2}')).json()) as Json;
    expect(live).toMatchObject({ delivered: true, queued: false });
    expect(await macRoom.got(m => m.t === 'hook' && m.body === '{"n":2}')).toBeTruthy();
    expect(phoneRoom.inbox.some(m => m.t === 'hook')).toBe(false);
    expect(computerRoom.inbox.some(m => m.t === 'hook')).toBe(false);
    for (const r of [phoneRoom, computerRoom, macRoom]) r.ws.close();
  });
});

describe('R9: bodies are not read past their limit', () => {
  /** A body of `chunks` 16 KB pieces sent without a content-length, and how many of them were asked for. */
  const endless = (chunks: number) => {
    const state = { pulled: 0 };
    const piece = new Uint8Array(16 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          if (state.pulled >= chunks) return c.close();
          state.pulled++;
          c.enqueue(piece);
        },
      },
      { highWaterMark: 0 },
    );
    return { state, body };
  };
  const request = (body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/x`, { method: 'POST', body, headers, duplex: 'half' } as RequestInit);

  it('stops reading JSON without a content-length once it is over the limit', async () => {
    const { state, body } = endless(200);
    expect(await readJson(request(body))).toBeNull();
    expect(state.pulled * 16 * 1024).toBeLessThanOrEqual(MAX_JSON_BYTES + 2 * 16 * 1024);

    // Small bodies read as before, with or without the header.
    const small = new Request(`${BASE}/x`, { method: 'POST', body: '{"a":1}' });
    expect(await readJson(small)).toEqual({ a: 1 });
    expect(await readBody(new Request(`${BASE}/x`, { method: 'POST' }), 10)).toBe('');
  });

  it('refuses a content-length over the limit without reading anything', async () => {
    const { state, body } = endless(4);
    expect(await readBody(request(body, { 'content-length': String(64 * 1024) }), 1024)).toBeNull();
    expect(state.pulled).toBe(0);
  });

  it('refuses an oversized GitHub webhook before reading and checking it', async () => {
    const secret = { ...env, GITHUB_WEBHOOK_SECRET: 'whsec_test' } as never;
    const declared = endless(4);
    const tooBig = await receiveGitHubWebhook(secret, request(declared.body, { 'content-length': String(8 * 1024 * 1024) }));
    expect(tooBig.status).toBe(413);
    expect(declared.state.pulled).toBe(0);

    // 2 MB with no content-length: given up on at the limit (512 KB), not read to the end.
    const silent = endless(128);
    const res = await receiveGitHubWebhook(secret, request(silent.body));
    expect(res.status).toBe(413);
    expect(silent.state.pulled).toBeLessThan(40);
  });
});

describe('R10: the admin password', () => {
  const admin = (password: string, ip: string) => call('/admin', { headers: { authorization: `Basic ${btoa(`me:${password}`)}`, ...from(ip) } });

  it(`stops after ${ADMIN_TRIES} wrong passwords from one address, and never counts right ones`, async () => {
    for (let i = 0; i < ADMIN_TRIES + 5; i++) expect((await admin('admin-test', '198.51.100.40')).status).toBe(200);

    for (let i = 0; i < ADMIN_TRIES; i++) expect((await admin(`guess-${i}`, '2001:db8:10:10::1')).status).toBe(401);
    // The limit holds for the right password too, and for the rest of that /64.
    expect((await admin('admin-test', '2001:db8:10:10::1')).status).toBe(429);
    expect((await admin('admin-test', '2001:db8:10:10::2')).status).toBe(429);
    // Everyone else is fine, and the browser's first visit without a password is never counted.
    expect((await admin('admin-test', '198.51.100.41')).status).toBe(200);
    expect((await call('/admin', { headers: from('2001:db8:10:10::1') })).status).toBe(401);
  });
});
