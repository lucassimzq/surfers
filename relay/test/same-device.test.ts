import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STARTS_PER_IP } from '../src/auth';
import worker from '../src/index';
import { b64url, randomId, sha256b64url } from '../src/util';

const BASE = 'http://relay.test';
type Json = Record<string, any>;
const strict = { ...env, SAME_DEVICE: '1' };
const google = { ...env, GOOGLE_CLIENT_SECRET: 'secret' };
const GMAIL = ['https://www.googleapis.com/auth/gmail.readonly'];
const key = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const device = (name = 'MacBook', kind = 'mac') => ({ name, kind, publicKey: key() });

const call = (path: string, init: RequestInit = {}, token?: string, e: any = env, ip = `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`) =>
  worker.fetch(
    new Request(path.startsWith('http') ? path : BASE + path, {
      ...init,
      redirect: 'manual',
      headers: { 'cf-connecting-ip': ip, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    }) as never,
    e,
  );
const post = (path: string, body: unknown, token?: string, e: any = env, ip?: string) => call(path, { method: 'POST', body: JSON.stringify(body) }, token, e, ip);

/** Starts a browser sign-in (or a link, with a token) and gives back what the app keeps. */
async function begin(back: Json, token?: string, e: any = env) {
  const verifier = randomId(32);
  const res = await post(token ? '/v1/account/link/start' : '/v1/auth/start', { provider: 'test', challenge: await sha256b64url(verifier), ...back }, token, e);
  return { status: res.status, verifier, ...((await res.json()) as { flow: string; url: string; message?: string }) };
}
const approve = (url: string, email: string, e: any = env) => call(`${url}&email=${encodeURIComponent(email)}`, {}, undefined, e);

async function signIn(email: string) {
  const s = await begin({ returnTo: 'local', port: 33418 });
  const to = new URL((await approve(s.url, email)).headers.get('location')!);
  const res = await post('/v1/auth/finish', { flow: s.flow, verifier: s.verifier, code: to.searchParams.get('code'), device: device() });
  return (await res.json()) as Json;
}

afterEach(() => vi.unstubAllGlobals());

describe('back to the app on the same device', () => {
  it('sends the code only to the computer’s own address, and signs in only with it', async () => {
    const s = await begin({ returnTo: 'local', port: 40001 });
    const finish = (more: Json) => post('/v1/auth/finish', { flow: s.flow, verifier: s.verifier, device: device(), ...more });
    expect((await finish({})).status).toBe(202);

    const res = await approve(s.url, 'here@example.com');
    expect(res.status).toBe(303);
    expect(await res.text()).toBe('');
    const to = new URL(res.headers.get('location')!);
    expect(to.origin + to.pathname).toBe('http://127.0.0.1:40001/back');
    expect(to.searchParams.get('flow')).toBe(s.flow);
    const code = to.searchParams.get('code')!;
    expect(code).toHaveLength(43);

    // Done in the browser, but the app that started it hasn't got the browser back: it keeps waiting.
    const waiting = await finish({});
    expect(waiting.status).toBe(202);
    expect(await waiting.json()).toEqual({ status: 'waiting' });
    expect((await finish({ code: randomId(32) })).status).toBe(403);
    expect((await finish({ code: 7 })).status).toBe(403);
    const row = await env.DB.prepare('SELECT * FROM sign_ins WHERE id = ?').bind(s.flow).first();
    expect(JSON.stringify(row)).not.toContain(code);

    const done = await finish({ code });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ status: 'signed_in', account: { email: 'here@example.com' } });
    expect((await finish({ code })).status).toBe(410);
    // The link is used up too: opening it again signs nobody in.
    expect((await approve(s.url, 'again@example.com')).status).toBe(400);
  });

  it('comes back to the iPhone app on its own link', async () => {
    const s = await begin({ returnTo: 'app', returnCode: true });
    const to = (await approve(s.url, 'phone@example.com')).headers.get('location')!;
    expect(to.startsWith(`surfers://signed-in?flow=${s.flow}&code=`)).toBe(true);
    const finish = (more: Json) => post('/v1/auth/finish', { flow: s.flow, verifier: s.verifier, device: device('iPhone', 'iphone'), ...more });
    expect((await finish({})).status).toBe(202);
    expect((await finish({ code: new URL(to).searchParams.get('code') })).status).toBe(200);
  });

  it('takes only a port, never an address', async () => {
    for (const port of [80, 65536, 1.5, '40001', '40001@evil.example', undefined]) expect((await begin({ returnTo: 'local', port })).status).toBe(400);
  });

  it('links another way in the same way', async () => {
    const me = await signIn('link-me@example.com');
    const s = await begin({ returnTo: 'local', port: 40002 }, me.token);
    const to = new URL((await approve(s.url, 'my-google@example.com')).headers.get('location')!);
    const finish = (more: Json) => post('/v1/account/link/finish', { flow: s.flow, verifier: s.verifier, ...more }, me.token);
    expect((await finish({})).status).toBe(202);
    expect((await finish({ code: 'no' })).status).toBe(403);
    const done = await finish({ code: to.searchParams.get('code') });
    expect(done.status).toBe(200);
    expect(((await done.json()) as Json).account.methods).toContain('google');
  });

  it('hands a Google connector’s tokens over the same way', async () => {
    const me = await signIn('connect-me@example.com');
    const start = await post('/v1/google/start', { scopes: GMAIL, publicKey: key(), returnTo: 'local', port: 40003 }, me.token, google);
    const { flow, url } = (await start.json()) as { flow: string; url: string };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ access_token: 'ya29.x', refresh_token: '1//r', expires_in: 3599, scope: GMAIL[0] })));
    const back = await call(`/v1/auth/google/callback?state=${new URL(url).searchParams.get('state')}&code=google-code`, {}, undefined, google);
    expect(back.status).toBe(303);
    const to = new URL(back.headers.get('location')!);
    expect(to.origin).toBe('http://127.0.0.1:40003');
    expect(to.searchParams.get('code')).not.toBe('google-code');
    const finish = (more: Json) => post('/v1/google/finish', { flow, ...more }, me.token, google);
    expect(await (await finish({})).json()).toEqual({ status: 'waiting' });
    expect((await finish({ code: 'google-code' })).status).toBe(403);
    const done = await finish({ code: to.searchParams.get('code') });
    expect(await done.json()).toMatchObject({ status: 'done', epk: expect.any(String), sealed: expect.any(String) });
    expect((await finish({ code: to.searchParams.get('code') })).status).toBe(410);
  });

  it('brings the browser back when it didn’t work, and the app hears why', async () => {
    const me = await signIn('cancel-me@example.com');
    const start = await post('/v1/google/start', { scopes: GMAIL, publicKey: key(), returnTo: 'local', port: 40004 }, me.token, google);
    const { flow, url } = (await start.json()) as { flow: string; url: string };
    const back = await call(`/v1/auth/google/callback?state=${new URL(url).searchParams.get('state')}&error=access_denied`, {}, undefined, google);
    expect(back.headers.get('location')).toBe(`http://127.0.0.1:40004/back?flow=${flow}&error=1`);
    const res = await post('/v1/google/finish', { flow }, me.token, google);
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).message).toBe('You cancelled the sign-in.');
  });

  it('keeps apps from before the code working until SAME_DEVICE is on, then asks them to update', async () => {
    for (const back of [{ returnTo: 'page' }, { returnTo: 'app' }, {}]) {
      const s = await begin(back);
      expect(s.status).toBe(200);
      const res = await approve(s.url, 'old@example.com');
      if (back.returnTo === 'app') expect(res.headers.get('location')).toBe(`surfers://signed-in?flow=${s.flow}`);
      else expect(await res.text()).toContain('You’re signed in');
      expect((await post('/v1/auth/finish', { flow: s.flow, verifier: s.verifier, device: device() })).status).toBe(200);

      const now = await begin(back, undefined, strict);
      expect(now.status).toBe(400);
      expect(now.message).toBe('Update Surfers to sign in this way, or use your email.');
    }
    const me = await signIn('old-link@example.com');
    expect((await begin({ returnTo: 'page' }, me.token, strict)).message).toBe('Update Surfers to link another way to sign in.');
    const g = await post('/v1/google/start', { scopes: GMAIL, publicKey: key() }, me.token, { ...google, SAME_DEVICE: '1' });
    expect(((await g.json()) as Json).message).toBe('Update Surfers to connect Google.');
    // A current app is unaffected.
    expect((await begin({ returnTo: 'local', port: 40005 }, undefined, strict)).status).toBe(200);
  });

  it('lets one address start only so many sign-ins', async () => {
    const start = async (ip: string) => (await post('/v1/auth/start', { provider: 'test', challenge: 'a'.repeat(43) }, undefined, env, ip)).status;
    const all = await Promise.all(Array.from({ length: STARTS_PER_IP }, () => start('203.0.113.9')));
    expect(all.every(s => s === 200)).toBe(true);
    expect(await start('203.0.113.9')).toBe(429);
    expect(await start('203.0.113.10')).toBe(200);
  });
});
