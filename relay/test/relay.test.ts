import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { exchangeGoogleCode, parseGoogleIdToken } from '../src/auth';
import { b64url, randomId, sha256b64url } from '../src/util';

const BASE = 'http://relay.test';
const call = (path: string, init: RequestInit = {}, token?: string) =>
  SELF.fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers },
  });
const post = (path: string, body: unknown, token?: string) => call(path, { method: 'POST', body: JSON.stringify(body) }, token);
const key = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

interface SignedIn {
  token: string;
  newAccount: boolean;
  account: { id: string; email: string };
  device: { id: string; kind: string };
}

async function signIn(email: string, kind = 'mac', name = 'Test Mac'): Promise<SignedIn> {
  const verifier = randomId(32);
  const startRes = await post('/v1/auth/start', { provider: 'test', challenge: await sha256b64url(verifier), returnTo: 'page' });
  expect(startRes.status).toBe(200);
  const { flow, url } = (await startRes.json()) as { flow: string; url: string };
  const device = { name, kind, publicKey: key() };
  // Before the browser step, the app is told to keep waiting.
  expect((await post('/v1/auth/finish', { flow, verifier, device })).status).toBe(202);
  const browser = await SELF.fetch(`${url}&email=${encodeURIComponent(email)}`);
  expect(browser.status).toBe(200);
  expect(await browser.text()).toContain('signed in');
  const done = await post('/v1/auth/finish', { flow, verifier, device });
  expect(done.status).toBe(200);
  return (await done.json()) as SignedIn;
}

type Msg = Record<string, unknown>;
async function connect(token: string) {
  const res = await call('/v1/connect', { headers: { upgrade: 'websocket' } }, token);
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const inbox: Msg[] = [];
  const waiters: Array<() => void> = [];
  let closed: { code: number } | null = null;
  ws.addEventListener('message', e => {
    inbox.push(JSON.parse(e.data as string));
    waiters.splice(0).forEach(w => w());
  });
  ws.addEventListener('close', e => {
    closed = { code: e.code };
    waiters.splice(0).forEach(w => w());
  });
  ws.accept();
  const next = async (match: (m: Msg) => boolean = () => true): Promise<Msg> => {
    for (let i = 0; i < 50; i++) {
      const at = inbox.findIndex(match);
      if (at >= 0) return inbox.splice(at, 1)[0]!;
      await new Promise<void>(r => {
        waiters.push(r);
        setTimeout(r, 100);
      });
    }
    throw new Error('no message arrived');
  };
  const waitClose = async () => {
    for (let i = 0; i < 50 && !closed; i++) await new Promise(r => setTimeout(r, 20));
    return closed as { code: number } | null;
  };
  return { ws, next, waitClose, send: (m: unknown) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)) };
}

describe('sign-in', () => {
  it('lists only email codes and the test sign-in when Google and Apple are not set up', async () => {
    const res = await call('/');
    expect(await res.json()).toEqual({ service: 'surfers-relay', signIn: ['email', 'test'] });
  });

  it('makes an account on first sign-in and finds the same account next time', async () => {
    const a = await signIn('first@example.com');
    expect(a.newAccount).toBe(true);
    const b = await signIn('FIRST@example.com', 'iphone', 'Test iPhone');
    expect(b.newAccount).toBe(false);
    expect(b.account.id).toBe(a.account.id);
  });

  it('refuses a wrong verifier and a used flow', async () => {
    const verifier = randomId(32);
    const { flow, url } = (await (await post('/v1/auth/start', { provider: 'test', challenge: await sha256b64url(verifier) })).json()) as {
      flow: string;
      url: string;
    };
    await SELF.fetch(`${url}&email=x@example.com`);
    const device = { name: 'Mac', kind: 'mac', publicKey: key() };
    expect((await post('/v1/auth/finish', { flow, verifier: randomId(32), device })).status).toBe(403);
    expect((await post('/v1/auth/finish', { flow, verifier, device })).status).toBe(200);
    expect((await post('/v1/auth/finish', { flow, verifier, device })).status).toBe(410);
  });

  it('checks the device it registers', async () => {
    const verifier = randomId(32);
    const { flow } = (await (await post('/v1/auth/start', { provider: 'test', challenge: await sha256b64url(verifier) })).json()) as { flow: string };
    const res = await post('/v1/auth/finish', { flow, verifier, device: { name: 'Mac', kind: 'mac', publicKey: 'short' } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('bad_device');
  });

  it('does not offer the test sign-in on a real host', async () => {
    const res = await SELF.fetch('https://relay.example.com/');
    // Only what wrangler.jsonc sets up for real: email codes through the send_email binding.
    expect(((await res.json()) as { signIn: string[] }).signIn).toEqual(['email']);
    const start = await SELF.fetch('https://relay.example.com/v1/auth/start', {
      method: 'POST',
      body: JSON.stringify({ provider: 'test', challenge: 'a'.repeat(43) }),
    });
    expect(start.status).toBe(400);
    expect((await SELF.fetch('https://relay.example.com/v1/auth/test?state=x')).status).toBe(404);
  });

  it('answers an unknown Google callback with an expired page', async () => {
    const res = await call('/v1/auth/google/callback?state=nope&code=x');
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('expired');
  });
});

describe('Google ID token', () => {
  const token = (claims: Record<string, unknown>) =>
    `x.${b64url(new TextEncoder().encode(JSON.stringify(claims)))}.sig`;
  const good = { iss: 'https://accounts.google.com', aud: 'client-1', sub: '123', email: 'a@gmail.com', email_verified: true, name: 'A', exp: Date.now() / 1000 + 600 };

  it('reads who signed in', () => {
    expect(parseGoogleIdToken(token(good), 'client-1')).toEqual({ id: '123', email: 'a@gmail.com', name: 'A' });
  });
  it('refuses another app, another issuer or an old token', () => {
    expect(parseGoogleIdToken(token(good), 'client-2')).toBeNull();
    expect(parseGoogleIdToken(token({ ...good, iss: 'https://evil.example' }), 'client-1')).toBeNull();
    expect(parseGoogleIdToken(token({ ...good, exp: Date.now() / 1000 - 1 }), 'client-1')).toBeNull();
    expect(parseGoogleIdToken('garbage', 'client-1')).toBeNull();
  });
  it('drops an email Google has not verified', () => {
    expect(parseGoogleIdToken(token({ ...good, email_verified: false }), 'client-1')?.email).toBeNull();
  });
  it('swaps the code at Google with the client secret', async () => {
    let sent: URLSearchParams | null = null;
    const fake = (async (_url: string, init: RequestInit) => {
      sent = new URLSearchParams(init.body as string);
      return new Response(JSON.stringify({ id_token: token(good) }));
    }) as unknown as typeof fetch;
    const who = await exchangeGoogleCode({ GOOGLE_CLIENT_ID: 'client-1', GOOGLE_CLIENT_SECRET: 's3cret' } as never, 'code-1', 'https://r/cb', fake);
    expect(who?.id).toBe('123');
    expect(sent!.get('client_secret')).toBe('s3cret');
    expect(sent!.get('redirect_uri')).toBe('https://r/cb');
  });
});

describe('devices', () => {
  it('lets every device of the account in straight away, with no Allow step', async () => {
    const mac = await signIn('pair@example.com');
    const phone = await signIn('pair@example.com', 'iphone', 'Test iPhone');
    const sock = await connect(phone.token);
    expect((await sock.next()).t).toBe('hello');
    const macView = (await (await call('/v1/me', {}, mac.token)).json()) as { devices: Array<{ id: string; publicKey: string }> };
    expect(macView.devices.map(d => d.id).sort()).toEqual([mac.device.id, phone.device.id].sort());
    expect(macView.devices.every(d => d.publicKey.length === 43)).toBe(true);
    // The old Allow call is gone.
    expect((await post(`/v1/devices/${phone.device.id}/approve`, {}, mac.token)).status).toBe(404);
  });

  it('lets a phone remove the Mac too', async () => {
    const mac = await signIn('either@example.com');
    const phone = await signIn('either@example.com', 'iphone', 'Test iPhone');
    expect((await call(`/v1/devices/${mac.device.id}`, { method: 'DELETE' }, phone.token)).status).toBe(204);
    expect((await call('/v1/me', {}, mac.token)).status).toBe(401);
  });

  it('keeps accounts apart', async () => {
    const a = await signIn('a@example.com');
    const b = await signIn('b@example.com');
    expect((await call(`/v1/devices/${b.device.id}`, { method: 'DELETE' }, a.token)).status).toBe(404);
  });

  it('refuses a missing or wrong token', async () => {
    expect((await call('/v1/me')).status).toBe(401);
    const a = await signIn('tok@example.com');
    expect((await call('/v1/me', {}, `${a.device.id}.wrong`)).status).toBe(401);
  });

  it('signing out removes the device', async () => {
    const a = await signIn('out@example.com');
    expect((await post('/v1/signout', {}, a.token)).status).toBe(204);
    expect((await call('/v1/me', {}, a.token)).status).toBe(401);
  });
});

describe('room', () => {
  async function pairedMacAndPhone(email: string) {
    const mac = await signIn(email);
    const phone = await signIn(email, 'iphone', 'Test iPhone');
    return { mac, phone };
  }

  it('passes sealed messages both ways and says who is online', async () => {
    const { mac, phone } = await pairedMacAndPhone('room@example.com');
    const m = await connect(mac.token);
    expect(await m.next()).toEqual({ t: 'hello', you: mac.device.id, online: [mac.device.id] });
    const p = await connect(phone.token);
    expect(((await p.next()) as { online: string[] }).online.sort()).toEqual([mac.device.id, phone.device.id].sort());
    expect(((await m.next(x => x.t === 'presence')) as { online: string[] }).online).toHaveLength(2);

    p.send({ t: 'send', to: mac.device.id, id: 'r1', data: 'sealed-request' });
    expect(await m.next(x => x.t === 'msg')).toEqual({ t: 'msg', from: phone.device.id, id: 'r1', data: 'sealed-request' });
    m.send({ t: 'send', to: phone.device.id, id: 'r1', data: 'sealed-answer' });
    expect(await p.next(x => x.t === 'msg')).toEqual({ t: 'msg', from: mac.device.id, id: 'r1', data: 'sealed-answer' });

    // "*" reaches everyone else in the room (the Mac's "changed" ping).
    m.send({ t: 'send', to: '*', data: 'changed' });
    expect((await p.next(x => x.t === 'msg')).data).toBe('changed');
  });

  it('answers offline when the other device is not connected, and checks messages', async () => {
    const { mac, phone } = await pairedMacAndPhone('offline@example.com');
    const p = await connect(phone.token);
    await p.next();
    p.send({ t: 'send', to: mac.device.id, id: 'r9', data: 'x' });
    expect(await p.next(x => x.t === 'offline')).toEqual({ t: 'offline', to: mac.device.id, id: 'r9' });
    p.send('not json');
    expect((await p.next(x => x.t === 'error')).code).toBe('bad_message');
    p.send({ t: 'send', to: mac.device.id, data: 'x'.repeat(600 * 1024) });
    expect((await p.next(x => x.t === 'error')).code).toBe('too_big');
    p.send({ t: 'ping' });
    expect((await p.next(x => x.t === 'pong')).t).toBe('pong');
  });

  it('drops a removed device at once and tells the others', async () => {
    const { mac, phone } = await pairedMacAndPhone('remove@example.com');
    const m = await connect(mac.token);
    const p = await connect(phone.token);
    await m.next();
    await p.next();
    expect((await call(`/v1/devices/${phone.device.id}`, { method: 'DELETE' }, mac.token)).status).toBe(204);
    expect((await p.waitClose())?.code).toBe(4001);
    expect((await m.next(x => x.t === 'devices')).t).toBe('devices');
    expect((await call('/v1/me', {}, phone.token)).status).toBe(401);
  });

  it('tells connected devices when a new device signs in', async () => {
    const mac = await signIn('newdevice@example.com');
    const m = await connect(mac.token);
    await m.next();
    await signIn('newdevice@example.com', 'iphone', 'Test iPhone');
    expect((await m.next(x => x.t === 'devices')).t).toBe('devices');
  });
});

describe('viewer devices', () => {
  it('signs in via email OTP, talks to the host Mac, stays out of account management and webhooks, and can be revoked', async () => {
    const email = 'viewer@example.com';
    const host = await signIn(email, 'mac', 'Home Mac');

    // Join the same account as a remote viewer via email + 6-digit OTP.
    const startRes = await post('/v1/auth/email/start', { email });
    expect(startRes.status).toBe(200);
    const { testCode } = (await startRes.json()) as { testCode: string };
    expect(testCode).toMatch(/^\d{6}$/);

    const verifyRes = await post('/v1/auth/email/verify', {
      email,
      code: testCode,
      device: { name: 'Work PC', kind: 'viewer', publicKey: key(), osVersion: 'macOS 27.1' },
    });
    expect(verifyRes.status).toBe(200);
    const viewer = (await verifyRes.json()) as SignedIn;
    expect(viewer.account.id).toBe(host.account.id);
    expect(viewer.device.kind).toBe('viewer');

    // Viewer can read /v1/me, report its own metadata, and connect to the room.
    expect((await call('/v1/me', {}, viewer.token)).status).toBe(200);
    expect((await call('/v1/me', { method: 'PUT', body: JSON.stringify({ appVersion: '0.2.0' }) }, viewer.token)).status).toBe(204);

    // Viewer cannot mutate account-level state, delete devices, register webhooks, or mint pair codes (never 401).
    expect((await call('/v1/account', { method: 'DELETE' }, viewer.token)).status).toBe(403);
    expect((await post('/v1/pair', {}, viewer.token)).status).toBe(403);
    expect((await call(`/v1/devices/${host.device.id}`, { method: 'DELETE' }, viewer.token)).status).toBe(403);
    expect((await call('/v1/webhooks', { method: 'PUT', body: JSON.stringify({ routineId: 'r1', token: 'tok_1234567890' }) }, viewer.token)).status).toBe(403);

    // Room messaging between host and viewer works both ways.
    const h = await connect(host.token);
    await h.next();
    const v = await connect(viewer.token);
    await v.next();
    v.send({ t: 'send', to: host.device.id, id: 'req1', data: 'sealed-from-viewer' });
    expect(await h.next(x => x.t === 'msg')).toEqual({ t: 'msg', from: viewer.device.id, id: 'req1', data: 'sealed-from-viewer' });
    h.send({ t: 'send', to: viewer.device.id, id: 'req1', data: 'sealed-from-host' });
    expect(await v.next(x => x.t === 'msg')).toEqual({ t: 'msg', from: host.device.id, id: 'req1', data: 'sealed-from-host' });

    // Host can revoke the viewer immediately (WS closed with 4001).
    expect((await call(`/v1/devices/${viewer.device.id}`, { method: 'DELETE' }, host.token)).status).toBe(204);
    expect((await v.waitClose())?.code).toBe(4001);
    expect((await call('/v1/me', {}, viewer.token)).status).toBe(401);
  });

  it('lets a viewer sign itself out', async () => {
    const viewer = await signIn('viewerout@example.com', 'viewer', 'Work Mac');
    expect((await post('/v1/signout', {}, viewer.token)).status).toBe(204);
    expect((await call('/v1/me', {}, viewer.token)).status).toBe(401);
  });
});

describe('admin', () => {
  it('needs the password and shows counts', async () => {
    expect((await call('/admin')).status).toBe(401);
    expect((await call('/admin', { headers: { authorization: `Basic ${btoa('me:wrong')}` } })).status).toBe(401);
    await signIn('counted@example.com');
    const res = await call('/admin', { headers: { authorization: `Basic ${btoa('me:admin-test')}` } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Relay numbers');
    expect(html).toMatch(/Accounts<\/th><td>[1-9]/);
    expect(html).not.toContain('counted@example.com');
    // A password typed with a stray space still works.
    expect((await call('/admin', { headers: { authorization: `Basic ${btoa('me:admin-test ')}` } })).status).toBe(200);
  });
});
