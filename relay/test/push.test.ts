import { SELF, env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { FALLBACK, apnsJwt, deviceWord } from '../src/push';
import { b64url, fromB64url, randomId, sha256b64url } from '../src/util';

const BASE = 'http://relay.test';
const call = (path: string, init: RequestInit = {}, token?: string) =>
  SELF.fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers },
  });

async function signIn(email: string, kind: string): Promise<{ token: string; device: { id: string } }> {
  const verifier = randomId(32);
  const start = await call('/v1/auth/start', { method: 'POST', body: JSON.stringify({ provider: 'test', challenge: await sha256b64url(verifier), returnTo: 'page' }) });
  const { flow, url } = (await start.json()) as { flow: string; url: string };
  const device = { name: kind === 'mac' ? 'MacBook Pro' : 'iPhone', kind, publicKey: b64url(crypto.getRandomValues(new Uint8Array(32))) };
  await SELF.fetch(`${url}&email=${encodeURIComponent(email)}`);
  const done = await call('/v1/auth/finish', { method: 'POST', body: JSON.stringify({ flow, verifier, device }) });
  return (await done.json()) as { token: string; device: { id: string } };
}

/** A stand-in for the .p8 file: a P-256 key in PKCS #8 PEM, and its public half to check signatures. */
async function p8() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
  return { pem, publicKey: pair.publicKey };
}

const TOKEN = 'ab'.repeat(32);
const SEALED = b64url(crypto.getRandomValues(new Uint8Array(300)));

afterEach(() => vi.unstubAllGlobals());

describe('signing up for notifications', () => {
  it('keeps one token per phone, shows only whether it is set, and stops on DELETE', async () => {
    const mac = await signIn('push-signup@example.com', 'mac');
    const phone = await signIn('push-signup@example.com', 'iphone');
    const put = (body: unknown) => call('/v1/push', { method: 'PUT', body: JSON.stringify(body) }, phone.token);
    expect((await put({ token: 'nope', environment: 'sandbox' })).status).toBe(400);
    expect((await put({ token: TOKEN, environment: 'staging' })).status).toBe(400);
    expect((await put({ token: TOKEN, environment: 'sandbox' })).status).toBe(204);
    expect((await put({ token: 'cd'.repeat(32), environment: 'production' })).status).toBe(204);
    const me = (await (await call('/v1/me', {}, mac.token)).json()) as { devices: Record<string, unknown>[] };
    expect(me.devices.map((d) => [d.name, d.push])).toEqual([['MacBook Pro', false], ['iPhone', true]]);
    expect(JSON.stringify(me)).not.toContain('cdcdcd');
    expect((await call('/v1/push', { method: 'DELETE' }, phone.token)).status).toBe(204);
    const after = (await (await call('/v1/me', {}, mac.token)).json()) as { devices: Record<string, unknown>[] };
    expect(after.devices.every((d) => d.push === false)).toBe(true);
  });

  it('keeps a phone signed up on two accounts only when it says so', async () => {
    const work = await signIn('push-work@example.com', 'iphone');
    const home = await signIn('push-home@example.com', 'iphone');
    const old = await signIn('push-old@example.com', 'iphone');
    const token = 'ef'.repeat(32);
    const put = (who: string, also?: unknown) => call('/v1/push', { method: 'PUT', body: JSON.stringify({ token, environment: 'sandbox', ...(also === undefined ? {} : { also }) }) }, who);
    const on = async (who: string) => ((await (await call('/v1/me', {}, who)).json()) as { devices: { push: boolean }[] }).devices[0]!.push;
    expect((await put(old.token)).status).toBe(204);
    expect((await put(work.token)).status).toBe(204);
    expect([await on(old.token), await on(work.token)]).toEqual([false, true]);
    // The same phone, now on a second account as well. An account it says nothing of is one it left.
    expect((await put(old.token, [work.device.id])).status).toBe(204);
    expect((await put(home.token, [work.device.id])).status).toBe(204);
    expect([await on(old.token), await on(work.token), await on(home.token)]).toEqual([false, true, true]);
    // Left out again: signed out there.
    expect((await put(home.token)).status).toBe(204);
    expect([await on(work.token), await on(home.token)]).toEqual([false, true]);
    for (const bad of ['d_1', [1], ["d' OR 1=1"], Array(9).fill('d_1')]) expect((await put(home.token, bad)).status).toBe(400);
  });

  it('says so when the relay has no APNs key', async () => {
    const mac = await signIn('push-nokey@example.com', 'mac');
    const res = await call('/v1/push/send', { method: 'POST', body: JSON.stringify({ to: mac.device.id, type: 'alert', id: 'p1', sealed: SEALED, badge: 1 }) }, mac.token);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('push_not_set_up');
  });

  it('tells connected devices in the room when a phone signs up or stops notifications', async () => {
    const mac = await signIn('push-room@example.com', 'mac');
    const phone = await signIn('push-room@example.com', 'iphone');
    const wsRes = await call('/v1/connect', { headers: { upgrade: 'websocket' } }, mac.token);
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket!;
    const inbox: Record<string, unknown>[] = [];
    const waiters: Array<() => void> = [];
    ws.addEventListener('message', (e) => {
      inbox.push(JSON.parse(e.data as string));
      waiters.splice(0).forEach((w) => w());
    });
    ws.accept();
    const next = async (type: string) => {
      for (let i = 0; i < 50; i++) {
        const at = inbox.findIndex((m) => m.t === type);
        if (at >= 0) return inbox.splice(at, 1)[0]!;
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 50);
        });
      }
      throw new Error(`no ${type} arrived`);
    };
    await next('hello');
    expect((await call('/v1/push', { method: 'PUT', body: JSON.stringify({ token: TOKEN, environment: 'sandbox' }) }, phone.token)).status).toBe(204);
    expect(await next('devices')).toEqual({ t: 'devices' });
    expect((await call('/v1/push', { method: 'DELETE' }, phone.token)).status).toBe(204);
    expect(await next('devices')).toEqual({ t: 'devices' });
    ws.close(1000);
  });
});

describe('sending', () => {
  /** Calls the worker with the APNs secrets set and Apple faked. */
  async function withKey(answers: { status: number; reason?: string }[] = []) {
    const { pem, publicKey } = await p8();
    const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
      const a = answers.shift() || { status: 200 };
      return new Response(a.reason ? JSON.stringify({ reason: a.reason }) : null, { status: a.status });
    });
    const keyed = { ...env, APNS_KEY: pem, APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'XYZ987WVUT' };
    const push = async (token: string, body: unknown, path = '/v1/push/send') => {
      const res = await worker.fetch(new Request(`${BASE}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), keyed as never);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const live = (token: string, body: unknown) => push(token, body, '/v1/push/live');
    const can = async (token: string) => ((await (await worker.fetch(new Request(`${BASE}/v1/me`, { headers: { authorization: `Bearer ${token}` } }), keyed as never)).json()) as { can: string[] }).can;
    return { sent, push, live, can, publicKey };
  }

  it('passes the sealed blob to Apple with a fallback line, signed with the app key', async () => {
    const mac = await signIn('push-send@example.com', 'mac');
    const phone = await signIn('push-send@example.com', 'iphone');
    await call('/v1/push', { method: 'PUT', body: JSON.stringify({ token: TOKEN, environment: 'sandbox' }) }, phone.token);
    const { sent, push, publicKey } = await withKey();

    expect(await push(mac.token, { to: phone.device.id, type: 'alert', id: 'p1', sealed: SEALED, badge: 2, collapseId: 'c_1' })).toEqual({ status: 200, body: { sent: true } });
    expect(sent[0]!.url).toBe(`https://api.sandbox.push.apple.com/3/device/${TOKEN}`);
    expect(sent[0]!.headers).toMatchObject({ 'apns-topic': 'com.heysurfers.ios', 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': 'c_1' });
    expect(sent[0]!.body).toEqual({ aps: { alert: FALLBACK, sound: 'default', badge: 2, 'mutable-content': 1 }, surfers: { from: mac.device.id, id: 'p1', sealed: SEALED } });
    // The provider token: ES256 with the Key ID, the Team ID as issuer, and a signature the public key checks.
    const [h, c, s] = sent[0]!.headers.authorization!.replace('bearer ', '').split('.');
    expect(JSON.parse(atob(h!.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({ alg: 'ES256', kid: 'ABC123DEFG' });
    expect(JSON.parse(atob(c!.replace(/-/g, '+').replace(/_/g, '/')))).toMatchObject({ iss: 'XYZ987WVUT' });
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, fromB64url(s!)!, new TextEncoder().encode(h + '.' + c))).toBe(true);

    // Taking one back: a quiet background push, no alert, no collapse id.
    await push(mac.token, { to: phone.device.id, type: 'clear', id: 'p2', sealed: SEALED, badge: 0, collapseId: 'c_1' });
    expect(sent[1]!.headers).toMatchObject({ 'apns-push-type': 'background', 'apns-priority': '5' });
    expect(sent[1]!.headers['apns-collapse-id']).toBeUndefined();
    expect(sent[1]!.body).toEqual({ aps: { 'content-available': 1, badge: 0 }, surfers: { from: mac.device.id, id: 'p2', sealed: SEALED } });
  });

  it('only sends to devices of the same account that signed up, and checks what it is given', async () => {
    const mac = await signIn('push-iso@example.com', 'mac');
    const phone = await signIn('push-iso@example.com', 'iphone');
    const stranger = await signIn('push-stranger@example.com', 'mac');
    await call('/v1/push', { method: 'PUT', body: JSON.stringify({ token: TOKEN, environment: 'production' }) }, phone.token);
    const { sent, push } = await withKey();
    const ok = { to: phone.device.id, type: 'alert', id: 'p1', sealed: SEALED, badge: 1 };
    expect((await push(stranger.token, ok)).status).toBe(404);
    expect((await push(phone.token, { ...ok, to: mac.device.id })).status).toBe(410);
    expect((await push(mac.token, { ...ok, sealed: 'x'.repeat(3001) })).status).toBe(400);
    expect((await push(mac.token, { ...ok, type: 'shout' })).status).toBe(400);
    expect((await push(mac.token, { ...ok, badge: -1 })).status).toBe(400);
    expect(sent).toEqual([]);
    expect((await push(mac.token, ok)).status).toBe(200);
    expect(sent[0]!.url).toBe(`https://api.push.apple.com/3/device/${TOKEN}`);
  });

  it('signs again when the token got old, and forgets a token Apple says is gone', async () => {
    const mac = await signIn('push-gone@example.com', 'mac');
    const phone = await signIn('push-gone@example.com', 'iphone');
    await call('/v1/push', { method: 'PUT', body: JSON.stringify({ token: TOKEN, environment: 'sandbox' }) }, phone.token);
    const { sent, push } = await withKey([{ status: 403, reason: 'ExpiredProviderToken' }, { status: 200 }, { status: 403, reason: 'InvalidProviderToken' }, { status: 410, reason: 'Unregistered' }]);
    const ok = { to: phone.device.id, type: 'alert', id: 'p1', sealed: SEALED, badge: 1 };
    expect((await push(mac.token, ok)).status).toBe(200);
    expect(sent).toHaveLength(2);
    expect(await push(mac.token, ok)).toEqual({ status: 502, body: { error: 'apns_refused', message: 'InvalidProviderToken' } });
    expect((await push(mac.token, ok)).status).toBe(410);
    const me = (await (await call('/v1/me', {}, mac.token)).json()) as { devices: Record<string, unknown>[] };
    expect(me.devices.find((d) => d.id === phone.device.id)!.push).toBe(false);
  });

  it('moves work on a phone’s Lock Screen along, and tells Apple how far it is and nothing else', async () => {
    const mac = await signIn('push-live@example.com', 'mac');
    const phone = await signIn('push-live@example.com', 'iphone');
    const { sent, live, can } = await withKey();
    expect(await can(mac.token)).toEqual(['live']);
    const live1 = 'cd'.repeat(80);
    const at = { to: phone.device.id, token: live1.toUpperCase(), environment: 'sandbox', event: 'update', state: 'working' };

    expect(await live(mac.token, { ...at, step: 2, of: 3, staleIn: 1500, now: true })).toEqual({ status: 200, body: { sent: true } });
    expect(sent[0]!.url).toBe(`https://api.sandbox.push.apple.com/3/device/${live1}`);
    expect(sent[0]!.headers).toMatchObject({ 'apns-topic': 'com.heysurfers.ios.push-type.liveactivity', 'apns-push-type': 'liveactivity', 'apns-priority': '10' });
    const sec = sent[0]!.body.aps.timestamp;
    expect(Math.abs(sec - Date.now() / 1000)).toBeLessThan(30);
    expect(sent[0]!.body).toEqual({ aps: { timestamp: sec, event: 'update', 'content-state': { state: 'working', step: 2, of: 3 }, 'stale-date': sec + 1500 } });

    // "Still going": Apple may take its time, and it doesn't count against the few it delivers at once.
    await live(mac.token, { ...at, step: 2, of: 3, staleIn: 1500 });
    expect(sent[1]!.headers['apns-priority']).toBe('5');

    await live(mac.token, { ...at, event: 'end', state: 'ready', took: 142, goneIn: 1800, now: true });
    const end = sent[2]!.body.aps;
    expect(end).toEqual({ timestamp: end.timestamp, event: 'end', 'content-state': { state: 'ready', took: 142 }, 'dismissal-date': end.timestamp + 1800 });

    // Words have no way through: what isn't on the list isn't sent on.
    await live(mac.token, { ...at, title: 'Basket on small phones' });
    expect(JSON.stringify(sent[3])).not.toContain('Basket');
  });

  it('moves it only on a phone of the same account, and keeps nothing of it', async () => {
    const mac = await signIn('push-live-iso@example.com', 'mac');
    const phone = await signIn('push-live-iso@example.com', 'iphone');
    const stranger = await signIn('push-live-stranger@example.com', 'mac');
    await call('/v1/push', { method: 'PUT', body: JSON.stringify({ token: TOKEN, environment: 'sandbox' }) }, phone.token);
    const { sent, live } = await withKey([{ status: 410, reason: 'Unregistered' }, { status: 403, reason: 'TopicDisallowed' }]);
    const ok = { to: phone.device.id, token: 'ef'.repeat(40), environment: 'production', event: 'update', state: 'needs' };
    expect((await live(stranger.token, ok)).status).toBe(404);
    expect((await live(phone.token, { ...ok, to: mac.device.id })).status).toBe(404);
    for (const bad of [{ token: 'nope' }, { environment: 'staging' }, { event: 'start' }, { state: 'Basket on small phones' }, { step: 'two' }, { of: 100 }, { staleIn: -1 }]) {
      expect((await live(mac.token, { ...ok, ...bad })).status).toBe(400);
    }
    expect(sent).toEqual([]);
    // Swiped away: the Mac is told to stop, and the phone's own notifications go on.
    expect(await live(mac.token, ok)).toEqual({ status: 410, body: { error: 'no_push_token', message: 'That is no longer on the Lock Screen.' } });
    expect((await live(mac.token, ok)).status).toBe(502);
    const me = (await (await call('/v1/me', {}, mac.token)).json()) as { devices: Record<string, unknown>[]; can: string[] };
    expect(me.devices.find((d) => d.id === phone.device.id)!.push).toBe(true);
    // Without an APNs key it doesn't claim it can.
    expect(me.can).toEqual([]);
    expect((await call('/v1/push/live', { method: 'POST', body: JSON.stringify(ok) }, mac.token)).status).toBe(503);
  });

  it('asks the account’s phones to allow a new device, with its name and number', async () => {
    const phone = await signIn('push-allow@example.com', 'iphone');
    await call('/v1/push', { method: 'PUT', body: JSON.stringify({ token: TOKEN, environment: 'sandbox' }) }, phone.token);
    const { sent } = await withKey();
    // Sign a Mac in with approval on and the APNs key set: the phone gets a plain (unsealed) alert.
    const { pem } = await p8();
    const over = { ...env, DEVICE_APPROVAL: '1', APNS_KEY: pem, APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'XYZ987WVUT' } as never;
    const verifier = randomId(32);
    const start = await worker.fetch(new Request(`${BASE}/v1/auth/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'test', challenge: await sha256b64url(verifier) }) }), over);
    const { flow, url } = (await start.json()) as { flow: string; url: string };
    await worker.fetch(new Request(`${url}&email=push-allow@example.com`), over);
    const device = { name: 'Studio Mac', kind: 'mac', osVersion: 'macOS 27.1', publicKey: b64url(crypto.getRandomValues(new Uint8Array(32))) };
    const done = await worker.fetch(new Request(`${BASE}/v1/auth/finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flow, verifier, device }) }), over);
    const body = (await done.json()) as { status: string; number: string; device: { id: string } };
    expect(body.status).toBe('waiting_for_approval');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers).toMatchObject({ 'apns-push-type': 'alert', 'apns-collapse-id': `allow-${body.device.id}` });
    expect(sent[0]!.body.aps.alert.title).toBe('Allow this Mac?');
    expect(sent[0]!.body.aps.alert.body).toContain('“Studio Mac”');
    expect(sent[0]!.body.aps.alert.body).toContain(body.number);
    expect(sent[0]!.body.aps['mutable-content']).toBeUndefined();
    expect(sent[0]!.body.surfers).toEqual({ allow: body.device.id });
  });

  it('names the new device by its system: a desktop is a Mac or a PC', () => {
    expect(deviceWord({ kind: 'mac', os_version: 'macOS 27.1' })).toBe('Mac');
    expect(deviceWord({ kind: 'mac', os_version: 'Windows 11 Pro' })).toBe('PC');
    expect(deviceWord({ kind: 'mac', os_version: 'Windows_NT 10.0.26100' })).toBe('PC');
    expect(deviceWord({ kind: 'mac', os_version: null })).toBe('computer');
    expect(deviceWord({ kind: 'iphone', os_version: 'iOS 27.1' })).toBe('iPhone');
    expect(deviceWord({ kind: 'computer' })).toBe('computer');
  });

  it('makes a provider token Apple can read', async () => {
    const { pem } = await p8();
    const jwt = await apnsJwt(pem, 'ABC123DEFG', 'XYZ987WVUT', 1_800_000_000_999);
    const [, c, s] = jwt.split('.');
    expect(JSON.parse(atob(c!.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({ iss: 'XYZ987WVUT', iat: 1_800_000_000 });
    // Raw r|s, 64 bytes.
    expect(fromB64url(s!)).toHaveLength(64);
  });
});
