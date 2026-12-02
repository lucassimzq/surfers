// One-time pairing codes for connecting a remote computer (BYO VPS or Surfers Cloud) to an account.
// An approved device asks POST /v1/pair for a short-lived 6-digit code ("849-201"); the remote
// surfers-node claims it once with POST /v1/pair/claim and its X25519 public key.

import { accountView, addDevice, type AccountRow, type DeviceRow, deviceView, methodsOf, pairNumber, parseDevice, placeOf, stateOf, tellRoom } from './accounts';
import { type Env, fail, json, now, rateLimit, readJson, sha256b64url } from './util';

export const PAIR_MS = 10 * 60 * 1000;
const MAX_ACTIVE_PAIRS = 5;

interface PairRow {
  code_hash: string;
  account_id: string;
  name: string | null;
  created_by: string;
  created_at: number;
  expires_at: number;
}

/** 6-digit numeric code formatted as "849-201" using unbiased random bytes. */
function generateCode(): string {
  const buf = crypto.getRandomValues(new Uint32Array(1));
  const n = buf[0]! % 1_000_000;
  const s = String(n).padStart(6, '0');
  return `${s.slice(0, 3)}-${s.slice(3)}`;
}

/** Strips spaces/dashes and validates a 6-digit pairing code. */
function cleanCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** POST /v1/pair { name? }: mints a single-use 10-minute code for pairing a remote computer. */
export async function createPair(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = (await readJson(req)) || {};
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  if (rawName.length > 80) return fail(400, 'bad_name', 'Name must be 80 characters or fewer.');
  const name = rawName || null;

  const t = now();
  await env.DB.prepare('DELETE FROM computer_pairs WHERE expires_at <= ?').bind(t).run();
  const active = await env.DB.prepare('SELECT COUNT(*) AS n FROM computer_pairs WHERE account_id = ?').bind(me.account_id).first<{ n: number }>();
  if ((active?.n ?? 0) >= MAX_ACTIVE_PAIRS) {
    // Drop the oldest unused code for this account so the owner is never stuck waiting 10 minutes.
    await env.DB.prepare(
      'DELETE FROM computer_pairs WHERE code_hash IN (SELECT code_hash FROM computer_pairs WHERE account_id = ? ORDER BY created_at ASC LIMIT 1)',
    )
      .bind(me.account_id)
      .run();
  }

  const code = generateCode();
  const codeHash = await sha256b64url(code.replace('-', ''));
  const expiresAt = t + PAIR_MS;
  await env.DB.prepare('INSERT INTO computer_pairs (code_hash, account_id, name, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(codeHash, me.account_id, name, me.id, t, expiresAt)
    .run();

  return json({ code, expiresAt });
}

/** POST /v1/pair/claim { code, device }: called by surfers-node on a VPS to join the account as kind 'computer'. */
export async function claimPair(env: Env, req: Request): Promise<Response> {
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await rateLimit(env, `pair:ip:${ip}`, 20, 60 * 60 * 1000))) {
    return fail(429, 'slow_down', 'Too many pairing attempts. Try again later.');
  }

  const body = await readJson(req);
  if (!body) return fail(400, 'bad_request', 'Send JSON.');
  const digits = cleanCode(body.code);
  if (!digits) return fail(400, 'bad_code', 'Give the 6-digit pairing code.');

  const parsed = parseDevice(body.device);
  if (typeof parsed === 'string') return fail(400, 'bad_device', parsed);
  if (parsed.kind !== 'computer') return fail(400, 'bad_device', 'Pairing codes are only for computer devices.');

  const codeHash = await sha256b64url(digits);
  const t = now();
  const pair = await env.DB.prepare('SELECT * FROM computer_pairs WHERE code_hash = ?').bind(codeHash).first<PairRow>();
  if (!pair) return fail(404, 'invalid_code', 'That pairing code is invalid or was already used.');
  if (pair.expires_at <= t) {
    await env.DB.prepare('DELETE FROM computer_pairs WHERE code_hash = ?').bind(codeHash).run();
    return fail(410, 'expired', 'That pairing code expired. Generate a new one on your Mac.');
  }

  // Consume the code atomically before creating the device so two callers can never claim it twice.
  const del = await env.DB.prepare('DELETE FROM computer_pairs WHERE code_hash = ?').bind(codeHash).run();
  if (!del.meta.changes) return fail(410, 'expired', 'That pairing code was already used.');

  const added = await addDevice(env, pair.account_id, { ...parsed, name: pair.name || parsed.name }, placeOf(req));
  if (added === 'too_many_devices') return fail(409, 'too_many_devices', 'Remove an old device first.');

  const account = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(pair.account_id).first<AccountRow>();
  await tellRoom(env, pair.account_id);
  const waiting = stateOf(added.device) === 'waiting';
  return json({
    status: waiting ? 'waiting_for_approval' : 'signed_in',
    token: added.token,
    account: account ? accountView(account, await methodsOf(env, account.id)) : null,
    device: deviceView(added.device),
    ...(waiting ? { number: await pairNumber(added.device.public_key) } : {}),
  });
}
