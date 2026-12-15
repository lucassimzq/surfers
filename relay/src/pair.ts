// One-time pairing codes that add a device to an account without signing in on it.
// - A remote computer (BYO VPS or Surfers Cloud): an approved device asks POST /v1/pair for a short-lived long random
//   code; the remote surfers-node claims it once with POST /v1/pair/claim and its X25519 public key. The code is
//   pasted inside a command, never typed. It used to be 6 digits ("849-201"), which could be guessed; a 6-digit code
//   made before this change is still accepted until it runs out, under a limit that counts every address together.
// - Your iPhone: the Mac's Setup asks POST /v1/pair { for: "iphone" } for a long random code and shows
//   <relay>/join#c=<code> as a QR code. The phone's Camera opens that page, which hands the code to the app
//   (surfers://join?c=<code>), and the app claims it. The code comes from a device that's already in, so the phone
//   is in at once: no sign-in and no number to check. The code sits after # so it never reaches the relay's logs.

import { accountView, addDevice, type AccountRow, type DeviceKind, type DeviceRow, deviceView, loginsOf, pairNumber, parseDevice, placeOf, stateOf, tellRoom } from './accounts';
import { type Env, esc, fail, ipKey, json, now, page, randomId, rateLimit, readJson, sha256b64url } from './util';

export const PAIR_MS = 10 * 60 * 1000;
const MAX_ACTIVE_PAIRS = 5;
/** A code as it's made now: 24 random bytes, base64url (32 characters). Too long to guess. */
const JOIN_CODE = /^[A-Za-z0-9_-]{20,64}$/;
const HOUR = 60 * 60 * 1000;
/** Claims with a 6-digit code, from every address together, per hour. Nothing makes those codes any more. */
export const SHORT_CODE_CLAIMS = 100;

interface PairRow {
  code_hash: string;
  account_id: string;
  name: string | null;
  created_by: string;
  created_at: number;
  expires_at: number;
  kind: DeviceKind;
}

/**
 * A long random code. It starts with a letter or digit, so a shell or PowerShell never reads it as an option
 * (`--pair -x…`), and it isn't all digits, which claim reads as the old short kind.
 */
function generateCode(): string {
  for (;;) {
    const code = randomId(24);
    if (/^[A-Za-z0-9]/.test(code) && !/^[\d-]+$/.test(code)) return code;
  }
}

/** A 6-digit code from before codes were long, as it was stored: without its dash. Null when it isn't one. */
const shortCode = (raw: string): string | null => {
  const digits = raw.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
};

/** The code as it's stored (hashed): an old 6-digit code without the dash, or a long code as is. Null when neither. */
function cleanCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const short = shortCode(raw);
  if (short) return short;
  const long = raw.trim();
  return JOIN_CODE.test(long) ? long : null;
}

/** POST /v1/pair { name?, for? }: mints a single-use 10-minute code for a remote computer, or for your iPhone. */
export async function createPair(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = (await readJson(req)) || {};
  const kind: DeviceKind = body.for === 'iphone' ? 'iphone' : 'computer';
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  if (rawName.length > 80) return fail(400, 'bad_name', 'Name must be 80 characters or fewer.');
  // The phone names itself ("My iPhone"), so only a computer's code carries a name.
  const name = kind === 'computer' ? rawName || null : null;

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

  // Long for both kinds: a computer's code is pasted inside a command, the iPhone's travels by QR. Hashed as it is.
  const code = generateCode();
  const codeHash = await sha256b64url(code);
  const expiresAt = t + PAIR_MS;
  await env.DB.prepare('INSERT INTO computer_pairs (code_hash, account_id, name, created_by, created_at, expires_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(codeHash, me.account_id, name, me.id, t, expiresAt, kind)
    .run();

  return json({ code, expiresAt });
}

/**
 * POST /v1/pair/claim { code, device }: surfers-node on a VPS joins as kind 'computer' with the code from its install
 * command, or the iPhone joins as kind 'iphone' with the code from the Mac's QR. Each code adds only the kind it was
 * made for.
 */
export async function claimPair(env: Env, req: Request): Promise<Response> {
  if (!(await rateLimit(env, `pair:ip:${ipKey(req)}`, 20, HOUR))) {
    return fail(429, 'slow_down', 'Too many pairing attempts. Try again later.');
  }

  const body = await readJson(req);
  if (!body) return fail(400, 'bad_request', 'Send JSON.');
  const clean = cleanCode(body.code);
  if (!clean) return fail(400, 'bad_code', 'Give the pairing code.');
  // A 6-digit code has only a million values, and a new address for every guess is cheap. So those claims are
  // counted across all addresses. Long codes are left out: nobody can guess one, and a limit everyone shares would
  // let a stranger sending junk stop all pairing.
  if (typeof body.code === 'string' && shortCode(body.code) && !(await rateLimit(env, 'pair:short:all', SHORT_CODE_CLAIMS, HOUR))) {
    return fail(429, 'slow_down', 'Too many pairing attempts. Make a new code on your computer and try again.');
  }

  const parsed = parseDevice(body.device);
  if (typeof parsed === 'string') return fail(400, 'bad_device', parsed);
  if (parsed.kind === 'mac') return fail(400, 'bad_device', 'A Mac signs in instead.');
  if (parsed.kind === 'viewer') return fail(400, 'bad_device', 'A remote viewer signs in instead.');

  const codeHash = await sha256b64url(clean);
  const t = now();
  const pair = await env.DB.prepare('SELECT * FROM computer_pairs WHERE code_hash = ?').bind(codeHash).first<PairRow>();
  if (!pair) return fail(404, 'invalid_code', 'That code is invalid or was already used.');
  if (pair.expires_at <= t) {
    await env.DB.prepare('DELETE FROM computer_pairs WHERE code_hash = ?').bind(codeHash).run();
    return fail(410, 'expired', 'That code expired. Show a new one on your computer.');
  }
  // Checked before the code is used up, so a wrong app can't waste it.
  if ((pair.kind || 'computer') !== parsed.kind) return fail(400, 'bad_device', `That code is for ${pair.kind === 'iphone' ? 'an iPhone' : 'a computer'}.`);

  // Consume the code atomically before creating the device so two callers can never claim it twice.
  const del = await env.DB.prepare('DELETE FROM computer_pairs WHERE code_hash = ?').bind(codeHash).run();
  if (!del.meta.changes) return fail(410, 'expired', 'That code was already used.');

  const phone = parsed.kind === 'iphone';
  const added = await addDevice(env, pair.account_id, { ...parsed, name: pair.name || parsed.name }, placeOf(req), phone);
  if (added === 'too_many_devices') return fail(409, 'too_many_devices', 'Remove an old device first.');

  const account = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(pair.account_id).first<AccountRow>();
  await tellRoom(env, pair.account_id);
  const waiting = stateOf(added.device) === 'waiting';
  return json({
    status: waiting ? 'waiting_for_approval' : 'signed_in',
    token: added.token,
    account: account ? accountView(account, await loginsOf(env, account.id)) : null,
    device: deviceView(added.device),
    ...(waiting ? { number: await pairNumber(added.device.public_key) } : {}),
  });
}

/**
 * GET /join: what the iPhone's Camera opens from the Mac's QR code. A button hands the code (after #, read by the
 * page's own script) to Surfers on the phone, with a link to get the app first. It never opens the app by itself:
 * Safari shows an error when the app isn't there yet.
 */
export function joinPage(env: Env): Response {
  const nonce = randomId(16);
  const get = env.IPHONE_APP_URL && /^https:\/\//.test(env.IPHONE_APP_URL) ? env.IPHONE_APP_URL : '';
  const body = `<style>
.btn{display:block;text-align:center;background:var(--fg);color:var(--bg);border-radius:12px;padding:14px 18px;font-weight:600;text-decoration:none}
a{color:var(--accent)}.fine{font-size:14px}
</style>
<h1>Add this iPhone to Surfers</h1>
<p id="lede">Open Surfers to join the account on your computer. No sign-in needed.</p>
<a class="btn" id="open" href="surfers://join">Open Surfers</a>
<p class="fine">No Surfers yet? ${get ? `<a href="${esc(get)}">Get Surfers for iPhone</a>` : 'Get Surfers for iPhone'}, then scan the code on your computer again.</p>
<p class="fine">The code works once, for 10 minutes.</p>
<script nonce="${nonce}">
var c = new URLSearchParams(location.hash.slice(1)).get('c') || '';
if (/^[A-Za-z0-9_-]{20,64}$/.test(c)) document.getElementById('open').href = 'surfers://join?c=' + c;
else {
  document.getElementById('open').remove();
  document.getElementById('lede').textContent = 'This link is missing its code. Scan the QR code on your computer again.';
}
</script>`;
  return page('Add this iPhone to Surfers', body, 200, {
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`,
  });
}
