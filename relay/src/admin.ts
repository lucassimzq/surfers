// Growth numbers for the owner: sign-ups and active users. Counts only, no names or emails.
// Protected by Cloudflare Access when ACCESS_TEAM_DOMAIN and ACCESS_AUD are set (the relay checks Access's signed
// token too, so the page can't be reached around Access). Otherwise HTTP Basic auth with ADMIN_PASSWORD (any user
// name). With neither, the page doesn't exist.

import { verifyJwt } from './jwt';
import { type Env, esc, fail, ipKey, now, page, rateLimit, rateRefund, sameString, today } from './util';

const DAY = 24 * 60 * 60 * 1000;
/** Wrong passwords one address (an IPv6 /64) gets in 10 minutes. Right ones don't count. */
export const ADMIN_TRIES = 10;

async function accessOk(env: Env, req: Request, fetcher: typeof fetch): Promise<boolean> {
  const token = req.headers.get('cf-access-jwt-assertion');
  if (!token) return false;
  const team = `https://${env.ACCESS_TEAM_DOMAIN!.replace(/^https?:\/\//, '').replace(/\/$/, '')}`;
  const claims = await verifyJwt(token, { jwksUrl: `${team}/cdn-cgi/access/certs`, issuer: team, audience: [env.ACCESS_AUD!], fetcher }).catch(() => null);
  return !!claims;
}

export async function admin(env: Env, req: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  if (env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    if (!(await accessOk(env, req, fetcher))) return fail(403, 'access_required', 'Open this page through Cloudflare Access.');
    return numbersPage(env);
  }
  if (!env.ADMIN_PASSWORD) return fail(404, 'not_found');
  const m = /^Basic (.+)$/.exec(req.headers.get('authorization') ?? '');
  let password = '';
  try {
    password = m ? atob(m[1]!).split(':').slice(1).join(':') : '';
  } catch {
    password = '';
  }
  const ask = () => new Response('Sign in to see the numbers.', { status: 401, headers: { 'www-authenticate': 'Basic realm="relay admin"' } });
  if (!password.trim()) return ask();
  // Counted before the compare, so tries racing each other can't pass the limit; a right password gets its try back.
  const tries = `admin:ip:${ipKey(req)}`;
  if (!(await rateLimit(env, tries, ADMIN_TRIES, 10 * 60_000))) return fail(429, 'slow_down', 'Too many wrong passwords. Wait 10 minutes.');
  // Trim both: a secret pasted with a trailing newline or space would otherwise never match.
  if (!sameString(password.trim(), env.ADMIN_PASSWORD.trim())) return ask();
  await rateRefund(env, tries);
  return numbersPage(env);
}

const table = (head: [string, string], rows: Array<[string, number]>) =>
  `<div class="wrap"><table><tr><th>${esc(head[0])}</th><th>${esc(head[1])}</th></tr>${
    rows.map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join('') || '<tr><td colspan="2">None yet</td></tr>'
  }</table></div>`;

async function numbersPage(env: Env): Promise<Response> {
  const s = await stats(env);
  const max = Math.max(1, ...s.perDay.map(d => d.n));
  const rows = s.perDay
    .map(d => `<tr><td>${esc(d.day)}</td><td>${d.n}</td><td style="width:60%"><div class="bar" style="width:${(d.n / max) * 100}%"></div></td></tr>`)
    .join('');
  return page(
    'Relay numbers',
    `<h1>Relay numbers</h1>
<p>As of ${esc(new Date(s.at).toISOString().slice(0, 16).replace('T', ' '))} UTC. Active means a device of the account was seen.</p>
<div class="wrap"><table>
<tr><th>Accounts</th><td>${s.accounts}</td></tr>
<tr><th>New in the last 7 days</th><td>${s.new7}</td></tr>
<tr><th>New in the last 30 days</th><td>${s.new30}</td></tr>
<tr><th>Active in the last 7 days</th><td>${s.active7}</td></tr>
<tr><th>Active in the last 30 days</th><td>${s.active30}</td></tr>
<tr><th>Accounts with a Mac and an iPhone</th><td>${s.macAndPhone}</td></tr>
<tr><th>Devices: Mac / iPhone / other</th><td>${s.devices.mac} / ${s.devices.iphone} / ${s.devices.computer}</td></tr>
<tr><th>Used Surfers today</th><td>${s.activeToday}</td></tr>
<tr><th>Average a day, last 7 days</th><td>${s.dailyAvg7}</td></tr>
<tr><th>Devices waiting to be allowed</th><td>${s.waiting}</td></tr>
</table></div>
<h1>How people signed up</h1>
${table(['First way in', 'Accounts'], s.methods)}
<h1>Ways linked to accounts</h1>
${table(['Way to sign in', 'Accounts'], s.linked)}
<h1>App versions</h1>
${table(['Device and version', 'Devices'], s.appVersions)}
<h1>System versions</h1>
${table(['System', 'Devices'], s.osVersions)}
<h1>AIs connected</h1>
${table(['AI', 'Devices'], s.ais)}
<h1>Sign-ups per day, last 30 days</h1>
<div class="wrap"><table><tr><th>Day (UTC)</th><th>Sign-ups</th><th></th></tr>${rows || '<tr><td colspan="3">None yet</td></tr>'}</table></div>`,
  );
}

export async function stats(env: Env) {
  const t = now();
  const one = async (sql: string, ...args: unknown[]) =>
    (await env.DB.prepare(sql).bind(...args).first<{ n: number }>())?.n ?? 0;
  const [accounts, new7, new30, active7, active30, macAndPhone] = await Promise.all([
    one('SELECT COUNT(*) AS n FROM accounts'),
    one('SELECT COUNT(*) AS n FROM accounts WHERE created_at >= ?', t - 7 * DAY),
    one('SELECT COUNT(*) AS n FROM accounts WHERE created_at >= ?', t - 30 * DAY),
    one('SELECT COUNT(DISTINCT account_id) AS n FROM devices WHERE last_seen_at >= ?', t - 7 * DAY),
    one('SELECT COUNT(DISTINCT account_id) AS n FROM devices WHERE last_seen_at >= ?', t - 30 * DAY),
    one(
      "SELECT COUNT(*) AS n FROM (SELECT account_id FROM devices GROUP BY account_id HAVING SUM(kind = 'mac') > 0 AND SUM(kind = 'iphone') > 0)",
    ),
  ]);
  const kinds = await env.DB.prepare('SELECT kind, COUNT(*) AS n FROM devices GROUP BY kind').all<{ kind: string; n: number }>();
  const devices = { mac: 0, iphone: 0, computer: 0 } as Record<string, number>;
  for (const r of kinds.results) devices[r.kind] = r.n;
  const perDay = (
    await env.DB.prepare(
      "SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day, COUNT(*) AS n FROM accounts WHERE created_at >= ? GROUP BY day ORDER BY day DESC",
    )
      .bind(t - 30 * DAY)
      .all<{ day: string; n: number }>()
  ).results;
  const pairs = async (sql: string, ...args: unknown[]) =>
    (await env.DB.prepare(sql).bind(...args).all<{ k: string | null; n: number }>()).results.map(r => [r.k ?? 'Not told yet', r.n] as [string, number]);
  const [methods, linked, appVersions, osVersions, activeToday, days7, waiting, aiRows] = await Promise.all([
    pairs('SELECT provider AS k, COUNT(*) AS n FROM accounts GROUP BY provider ORDER BY n DESC'),
    pairs('SELECT provider AS k, COUNT(DISTINCT account_id) AS n FROM identities GROUP BY provider ORDER BY n DESC'),
    pairs("SELECT kind || ' ' || COALESCE(app_version, '?') AS k, COUNT(*) AS n FROM devices WHERE approved_at IS NOT NULL GROUP BY k ORDER BY n DESC LIMIT 30"),
    pairs('SELECT os_version AS k, COUNT(*) AS n FROM devices WHERE approved_at IS NOT NULL GROUP BY os_version ORDER BY n DESC LIMIT 30'),
    one('SELECT COUNT(*) AS n FROM active_days WHERE day = ?', today(t)),
    one('SELECT COUNT(*) AS n FROM active_days WHERE day > ?', today(t - 7 * DAY)),
    one('SELECT COUNT(*) AS n FROM devices WHERE approved_at IS NULL AND denied_at IS NULL'),
    env.DB.prepare("SELECT ais FROM devices WHERE approved_at IS NOT NULL AND ais IS NOT NULL AND ais != ''").all<{ ais: string }>(),
  ]);
  const aiCount = new Map<string, number>();
  for (const r of aiRows.results) for (const a of r.ais.split(',')) aiCount.set(a, (aiCount.get(a) ?? 0) + 1);
  const ais = [...aiCount].sort((a, b) => b[1] - a[1]);
  const dailyAvg7 = Math.round((days7 / 7) * 10) / 10;
  return { at: t, accounts, new7, new30, active7, active30, macAndPhone, devices, perDay, activeToday, dailyAvg7, waiting, methods, linked, appVersions, osVersions, ais };
}
