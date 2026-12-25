export interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** A separate Google client for the Gmail, Calendar and Drive connectors. Unset, they use GOOGLE_CLIENT_ID's. */
  GOOGLE_MCP_CLIENT_ID?: string;
  GOOGLE_MCP_CLIENT_SECRET?: string;
  ADMIN_PASSWORD?: string;
  /** iPhone notifications: the app's APNs auth key (.p8 text), its Key ID and the Team ID. Secrets. */
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  /** The iPhone app's bundle id. Missing means DEFAULT_TOPIC in push.ts. */
  APNS_TOPIC?: string;
  /** "1" turns on the test sign-in, which only answers on localhost or *.test hosts. Never set it in production. */
  ALLOW_TEST_SIGN_IN?: string;
  /** Sign in with Apple. The iPhone app's bundle id (native sheet) and the Services ID (the Mac's browser flow). */
  APPLE_BUNDLE_ID?: string;
  APPLE_SERVICE_ID?: string;
  /** Email codes: Cloudflare Email Service's send_email binding, or a Resend key as the fallback. */
  EMAIL?: { send(message: { to: string; from: string | { email: string; name: string }; subject: string; html?: string; text?: string }): Promise<unknown> };
  RESEND_API_KEY?: string;
  /** The address codes come from, like "Surfers <hello@heysurfers.com>". */
  EMAIL_FROM?: string;
  /** Codes emailed per day across everyone (default 500 in email.ts). A guard against scripts, not a quota. */
  EMAIL_DAILY_LIMIT?: string;
  /** "1": a new device waits until a device already on the account allows it (wait.ts for the way in without one). */
  DEVICE_APPROVAL?: string;
  /** "1": a browser step only finishes with the one-time code sent to the app on the same device (same-device.ts). */
  SAME_DEVICE?: string;
  /** Cloudflare Access in front of /admin: the team domain (me.cloudflareaccess.com) and the app's AUD tag. */
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Official Surfers GitHub App for instant E2E-sealed PR webhooks (github-app.ts). */
  GITHUB_APP_SLUG?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  /** The same App's client, to ask GitHub what the person linking an install can see. The secret is a secret. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Where to get Surfers for iPhone (the TestFlight invite, later the App Store), linked from the /join page. */
  IPHONE_APP_URL?: string;
}

export const now = () => Date.now();

export function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function fail(status: number, error: string, message?: string): Response {
  return json(message ? { error, message } : { error }, status);
}

/** A small HTML page, for the browser steps of sign-in and for the admin page. */
export function page(title: string, body: string, status = 200, headers: HeadersInit = {}): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;--bg:#f6f7f9;--fg:#17202b;--muted:#5b6676;--line:#dde2e9;--accent:#0e8a7a}
@media (prefers-color-scheme:dark){:root{--bg:#11161d;--fg:#e8edf3;--muted:#9aa6b5;--line:#2b3542;--accent:#3cc2ae}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 -apple-system,system-ui,"Segoe UI",sans-serif;padding:48px max(16px,env(safe-area-inset-left))}
main{max-width:720px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
h1{font-size:24px;margin:0}p{margin:0;color:var(--muted)}table{border-collapse:collapse;width:100%}
td,th{text-align:left;padding:6px 10px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}th{color:var(--muted);font-weight:600;font-size:13px}
.bar{height:10px;background:var(--accent);border-radius:5px;min-width:2px}.wrap{overflow-x:auto}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...headers,
    },
  });
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function randomId(bytes = 16): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export async function sha256b64url(text: string): Promise<string> {
  return b64url(await sha256(text));
}

/** Compares two strings without leaking where they differ. */
export function sameString(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/** Today in UTC, YYYY-MM-DD. */
export const today = (t = now()) => new Date(t).toISOString().slice(0, 10);

/** Counts one more use of `key` in a fixed window and says how many that makes. Old rows are swept now and then. */
export async function rateCount(env: Env, key: string, windowMs: number): Promise<number> {
  const t = now();
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, n, window_start) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       n = CASE WHEN window_start < ?3 THEN 1 ELSE n + 1 END,
       window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END
     RETURNING n`,
  )
    .bind(key, t, t - windowMs)
    .first<{ n: number }>();
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - 86_400_000).run();
  return row?.n ?? 1;
}

/** Counts one more use of `key`. False once `max` uses are spent in this window. */
export async function rateLimit(env: Env, key: string, max: number, windowMs: number): Promise<boolean> {
  return (await rateCount(env, key, windowMs)) <= max;
}

/**
 * Gives one use of `key` back, for a try that turned out to be fine (a right password, a right code), so only the
 * wrong ones add up.
 */
export async function rateRefund(env: Env, key: string): Promise<void> {
  await env.DB.prepare('UPDATE rate_limits SET n = n - 1 WHERE key = ? AND n > 0').bind(key).run();
}

/** True when `key` has already used up `max` in its window. Reads only; counts nothing. */
export async function rateSpent(env: Env, key: string, max: number, windowMs: number): Promise<boolean> {
  const row = await env.DB.prepare('SELECT n FROM rate_limits WHERE key = ? AND window_start >= ?')
    .bind(key, now() - windowMs)
    .first<{ n: number }>();
  return (row?.n ?? 0) >= max;
}

/** The caller's IP, as Cloudflare saw it. */
export const ipOf = (req: Request) => req.headers.get('cf-connecting-ip') ?? 'local';

/**
 * The address a rate limit counts: an IPv4 address as it is, an IPv6 address as its /64. One server or home line
 * holds a whole /64 (or more), so counting each IPv6 address apart would let it start over with every request.
 */
export function subnetOf(ip: string): string {
  const s = ip.trim().toLowerCase().replace(/%.*$/, '');
  if (!s.includes(':')) return s;
  // An IPv4 address written the IPv6 way (::ffff:192.0.2.7) is that IPv4 address.
  const dotted = /^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dotted) return dotted[1]!;
  const [head, tail] = s.split('::') as [string, string | undefined];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = (tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]).map(g => g.replace(/^0+(?=.)/, ''));
  if (groups.length === 8 && groups.slice(0, 5).every(g => g === '0') && groups[5] === 'ffff') return s;
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/** The caller as rate limits count it: subnetOf(its IP). */
export const ipKey = (req: Request) => subnetOf(ipOf(req));

/**
 * The request's body as text, or null when it is longer than `max` bytes. A content-length over the limit is refused
 * before anything is read; a body sent without one is read only up to the limit, then dropped.
 */
export async function readBody(req: Request, max: number): Promise<string | null> {
  const declared = req.headers.get('content-length');
  if (declared !== null && !(Number(declared) <= max)) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Bodies the apps send as JSON are small; anything over this is refused unread. */
export const MAX_JSON_BYTES = 16_384;

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const text = await readBody(req, MAX_JSON_BYTES);
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
