import { SELF, env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { pairNumber } from '../src/accounts';
import { SENDS_PER_EMAIL } from '../src/email';
import { forgetKeys } from '../src/jwt';
import { b64url, randomId, sha256, sha256b64url } from '../src/util';

const BASE = 'http://relay.test';
type Json = Record<string, any>;
type Over = Partial<typeof env>;

/** Calls the worker with extra settings (Apple ids, approval on...). Same database as SELF. */
const call = (path: string, init: RequestInit = {}, token?: string, over: Over = {}) =>
  worker.fetch(
    new Request(`${BASE}${path}`, {
      ...init,
      // Each call from its own address, so the per-IP limits don't trip across tests (one test checks them).
      headers: { 'cf-connecting-ip': `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers },
    }) as never,
    { ...env, ...over } as never,
  );
const post = (path: string, body: unknown, token?: string, over: Over = {}) => call(path, { method: 'POST', body: JSON.stringify(body) }, token, over);
const key = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const device = (kind = 'mac', name = kind === 'mac' ? 'MacBook Air' : 'iPhone Air') => ({ name, kind, publicKey: key(), model: name, appVersion: '1.4.0', osVersion: kind === 'mac' ? 'macOS 27.3' : 'iOS 27.1' });

async function codeFor(email: string, over: Over = {}): Promise<string> {
  const res = await post('/v1/auth/email/start', { email }, undefined, over);
  expect(res.status).toBe(200);
  return ((await res.json()) as Json).testCode;
}

async function emailSignIn(email: string, d = device(), over: Over = {}): Promise<Json> {
  const code = await codeFor(email, over);
  const res = await post('/v1/auth/email/verify', { email, code, device: d }, undefined, over);
  expect(res.status).toBe(200);
  return res.json();
}

afterEach(() => {
  vi.unstubAllGlobals();
  forgetKeys();
});

describe('email codes', () => {
  it('signs in with the code once, and makes the account the first time', async () => {
    const code = await codeFor('Code@Example.com ');
    expect(code).toMatch(/^\d{6}$/);
    const d = device();
    const wrong = await post('/v1/auth/email/verify', { email: 'code@example.com', code: code === '000000' ? '111111' : '000000', device: d });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: 'wrong_code', triesLeft: 4 });
    const ok = (await (await post('/v1/auth/email/verify', { email: 'code@example.com', code, device: d })).json()) as Json;
    expect(ok).toMatchObject({ status: 'signed_in', newAccount: true, account: { email: 'code@example.com', methods: ['email'] } });
    expect((await post('/v1/auth/email/verify', { email: 'code@example.com', code, device: d })).status).toBe(410);
    const again = await emailSignIn('code@example.com', device('iphone'));
    expect(again).toMatchObject({ newAccount: false, account: { id: ok.account.id } });
  });

  it('kills the code after 5 wrong tries', async () => {
    const code = await codeFor('tries@example.com');
    const bad = code === '123456' ? '654321' : '123456';
    for (let i = 4; i >= 0; i--) {
      const res = await post('/v1/auth/email/verify', { email: 'tries@example.com', code: bad, device: device() });
      expect(((await res.json()) as Json).triesLeft).toBe(i);
    }
    expect((await post('/v1/auth/email/verify', { email: 'tries@example.com', code, device: device() })).status).toBe(410);
  });

  it('limits codes per IP', async () => {
    const from = { 'cf-connecting-ip': '192.0.2.7' };
    const send = (i: number) => call('/v1/auth/email/start', { method: 'POST', body: JSON.stringify({ email: `ip${i}@example.com` }), headers: from });
    for (let i = 0; i < 5; i++) expect((await send(i)).status).toBe(200);
    expect((await send(5)).status).toBe(429);
  });

  it('limits how many codes one address gets', async () => {
    for (let i = 0; i < SENDS_PER_EMAIL; i++) await codeFor('limit@example.com');
    const res = await post('/v1/auth/email/start', { email: 'limit@example.com' });
    expect(res.status).toBe(429);
    expect((await post('/v1/auth/email/start', { email: 'not an email' })).status).toBe(400);
  });

  /** The live relay's host, where codes are emailed instead of answered. */
  const startLive = (email: string, over: Over) =>
    worker.fetch(
      new Request('https://relay.example.com/v1/auth/email/start', {
        method: 'POST',
        body: JSON.stringify({ email }),
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
      }) as never,
      { ...env, ...over } as never,
    );

  it('sends the email through the send_email binding when there is one', async () => {
    const sent: Json[] = [];
    const over = { EMAIL: { send: async (m: Json) => void sent.push(m) }, EMAIL_FROM: 'Surfers <hello@surfers.test>' } as Over;
    const res = await startLive('mail@example.com', over);
    expect(await res.json()).toEqual({ sent: true, expiresAt: expect.any(Number) });
    expect(sent[0]).toMatchObject({ to: 'mail@example.com', from: { name: 'Surfers', email: 'hello@surfers.test' } });
    expect(sent[0]!.subject).toMatch(/^\d{6} is your Surfers code$/);
  });

  it('answers the code instead of sending it on the test relay, even with a binding', async () => {
    const sent: Json[] = [];
    const code = await codeFor('local@example.com', { EMAIL: { send: async (m: Json) => void sent.push(m) } } as Over);
    expect(code).toMatch(/^\d{6}$/);
    expect(sent).toEqual([]);
  });

  it('says busy, not "check the address", when Cloudflare hits its daily limit', async () => {
    const full = Object.assign(new Error('daily limit'), { code: 'E_DAILY_LIMIT_EXCEEDED' });
    const res = await startLive('busy@example.com', { EMAIL: { send: async () => { throw full; } } } as Over);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'email_busy' });
    const bad = await startLive('bad@example.com', { EMAIL: { send: async () => { throw Object.assign(new Error('no'), { code: 'E_RECIPIENT_INVALID' }); } } } as Over);
    expect(bad.status).toBe(502);
  });

  it('stops emailing codes past the daily limit for everyone together', async () => {
    const over = { EMAIL: { send: async () => {} }, EMAIL_DAILY_LIMIT: '1' } as Over;
    await startLive('day1@example.com', over);
    const res = await startLive('day2@example.com', over);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'email_busy' });
  });

  it('is not offered on a real host with nothing to send email with', async () => {
    const res = await startLive('a@b.co', { EMAIL: undefined, RESEND_API_KEY: undefined } as Over);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'email_not_set_up' });
  });
});

describe('linking', () => {
  it('joins a new way in to the account with the same verified email', async () => {
    const first = await emailSignIn('link@example.com');
    const verifier = randomId(32);
    const { flow, url } = (await (await post('/v1/auth/start', { provider: 'test', challenge: await sha256b64url(verifier) })).json()) as Json;
    await worker.fetch(new Request(`${url}&email=link@example.com`) as never, env as never);
    const second = (await (await post('/v1/auth/finish', { flow, verifier, device: device('iphone') })).json()) as Json;
    expect(second.account.id).toBe(first.account.id);
    expect(second.newAccount).toBe(false);
    expect(second.account.methods).toEqual(['email', 'test']);
  });
});

describe('linking from Settings', () => {
  /** Links a "Google" account (the test sign-in stands in for it) with any email to the signed-in device's account. */
  async function link(token: string, email: string) {
    const verifier = randomId(32);
    const start = await post('/v1/account/link/start', { provider: 'test', challenge: await sha256b64url(verifier) }, token);
    expect(start.status).toBe(200);
    const { flow, url } = (await start.json()) as Json;
    expect((await post('/v1/account/link/finish', { flow, verifier }, token)).status).toBe(202);
    const page = await worker.fetch(new Request(`${url}&email=${email}`) as never, env as never);
    expect(await page.text()).toContain('finish linking');
    return post('/v1/account/link/finish', { flow, verifier }, token);
  }

  it('adds Google with a different email, and that Google then signs in to the same account', async () => {
    const me = await emailSignIn('owner@example.com');
    const res = await link(me.token, 'Owner.Work@Gmail.com');
    expect(res.status).toBe(200);
    const { account } = (await res.json()) as Json;
    expect(account).toMatchObject({ id: me.account.id, methods: ['email', 'google'] });
    expect(account.logins).toEqual([
      { provider: 'email', email: 'owner@example.com' },
      { provider: 'google', email: 'owner.work@gmail.com' },
    ]);
    const who = (await (await call('/v1/me', {}, me.token)).json()) as Json;
    expect(who.account.methods).toEqual(['email', 'google']);
  });

  it('never merges a Google account that already has its own Surfers account', async () => {
    const other = await emailSignIn('other@example.com');
    const taken = await link(other.token, 'shared@gmail.com');
    expect(taken.status).toBe(200);
    const me = await emailSignIn('me2@example.com');
    const res = await link(me.token, 'shared@gmail.com');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'taken', message: expect.stringContaining('shared@gmail.com already has its own Surfers account') });
    const who = (await (await call('/v1/me', {}, me.token)).json()) as Json;
    expect(who.account.methods).toEqual(['email']);
  });

  it('keeps a link flow from signing a device in, and another account from collecting it', async () => {
    const me = await emailSignIn('flow@example.com');
    const someone = await emailSignIn('someone@example.com');
    const verifier = randomId(32);
    const { flow, url } = (await (await post('/v1/account/link/start', { provider: 'test', challenge: await sha256b64url(verifier) }, me.token)).json()) as Json;
    await worker.fetch(new Request(`${url}&email=flow@gmail.com`) as never, env as never);
    expect((await post('/v1/auth/finish', { flow, verifier, device: device() })).status).toBe(410);
    expect((await post('/v1/account/link/finish', { flow, verifier }, someone.token)).status).toBe(410);
    expect((await post('/v1/account/link/finish', { flow, verifier }, me.token)).status).toBe(200);
  });

  it('removes a way in, but never the last one', async () => {
    const me = await emailSignIn('remove@example.com');
    expect(await (await call('/v1/account/logins/email', { method: 'DELETE' }, me.token)).json()).toMatchObject({ error: 'last_login' });
    await link(me.token, 'remove.work@gmail.com');
    expect((await call('/v1/account/logins/apple', { method: 'DELETE' }, me.token)).status).toBe(404);
    const res = await call('/v1/account/logins/email', { method: 'DELETE' }, me.token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).account.methods).toEqual(['google']);
    // The account was made with email; a later email sign-in makes a new account instead of finding this one.
    const again = await emailSignIn('remove@example.com');
    expect(again.account.id).not.toBe(me.account.id);
  });
});

// ---- Sign in with Apple, against a stand-in for Apple's key set ----

async function appleKeys() {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const kid = randomId(6);
  const sign = async (claims: Json, signer = pair.privateKey) => {
    const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    const head = `${part({ alg: 'RS256', kid })}.${part(claims)}`;
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer, new TextEncoder().encode(head));
    return `${head}.${b64url(new Uint8Array(sig))}`;
  };
  const fetched: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(String(url));
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid, alg: 'RS256', use: 'sig' }] }));
  });
  return { sign, fetched };
}

const APPLE = { APPLE_BUNDLE_ID: 'com.surfers.app', APPLE_SERVICE_ID: 'com.surfers.web' } as Over;
const hex = async (s: string) => [...(await sha256(s))].map(b => b.toString(16).padStart(2, '0')).join('');
const appleClaims = (over: Json = {}) => ({
  iss: 'https://appleid.apple.com',
  aud: 'com.surfers.app',
  sub: `001.${randomId(8)}`,
  exp: Date.now() / 1000 + 600,
  email: 'apple@example.com',
  email_verified: 'true',
  ...over,
});

describe('Sign in with Apple on the iPhone', () => {
  it('checks the token with Apple’s keys and links by verified email', async () => {
    const { sign, fetched } = await appleKeys();
    const mac = await emailSignIn('apple-link@example.com');
    const nonce = randomId(24);
    const identityToken = await sign(appleClaims({ email: 'Apple-Link@example.com', nonce: await hex(nonce) }));
    const res = await post('/v1/auth/apple', { identityToken, nonce, name: 'Sam Lee', device: device('iphone') }, undefined, APPLE);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.account.id).toBe(mac.account.id);
    expect(body.account.methods).toEqual(['apple', 'email']);
    expect(fetched).toEqual(['https://appleid.apple.com/auth/keys']);
  });

  it('gives Hide My Email its own account', async () => {
    const { sign } = await appleKeys();
    const nonce = randomId(24);
    const identityToken = await sign(appleClaims({ email: 'x7k2@privaterelay.appleid.com', nonce: await hex(nonce) }));
    const body = (await (await post('/v1/auth/apple', { identityToken, nonce, device: device('iphone') }, undefined, APPLE)).json()) as Json;
    expect(body).toMatchObject({ newAccount: true, account: { email: 'x7k2@privaterelay.appleid.com' } });
  });

  it('refuses a wrong nonce, another app, an old token or a forged signature', async () => {
    const { sign } = await appleKeys();
    const nonce = randomId(24);
    const n = await hex(nonce);
    const other = (await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign'],
    )) as CryptoKeyPair;
    const tries = [
      await sign(appleClaims({ nonce: await hex('another') })),
      await sign(appleClaims({ nonce: n, aud: 'com.someone.else' })),
      await sign(appleClaims({ nonce: n, exp: Date.now() / 1000 - 5 })),
      await sign(appleClaims({ nonce: n, iss: 'https://evil.example' })),
      await sign(appleClaims({ nonce: n }), other.privateKey),
      'not.a.token',
    ];
    for (const identityToken of tries) {
      expect((await post('/v1/auth/apple', { identityToken, nonce, device: device('iphone') }, undefined, APPLE)).status).toBe(403);
    }
  });

  it('keeps the email unlinked when Apple has not verified it', async () => {
    const { sign } = await appleKeys();
    await emailSignIn('unverified@example.com');
    const nonce = randomId(24);
    const identityToken = await sign(appleClaims({ email: 'unverified@example.com', email_verified: false, nonce: await hex(nonce) }));
    const body = (await (await post('/v1/auth/apple', { identityToken, nonce, device: device('iphone') }, undefined, APPLE)).json()) as Json;
    expect(body.newAccount).toBe(true);
  });
});

describe('Sign in with Apple on the Mac (browser)', () => {
  it('reads Apple’s form post, checks the nonce, and keeps the name Apple sends once', async () => {
    const { sign } = await appleKeys();
    const verifier = randomId(32);
    const start = (await (await post('/v1/auth/start', { provider: 'apple', challenge: await sha256b64url(verifier) }, undefined, APPLE)).json()) as Json;
    const u = new URL(start.url);
    expect(u.origin + u.pathname).toBe('https://appleid.apple.com/auth/authorize');
    expect(u.searchParams.get('response_mode')).toBe('form_post');
    const state = u.searchParams.get('state')!;
    const idToken = await sign(appleClaims({ aud: 'com.surfers.web', email: 'web@example.com', nonce: u.searchParams.get('nonce') }));
    const form = new URLSearchParams({ state, code: 'c', id_token: idToken, user: JSON.stringify({ name: { firstName: 'Ana', lastName: 'Lim' } }) });
    const back = await call('/v1/auth/apple/callback', { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded' } }, undefined, APPLE);
    expect(await back.text()).toContain('signed in');
    const done = (await (await post('/v1/auth/finish', { flow: start.flow, verifier, device: device() }, undefined, APPLE)).json()) as Json;
    expect(done.account).toMatchObject({ email: 'web@example.com', name: 'Ana Lim', methods: ['apple'] });
  });

  it('fails the sign-in when the token was meant for another sign-in', async () => {
    const { sign } = await appleKeys();
    const verifier = randomId(32);
    const start = (await (await post('/v1/auth/start', { provider: 'apple', challenge: await sha256b64url(verifier) }, undefined, APPLE)).json()) as Json;
    const state = new URL(start.url).searchParams.get('state')!;
    const idToken = await sign(appleClaims({ aud: 'com.surfers.web', nonce: 'someone-elses' }));
    const form = new URLSearchParams({ state, id_token: idToken });
    await call('/v1/auth/apple/callback', { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded' } }, undefined, APPLE);
    expect((await post('/v1/auth/finish', { flow: start.flow, verifier, device: device() }, undefined, APPLE)).status).toBe(400);
  });
});

// ---- Allowing a new device ----

const ON = { DEVICE_APPROVAL: '1' } as Over;

describe('allowing a new device', () => {
  it('lets the first device in, holds the next one until a device that is in allows it', async () => {
    const mac = await emailSignIn('allow@example.com', device(), ON);
    expect(mac.status).toBe('signed_in');
    const phoneDevice = device('iphone');
    const phone = await emailSignIn('allow@example.com', phoneDevice, ON);
    expect(phone.status).toBe('waiting_for_approval');
    expect(phone.number).toBe(await pairNumber(phoneDevice.publicKey));
    expect(phone.number).toMatch(/^\d\d$/);

    // Waiting: it can see how it stands, nothing else.
    const self = (await (await call('/v1/me', {}, phone.token, ON)).json()) as Json;
    expect(self).toMatchObject({ status: 'waiting', number: phone.number });
    expect(self.devices).toBeUndefined();
    expect((await call('/v1/connect', { headers: { upgrade: 'websocket' } }, phone.token, ON)).status).toBe(403);
    expect((await post('/v1/devices/' + mac.device.id + '/allow', {}, phone.token, ON)).status).toBe(403);

    // The Mac sees it waiting, with the same number.
    const macView = (await (await call('/v1/me', {}, mac.token, ON)).json()) as Json;
    const waiting = macView.devices.find((d: Json) => d.id === phone.device.id);
    expect(waiting).toMatchObject({ state: 'waiting', number: phone.number, model: 'iPhone Air', appVersion: '1.4.0' });

    expect((await post(`/v1/devices/${phone.device.id}/allow`, {}, mac.token, ON)).status).toBe(204);
    expect(await (await call('/v1/me', {}, phone.token, ON)).json()).toMatchObject({ status: 'approved' });
    expect((await call('/v1/connect', { headers: { upgrade: 'websocket' } }, phone.token, ON)).status).toBe(101);
  });

  it('works the other way round, and a refused device is told so', async () => {
    const phone = await emailSignIn('deny@example.com', device('iphone'), ON);
    const mac = await emailSignIn('deny@example.com', device(), ON);
    expect(mac.status).toBe('waiting_for_approval');
    expect((await post(`/v1/devices/${mac.device.id}/deny`, {}, phone.token, ON)).status).toBe(204);
    expect(await (await call('/v1/me', {}, mac.token, ON)).json()).toMatchObject({ status: 'denied' });
    expect((await post(`/v1/devices/${mac.device.id}/allow`, {}, phone.token, ON)).status).toBe(409);
    const list = (await (await call('/v1/me', {}, phone.token, ON)).json()) as Json;
    expect(list.devices.map((d: Json) => d.id)).toEqual([phone.device.id]);
    // Trying again is a fresh sign-in that asks again.
    expect((await post('/v1/signout', {}, mac.token, ON)).status).toBe(204);
    expect((await emailSignIn('deny@example.com', device(), ON)).status).toBe('waiting_for_approval');
  });

  it('lets everyone straight in while approval is off', async () => {
    await emailSignIn('off@example.com');
    expect((await emailSignIn('off@example.com', device('iphone'))).status).toBe('signed_in');
  });

  it('cannot answer for another account', async () => {
    const a = await emailSignIn('acct-a@example.com', device(), ON);
    await emailSignIn('acct-b@example.com', device(), ON);
    const b2 = await emailSignIn('acct-b@example.com', device('iphone'), ON);
    expect((await post(`/v1/devices/${b2.device.id}/allow`, {}, a.token, ON)).status).toBe(404);
  });
});

describe('what Surfers counts', () => {
  it('takes app and system versions and AI names, and shows them on /admin as counts', async () => {
    const mac = await emailSignIn('counts@example.com');
    const res = await call('/v1/me', { method: 'PUT', body: JSON.stringify({ appVersion: '1.5.0', osVersion: 'macOS 27.4', ais: ['Claude', 'codex', 'codex', '<script>'] }) }, mac.token);
    expect(res.status).toBe(204);
    const me = (await (await call('/v1/me', {}, mac.token)).json()) as Json;
    expect(me.device).toMatchObject({ appVersion: '1.5.0', osVersion: 'macOS 27.4' });
    const html = await (await call('/admin', { headers: { authorization: `Basic ${btoa('me:admin-test')}` } })).text();
    expect(html).toContain('<td>claude</td>');
    expect(html).toContain('mac 1.5.0');
    expect(html).toMatch(/Used Surfers today<\/th><td>[1-9]/);
    expect(html).not.toContain('counts@example.com');
    expect(html).not.toContain('&lt;script');
  });
});

describe('deleting an account', () => {
  it('signs every device out and erases the account', async () => {
    const mac = await emailSignIn('delete@example.com');
    const phone = await emailSignIn('delete@example.com', device('iphone'));
    const sock = await SELF.fetch(`${BASE}/v1/connect`, { headers: { upgrade: 'websocket', authorization: `Bearer ${phone.token}` } });
    const ws = sock.webSocket!;
    let closed = 0;
    ws.addEventListener('close', e => (closed = e.code));
    ws.accept();
    expect((await call('/v1/account', { method: 'DELETE' }, mac.token)).status).toBe(204);
    for (let i = 0; i < 50 && !closed; i++) await new Promise(r => setTimeout(r, 20));
    expect(closed).toBe(4001);
    expect((await call('/v1/me', {}, phone.token)).status).toBe(401);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM identities WHERE email = ?').bind('delete@example.com').first<{ n: number }>();
    expect(n?.n).toBe(0);
    expect((await emailSignIn('delete@example.com')).newAccount).toBe(true);
  });
});

describe('admin behind Cloudflare Access', () => {
  it('needs Access’s signed token and ignores the password', async () => {
    const { sign } = await appleKeys();
    const over = { ACCESS_TEAM_DOMAIN: 'me.cloudflareaccess.com', ACCESS_AUD: 'aud-1' } as Over;
    expect((await call('/admin', { headers: { authorization: `Basic ${btoa('me:admin-test')}` } }, undefined, over)).status).toBe(403);
    const good = await sign({ iss: 'https://me.cloudflareaccess.com', aud: ['aud-1'], exp: Date.now() / 1000 + 60 });
    expect((await call('/admin', { headers: { 'cf-access-jwt-assertion': good } }, undefined, over)).status).toBe(200);
    const wrongAud = await sign({ iss: 'https://me.cloudflareaccess.com', aud: ['aud-2'], exp: Date.now() / 1000 + 60 });
    expect((await call('/admin', { headers: { 'cf-access-jwt-assertion': wrongAud } }, undefined, over)).status).toBe(403);
  });
});
