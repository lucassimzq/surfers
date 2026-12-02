import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { b64url } from '../src/util';

const BASE = 'http://relay.test';
type Json = Record<string, any>;

const call = (path: string, init: RequestInit = {}, token?: string) =>
  worker.fetch(
    new Request(`${BASE}${path}`, {
      ...init,
      headers: {
        'cf-connecting-ip': `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    }) as never,
    env as never,
  );

const post = (path: string, body: unknown, token?: string) => call(path, { method: 'POST', body: JSON.stringify(body) }, token);
const put = (path: string, body: unknown, token?: string) => call(path, { method: 'PUT', body: JSON.stringify(body) }, token);
const key = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

async function signInMac(email: string): Promise<Json> {
  const start = (await (await post('/v1/auth/email/start', { email })).json()) as Json;
  const res = await post('/v1/auth/email/verify', { email, code: start.testCode, device: { name: 'MacBook', kind: 'mac', publicKey: key() } });
  expect(res.status).toBe(200);
  return res.json();
}

describe('event-driven routine webhooks', () => {
  it('registers, queues while offline, rejects unknown tokens, and deletes cleanly', async () => {
    const mac = await signInMac('hook1@example.com');
    const hookToken = 'hk_abcdef0123456789abcdef0123456789';

    const reg = await put('/v1/webhooks', { routineId: 'rt_test1', token: hookToken }, mac.token);
    expect(reg.status).toBe(200);
    const regBody = (await reg.json()) as Json;
    expect(regBody.url).toBe(`${BASE}/v1/hook/${hookToken}`);

    // No WebSocket connected yet -> accepted & queued in Room DO.
    const fire = await call(`/v1/hook/${hookToken}`, {
      method: 'POST',
      headers: { 'x-event-type': 'invoice.paid' },
      body: JSON.stringify({ amount: 240 }),
    });
    expect(fire.status).toBe(202);
    const fireBody = (await fire.json()) as Json;
    expect(fireBody).toMatchObject({ ok: true, queued: true });

    // Unknown token returns 404.
    const bad = await call('/v1/hook/hk_00000000000000000000000000000000', { method: 'POST', body: '{}' });
    expect(bad.status).toBe(404);

    // Delete removes the hook so subsequent calls return 404.
    const del = await call('/v1/webhooks/rt_test1', { method: 'DELETE' }, mac.token);
    expect(del.status).toBe(204);
    const after = await call(`/v1/hook/${hookToken}`, { method: 'POST', body: '{}' });
    expect(after.status).toBe(404);
  });
});
