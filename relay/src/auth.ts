// Sign-in. The app never sees a Google or Apple token on the Mac: the provider sends the person back to the relay,
// the relay reads who they are, and the app collects the result with a one-time secret only it knows (like PKCE).
// The iPhone's native Apple sheet posts Apple's ID token straight to POST /v1/auth/apple; email codes: email.ts.
//
// 1. App:    POST /v1/auth/start { provider, challenge, returnTo, port | returnCode }  -> { flow, url }
//            challenge = base64url(SHA-256(verifier)); the app keeps verifier.
// 2. App opens url in the browser (Mac) or a sign-in sheet (iPhone).
// 3. Google -> GET /v1/auth/google/callback (Apple -> POST /v1/auth/apple/callback) -> the relay notes who signed in and
//    sends the browser back to the app on that device with a one-time code (same-device.ts). An app from before the
//    code gets a "Go back to the app" page (returnTo "page") or surfers://signed-in?flow=... (returnTo "app").
// 4. App:    POST /v1/auth/finish { flow, verifier, code, device }  -> 202 waiting, or the account, device and token.
//
// Linking another way in from Settings is the same browser flow, started and finished by a signed-in device:
// POST /v1/account/link/start, then POST /v1/account/link/finish { flow, verifier, code }.
// The iPhone's native Apple sheet links with POST /v1/account/link/apple { identityToken, nonce }.

import {
  type AccountRow,
  accountView,
  addDevice,
  type DeviceInput,
  type DeviceRow,
  deviceView,
  linkIdentity,
  loginsOf,
  pairNumber,
  parseDevice,
  placeOf,
  stateOf,
  tellRoom,
  unlinkProvider,
  upsertAccount,
  type Who,
} from './accounts';
import { findLink, linkCallback } from './google';
import { verifyJwt } from './jwt';
import { askToAllow } from './push';
import { backAddress, BAD_PORT, checkCode, endsWithCode, newCode, sameDeviceOnly, sendBack } from './same-device';
import { type Env, esc, fail, ipKey, json, now, page, randomId, rateLimit, readJson, sameString, sha256, sha256b64url } from './util';

const FLOW_TTL_MS = 10 * 60 * 1000;
/** Browser sign-ins one address (an IPv6 /64 counts as one) may start in 10 minutes. */
export const STARTS_PER_IP = 60;
const APP_RETURN = 'surfers://signed-in';
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const APPLE_AUTH = 'https://appleid.apple.com/auth/authorize';
export const APPLE_ISSUER = 'https://appleid.apple.com';
export const APPLE_KEYS = 'https://appleid.apple.com/auth/keys';

interface SignInRow {
  id: string;
  state: string;
  provider: string;
  challenge: string;
  /** Where the browser goes when it's done (same-device.ts), or "page" or "app" for an app from before the code. */
  return_to: string;
  return_hash: string | null;
  status: 'waiting' | 'done' | 'failed';
  provider_user_id: string | null;
  email: string | null;
  name: string | null;
  expires_at: number;
  /** Set when a signed-in device is linking this way in to its account (Settings), not signing in. */
  link_account: string | null;
}

/** The test sign-in skips Google. It needs ALLOW_TEST_SIGN_IN=1 AND a localhost or .test host, so a stray setting in production does nothing. */
export function testSignInAllowed(env: Env, req: Request): boolean {
  if (env.ALLOW_TEST_SIGN_IN !== '1') return false;
  const host = new URL(req.url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.test');
}

export function providers(env: Env, req: Request): string[] {
  const list: string[] = [];
  if (env.APPLE_BUNDLE_ID || env.APPLE_SERVICE_ID) list.push('apple');
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) list.push('google');
  if (env.EMAIL || env.RESEND_API_KEY || testSignInAllowed(env, req)) list.push('email');
  if (testSignInAllowed(env, req)) list.push('test');
  return list;
}

/** Providers that go through the browser (start, then finish). Email and the iPhone's native Apple sheet don't. */
function browserProviders(env: Env, req: Request): string[] {
  return providers(env, req).filter(p => p === 'google' || p === 'test' || (p === 'apple' && !!env.APPLE_SERVICE_ID));
}

export async function start(env: Env, req: Request): Promise<Response> {
  if (!(await rateLimit(env, `start:ip:${ipKey(req)}`, STARTS_PER_IP, FLOW_TTL_MS))) return fail(429, 'slow_down', 'Too many tries. Wait a few minutes.');
  return startFlow(env, req, null);
}

/** Settings, "Link": the same browser flow, for the signed-in device's account. */
export async function linkStart(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  return startFlow(env, req, me.account_id);
}

async function startFlow(env: Env, req: Request, linkAccount: string | null): Promise<Response> {
  const body = await readJson(req);
  if (!body) return fail(400, 'bad_request', 'Send JSON.');
  const provider = body.provider;
  if (typeof provider !== 'string' || !browserProviders(env, req).includes(provider)) {
    return fail(400, 'unknown_provider', `Sign in with one of: ${browserProviders(env, req).join(', ') || 'none set up'}.`);
  }
  const challenge = body.challenge;
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return fail(400, 'bad_challenge', 'challenge must be base64url(SHA-256(verifier)), 43 characters.');
  }
  const back = backAddress(body);
  if (back === 'bad_port') return fail(400, 'bad_port', BAD_PORT);
  if (!back && sameDeviceOnly(env)) {
    return fail(400, 'update_needed', linkAccount ? 'Update Surfers to link another way to sign in.' : 'Update Surfers to sign in this way, or use your email.');
  }
  const returnTo = back ?? (body.returnTo === 'app' ? 'app' : 'page');
  const t = now();
  await env.DB.prepare('DELETE FROM sign_ins WHERE expires_at < ?').bind(t).run();
  const flow = randomId();
  const state = randomId(24);
  await env.DB.prepare(
    "INSERT INTO sign_ins (id, state, provider, challenge, return_to, status, created_at, expires_at, link_account) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?)",
  )
    .bind(flow, state, provider, challenge, returnTo, t, t + FLOW_TTL_MS, linkAccount)
    .run();

  const origin = new URL(req.url).origin;
  let url: string;
  if (provider === 'google') {
    const u = new URL(GOOGLE_AUTH);
    u.searchParams.set('client_id', env.GOOGLE_CLIENT_ID!);
    u.searchParams.set('redirect_uri', `${origin}/v1/auth/google/callback`);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'openid email profile');
    u.searchParams.set('state', state);
    u.searchParams.set('prompt', 'select_account');
    url = u.toString();
  } else if (provider === 'apple') {
    // Apple posts the answer back as a form. The nonce ties its ID token to this sign-in.
    const u = new URL(APPLE_AUTH);
    u.searchParams.set('client_id', env.APPLE_SERVICE_ID!);
    u.searchParams.set('redirect_uri', `${origin}/v1/auth/apple/callback`);
    u.searchParams.set('response_type', 'code id_token');
    u.searchParams.set('response_mode', 'form_post');
    u.searchParams.set('scope', 'name email');
    u.searchParams.set('state', state);
    u.searchParams.set('nonce', await sha256b64url(state));
    url = u.toString();
  } else {
    url = `${origin}/v1/auth/test?state=${encodeURIComponent(state)}`;
  }
  return json({ flow, url, expiresAt: t + FLOW_TTL_MS });
}

async function findByState(env: Env, state: string | null): Promise<SignInRow | null> {
  if (!state) return null;
  const row = await env.DB.prepare('SELECT * FROM sign_ins WHERE state = ?').bind(state).first<SignInRow>();
  return row && row.status === 'waiting' && row.expires_at > now() ? row : null;
}

const expiredPage = () => page('Sign-in expired', '<h1>This sign-in link has expired</h1><p>Go back to Surfers and start again.</p>', 400);

/** Notes who signed in, once, and sends the browser back to the app. */
async function signInDone(env: Env, row: SignInRow, who: { id: string; email: string | null; name: string | null }): Promise<Response> {
  const back = endsWithCode(row.return_to) ? await newCode() : null;
  const did = await env.DB.prepare("UPDATE sign_ins SET status = 'done', provider_user_id = ?, email = ?, name = ?, return_hash = ? WHERE id = ? AND status = 'waiting'")
    .bind(who.id, who.email, who.name, back?.hash ?? null, row.id)
    .run();
  if (!did.meta.changes) return expiredPage();
  return back ? sendBack(row.return_to, row.id, back.code) : backFromLink(row, true);
}

async function signInFailed(env: Env, row: SignInRow): Promise<Response> {
  await env.DB.prepare("UPDATE sign_ins SET status = 'failed' WHERE id = ? AND status = 'waiting'").bind(row.id).run();
  return endsWithCode(row.return_to) ? sendBack(row.return_to, row.id, null) : backToApp(row, false);
}

/** For an app from before the one-time code. */
function backToApp(row: SignInRow, ok: boolean): Response {
  if (row.return_to === 'app') {
    return new Response(null, { status: 302, headers: { location: `${APP_RETURN}?flow=${encodeURIComponent(row.id)}${ok ? '' : '&error=1'}` } });
  }
  return ok
    ? page('Signed in', '<h1>You’re signed in</h1><p>Go back to Surfers. You can close this tab.</p>')
    : page('Sign-in stopped', '<h1>Sign-in didn’t finish</h1><p>Go back to Surfers and try again.</p>', 400);
}

/** The "You're signed in" page says "linked" for a link flow. */
function backFromLink(row: SignInRow, ok: boolean): Response {
  if (!row.link_account || row.return_to === 'app' || !ok) return backToApp(row, ok);
  return page('Linked', '<h1>Done</h1><p>Go back to Surfers to finish linking. You can close this tab.</p>');
}

/** Google sends the person here after they pick an account. */
export async function googleCallback(env: Env, req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const row = await findByState(env, q.get('state'));
  // The Gmail, Calendar and Drive connectors come back to this same address (google.ts).
  if (!row) {
    const link = await findLink(env, q.get('state'));
    if (link) return linkCallback(env, req, link);
  }
  if (!row || row.provider !== 'google') return expiredPage();
  const code = q.get('code');
  const who = code ? await exchangeGoogleCode(env, code, `${new URL(req.url).origin}/v1/auth/google/callback`) : null;
  return who ? signInDone(env, row, who) : signInFailed(env, row);
}

/** Apple posts here (form_post) after the person signs in on the web. Used by the Mac. */
export async function appleCallback(env: Env, req: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  const form = await req.formData().catch(() => null);
  const row = await findByState(env, String(form?.get('state') ?? '') || null);
  if (!row || row.provider !== 'apple') return expiredPage();
  const claims = await appleClaims(env, String(form?.get('id_token') ?? ''), [env.APPLE_SERVICE_ID ?? ''], fetcher);
  if (!claims || claims.nonce !== (await sha256b64url(row.state))) return signInFailed(env, row);
  return signInDone(env, row, { id: claims.sub, email: claims.email, name: appleName(form?.get('user')) });
}

/**
 * The iPhone's native Sign in with Apple: POST /v1/auth/apple { identityToken, nonce, name?, device }.
 * The phone asked Apple with SHA-256(nonce) in hex, and sends the raw nonce here, so a token can't be replayed.
 */
export async function appleNative(env: Env, req: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  if (!env.APPLE_BUNDLE_ID) return fail(400, 'unknown_provider', 'Sign in with Apple is not set up on this relay.');
  if (!(await rateLimit(env, `apple:ip:${ipKey(req)}`, 30, 10 * 60 * 1000))) return fail(429, 'slow_down', 'Too many tries. Wait a few minutes.');
  const body = await readJson(req);
  if (!body || typeof body.identityToken !== 'string' || typeof body.nonce !== 'string' || body.nonce.length < 16 || body.nonce.length > 128) {
    return fail(400, 'bad_request', 'Send { identityToken, nonce, name?, device }.');
  }
  const device = parseDevice(body.device);
  if (typeof device === 'string') return fail(400, 'bad_device', device);
  const claims = await appleClaims(env, body.identityToken, [env.APPLE_BUNDLE_ID], fetcher);
  const want = [...(await sha256(body.nonce))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (!claims || claims.nonce !== want) return fail(403, 'bad_token', 'Apple didn’t confirm this sign-in. Try again.');
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : null;
  return signedIn(env, req, { provider: 'apple', providerUserId: claims.sub, email: claims.email, name }, device);
}

/** Who an Apple ID token says signed in, once its signature and claims check out. */
export async function appleClaims(env: Env, token: string, audience: string[], fetcher: typeof fetch = fetch) {
  if (!token) return null;
  const c = await verifyJwt(token, { jwksUrl: APPLE_KEYS, issuer: APPLE_ISSUER, audience, fetcher }).catch(() => null);
  if (!c || typeof c.sub !== 'string') return null;
  // Apple sends email_verified as true or "true". Only a verified email links accounts.
  const verified = c.email_verified === true || c.email_verified === 'true';
  return { sub: c.sub, email: verified && typeof c.email === 'string' ? c.email.toLowerCase() : null, nonce: c.nonce };
}

/** Apple's web flow sends the name once, as JSON in the "user" field: { name: { firstName, lastName } }. */
function appleName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const n = (JSON.parse(v) as { name?: { firstName?: string; lastName?: string } }).name;
    const full = [n?.firstName, n?.lastName].filter(x => typeof x === 'string' && x.trim()).join(' ').trim();
    return full ? full.slice(0, 80) : null;
  } catch {
    return null;
  }
}

/**
 * Every way of signing in ends here: find or make the account, add the device, and tell the account's other devices.
 * A device that must be allowed first gets `status: "waiting_for_approval"` and the 2-digit number.
 */
export async function signedIn(env: Env, req: Request, who: Who, input: DeviceInput): Promise<Response> {
  const { account, created } = await upsertAccount(env, who);
  const added = await addDevice(env, account.id, input, placeOf(req));
  if (added === 'too_many_devices') return fail(409, 'too_many_devices', 'Remove a device from your account first.');
  await tellRoom(env, account.id);
  const waiting = stateOf(added.device) === 'waiting';
  const number = waiting ? await pairNumber(added.device.public_key) : undefined;
  if (waiting) await askToAllow(env, account.id, added.device, number!);
  return json({
    status: waiting ? 'waiting_for_approval' : 'signed_in',
    newAccount: created,
    token: added.token,
    account: accountView(account, await loginsOf(env, account.id)),
    device: deviceView(added.device),
    ...(waiting ? { number } : {}),
  });
}

/**
 * Swaps Google's one-time code for who signed in. The ID token comes straight from Google's token endpoint over
 * HTTPS, which Google's OpenID Connect docs say can be trusted without checking its signature.
 */
export async function exchangeGoogleCode(
  env: Env,
  code: string,
  redirectUri: string,
  fetcher: typeof fetch = fetch,
): Promise<{ id: string; email: string | null; name: string | null } | null> {
  const res = await fetcher(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID ?? '',
      client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { id_token?: string } | null;
  return parseGoogleIdToken(body?.id_token, env.GOOGLE_CLIENT_ID ?? '');
}

export function parseGoogleIdToken(idToken: string | undefined, clientId: string) {
  const part = idToken?.split('.')[1];
  if (!part) return null;
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4)));
  } catch {
    return null;
  }
  const issOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
  const audOk = claims.aud === clientId;
  const fresh = typeof claims.exp === 'number' && claims.exp * 1000 > now();
  if (!issOk || !audOk || !fresh || typeof claims.sub !== 'string') return null;
  return {
    id: claims.sub,
    email: claims.email_verified === true && typeof claims.email === 'string' ? claims.email : null,
    name: typeof claims.name === 'string' ? claims.name : null,
  };
}

/** Test sign-in: a page that signs you in as whoever you type. Local and tests only (see testSignInAllowed). */
export async function testPage(env: Env, req: Request): Promise<Response> {
  if (!testSignInAllowed(env, req)) return fail(404, 'not_found');
  const url = new URL(req.url);
  const row = await findByState(env, url.searchParams.get('state'));
  if (!row || row.provider !== 'test') return expiredPage();
  const email = url.searchParams.get('email');
  if (!email) {
    return page(
      'Test sign-in',
      `<h1>Test sign-in</h1><p>Only on this computer. Type any email to sign in as that person.</p>
<form method="get" action="/v1/auth/test"><input type="hidden" name="state" value="${esc(row.state)}">
<input name="email" type="email" required placeholder="you@example.com" autofocus> <button>Sign in</button></form>`,
    );
  }
  return signInDone(env, row, { id: `test:${email.toLowerCase()}`, email: email.toLowerCase(), name: email.split('@')[0] ?? null });
}

/** The answer to a finish call that can't have the result (still waiting, or a wrong code). Null: it's used up now. */
async function notYet(env: Env, row: SignInRow, code: unknown): Promise<Response | null> {
  const may = row.status === 'done' ? await checkCode(row, code) : row.status === 'waiting' ? 'waiting' : 'ok';
  if (may === 'waiting') return json({ status: 'waiting' }, 202);
  if (may === 'wrong') return fail(403, 'wrong_code');
  // Used once, done or failed.
  const took = await env.DB.prepare('DELETE FROM sign_ins WHERE id = ?').bind(row.id).run();
  return took.meta.changes ? null : fail(410, 'expired', 'This sign-in expired. Start again.');
}

/** The app collects the sign-in with its verifier and the browser's code, and registers itself as a device. */
export async function finish(env: Env, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body || typeof body.flow !== 'string' || typeof body.verifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(body.verifier)) {
    return fail(400, 'bad_request', 'Send { flow, verifier, code, device }. verifier is 43 to 128 base64url characters.');
  }
  const device = parseDevice(body.device);
  if (typeof device === 'string') return fail(400, 'bad_device', device);
  const row = await env.DB.prepare('SELECT * FROM sign_ins WHERE id = ?').bind(body.flow).first<SignInRow>();
  // A link flow only adds a way in to the account that started it; it never signs a new device in.
  if (!row || row.expires_at < now() || row.link_account) return fail(410, 'expired', 'This sign-in expired. Start again.');
  if (!sameString(await sha256b64url(body.verifier), row.challenge)) return fail(403, 'wrong_verifier');
  const early = await notYet(env, row, body.code);
  if (early) return early;
  if (row.status === 'failed' || !row.provider_user_id) return fail(400, 'sign_in_failed', 'Sign-in didn’t finish. Try again.');

  return signedIn(env, req, { provider: row.provider, providerUserId: row.provider_user_id, email: row.email, name: row.name }, device);
}

/** Settings, "Link": collects a link flow the same way, then adds that way in to this device's account. */
export async function linkFinish(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body || typeof body.flow !== 'string' || typeof body.verifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(body.verifier)) {
    return fail(400, 'bad_request', 'Send { flow, verifier, code }. verifier is 43 to 128 base64url characters.');
  }
  const row = await env.DB.prepare('SELECT * FROM sign_ins WHERE id = ?').bind(body.flow).first<SignInRow>();
  if (!row || row.expires_at < now() || row.link_account !== me.account_id) return fail(410, 'expired', 'This link expired. Start again.');
  if (!sameString(await sha256b64url(body.verifier), row.challenge)) return fail(403, 'wrong_verifier');
  const early = await notYet(env, row, body.code);
  if (early) return early;
  if (row.status === 'failed' || !row.provider_user_id) return fail(400, 'link_failed', 'Linking didn’t finish. Try again.');
  // The local test sign-in stands in for Google (testSignInAllowed: localhost and *.test only).
  const provider = row.provider === 'test' ? 'google' : row.provider;
  return linked(env, me, { provider, providerUserId: row.provider_user_id, email: row.email, name: row.name });
}

/** The iPhone's native Apple sheet, linking: POST /v1/account/link/apple { identityToken, nonce }. */
export async function linkApple(env: Env, me: DeviceRow, req: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  if (!env.APPLE_BUNDLE_ID) return fail(400, 'unknown_provider', 'Sign in with Apple is not set up on this relay.');
  const body = await readJson(req);
  if (!body || typeof body.identityToken !== 'string' || typeof body.nonce !== 'string' || body.nonce.length < 16 || body.nonce.length > 128) {
    return fail(400, 'bad_request', 'Send { identityToken, nonce }.');
  }
  const claims = await appleClaims(env, body.identityToken, [env.APPLE_BUNDLE_ID], fetcher);
  const want = [...(await sha256(body.nonce))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (!claims || claims.nonce !== want) return fail(403, 'bad_token', 'Apple didn’t confirm this. Try again.');
  return linked(env, me, { provider: 'apple', providerUserId: claims.sub, email: claims.email, name: null });
}

const PROVIDER_NAME: Record<string, string> = { apple: 'Apple ID', google: 'Google account', email: 'email' };

async function linked(env: Env, me: DeviceRow, who: Who): Promise<Response> {
  const result = await linkIdentity(env, me.account_id, who);
  if (result === 'taken') {
    // 409, never 401: the apps treat any 401 as this device being signed out.
    const what = who.email ? `${who.email} already has its own Surfers account.` : `That ${PROVIDER_NAME[who.provider] ?? 'account'} already has its own Surfers account.`;
    return json({ error: 'taken', provider: who.provider, email: who.email, message: `${what} Pick another, or sign in with it and delete that account first.` }, 409);
  }
  await tellRoom(env, me.account_id);
  return accountAnswer(env, me.account_id);
}

/** Settings, "Remove": DELETE /v1/account/logins/:provider. */
export async function unlink(env: Env, me: DeviceRow, provider: string): Promise<Response> {
  const result = await unlinkProvider(env, me.account_id, provider);
  if (result === 'not_linked') return fail(404, 'not_linked', 'That way in isn’t on your account.');
  if (result === 'last') return fail(409, 'last_login', 'This is your only way to sign in. Link another one first.');
  await tellRoom(env, me.account_id);
  return accountAnswer(env, me.account_id);
}

async function accountAnswer(env: Env, accountId: string): Promise<Response> {
  const account = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first<AccountRow>();
  if (!account) return fail(404, 'no_account');
  return json({ account: accountView(account, await loginsOf(env, accountId)) });
}
