// iPhone notifications. The app's APNs key lives here, as relay secrets, and never ships in an app.
// The Mac seals each notification for the phone (the same keys as the room), so this only passes along a
// sealed blob with a generic fallback line. Contract: docs/relay-api.md, "Notifications".

import { type DeviceRow, tellRoom } from './accounts';
import { type Env, b64url, fail, json, now, readJson } from './util';

export const APNS_HOSTS = { sandbox: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' } as const;
/** The iPhone app's bundle id (ios/project.yml). APNS_TOPIC overrides it. */
export const DEFAULT_TOPIC = 'com.heysurfers.ios';
/** Shown if the phone can't open the sealed part in time. The relay never knows more than this. */
export const FALLBACK = { title: 'Surfers', body: 'Open to see what’s new.' };
/** APNs takes 4 KB; the sealed part must leave room for the rest. */
const MAX_SEALED = 3000;
/** Apple wants a fresh provider token no more than every 20 minutes and refuses one older than an hour. */
const JWT_FOR_MS = 40 * 60 * 1000;

type PushEnv = 'sandbox' | 'production';

/** PUT /v1/push: this device's APNs token. Registering again replaces it. */
export async function setToken(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = await readJson(req);
  const token = typeof body?.token === 'string' ? body.token.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64,200}$/.test(token)) return fail(400, 'bad_token', 'token must be the APNs device token in hex');
  const environment = body?.environment;
  if (environment !== 'sandbox' && environment !== 'production') return fail(400, 'bad_environment', 'environment must be "sandbox" or "production"');
  // One phone per token: a token that moved to a fresh install is taken off the old device row.
  await env.DB.prepare('UPDATE devices SET push_token = NULL, push_env = NULL WHERE push_token = ? AND id != ?').bind(token, me.id).run();
  await env.DB.prepare('UPDATE devices SET push_token = ?, push_env = ? WHERE id = ?').bind(token, environment, me.id).run();
  await tellRoom(env, me.account_id);
  return new Response(null, { status: 204 });
}

/** DELETE /v1/push: stop notifications to this device. */
export async function clearToken(env: Env, me: DeviceRow): Promise<Response> {
  await env.DB.prepare('UPDATE devices SET push_token = NULL, push_env = NULL WHERE id = ?').bind(me.id).run();
  await tellRoom(env, me.account_id);
  return new Response(null, { status: 204 });
}

export interface PushInput {
  to: string;
  /** alert: shown (the phone's notification service extension opens it). clear: silent, takes notifications back. */
  type: 'alert' | 'clear';
  /** The id the Mac sealed with, so the phone can open it. */
  id: string;
  sealed: string;
  badge: number;
  /** Replaces an earlier alert with the same value. Opaque. */
  collapseId?: string;
}

export function parsePush(v: Record<string, unknown> | null): PushInput | string {
  if (!v) return 'body must be JSON';
  const { to, type, id, sealed, badge, collapseId } = v;
  if (typeof to !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(to)) return 'to must be a device id';
  if (type !== 'alert' && type !== 'clear') return 'type must be "alert" or "clear"';
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return 'id must be 1 to 64 letters, digits, - or _';
  if (typeof sealed !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sealed) || sealed.length > MAX_SEALED) return `sealed must be base64url, at most ${MAX_SEALED} characters`;
  if (typeof badge !== 'number' || !Number.isInteger(badge) || badge < 0 || badge > 9999) return 'badge must be a whole number from 0';
  if (collapseId !== undefined && (typeof collapseId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(collapseId))) return 'collapseId must be 1 to 64 letters, digits, - or _';
  return { to, type, id, sealed, badge, collapseId: collapseId as string | undefined };
}

/** What goes to Apple. The phone's extension swaps the fallback for the sealed text. */
export function apnsPayload(from: string, p: PushInput) {
  // Under "surfers": the iPhone app reads it, or "ao" from before the rename, so the phone updates before the relay.
  const surfers = { from, id: p.id, sealed: p.sealed };
  if (p.type === 'clear') return { aps: { 'content-available': 1, badge: p.badge }, surfers };
  return { aps: { alert: FALLBACK, sound: 'default', badge: p.badge, 'mutable-content': 1 }, surfers };
}

export function apnsHeaders(p: PushInput, jwt: string, topic: string): Record<string, string> {
  return {
    authorization: `bearer ${jwt}`,
    'apns-topic': topic,
    'apns-push-type': p.type === 'clear' ? 'background' : 'alert',
    'apns-priority': p.type === 'clear' ? '5' : '10',
    ...(p.type === 'alert' && p.collapseId ? { 'apns-collapse-id': p.collapseId } : {}),
    'content-type': 'application/json',
  };
}

/** The .p8 key as WebCrypto wants it: the PEM's base64 body, PKCS #8. */
async function importKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

/** The provider token: { alg: ES256, kid } and { iss: team, iat }. WebCrypto's ECDSA signature is already raw r|s. */
export async function apnsJwt(pem: string, keyId: string, teamId: string, at = now()): Promise<string> {
  const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const head = part({ alg: 'ES256', kid: keyId }) + '.' + part({ iss: teamId, iat: Math.floor(at / 1000) });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await importKey(pem), new TextEncoder().encode(head));
  return head + '.' + b64url(new Uint8Array(sig));
}

let cached: { jwt: string; at: number; keyId: string } | null = null;
async function providerToken(env: Env, fresh = false): Promise<string> {
  const t = now();
  if (fresh || !cached || cached.keyId !== env.APNS_KEY_ID || t - cached.at > JWT_FOR_MS) {
    cached = { jwt: await apnsJwt(env.APNS_KEY!, env.APNS_KEY_ID!, env.APNS_TEAM_ID!, t), at: t, keyId: env.APNS_KEY_ID! };
  }
  return cached.jwt;
}

/** POST /v1/push/send: one sealed notification from a device to another device of the same account. */
export async function send(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  if (!env.APNS_KEY || !env.APNS_KEY_ID || !env.APNS_TEAM_ID) return fail(503, 'push_not_set_up', 'This relay has no APNs key yet.');
  const p = parsePush(await readJson(req));
  if (typeof p === 'string') return fail(400, 'bad_push', p);
  const target = await env.DB.prepare('SELECT id, push_token, push_env FROM devices WHERE id = ? AND account_id = ?')
    .bind(p.to, me.account_id)
    .first<{ id: string; push_token: string | null; push_env: PushEnv | null }>();
  if (!target) return fail(404, 'no_such_device');
  if (!target.push_token || !target.push_env) return fail(410, 'no_push_token', 'That device has not signed up for notifications.');
  const r = await deliver(env, target as Target, JSON.stringify(apnsPayload(me.id, p)), jwt => apnsHeaders(p, jwt, env.APNS_TOPIC || DEFAULT_TOPIC));
  if (r.ok) return json({ sent: true });
  if (r.gone) {
    await tellRoom(env, me.account_id);
    return fail(410, 'no_push_token', 'Apple says that device token is gone.');
  }
  return fail(502, 'apns_refused', r.reason);
}

interface Target {
  id: string;
  push_token: string;
  push_env: PushEnv;
}

/** Posts one notification to Apple. Forgets the token when Apple says it is gone. */
async function deliver(env: Env, target: Target, body: string, headers: (jwt: string) => Record<string, string>) {
  const url = `${APNS_HOSTS[target.push_env]}/3/device/${target.push_token}`;
  const post = async (fresh = false) => fetch(url, { method: 'POST', headers: headers(await providerToken(env, fresh)), body });
  let res = await post();
  let reason = res.ok ? '' : await reasonOf(res);
  // A sleep or clock change made the token old: sign a new one and try once more.
  if (res.status === 403 && reason === 'ExpiredProviderToken') {
    res = await post(true);
    reason = res.ok ? '' : await reasonOf(res);
  }
  if (res.ok) return { ok: true, gone: false, reason: '' };
  // The app was deleted or the token is no good: forget it until the phone signs up again.
  if (res.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
    await env.DB.prepare('UPDATE devices SET push_token = NULL, push_env = NULL WHERE id = ? AND push_token = ?').bind(target.id, target.push_token).run();
    return { ok: false, gone: true, reason };
  }
  console.error('apns refused', res.status, reason);
  return { ok: false, gone: false, reason: reason || `APNs answered ${res.status}` };
}

/** "Mac", "PC", "iPhone" or "computer": a desktop joins as kind 'mac' on Windows too, and the system it reported says which. */
export function deviceWord(device: { kind: string; os_version?: string | null }): string {
  if (device.kind === 'iphone') return 'iPhone';
  if (device.kind !== 'mac' && device.kind !== 'viewer') return 'computer';
  const os = (device.os_version || '').toLowerCase();
  return os.startsWith('windows') ? 'PC' : os.startsWith('mac') ? 'Mac' : 'computer';
}

/**
 * Tells the account's phones that a new device wants to join. Written by the relay itself (it already knows the
 * device's name), so it is not sealed and needs no notification extension. Best effort: a failure is only logged.
 */
export async function askToAllow(env: Env, accountId: string, device: DeviceRow, number: string): Promise<void> {
  await tellPhones(env, accountId, approvalPayload(device, deviceWord(device), number), `allow-${device.id}`);
}

/** One plain alert to every phone that is in, except `but`. The same collapse id replaces the one before. */
export async function tellPhones(env: Env, accountId: string, payload: object, collapse: string, but = ''): Promise<void> {
  if (!env.APNS_KEY || !env.APNS_KEY_ID || !env.APNS_TEAM_ID) return;
  const phones = await env.DB.prepare(
    'SELECT id, push_token, push_env FROM devices WHERE account_id = ? AND id != ? AND approved_at IS NOT NULL AND push_token IS NOT NULL AND push_env IS NOT NULL',
  )
    .bind(accountId, but)
    .all<Target>();
  const body = JSON.stringify(payload);
  const topic = env.APNS_TOPIC || DEFAULT_TOPIC;
  for (const phone of phones.results) {
    try {
      await deliver(env, phone, body, jwt => ({
        authorization: `bearer ${jwt}`,
        'apns-topic': topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-collapse-id': collapse.slice(0, 64),
        'content-type': 'application/json',
      }));
    } catch (err) {
      console.error('approval push failed', err);
    }
  }
}

export function approvalPayload(device: DeviceRow, what: string, number: string) {
  const near = device.place ? ` near ${device.place}` : '';
  return {
    aps: { alert: { title: `Allow this ${what}?`, body: `“${device.name}”${near} wants to join your Surfers account. Check the number is ${number}.` }, sound: 'default', category: 'ALLOW_DEVICE' },
    surfers: { allow: device.id },
  };
}

async function reasonOf(res: Response): Promise<string> {
  try {
    return String(((await res.json()) as { reason?: string }).reason || '');
  } catch {
    return '';
  }
}
