import { type Env, fromB64url, now, randomId, sameString, sha256b64url, today } from './util';

export const DEVICE_KINDS = ['mac', 'iphone', 'computer', 'viewer'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
/** More than this many devices on one account is refused. */
export const MAX_DEVICES = 20;
/** last_seen_at is written at most this often per device, to keep writes down. */
const SEEN_EVERY_MS = 60 * 60 * 1000;
/** A device waiting to be allowed is dropped after this long; it signs in again to ask again. */
export const WAIT_MS = 30 * 60 * 1000;
/** Without your other device: how long the others have to say no before the device is in (wait.ts). */
export const LONG_WAIT_MS = 24 * 60 * 60 * 1000;
/** Once that is over, the device has this long to come back and get in. After that it signs in and asks again. */
export const LET_IN_FOR_MS = 7 * 24 * 60 * 60 * 1000;

export interface DeviceInput {
  name: string;
  kind: DeviceKind;
  publicKey: string;
  /** "MacBook Air", "iPhone Air". Optional. */
  model?: string;
  appVersion?: string;
  osVersion?: string;
}

export interface DeviceRow {
  id: string;
  account_id: string;
  name: string;
  kind: DeviceKind;
  public_key: string;
  token_hash: string;
  approved_at: number | null;
  created_at: number;
  last_seen_at: number | null;
  /** The phone's APNs token (PUT /v1/push). Never sent to other devices. */
  push_token?: string | null;
  push_env?: 'sandbox' | 'production' | null;
  model?: string | null;
  app_version?: string | null;
  os_version?: string | null;
  ais?: string | null;
  place?: string | null;
  denied_at?: number | null;
  /** It asked to get in without your other device: when it's in if nobody says no. */
  wait_until?: number | null;
  /** It got in that way, nobody having answered. */
  let_in_at?: number | null;
}

/** approved: in. waiting: asked to join, not answered yet. denied: another device said no. */
export type DeviceState = 'approved' | 'waiting' | 'denied';
export const stateOf = (d: DeviceRow): DeviceState => (d.approved_at ? 'approved' : d.denied_at ? 'denied' : 'waiting');
/** A waiting device's request has run out: nobody answered, or it never came back after its long wait. */
export const waitIsOver = (d: DeviceRow, t = now()) => (d.wait_until ? d.wait_until + LET_IN_FOR_MS : d.created_at + WAIT_MS) < t;
/** The same in SQL, for a device that isn't in: bind the time. */
export const WAIT_IS_OVER = `COALESCE(wait_until + ${LET_IN_FOR_MS}, created_at + ${WAIT_MS}) < ?`;

export interface AccountRow {
  id: string;
  provider: string;
  provider_user_id: string;
  email: string | null;
  name: string | null;
  created_at: number;
}

/** Checks what a device sends about itself. The public key is a raw 32-byte X25519 key, base64url. */
export function parseDevice(v: unknown): DeviceInput | string {
  if (!v || typeof v !== 'object') return 'device is missing';
  const d = v as Record<string, unknown>;
  const name = typeof d.name === 'string' ? d.name.trim() : '';
  if (!name || name.length > 80) return 'device.name must be 1 to 80 characters';
  if (typeof d.kind !== 'string' || !(DEVICE_KINDS as readonly string[]).includes(d.kind)) {
    return `device.kind must be one of ${DEVICE_KINDS.join(', ')}`;
  }
  const key = typeof d.publicKey === 'string' ? fromB64url(d.publicKey) : null;
  if (!key || key.length !== 32) return 'device.publicKey must be a 32-byte key, base64url';
  const out: DeviceInput = { name, kind: d.kind as DeviceKind, publicKey: d.publicKey as string };
  for (const [field, max] of [['model', 60], ['appVersion', 40], ['osVersion', 40]] as const) {
    const v = d[field];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || !v.trim() || v.length > max) return `device.${field} must be 1 to ${max} characters`;
    out[field] = v.trim();
  }
  return out;
}

/**
 * The 2-digit number both screens show while a device waits: the first two bytes of SHA-256 of its raw public key,
 * big-endian, mod 100. The approving device works it out from the key itself. It helps tell two requests apart and
 * spot one you didn't make. It does not prove the key is the right one: whoever picks the key (this relay included)
 * can try about 100 keys until one shows the number they want.
 */
export async function pairNumber(publicKey: string): Promise<string> {
  const raw = fromB64url(publicKey) ?? new Uint8Array();
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  return String(((h[0]! << 8) | h[1]!) % 100).padStart(2, '0');
}

/** "Austin, US" or "Singapore", from Cloudflare's guess at where the request came from. */
export function placeOf(req: Request): string | null {
  const cf = (req as Request & { cf?: { city?: string; country?: string } }).cf;
  const city = typeof cf?.city === 'string' ? cf.city : '';
  const country = typeof cf?.country === 'string' ? cf.country : '';
  if (city && country && city !== country) return `${city}, ${country}`.slice(0, 80);
  return (city || country || null)?.slice(0, 80) ?? null;
}

export interface Who {
  provider: string;
  providerUserId: string;
  /** Only an email the provider verified. Accounts link through it. */
  email: string | null;
  name: string | null;
}

/**
 * Finds the account for this sign-in, or makes it. `created` tells a sign-up from a sign-in.
 * The same way of signing in finds its account; a new way with a verified email someone already used joins that
 * account. Apple's Hide My Email addresses match nothing else, so they get their own account.
 */
export async function upsertAccount(env: Env, who: Who): Promise<{ account: AccountRow; created: boolean }> {
  const email = who.email?.trim().toLowerCase() || null;
  const t = now();
  const known = await env.DB.prepare('SELECT account_id FROM identities WHERE provider = ? AND subject = ?')
    .bind(who.provider, who.providerUserId)
    .first<{ account_id: string }>();
  let accountId = known?.account_id;
  if (accountId) {
    await env.DB.prepare('UPDATE identities SET email = ? WHERE provider = ? AND subject = ?').bind(email, who.provider, who.providerUserId).run();
  } else if (email) {
    accountId = (
      await env.DB.prepare('SELECT account_id FROM identities WHERE email = ? ORDER BY created_at LIMIT 1').bind(email).first<{ account_id: string }>()
    )?.account_id;
    if (accountId) {
      await env.DB.prepare('INSERT OR IGNORE INTO identities (provider, subject, account_id, email, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(who.provider, who.providerUserId, accountId, email, t)
        .run();
    }
  }
  if (accountId) {
    const found = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first<AccountRow>();
    if (found) {
      // Keep the email current; keep a name once there is one (Apple sends it only the first time).
      const next = { email: found.email ?? email, name: who.name ?? found.name };
      if (found.provider === who.provider && found.provider_user_id === who.providerUserId) next.email = email ?? found.email;
      await env.DB.prepare('UPDATE accounts SET email = ?, name = ? WHERE id = ?').bind(next.email, next.name, found.id).run();
      return { account: { ...found, ...next }, created: false };
    }
  }

  const account: AccountRow = { id: randomId(), provider: who.provider, provider_user_id: who.providerUserId, email, name: who.name, created_at: t };
  // INSERT OR IGNORE, then read back: two sign-ups racing end on one account.
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO accounts (id, provider, provider_user_id, email, name, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(
      account.id,
      account.provider,
      account.provider_user_id,
      account.email,
      account.name,
      account.created_at,
    ),
    env.DB.prepare(
      'INSERT OR IGNORE INTO identities (provider, subject, account_id, email, created_at) SELECT ?, ?, id, ?, ? FROM accounts WHERE provider = ? AND provider_user_id = ?',
    ).bind(who.provider, who.providerUserId, email, t, who.provider, who.providerUserId),
  ]);
  const row = await env.DB.prepare('SELECT * FROM accounts WHERE provider = ? AND provider_user_id = ?')
    .bind(who.provider, who.providerUserId)
    .first<AccountRow>();
  return { account: row!, created: row!.id === account.id };
}

/** One way into an account: the provider and the email it verified (null for Hide My Email-less Apple, say). */
export interface Login {
  provider: string;
  email: string | null;
}

/** The ways this account can sign in, oldest first. */
export async function loginsOf(env: Env, accountId: string): Promise<Login[]> {
  const rows = await env.DB.prepare('SELECT provider, email FROM identities WHERE account_id = ? ORDER BY created_at').bind(accountId).all<Login>();
  return rows.results.map(r => ({ provider: r.provider, email: r.email ?? null }));
}

/**
 * Settings, "Link": adds a way in to an account that's signed in, whatever its email. A way in that already has its
 * own account is never merged ('taken'); one already on this account is fine as it is.
 */
export async function linkIdentity(env: Env, accountId: string, who: Who): Promise<'linked' | 'taken'> {
  const email = who.email?.trim().toLowerCase() || null;
  const known = await env.DB.prepare('SELECT account_id FROM identities WHERE provider = ? AND subject = ?')
    .bind(who.provider, who.providerUserId)
    .first<{ account_id: string }>();
  if (known) return known.account_id === accountId ? 'linked' : 'taken';
  const owner = await env.DB.prepare('SELECT id FROM accounts WHERE provider = ? AND provider_user_id = ?')
    .bind(who.provider, who.providerUserId)
    .first<{ id: string }>();
  if (owner && owner.id !== accountId) return 'taken';
  await env.DB.prepare('INSERT OR IGNORE INTO identities (provider, subject, account_id, email, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(who.provider, who.providerUserId, accountId, email, now())
    .run();
  await env.DB.prepare('UPDATE accounts SET email = COALESCE(email, ?), name = COALESCE(name, ?) WHERE id = ?').bind(email, who.name, accountId).run();
  return 'linked';
}

/**
 * Settings, "Remove": takes one provider off the account. Never the last one, so nobody locks themselves out.
 * When it was the way the account was made, the account row points at a way that stays, or the next sign-in with
 * the removed one would quietly find the account again.
 */
export async function unlinkProvider(env: Env, accountId: string, provider: string): Promise<'removed' | 'not_linked' | 'last'> {
  const logins = await env.DB.prepare('SELECT provider, subject FROM identities WHERE account_id = ? ORDER BY created_at')
    .bind(accountId)
    .all<{ provider: string; subject: string }>();
  const keep = logins.results.filter(l => l.provider !== provider);
  if (keep.length === logins.results.length) return 'not_linked';
  if (!keep.length) return 'last';
  const stmts = [env.DB.prepare('DELETE FROM identities WHERE account_id = ? AND provider = ?').bind(accountId, provider)];
  stmts.push(
    env.DB.prepare('UPDATE accounts SET provider = ?, provider_user_id = ? WHERE id = ? AND provider = ?').bind(keep[0]!.provider, keep[0]!.subject, accountId, provider),
  );
  await env.DB.batch(stmts);
  return 'removed';
}

/**
 * Adds a device and returns its token once. The first device of an account is in at once. With DEVICE_APPROVAL on,
 * every later one waits until a device already in allows it; until then its token only reaches GET /v1/me.
 */
export async function addDevice(
  env: Env,
  accountId: string,
  input: DeviceInput,
  place: string | null = null,
  /** Already allowed by a device that's in (a join code it made), so it never waits. */
  allowed = false,
): Promise<{ device: DeviceRow; token: string } | 'too_many_devices'> {
  const t = now();
  await env.DB.prepare('DELETE FROM devices WHERE account_id = ? AND approved_at IS NULL AND ' + WAIT_IS_OVER).bind(accountId, t).run();
  const count = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(approved_at IS NOT NULL) AS approved FROM devices WHERE account_id = ?')
    .bind(accountId)
    .first<{ n: number; approved: number | null }>();
  if ((count?.n ?? 0) >= MAX_DEVICES) return 'too_many_devices';
  const waits = !allowed && env.DEVICE_APPROVAL === '1' && (count?.approved ?? 0) > 0;
  const id = randomId();
  const secret = randomId(32);
  const device: DeviceRow = {
    id,
    account_id: accountId,
    name: input.name,
    kind: input.kind,
    public_key: input.publicKey,
    token_hash: await sha256b64url(secret),
    approved_at: waits ? null : t,
    created_at: t,
    last_seen_at: t,
    model: input.model ?? null,
    app_version: input.appVersion ?? null,
    os_version: input.osVersion ?? null,
    place,
  };
  await env.DB.prepare(
    'INSERT INTO devices (id, account_id, name, kind, public_key, token_hash, approved_at, created_at, last_seen_at, model, app_version, os_version, place) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      device.id,
      device.account_id,
      device.name,
      device.kind,
      device.public_key,
      device.token_hash,
      device.approved_at,
      device.created_at,
      device.last_seen_at,
      device.model,
      device.app_version,
      device.os_version,
      device.place,
    )
    .run();
  if (!waits) await markActive(env, accountId);
  return { device, token: `${id}.${secret}` };
}

/** Notes that the account used Surfers today. */
export async function markActive(env: Env, accountId: string): Promise<void> {
  await env.DB.prepare('INSERT OR IGNORE INTO active_days (account_id, day) VALUES (?, ?)').bind(accountId, today()).run();
}

/** Reads `Authorization: Bearer <deviceId>.<secret>`. Null when missing, wrong or removed. */
export async function authDevice(env: Env, req: Request): Promise<DeviceRow | null> {
  const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(req.headers.get('authorization') ?? '');
  if (!m) return null;
  const device = await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(m[1]).first<DeviceRow>();
  if (!device || !sameString(device.token_hash, await sha256b64url(m[2]!))) return null;
  const t = now();
  if (!device.last_seen_at || t - device.last_seen_at > SEEN_EVERY_MS) {
    await env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').bind(t, device.id).run();
    if (device.approved_at && (!device.last_seen_at || today(device.last_seen_at) !== today(t))) await markActive(env, device.account_id);
    device.last_seen_at = t;
  }
  return device;
}

export function deviceView(d: DeviceRow) {
  return {
    id: d.id,
    name: d.name,
    kind: d.kind,
    publicKey: d.public_key,
    createdAt: d.created_at,
    lastSeenAt: d.last_seen_at,
    /** Signed up for notifications. The token itself stays here. */
    push: !!d.push_token,
    state: stateOf(d),
    model: d.model ?? null,
    appVersion: d.app_version ?? null,
    osVersion: d.os_version ?? null,
    place: d.place ?? null,
    waitUntil: stateOf(d) === 'waiting' ? d.wait_until ?? null : null,
    letInAt: d.let_in_at ?? null,
  };
}

export function accountView(a: AccountRow, logins: Login[] = []) {
  const methods = [...new Set(logins.map(l => l.provider))].sort();
  return { id: a.id, email: a.email, name: a.name, createdAt: a.created_at, methods, logins };
}

/** Tells the account's room that its device list changed, and optionally drops one device's connection ("*": all). */
export async function tellRoom(env: Env, accountId: string, what: { kick?: string } = {}): Promise<void> {
  const room = env.ROOMS.get(env.ROOMS.idFromName(accountId));
  const url = new URL('https://room/notify');
  if (what.kick) url.searchParams.set('kick', what.kick);
  await room.fetch(url, { method: 'POST' });
}
