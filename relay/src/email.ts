// Sign in with an email code: no passwords.
//
// 1. App: POST /v1/auth/email/start  { email }                  -> { sent: true, expiresAt }
// 2. The person types the 6-digit code from the email (the iPhone fills it from Mail).
// 3. App: POST /v1/auth/email/verify { email, code, device }    -> same answer as /v1/auth/finish
//
// A code lasts 10 minutes and allows 5 tries. Only a salted hash is kept. Sending is limited per address (5 an hour),
// per IP (5 an hour; an IPv6 /64 counts as one) and per day for everyone together (EMAIL_DAILY_LIMIT), so a script
// can't spend the domain's sending reputation.
// While a code is live, only the address (IP, or IPv6 /64) that asked for it gets a new one ("Send again"). Anyone
// else asking for the same email gets the usual answer, but nothing is sent and the code stays: a stranger can't
// cancel the code you are typing. The price: "Send again" from another network sends nothing until the code runs out.
// Wrong codes also add up per address across codes: 15 in a day, then that address waits until the day is over.
// The test sign-in (localhost, *.test) answers the code instead of sending it, even with a way to send set up.

import { parseDevice } from './accounts';
import { signedIn, testSignInAllowed } from './auth';
import { type Env, fail, ipKey, json, now, randomId, rateLimit, rateSpent, readJson, sameString, sha256b64url } from './util';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_TRIES = 5;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Codes emailed per day across all addresses, unless EMAIL_DAILY_LIMIT says otherwise. */
export const DAILY_LIMIT = 500;
/** Codes one IP (an IPv6 /64) may ask for in an hour, whatever the addresses. */
export const SENDS_PER_IP = 5;
/** Wrong codes one address may get in a day, across all its codes. */
export const WRONG_PER_DAY = 15;
const BUSY = 'Email sign-in is busy right now. Try again in a little while.';
const TOO_MANY_WRONG = 'Too many wrong codes for this address today. Try again tomorrow, or sign in another way.';
const wrongKey = (email: string) => `wrong:email:${email}`;

/** Lower-cased, trimmed, and roughly the shape of an address. Null when it isn't. */
export function cleanEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

const hashCode = (email: string, code: string, salt: string) => sha256b64url(`${salt}:${email}:${code}`);

export function sixDigits(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  return String(n).padStart(6, '0');
}

export async function emailStart(env: Env, req: Request): Promise<Response> {
  const test = testSignInAllowed(env, req);
  if (!env.EMAIL && !env.RESEND_API_KEY && !test) return fail(503, 'email_not_set_up', 'Email sign-in is not set up on this relay yet.');
  const body = await readJson(req);
  const email = cleanEmail(body?.email);
  if (!email) return fail(400, 'bad_email', 'Type a full email address.');
  const slow = () => fail(429, 'slow_down', 'Too many codes sent. Wait a few minutes and try again.');
  if (!(await rateLimit(env, `send:ip:${ipKey(req)}`, SENDS_PER_IP, HOUR))) return slow();
  if (await rateSpent(env, wrongKey(email), WRONG_PER_DAY, DAY)) return fail(429, 'slow_down', TOO_MANY_WRONG);
  // A code that still works is replaced only for whoever asked for it. For anyone else it stays as it is and nothing
  // is sent or counted for the address; the answer is the same as for a new one, so it gives nothing away. The test
  // sign-in has no inbox to point at, so it always answers a new code.
  const asker = `send:from:${email}:${ipKey(req)}`;
  const live = await env.DB.prepare('SELECT expires_at FROM email_codes WHERE email = ? AND expires_at > ? AND tries < ?')
    .bind(email, now(), MAX_TRIES)
    .first<{ expires_at: number }>();
  if (live && !test && !(await rateSpent(env, asker, 1, CODE_TTL_MS))) return json({ sent: true, expiresAt: live.expires_at });
  if (!(await rateLimit(env, `send:email:${email}`, 5, HOUR))) return slow();
  if (!test && !(await rateLimit(env, 'send:all', dailyLimit(env), DAY))) {
    console.error('email daily limit reached', dailyLimit(env));
    return fail(503, 'email_busy', BUSY);
  }
  const code = sixDigits();
  const salt = randomId(12);
  const t = now();
  await env.DB.prepare(
    `INSERT INTO email_codes (email, code_hash, salt, tries, created_at, expires_at) VALUES (?, ?, ?, 0, ?, ?)
     ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, salt = excluded.salt, tries = 0, created_at = excluded.created_at, expires_at = excluded.expires_at`,
  )
    .bind(email, await hashCode(email, code, salt), salt, t, t + CODE_TTL_MS)
    .run();
  await env.DB.prepare('DELETE FROM email_codes WHERE expires_at < ?').bind(t).run();
  await rateLimit(env, asker, 1, CODE_TTL_MS);
  if (test) return json({ sent: true, expiresAt: t + CODE_TTL_MS, testCode: code });
  const sent = await sendCode(env, email, code);
  if (sent !== 'sent') {
    await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
    if (sent === 'busy') return fail(503, 'email_busy', BUSY);
    return fail(502, 'email_failed', 'We couldn’t send the email. Check the address and try again.');
  }
  return json({ sent: true, expiresAt: t + CODE_TTL_MS });
}

function dailyLimit(env: Env): number {
  const n = Number(env.EMAIL_DAILY_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : DAILY_LIMIT;
}

export async function emailVerify(env: Env, req: Request): Promise<Response> {
  const body = await readJson(req);
  const email = cleanEmail(body?.email);
  const code = typeof body?.code === 'string' ? body.code.replace(/\s/g, '') : '';
  if (!email || !/^\d{6}$/.test(code)) return fail(400, 'bad_request', 'Send { email, code, device }. code is 6 digits.');
  const device = parseDevice(body!.device);
  if (typeof device === 'string') return fail(400, 'bad_device', device);
  if (!(await rateLimit(env, `verify:ip:${ipKey(req)}`, 60, 10 * 60 * 1000))) return fail(429, 'slow_down', 'Too many tries. Wait a few minutes.');

  if (await rateSpent(env, wrongKey(email), WRONG_PER_DAY, DAY)) {
    await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
    return fail(429, 'slow_down', TOO_MANY_WRONG);
  }

  // Count the try first, so tries racing each other still can't go past the limit.
  const row = await env.DB.prepare('UPDATE email_codes SET tries = tries + 1 WHERE email = ? AND expires_at > ? RETURNING code_hash, salt, tries')
    .bind(email, now())
    .first<{ code_hash: string; salt: string; tries: number }>();
  if (!row) return fail(410, 'expired', 'This code expired. Send a new one.');
  if (row.tries > MAX_TRIES) {
    await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
    return fail(410, 'expired', 'Too many wrong codes. Send a new one.');
  }
  if (!sameString(await hashCode(email, code, row.salt), row.code_hash)) {
    // Wrong codes add up per address over the day, however many codes were sent in between.
    await rateLimit(env, wrongKey(email), WRONG_PER_DAY, DAY);
    const left = MAX_TRIES - row.tries;
    if (left <= 0) await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
    return json({ error: 'wrong_code', message: left > 0 ? 'That code isn’t right.' : 'Too many wrong codes. Send a new one.', triesLeft: left }, 400);
  }
  // Used once.
  await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
  return signedIn(env, req, { provider: 'email', providerUserId: email, email, name: null }, device);
}

/** The email itself: short, the code big, and what to do if you didn't ask. */
export function codeEmail(code: string) {
  const subject = `${code} is your Surfers code`;
  const text = `Your Surfers sign-in code is ${code}\n\nIt works for 10 minutes. If you didn’t ask for it, you can ignore this email.`;
  const html = `<div style="font:16px/1.5 -apple-system,system-ui,sans-serif;color:#141518;max-width:420px;margin:0 auto;padding:24px">
<p style="margin:0 0 12px">Your Surfers sign-in code:</p>
<p style="font-size:34px;font-weight:700;letter-spacing:6px;margin:0 0 12px">${code}</p>
<p style="margin:0;color:#50545C;font-size:14px">It works for 10 minutes. If you didn’t ask for it, you can ignore this email.</p></div>`;
  return { subject, text, html };
}

/** Cloudflare's answers that mean "not now" rather than "not this address". */
const BUSY_CODES = new Set(['E_DAILY_LIMIT_EXCEEDED', 'E_RATE_LIMIT_EXCEEDED']);

const sendCode = (env: Env, to: string, code: string) => sendEmail(env, to, codeEmail(code));

/** Writes to every email the account signs in with about something on it. Best effort, and counted in the day's limit. */
export async function tellEmails(env: Env, accountId: string, mail: { subject: string; lines: string[] }): Promise<void> {
  if (!env.EMAIL && !env.RESEND_API_KEY) return;
  const to = await env.DB.prepare('SELECT DISTINCT email FROM identities WHERE account_id = ? AND email IS NOT NULL').bind(accountId).all<{ email: string }>();
  const plain = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = `<div style="font:16px/1.5 -apple-system,system-ui,sans-serif;color:#141518;max-width:420px;margin:0 auto;padding:24px">
${mail.lines.map(l => `<p style="margin:0 0 12px">${plain(l)}</p>`).join('\n')}</div>`;
  for (const { email } of to.results) {
    if (!(await rateLimit(env, 'send:all', dailyLimit(env), DAY))) return console.error('email daily limit reached', dailyLimit(env));
    await sendEmail(env, email, { subject: mail.subject, text: mail.lines.join('\n\n'), html });
  }
}

async function sendEmail(env: Env, to: string, mail: { subject: string; text: string; html: string }, fetcher: typeof fetch = fetch): Promise<'sent' | 'busy' | 'failed'> {
  const from = env.EMAIL_FROM || 'Surfers <hello@heysurfers.com>';
  const { subject, text, html } = mail;
  try {
    if (env.EMAIL) {
      const m = /^(.*)<([^>]+)>$/.exec(from);
      await env.EMAIL.send({ to, from: m ? { name: m[1]!.trim(), email: m[2]!.trim() } : from, subject, text, html });
      return 'sent';
    }
    const res = await fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    if (res.ok) return 'sent';
    console.error('resend refused', res.status, await res.text().catch(() => ''));
    return res.status === 429 ? 'busy' : 'failed';
  } catch (err) {
    const c = (err as { code?: string }).code;
    console.error('email send failed', c ?? err);
    return c && BUSY_CODES.has(c) ? 'busy' : 'failed';
  }
}
