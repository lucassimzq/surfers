import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { pairNumber } from '../src/accounts';
import { b64url } from '../src/util';

const BASE = 'http://relay.test';
type Json = Record<string, any>;
type Over = Partial<typeof env>;

const call = (path: string, init: RequestInit = {}, token?: string, over: Over = {}) =>
  worker.fetch(
    new Request(`${BASE}${path}`, {
      ...init,
      headers: {
        'cf-connecting-ip': `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    }) as never,
    { ...env, ...over } as never,
  );
const post = (path: string, body: unknown, token?: string, over: Over = {}) => call(path, { method: 'POST', body: JSON.stringify(body) }, token, over);
const key = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

async function signInMac(email: string, over: Over = {}): Promise<Json> {
  const start = (await (await post('/v1/auth/email/start', { email }, undefined, over)).json()) as Json;
  const res = await post('/v1/auth/email/verify', { email, code: start.testCode, device: { name: 'MacBook', kind: 'mac', publicKey: key() } }, undefined, over);
  expect(res.status).toBe(200);
  return res.json();
}

describe('remote computer pairing', () => {
  it('mints a long pairing code and claims it once as a computer device', async () => {
    const mac = await signInMac('pair1@example.com');
    const minted = (await (await post('/v1/pair', { name: 'Hetzner EU' }, mac.token)).json()) as Json;
    // Long and random like the iPhone's, and never starting with a dash: it is pasted after --pair in a command.
    expect(minted.code).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{31}$/);
    expect(minted.expiresAt).toBeGreaterThan(Date.now());

    const pub = key();
    const claimed = await post('/v1/pair/claim', {
      code: minted.code,
      device: { name: 'vps-host', kind: 'computer', publicKey: pub, osVersion: 'Ubuntu 24.04' },
    });
    expect(claimed.status).toBe(200);
    const body = (await claimed.json()) as Json;
    expect(body).toMatchObject({
      status: 'signed_in',
      account: { id: mac.account.id },
      device: { name: 'Hetzner EU', kind: 'computer', publicKey: pub },
    });

    // Single-use: a second claim with the same code fails.
    const again = await post('/v1/pair/claim', {
      code: minted.code,
      device: { name: 'vps-2', kind: 'computer', publicKey: key() },
    });
    expect(again.status).toBe(404);

    // The Mac sees the new computer device in GET /v1/me.
    const me = (await (await call('/v1/me', {}, mac.token)).json()) as Json;
    expect(me.devices.some((d: Json) => d.kind === 'computer' && d.name === 'Hetzner EU')).toBe(true);
  });

  it('waits for 2-digit approval when DEVICE_APPROVAL=1 and joins once allowed', async () => {
    const over: Over = { DEVICE_APPROVAL: '1' };
    const mac = await signInMac('pair-approve@example.com', over);
    const minted = (await (await post('/v1/pair', { name: 'Home Server' }, mac.token, over)).json()) as Json;

    const pub = key();
    const res = await post('/v1/pair/claim', { code: minted.code, device: { name: 'ignored', kind: 'computer', publicKey: pub } }, undefined, over);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.status).toBe('waiting_for_approval');
    expect(body.number).toBe(await pairNumber(pub));

    // Mac approves the waiting computer.
    const allow = await post(`/v1/devices/${body.device.id}/allow`, {}, mac.token, over);
    expect(allow.status).toBe(204);

    // Computer now sees status: 'approved'.
    const check = (await (await call('/v1/me', {}, body.token, over)).json()) as Json;
    expect(check.status).toBe('approved');
  });

  it('rejects non-computer kinds, malformed codes, and expired codes', async () => {
    const mac = await signInMac('pair-err@example.com');
    const minted = (await (await post('/v1/pair', {}, mac.token)).json()) as Json;

    expect((await post('/v1/pair/claim', { code: 'not-digits', device: { name: 'x', kind: 'computer', publicKey: key() } })).status).toBe(400);
    expect((await post('/v1/pair/claim', { code: minted.code, device: { name: 'x', kind: 'mac', publicKey: key() } })).status).toBe(400);

    // Expire the code in D1 directly.
    await env.DB.prepare('UPDATE computer_pairs SET expires_at = 1 WHERE account_id = ?').bind(mac.account.id).run();
    const expired = await post('/v1/pair/claim', { code: minted.code, device: { name: 'x', kind: 'computer', publicKey: key() } });
    expect(expired.status).toBe(410);
  });
});

describe('iPhone join codes', () => {
  it('adds the iPhone at once, even with DEVICE_APPROVAL=1, and only once', async () => {
    const over: Over = { DEVICE_APPROVAL: '1' };
    const mac = await signInMac('join1@example.com', over);
    const minted = (await (await post('/v1/pair', { for: 'iphone', name: 'ignored' }, mac.token, over)).json()) as Json;
    expect(minted.code).toMatch(/^[A-Za-z0-9_-]{32}$/);

    const pub = key();
    const res = await post('/v1/pair/claim', { code: minted.code, device: { name: 'My iPhone', kind: 'iphone', publicKey: pub, model: 'iPhone Air' } }, undefined, over);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body).toMatchObject({ status: 'signed_in', account: { id: mac.account.id }, device: { name: 'My iPhone', kind: 'iphone', state: 'approved' } });
    expect(body.number).toBeUndefined();

    // Its token works straight away.
    const me = (await (await call('/v1/me', {}, body.token, over)).json()) as Json;
    expect(me.status).toBe('approved');

    const again = await post('/v1/pair/claim', { code: minted.code, device: { name: 'Other', kind: 'iphone', publicKey: key() } }, undefined, over);
    expect(again.status).toBe(404);
  });

  it('keeps each code to the kind it was made for', async () => {
    const mac = await signInMac('join2@example.com');
    const phoneCode = ((await (await post('/v1/pair', { for: 'iphone' }, mac.token)).json()) as Json).code;
    const computerCode = ((await (await post('/v1/pair', {}, mac.token)).json()) as Json).code;

    expect((await post('/v1/pair/claim', { code: phoneCode, device: { name: 'vps', kind: 'computer', publicKey: key() } })).status).toBe(400);
    expect((await post('/v1/pair/claim', { code: computerCode, device: { name: 'phone', kind: 'iphone', publicKey: key() } })).status).toBe(400);
    // A refused kind doesn't use the code up.
    expect((await post('/v1/pair/claim', { code: phoneCode, device: { name: 'phone', kind: 'iphone', publicKey: key() } })).status).toBe(200);
  });

  it('needs a device that is in to make one', async () => {
    expect((await post('/v1/pair', { for: 'iphone' })).status).toBe(401);
  });

  it('serves the join page with the code kept to the page', async () => {
    const res = await call('/join');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const csp = res.headers.get('content-security-policy') || '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    const html = await res.text();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).toContain('surfers://join');
  });

  it('links the download when IPHONE_APP_URL is set', async () => {
    const html = await (await call('/join', {}, undefined, { IPHONE_APP_URL: 'https://testflight.apple.com/join/abc' } as Over)).text();
    expect(html).toContain('href="https://testflight.apple.com/join/abc"');
  });
});
