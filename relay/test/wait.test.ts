// Getting in without your other device (src/wait.ts).
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { LET_IN_FOR_MS, LONG_WAIT_MS, WAIT_MS, type DeviceRow } from '../src/accounts';
import { gotInPayload, startedEmail, startedPayload, WAITS_PER_DAY } from '../src/wait';
import { b64url } from '../src/util';

const BASE = 'http://relay.test';
type Json = Record<string, any>;
const mail: { to: string; subject: string; text?: string; html?: string }[] = [];
const ON = { DEVICE_APPROVAL: '1', EMAIL: { send: async (m: (typeof mail)[number]) => void mail.push(m) } };

const call = (path: string, init: RequestInit = {}, token?: string) =>
  worker.fetch(
    new Request(BASE + path, {
      ...init,
      headers: { 'cf-connecting-ip': `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    }) as never,
    { ...env, ...ON } as never,
  );
const post = (path: string, body: unknown = {}, token?: string) => call(path, { method: 'POST', body: JSON.stringify(body) }, token);
const me = async (token: string) => (await (await call('/v1/me', {}, token)).json()) as Json;

async function signIn(email: string, kind = 'mac'): Promise<Json> {
  const { testCode } = (await (await post('/v1/auth/email/start', { email })).json()) as Json;
  const device = { name: 'Spare Mac', kind, publicKey: b64url(crypto.getRandomValues(new Uint8Array(32))), osVersion: 'macOS 27.3' };
  return (await (await post('/v1/auth/email/verify', { email, code: testCode, device })).json()) as Json;
}
/** Moves a device's clock back, so its waits are that much further along. */
const pass = (id: string, ms: number) => env.DB.prepare('UPDATE devices SET created_at = created_at - ?1, wait_until = wait_until - ?1 WHERE id = ?2').bind(ms, id).run();

describe('getting in without your other device', () => {
  it('lets the device in after 24 hours if nobody says no, and not a moment before', async () => {
    const old = await signIn('lost@example.com');
    const spare = await signIn('lost@example.com');
    expect(spare.status).toBe('waiting_for_approval');
    mail.length = 0;
    const started = await post('/v1/me/wait', {}, spare.token);
    expect(started.status).toBe(200);
    const { waitUntil } = (await started.json()) as Json;
    expect(Math.abs(waitUntil - Date.now() - LONG_WAIT_MS)).toBeLessThan(10_000);

    // The other device sees when, and the account's email hears about it.
    expect((await me(old.token)).devices.find((d: Json) => d.id === spare.device.id)).toMatchObject({ state: 'waiting', waitUntil, number: spare.number });
    expect(mail.map(m => [m.to, m.subject])).toEqual([['lost@example.com', 'A new Mac wants into your Surfers account']]);
    // Asking again doesn't start over or tell anyone twice.
    expect(await (await post('/v1/me/wait', {}, spare.token)).json()).toEqual({ waitUntil });
    expect(mail).toHaveLength(1);

    // It outlasts the usual 30 minutes, but reaches nothing while it waits.
    await pass(spare.device.id, LONG_WAIT_MS - 60_000);
    expect(await me(spare.token)).toMatchObject({ status: 'waiting' });
    expect((await call('/v1/connect', {}, spare.token)).status).toBe(403);
    expect((await me(old.token)).devices).toHaveLength(2);

    await pass(spare.device.id, 61_000);
    const inNow = await me(spare.token);
    expect(inNow.status).toBe('approved');
    expect(inNow.device.letInAt).toBeGreaterThan(0);
    expect((await me(old.token)).devices.find((d: Json) => d.id === spare.device.id)).toMatchObject({ state: 'approved', letInAt: inNow.device.letInAt, waitUntil: null });
  });

  it('stays out for good once a device says no, whatever the time', async () => {
    const old = await signIn('no@example.com');
    const spare = await signIn('no@example.com');
    await post('/v1/me/wait', {}, spare.token);
    await pass(spare.device.id, LONG_WAIT_MS - 1000);
    expect((await post(`/v1/devices/${spare.device.id}/deny`, {}, old.token)).status).toBe(204);
    await env.DB.prepare('UPDATE devices SET wait_until = 1 WHERE id = ?').bind(spare.device.id).run();
    expect(await me(spare.token)).toMatchObject({ status: 'denied' });
    expect((await post('/v1/me/wait', {}, spare.token)).status).toBe(403);
  });

  it('lets the owner still say no after the 24 hours, until the device comes back', async () => {
    const old = await signIn('late@example.com');
    const spare = await signIn('late@example.com');
    await post('/v1/me/wait', {}, spare.token);
    await pass(spare.device.id, LONG_WAIT_MS * 2);
    expect((await post(`/v1/devices/${spare.device.id}/deny`, {}, old.token)).status).toBe(204);
    expect(await me(spare.token)).toMatchObject({ status: 'denied' });
  });

  it('is in right away when the other device turns up and allows it, with nothing to warn about', async () => {
    const old = await signIn('found@example.com');
    const spare = await signIn('found@example.com');
    await post('/v1/me/wait', {}, spare.token);
    expect((await post(`/v1/devices/${spare.device.id}/allow`, {}, old.token)).status).toBe(204);
    expect(await me(spare.token)).toMatchObject({ status: 'approved', device: { letInAt: null, waitUntil: null } });
  });

  it('runs out if the device never comes back, and after 30 minutes when no wait was started', async () => {
    await signIn('gone@example.com');
    const spare = await signIn('gone@example.com');
    await post('/v1/me/wait', {}, spare.token);
    await pass(spare.device.id, LONG_WAIT_MS + LET_IN_FOR_MS + 1000);
    expect(await me(spare.token)).toMatchObject({ status: 'expired' });
    const other = await signIn('gone@example.com');
    await pass(other.device.id, WAIT_MS + 1000);
    expect((await post('/v1/me/wait', {}, other.token)).status).toBe(410);
    expect(await me(other.token)).toMatchObject({ status: 'expired' });
  });

  it('is only for a waiting device that isn’t a remote server, a few times a day', async () => {
    const old = await signIn('limits@example.com');
    expect((await post('/v1/me/wait', {}, old.token)).status).toBe(409);
    const server = await signIn('limits@example.com', 'computer');
    expect((await post('/v1/me/wait', {}, server.token)).status).toBe(403);
    for (let i = 0; i < WAITS_PER_DAY; i++) {
      // Codes are capped per address too; this test isn't about that.
      await env.DB.prepare('DELETE FROM rate_limits WHERE key LIKE ?').bind('send:%').run();
      const d = await signIn('limits@example.com', 'viewer');
      expect((await post('/v1/me/wait', {}, d.token)).status).toBe(200);
    }
    const one = await signIn('limits@example.com');
    expect((await post('/v1/me/wait', {}, one.token)).status).toBe(429);
  });

  it('tells your phones with the number, and keeps the name whoever signed in picked out of the email', () => {
    const d = { id: 'd1', kind: 'mac', name: 'Call 555 <now>', os_version: 'macOS 27.3', place: 'Kuala Lumpur, MY' } as DeviceRow;
    const p = startedPayload(d, '47');
    expect(p.aps.alert.title).toBe('A new Mac wants in');
    expect(p.aps.alert.body).toContain('47');
    expect(p.surfers).toEqual({ allow: 'd1' });
    expect(gotInPayload(d).aps.alert.title).toBe('A new Mac got in');
    const text = JSON.stringify(startedEmail(d));
    expect(text).toContain('A new Mac near Kuala Lumpur, MY');
    expect(text).not.toContain('555');
  });
});
