// Google sign-in for the Gmail, Calendar and Drive connectors, with Surfers' own Google client, so nobody has to make
// a Google Cloud project. Google's MCP servers don't let apps register themselves, and a Web client's secret can't
// ship inside the Mac app, so the relay does the two steps that need the secret: trading the code, and renewing.
// It keeps no Google tokens: they wait here at most 10 minutes, sealed to a key only the asking Mac has.
//
// 1. Mac:    POST /v1/google/start { scopes, publicKey, returnTo: "local", port }  -> { flow, url, expiresAt }
//            publicKey: a fresh X25519 public key (raw 32 bytes, base64url) made for this one sign-in.
// 2. The Mac opens url. Google -> GET /v1/auth/google/callback (the same address as Surfers sign-in) -> the relay
//    trades Google's code, seals { access_token, refresh_token, expires_in, scope } to publicKey, and sends the browser
//    back to the Mac with a one-time code (same-device.ts).
// 3. Mac:    POST /v1/google/finish { flow, code }  -> 202 waiting, or { status: "done", epk, sealed }
//            Sealing: X25519(epk, publicKey) -> HKDF-SHA256(salt "surfers-google-v1", info flow) -> AES-256-GCM,
//            sealed = base64url(iv ‖ ciphertext ‖ tag), with the flow as additional data.
// 4. Mac:    POST /v1/google/refresh { refreshToken }  -> { access_token, expires_in, scope }

import type { DeviceRow } from './accounts';
import { backAddress, BAD_PORT, checkCode, endsWithCode, newCode, sameDeviceOnly, sendBack } from './same-device';
import { type Env, b64url, esc, fail, fromB64url, json, now, page, randomId, rateLimit, readJson } from './util';

const FLOW_TTL_MS = 10 * 60 * 1000;
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
/** What the connectors ask for (app/src/server/mcp-catalog.ts). A new one goes here first; app/test/google-relay.test.ts checks. */
export const SCOPES = new Set(
  ['gmail.readonly', 'gmail.compose', 'calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly', 'drive.readonly', 'drive.file'].map(
    s => `https://www.googleapis.com/auth/${s}`,
  ),
);
const SALT = new TextEncoder().encode('surfers-google-v1');

interface LinkRow {
  id: string;
  state: string;
  account_id: string;
  device_id: string;
  public_key: string;
  scopes: string;
  status: 'waiting' | 'done' | 'failed';
  sealed: string | null;
  error: string | null;
  expires_at: number;
  /** Where the browser goes when it's done (same-device.ts). Null: a Mac app from before the code. */
  return_to: string | null;
  return_hash: string | null;
}

/** The client the connectors sign in with: its own one when set, else the one Surfers sign-in uses. */
export function googleClient(env: Env): { id: string; secret: string } | null {
  if (env.GOOGLE_MCP_CLIENT_ID && env.GOOGLE_MCP_CLIENT_SECRET) return { id: env.GOOGLE_MCP_CLIENT_ID, secret: env.GOOGLE_MCP_CLIENT_SECRET };
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) return { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET };
  return null;
}

export async function googleStart(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const client = googleClient(env);
  if (!client) return fail(503, 'google_not_set_up', 'Google sign-in for connectors isn’t set up on this relay.');
  if (!(await rateLimit(env, `google:start:${me.id}`, 30, 60 * 60 * 1000))) return fail(429, 'slow_down', 'Too many tries. Wait a few minutes.');
  const body = await readJson(req);
  const scopes = Array.isArray(body?.scopes) ? body.scopes : null;
  if (!scopes?.length || scopes.length > 20 || !scopes.every((s): s is string => typeof s === 'string' && SCOPES.has(s))) {
    return fail(400, 'bad_scopes', 'scopes must be ones the Gmail, Calendar and Drive connectors use.');
  }
  const key = typeof body?.publicKey === 'string' ? fromB64url(body.publicKey) : null;
  if (key?.length !== 32) return fail(400, 'bad_key', 'publicKey must be a raw X25519 public key, base64url.');
  const back = backAddress(body);
  if (back === 'bad_port') return fail(400, 'bad_port', BAD_PORT);
  if (!back && sameDeviceOnly(env)) return fail(400, 'update_needed', 'Update Surfers to connect Google.');

  const t = now();
  await env.DB.prepare('DELETE FROM google_links WHERE expires_at < ?').bind(t).run();
  const flow = randomId();
  const state = randomId(24);
  await env.DB.prepare(
    "INSERT INTO google_links (id, state, account_id, device_id, public_key, scopes, status, created_at, expires_at, return_to) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)",
  )
    .bind(flow, state, me.account_id, me.id, body!.publicKey, [...new Set(scopes)].join(' '), t, t + FLOW_TTL_MS, back)
    .run();

  const u = new URL(GOOGLE_AUTH);
  u.searchParams.set('client_id', client.id);
  u.searchParams.set('redirect_uri', callbackUrl(req));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', [...new Set(scopes)].join(' '));
  u.searchParams.set('state', state);
  // A refresh token, every time: Google only sends one with offline access and a fresh consent.
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent select_account');
  return json({ flow, url: u.toString(), expiresAt: t + FLOW_TTL_MS });
}

function callbackUrl(req: Request) {
  return `${new URL(req.url).origin}/v1/auth/google/callback`;
}

/** The waiting connector sign-in with this state, if any. Surfers sign-in rows are checked first (auth.ts). */
export async function findLink(env: Env, state: string | null): Promise<LinkRow | null> {
  if (!state) return null;
  const row = await env.DB.prepare('SELECT * FROM google_links WHERE state = ?').bind(state).first<LinkRow>();
  return row && row.status === 'waiting' && row.expires_at > now() ? row : null;
}

/** Google sent the person back from a connector sign-in: trade the code and seal the tokens for the Mac. */
export async function linkCallback(env: Env, req: Request, row: LinkRow, fetcher: typeof fetch = fetch): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const failWith = async (error: string) => {
    await env.DB.prepare("UPDATE google_links SET status = 'failed', error = ? WHERE id = ?").bind(error, row.id).run();
    if (endsWithCode(row.return_to)) return sendBack(row.return_to, row.id, null);
    return page('Not connected', `<h1>Google didn’t connect</h1><p>${esc(error)}</p><p>Go back to Surfers and try again.</p>`, 400);
  };
  const code = q.get('code');
  if (!code) return failWith(q.get('error') === 'access_denied' ? 'You cancelled the sign-in.' : `Google said: ${q.get('error') || 'no code'}.`);
  const client = googleClient(env);
  if (!client) return failWith('Google sign-in isn’t set up on the relay.');
  const res = await fetcher(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: client.id, client_secret: client.secret, redirect_uri: callbackUrl(req), grant_type: 'authorization_code' }),
  });
  const tokens = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || typeof tokens?.access_token !== 'string') {
    return failWith(`Google said: ${typeof tokens?.error_description === 'string' ? tokens.error_description : res.status}.`);
  }
  const keep = {
    access_token: tokens.access_token,
    refresh_token: typeof tokens.refresh_token === 'string' ? tokens.refresh_token : undefined,
    expires_in: typeof tokens.expires_in === 'number' ? tokens.expires_in : undefined,
    scope: typeof tokens.scope === 'string' ? tokens.scope : row.scopes,
    token_type: 'Bearer',
  };
  const sealed = await sealFor(row.public_key, row.id, keep);
  const back = endsWithCode(row.return_to) ? await newCode() : null;
  await env.DB.prepare("UPDATE google_links SET status = 'done', sealed = ?, return_hash = ? WHERE id = ?").bind(JSON.stringify(sealed), back?.hash ?? null, row.id).run();
  if (back) return sendBack(row.return_to!, row.id, back.code);
  return page('Connected', '<h1>Google is connected</h1><p>Go back to Surfers. You can close this tab.</p>');
}

/** The Mac that started the sign-in collects it, once, with the code the browser brought it. */
export async function googleFinish(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (typeof body?.flow !== 'string') return fail(400, 'bad_request', 'Send { flow, code }.');
  const row = await env.DB.prepare('SELECT * FROM google_links WHERE id = ? AND device_id = ?').bind(body.flow, me.id).first<LinkRow>();
  if (!row || row.expires_at < now()) return fail(410, 'expired', 'This sign-in expired. Start again.');
  const may = row.status === 'done' ? await checkCode(row, body.code) : row.status === 'waiting' ? 'waiting' : 'ok';
  if (may === 'waiting') return json({ status: 'waiting' }, 202);
  if (may === 'wrong') return fail(403, 'wrong_code');
  await env.DB.prepare('DELETE FROM google_links WHERE id = ?').bind(row.id).run();
  if (row.status === 'failed' || !row.sealed) return fail(400, 'sign_in_failed', row.error || 'Sign-in didn’t finish. Try again.');
  return json({ status: 'done', ...(JSON.parse(row.sealed) as { epk: string; sealed: string }) });
}

/** Renews an access token. The relay keeps nothing: the Mac sends its refresh token each time. */
export async function googleRefresh(env: Env, me: DeviceRow, req: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  const client = googleClient(env);
  if (!client) return fail(503, 'google_not_set_up', 'Google sign-in for connectors isn’t set up on this relay.');
  if (!(await rateLimit(env, `google:refresh:${me.id}`, 240, 60 * 60 * 1000))) return fail(429, 'slow_down', 'Too many renewals. Wait a few minutes.');
  const body = await readJson(req);
  const refresh = body?.refreshToken;
  if (typeof refresh !== 'string' || !refresh || refresh.length > 2048) return fail(400, 'bad_request', 'Send { refreshToken }.');
  const res = await fetcher(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: refresh, client_id: client.id, client_secret: client.secret, grant_type: 'refresh_token' }),
  });
  const out = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && typeof out?.access_token === 'string') {
    return json({
      access_token: out.access_token,
      ...(typeof out.expires_in === 'number' ? { expires_in: out.expires_in } : {}),
      ...(typeof out.scope === 'string' ? { scope: out.scope } : {}),
      token_type: 'Bearer',
    });
  }
  // invalid_grant: the person removed access in their Google account, or the token ran out. Only a new sign-in helps.
  if (out?.error === 'invalid_grant') return fail(400, 'google_signed_out', 'Google ended this sign-in. Sign in with Google again.');
  return fail(502, 'google_error', `Google said: ${typeof out?.error_description === 'string' ? out.error_description : res.status}.`);
}

/** Seals JSON to an X25519 public key with a throwaway key of our own (see the top of this file). */
export async function sealFor(publicKey: string, flow: string, plain: unknown): Promise<{ epk: string; sealed: string }> {
  const theirs = await crypto.subtle.importKey('raw', fromB64url(publicKey)!, { name: 'X25519' }, false, []);
  const mine = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm, mine.privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const flowBytes = new TextEncoder().encode(flow);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: flowBytes }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: flowBytes }, key, new TextEncoder().encode(JSON.stringify(plain))));
  const box = new Uint8Array(12 + ct.length);
  box.set(iv);
  box.set(ct, 12);
  const epk = new Uint8Array((await crypto.subtle.exportKey('raw', mine.publicKey)) as ArrayBuffer);
  return { epk: b64url(epk), sealed: b64url(box) };
}
