import { SELF, env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { b64url, fromB64url, randomId, sha256b64url } from '../src/util';

const BASE = 'http://relay.test';
const GMAIL = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'];
const withGoogle = { ...env, GOOGLE_CLIENT_SECRET: 'sign-in-secret' };

async function signIn(email: string): Promise<{ token: string; device: { id: string } }> {
  const verifier = randomId(32);
  const start = await SELF.fetch(`${BASE}/v1/auth/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'test', challenge: await sha256b64url(verifier), returnTo: 'page' }),
  });
  const { flow, url } = (await start.json()) as { flow: string; url: string };
  await SELF.fetch(`${url}&email=${encodeURIComponent(email)}`);
  const device = { name: 'MacBook Pro', kind: 'mac', publicKey: b64url(crypto.getRandomValues(new Uint8Array(32))) };
  const done = await SELF.fetch(`${BASE}/v1/auth/finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flow, verifier, device }) });
  return (await done.json()) as { token: string; device: { id: string } };
}

/** Calls the worker with Google set up (the test wrangler config has the client ID, not the secret). */
function call(path: string, body: unknown, token?: string, e: typeof env = withGoogle) {
  return worker.fetch(
    new Request(`${BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    e,
  );
}

/** What the Mac does: a throwaway X25519 key, then opening the sealed tokens with it (see src/google.ts). */
async function macKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const publicKey = b64url(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer));
  const open = async (flow: string, epk: string, sealed: string) => {
    const theirs = await crypto.subtle.importKey('raw', fromB64url(epk)!, { name: 'X25519' }, false, []);
    const bits = await crypto.subtle.deriveBits({ name: 'X25519', public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256);
    const hkdf = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    const info = new TextEncoder().encode(flow);
    const key = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('surfers-google-v1'), info },
      hkdf,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const box = fromB64url(sealed)!;
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.slice(0, 12), additionalData: info }, key, box.slice(12));
    return JSON.parse(new TextDecoder().decode(plain));
  };
  return { publicKey, open };
}

afterEach(() => vi.unstubAllGlobals());

describe('Google sign-in for connectors', () => {
  it('signs in with the Surfers client and hands the tokens back sealed, once, to the Mac that asked', async () => {
    const mac = await signIn('google-link@example.com');
    const other = await signIn('google-link-other@example.com');
    const key = await macKey();
    const start = await call('/v1/google/start', { scopes: GMAIL, publicKey: key.publicKey }, mac.token);
    expect(start.status).toBe(200);
    const { flow, url } = (await start.json()) as { flow: string; url: string };
    const u = new URL(url);
    expect(u.searchParams.get('client_id')).toBe(env.GOOGLE_CLIENT_ID);
    expect(u.searchParams.get('redirect_uri')).toBe(`${BASE}/v1/auth/google/callback`);
    expect(u.searchParams.get('scope')).toBe(GMAIL.join(' '));
    expect(u.searchParams.get('access_type')).toBe('offline');

    expect((await call('/v1/google/finish', { flow }, mac.token)).status).toBe(202);

    const sent: URLSearchParams[] = [];
    const google = vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(new URLSearchParams(String(init.body)));
      return Response.json({ access_token: 'ya29.access', refresh_token: '1//refresh', expires_in: 3599, scope: GMAIL.join(' ') });
    });
    vi.stubGlobal('fetch', google);
    const back = await call(`/v1/auth/google/callback?state=${u.searchParams.get('state')}&code=the-code`, undefined);
    expect(back.status).toBe(200);
    expect(await back.text()).toContain('Google is connected');
    expect(sent[0]!.get('code')).toBe('the-code');
    expect(sent[0]!.get('client_secret')).toBe('sign-in-secret');

    // Another account's device can't collect it.
    expect((await call('/v1/google/finish', { flow }, other.token)).status).toBe(410);

    const done = await call('/v1/google/finish', { flow }, mac.token);
    expect(done.status).toBe(200);
    const body = (await done.json()) as { status: string; epk: string; sealed: string };
    expect(body.status).toBe('done');
    expect(JSON.stringify(body)).not.toContain('ya29');
    expect(await key.open(flow, body.epk, body.sealed)).toMatchObject({ access_token: 'ya29.access', refresh_token: '1//refresh', expires_in: 3599 });
    // Collected once.
    expect((await call('/v1/google/finish', { flow }, mac.token)).status).toBe(410);
  });

  it('says why when the person cancels at Google', async () => {
    const mac = await signIn('google-cancel@example.com');
    const key = await macKey();
    const { flow, url } = (await (await call('/v1/google/start', { scopes: GMAIL, publicKey: key.publicKey }, mac.token)).json()) as { flow: string; url: string };
    const state = new URL(url).searchParams.get('state');
    expect((await call(`/v1/auth/google/callback?state=${state}&error=access_denied`, undefined)).status).toBe(400);
    const res = await call('/v1/google/finish', { flow }, mac.token);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe('You cancelled the sign-in.');
  });

  it('checks scopes and the key, and needs a signed-in device', async () => {
    const mac = await signIn('google-checks@example.com');
    const key = await macKey();
    expect((await call('/v1/google/start', { scopes: ['https://evil.example/x'], publicKey: key.publicKey }, mac.token)).status).toBe(400);
    expect((await call('/v1/google/start', { scopes: GMAIL, publicKey: 'short' }, mac.token)).status).toBe(400);
    expect((await call('/v1/google/start', { scopes: GMAIL, publicKey: key.publicKey })).status).toBe(401);
    const off = await call('/v1/google/start', { scopes: GMAIL, publicKey: key.publicKey }, mac.token, env);
    expect(off.status).toBe(503);
  });

  it('prefers a separate connector client when the relay has one', async () => {
    const mac = await signIn('google-own-client@example.com');
    const key = await macKey();
    const e = { ...withGoogle, GOOGLE_MCP_CLIENT_ID: 'connectors.apps.googleusercontent.com', GOOGLE_MCP_CLIENT_SECRET: 'c-secret' };
    const { url } = (await (await call('/v1/google/start', { scopes: GMAIL, publicKey: key.publicKey }, mac.token, e)).json()) as { url: string };
    expect(new URL(url).searchParams.get('client_id')).toBe('connectors.apps.googleusercontent.com');
  });

  it('renews with the refresh token and keeps nothing', async () => {
    const mac = await signIn('google-refresh@example.com');
    let body = new URLSearchParams();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        body = new URLSearchParams(String(init.body));
        return body.get('refresh_token') === 'gone'
          ? Response.json({ error: 'invalid_grant' }, { status: 400 })
          : Response.json({ access_token: 'ya29.new', expires_in: 3599 });
      }),
    );
    const ok = await call('/v1/google/refresh', { refreshToken: '1//refresh' }, mac.token);
    expect(await ok.json()).toEqual({ access_token: 'ya29.new', expires_in: 3599, token_type: 'Bearer' });
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('client_secret')).toBe('sign-in-secret');
    const gone = await call('/v1/google/refresh', { refreshToken: 'gone' }, mac.token);
    expect(gone.status).toBe(400);
    expect(((await gone.json()) as { error: string }).error).toBe('google_signed_out');
  });
});
