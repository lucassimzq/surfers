import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { b64url, fromB64url } from '../src/util';

const BASE = 'http://relay.test';
const GH_SECRET = 'whsec_test_github_app_secret_12345';
const GH_ENV = { ...env, GITHUB_APP_SLUG: 'surfers-pr', GITHUB_WEBHOOK_SECRET: GH_SECRET };
type Json = Record<string, any>;

const call = (path: string, init: RequestInit = {}, token?: string, customEnv: any = GH_ENV) =>
  worker.fetch(
    new Request(`${BASE}${path}`, {
      ...init,
      headers: {
        'cf-connecting-ip': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
        ...(init.body && !(init.headers as Record<string, string>)?.['content-type'] ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    }) as never,
    customEnv,
  );

const post = (path: string, body: unknown, token?: string, customEnv: any = GH_ENV) =>
  call(path, { method: 'POST', body: JSON.stringify(body) }, token, customEnv);

async function hmac256(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return 'sha256=' + [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function makeMacKeyPair(): Promise<{ publicKey: string; privateKey: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const rawPub = new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
  return { publicKey: b64url(rawPub), privateKey: kp.privateKey };
}

async function openNudge(privateKey: CryptoKey, id: string, epk: string, sealed: string): Promise<Json> {
  const pub = await crypto.subtle.importKey('raw', fromB64url(epk)!, { name: 'X25519' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: pub } as unknown as SubtleCryptoDeriveKeyAlgorithm, privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const idBytes = new TextEncoder().encode(id);
  const aes = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('surfers-pr-nudge-v1'), info: idBytes },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const box = fromB64url(sealed)!;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: idBytes }, aes, box.subarray(12));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function signInMac(email: string, publicKey: string): Promise<Json> {
  const start = (await (await post('/v1/auth/email/start', { email })).json()) as Json;
  const res = await post('/v1/auth/email/verify', { email, code: start.testCode, device: { name: 'MacBook', kind: 'mac', publicKey } });
  expect(res.status).toBe(200);
  return res.json();
}

describe('GitHub App instant PR webhooks (E2E sealed)', () => {
  it('reports configured: false when env vars are unset', async () => {
    const kp = await makeMacKeyPair();
    const mac = await signInMac('gh-off@example.com', kp.publicKey);
    const st = await call('/v1/github/app', {}, mac.token, env);
    expect(st.status).toBe(200);
    expect(await st.json()).toEqual({ configured: false, installations: [] });
    const wh = await call('/v1/webhooks/github', { method: 'POST', body: '{}' }, undefined, env);
    expect(wh.status).toBe(503);
  });

  it('links an installation, verifies HMAC, updates repo selection, seals nudges E2E, coalesces offline, and flushes on connect', async () => {
    const kp = await makeMacKeyPair();
    const mac = await signInMac('gh-on@example.com', kp.publicKey);

    // 1. Start 1-click install flow and complete GitHub Setup URL callback.
    const startRes = await post('/v1/github/app/install', {}, mac.token);
    expect(startRes.status).toBe(200);
    const start = (await startRes.json()) as Json;
    expect(start.url).toContain('https://github.com/apps/surfers-pr/installations/new?state=');

    const cb = await call(`/v1/github/callback?installation_id=778899&state=${encodeURIComponent(start.state)}&setup_action=install`);
    expect(cb.status).toBe(200);
    expect(await cb.text()).toContain('Instant PR updates are on');

    // 2. Reject invalid HMAC signature.
    const bad = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'ping', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
      body: '{}',
    });
    expect(bad.status).toBe(401);

    // 3. Accept valid ping.
    const pingRaw = JSON.stringify({ zen: 'Keep it clean.' });
    const ping = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'ping', 'x-hub-signature-256': await hmac256(GH_SECRET, pingRaw) },
      body: pingRaw,
    });
    expect(ping.status).toBe(200);
    expect(await ping.json()).toEqual({ ok: true, pong: true });

    // 4. Installation webhook narrows repos to selected list.
    const instRaw = JSON.stringify({
      action: 'created',
      installation: { id: 778899, account: { login: 'lucassimzq' }, repository_selection: 'selected' },
      repositories: [{ full_name: 'lucassimzq/surfers' }],
    });
    const instRes = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'installation', 'x-hub-signature-256': await hmac256(GH_SECRET, instRaw) },
      body: instRaw,
    });
    expect(instRes.status).toBe(200);

    const status = (await (await call('/v1/github/app', {}, mac.token)).json()) as Json;
    expect(status).toMatchObject({
      configured: true,
      slug: 'surfers-pr',
      installations: [{ installationId: '778899', accountLogin: 'lucassimzq', repos: ['lucassimzq/surfers'] }],
    });

    // 5. Two check_run webhooks for the same PR while Mac is offline -> coalesced into 1 sealed nudge in DO storage!
    for (const action of ['in_progress', 'completed']) {
      const evRaw = JSON.stringify({
        action,
        installation: { id: 778899 },
        repository: { full_name: 'lucassimzq/surfers' },
        check_run: { head_sha: 'sha_abc', pull_requests: [{ number: 30 }] },
      });
      const res = await call('/v1/webhooks/github', {
        method: 'POST',
        headers: { 'x-github-event': 'check_run', 'x-hub-signature-256': await hmac256(GH_SECRET, evRaw) },
        body: evRaw,
      });
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({ ok: true, delivered: 0, queued: 1 });
    }

    // 6. Mac connects over WebSocket -> receives the 1 coalesced sealed nudge and decrypts it cleanly!
    const wsRes = await call('/v1/connect', { headers: { upgrade: 'websocket' } }, mac.token);
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket!;
    const received: Json[] = [];
    ws.accept();
    ws.addEventListener('message', (e) => {
      received.push(JSON.parse(String(e.data)));
    });
    // Wait briefly for queued messages flushed on accept.
    await new Promise((r) => setTimeout(r, 50));
    const nudges = received.filter((m) => m.t === 'pr_nudge');
    expect(nudges).toHaveLength(1);
    // Plaintext never appears on the wire.
    expect(JSON.stringify(nudges[0])).not.toContain('lucassimzq/surfers');
    const plain = await openNudge(kp.privateKey, nudges[0].id, nudges[0].epk, nudges[0].sealed);
    expect(plain).toMatchObject({ repo: 'lucassimzq/surfers', prNumber: 30, headSha: 'sha_abc', event: 'check_run', action: 'completed' });

    // 7. Live webhook while Mac is connected delivers immediately (delivered: 1, queued: 0).
    const prRaw = JSON.stringify({
      action: 'submitted',
      installation: { id: 778899 },
      repository: { full_name: 'lucassimzq/surfers' },
      pull_request: { number: 30, head: { sha: 'sha_abc' } },
    });
    const liveRes = await call('/v1/webhooks/github', {
      method: 'POST',
      headers: { 'x-github-event': 'pull_request_review', 'x-hub-signature-256': await hmac256(GH_SECRET, prRaw) },
      body: prRaw,
    });
    expect(liveRes.status).toBe(202);
    expect(await liveRes.json()).toMatchObject({ ok: true, delivered: 1, queued: 0 });
    await new Promise((r) => setTimeout(r, 50));
    const liveNudge = received.filter((m) => m.t === 'pr_nudge').at(-1)!;
    const livePlain = await openNudge(kp.privateKey, liveNudge.id, liveNudge.epk, liveNudge.sealed);
    expect(livePlain).toMatchObject({ repo: 'lucassimzq/surfers', prNumber: 30, event: 'pull_request_review', action: 'submitted' });

    ws.close();

    // 8. Unlinking stops forwarding.
    const del = await call('/v1/github/app/778899', { method: 'DELETE' }, mac.token);
    expect(del.status).toBe(204);
    const afterStatus = (await (await call('/v1/github/app', {}, mac.token)).json()) as Json;
    expect(afterStatus.installations).toEqual([]);
  });
});
