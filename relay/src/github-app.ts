// Official Surfers GitHub App webhook receiver & 1-click installation link flow.
// Users never paste webhook URLs or secrets: GITHUB_WEBHOOK_SECRET lives only on the relay.
//
// 1. Mac:    GET  /v1/github/app                       -> { configured, slug?, installations }
// 2. Mac:    POST /v1/github/app/install { returnTo: "local", port } -> { state, url, expiresAt }
// 3. GitHub: GET  /v1/github/callback?installation_id=&state= (Setup URL) -> on to GitHub's "Authorize" (at once when
//                 the person did it before), because an installation_id in an address proves nothing by itself.
// 4. GitHub: GET  /v1/github/callback?code=&state= (Callback URL) -> asks GitHub, as that person, which repositories of
//                 the install they can see, drops the token, and sends the browser back to the Mac with a one-time
//                 code (same-device.ts).
// 5. Mac:    POST /v1/github/app/finish { state, code } -> links the installation to the account, notifies its Room
// 6. Mac:    DELETE /v1/github/app/:installationId     -> unlinks installation from account
// 7. GitHub: POST /v1/webhooks/github                  -> verifies X-Hub-Signature-256, seals compact nudge to each
//                 approved Mac's X25519 public key (AES-256-GCM, salt "surfers-pr-nudge-v1"), delivers live or
//                 coalesces in DO. An account only hears about the repositories its link covers.

import type { DeviceRow } from './accounts';
import { backAddress, BAD_PORT, checkCode, newCode, sameDeviceOnly, sendBack } from './same-device';
import { type Env, b64url, fail, fromB64url, json, now, page, randomId, rateLimit, readBody, readJson, sameString, sha256b64url } from './util';

const FLOW_TTL_MS = 15 * 60 * 1000;
const MAX_WEBHOOK_BYTES = 512 * 1024;
const NUDGE_SALT = new TextEncoder().encode('surfers-pr-nudge-v1');
const GITHUB_AUTHORIZE = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN = 'https://github.com/login/oauth/access_token';
const GITHUB_API = 'https://api.github.com';
/** Pages of 100 read when asking what someone can see. Repositories past that are polled the usual way. */
const MAX_PAGES = 10;
const INSTALLATION_ID = /^\d{1,20}$/;

export interface InstallationRow {
  installation_id: string;
  account_id: string;
  account_login: string | null;
  /** "*" or a JSON array of lowercase "owner/repo": what the person who linked it can see. */
  repos: string;
  /** The GitHub user who confirmed it. Null: linked before the relay asked GitHub. */
  github_user: string | null;
  created_at: number;
  updated_at: number;
}

interface InstallFlow {
  state: string;
  account_id: string;
  expires_at: number;
  return_to: string | null;
  return_hash: string | null;
  installation_id: string | null;
  verifier: string | null;
  found: string | null;
  error: string | null;
}

/** What GitHub said about an install and the person who approved. */
interface Seen {
  user: string;
  login: string | null;
  repos: '*' | string[];
}

export interface PrNudgePlain {
  repo: string;
  prNumber?: number;
  headSha?: string;
  event: string;
  action?: string;
  at: number;
}

function appConfigured(env: Env): boolean {
  return Boolean(env.GITHUB_APP_SLUG && env.GITHUB_WEBHOOK_SECRET);
}

/** Links from before the relay asked GitHub count until SAME_DEVICE is on (README.md); then Settings offers Enable again. */
const counts = (env: Env) => (sameDeviceOnly(env) ? ' AND github_user IS NOT NULL' : '');

function parseRepos(raw: string): '*' | string[] {
  if (raw === '*') return '*';
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function installationView(row: InstallationRow) {
  return {
    installationId: row.installation_id,
    accountLogin: row.account_login || undefined,
    repos: parseRepos(row.repos),
    updatedAt: row.updated_at,
  };
}

/** GET /v1/github/app: whether instant PR webhooks are configured on this relay, and this account's linked installations. */
export async function githubAppStatus(env: Env, me: DeviceRow): Promise<Response> {
  if (!appConfigured(env)) return json({ configured: false, installations: [] });
  const rows = await env.DB.prepare(`SELECT * FROM github_installations WHERE account_id = ?${counts(env)} ORDER BY updated_at DESC`)
    .bind(me.account_id)
    .all<InstallationRow>();
  return json({
    configured: true,
    slug: env.GITHUB_APP_SLUG,
    installations: (rows.results || []).map(installationView),
  });
}

/** POST /v1/github/app/install: creates a 15-minute state token and returns GitHub's 1-click install URL. */
export async function githubInstallStart(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  if (!appConfigured(env)) return fail(503, 'github_app_not_set_up', 'Instant GitHub PR webhooks are not configured on this relay yet.');
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    return fail(503, 'github_client_not_set_up', 'Turning this on isn’t ready yet. Surfers keeps checking your pull requests the usual way.');
  }
  if (!(await rateLimit(env, `github:install:${me.id}`, 30, 60 * 60 * 1000))) return fail(429, 'slow_down', 'Too many tries. Wait a few minutes.');
  const back = backAddress(await readJson(req));
  if (back === 'bad_port') return fail(400, 'bad_port', BAD_PORT);
  if (!back) return fail(400, 'update_needed', 'Update Surfers to turn on instant PR updates.');
  const t = now();
  await env.DB.prepare('DELETE FROM github_install_flows WHERE expires_at < ?').bind(t).run();
  const state = randomId(24);
  const expiresAt = t + FLOW_TTL_MS;
  await env.DB.prepare('INSERT INTO github_install_flows (state, account_id, created_at, expires_at, return_to) VALUES (?, ?, ?, ?, ?)')
    .bind(state, me.account_id, t, expiresAt, back)
    .run();
  const slug = encodeURIComponent(env.GITHUB_APP_SLUG!);
  return json({
    state,
    url: `https://github.com/apps/${slug}/installations/new?state=${encodeURIComponent(state)}`,
    expiresAt,
  });
}

/** GET /v1/github/callback: where GitHub sends the person after installing (Setup URL) and after approving (Callback URL). */
export async function githubInstallCallback(env: Env, req: Request): Promise<Response> {
  const url = new URL(req.url);
  const q = url.searchParams;
  const state = q.get('state') || '';
  const installationId = (q.get('installation_id') || '').trim();
  // Done on GitHub itself, not from Surfers. A changed install tells us by webhook; a new one still has to be linked.
  if (!state && INSTALLATION_ID.test(installationId)) {
    return q.get('setup_action') === 'update'
      ? page('Saved on GitHub', '<h1>Saved on GitHub</h1><p>Surfers picks up the change by itself. You can close this tab.</p>')
      : page('Installed on GitHub', '<h1>Installed on GitHub</h1><p>One more step: open Settings in Surfers and press Enable next to Instant PR updates.</p>');
  }

  const flow = state ? await env.DB.prepare('SELECT * FROM github_install_flows WHERE state = ?').bind(state).first<InstallFlow>() : null;
  if (!flow?.return_to || flow.expires_at < now() || flow.found || flow.error) {
    return page('Expired', '<h1>That link expired</h1><p>Go back to Surfers and click Enable again.</p>', 410);
  }
  const redirectUri = `${url.origin}/v1/github/callback`;

  if (!q.has('code') && !q.has('error')) {
    if (!INSTALLATION_ID.test(installationId)) {
      return page('Not linked', '<h1>Could not link GitHub</h1><p>Missing installation details. Go back to Surfers and try again.</p>', 400);
    }
    const verifier = randomId(32);
    await env.DB.prepare('UPDATE github_install_flows SET installation_id = ?, verifier = ? WHERE state = ? AND found IS NULL AND error IS NULL')
      .bind(installationId, verifier, state)
      .run();
    const u = new URL(GITHUB_AUTHORIZE);
    u.searchParams.set('client_id', env.GITHUB_CLIENT_ID ?? '');
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', await sha256b64url(verifier));
    u.searchParams.set('code_challenge_method', 'S256');
    return new Response(null, { status: 302, headers: { location: u.toString(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  }

  // Each trip to GitHub gets one answer: the verifier is spent here.
  const took = await env.DB.prepare('UPDATE github_install_flows SET verifier = NULL WHERE state = ? AND verifier IS NOT NULL').bind(state).run();
  if (!took.meta.changes || !flow.verifier || !flow.installation_id) return page('Expired', '<h1>That link expired</h1><p>Go back to Surfers and click Enable again.</p>', 410);

  const code = q.get('code');
  let seen: Seen | null = null;
  let error = '';
  if (!code) error = q.get('error') === 'access_denied' ? 'You cancelled on GitHub.' : 'GitHub didn’t say who you are. Try again.';
  else {
    try {
      seen = await whatTheySee(env, { code, verifier: flow.verifier, redirectUri, installationId: flow.installation_id });
      if (!seen) error = 'GitHub says this account can’t see that install. Sign in to GitHub with the account that installed it and try again.';
    } catch (err) {
      console.error('github link check failed', (err as Error).message);
      error = 'GitHub didn’t answer. Try again in a minute.';
    }
  }
  if (!seen) {
    await env.DB.prepare('UPDATE github_install_flows SET error = ? WHERE state = ?').bind(error, state).run();
    return sendBack(flow.return_to, state, null);
  }
  const back = await newCode();
  await env.DB.prepare('UPDATE github_install_flows SET found = ?, return_hash = ? WHERE state = ?').bind(JSON.stringify(seen), back.hash, state).run();
  return sendBack(flow.return_to, state, back.code);
}

/**
 * Asks GitHub, as the person who just approved, about one install: who they are and which of its repositories they can
 * see. Null when none of it is theirs. The token is only for these questions: it is revoked at the end and never kept.
 */
async function whatTheySee(env: Env, o: { code: string; verifier: string; redirectUri: string; installationId: string }): Promise<Seen | null> {
  const res = await fetch(GITHUB_TOKEN, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'surfers-relay' },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID ?? '',
      client_secret: env.GITHUB_CLIENT_SECRET ?? '',
      code: o.code,
      redirect_uri: o.redirectUri,
      code_verifier: o.verifier,
    }),
  });
  const given = (await res.json().catch(() => null)) as { access_token?: unknown; error?: unknown } | null;
  const token = given?.access_token;
  if (typeof token !== 'string') throw new Error(`no token (${typeof given?.error === 'string' ? given.error : res.status})`);
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10', 'user-agent': 'surfers-relay' };
  const ask = async (path: string): Promise<Record<string, any>> => {
    const r = await fetch(GITHUB_API + path, { headers: { ...headers, authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`${path.split('?')[0]!.replace(/\d+/g, ':id')} answered ${r.status}`);
    return r.json();
  };
  /** Every item of a paged list, up to MAX_PAGES; stops early once `enough` says so. */
  const list = async (path: string, field: string, enough: (all: Record<string, any>[]) => boolean = () => false) => {
    const all: Record<string, any>[] = [];
    for (let n = 1; n <= MAX_PAGES; n++) {
      const got = (await ask(`${path}?per_page=100&page=${n}`))[field] as Record<string, any>[] | undefined;
      all.push(...(got ?? []));
      if ((got?.length ?? 0) < 100 || enough(all)) break;
    }
    return all;
  };
  try {
    const user = String((await ask('/user')).id);
    const isIt = (i: Record<string, any>) => String(i.id) === o.installationId;
    const install = (await list('/user/installations', 'installations', all => all.some(isIt))).find(isIt);
    if (!install) return null;
    const login = typeof install.account?.login === 'string' ? install.account.login : null;
    // Their own account, every repository: also the ones they make later.
    if (install.repository_selection === 'all' && String(install.account?.id) === user) return { user, login, repos: '*' };
    const repos = await list(`/user/installations/${o.installationId}/repositories`, 'repositories');
    return { user, login, repos: names(repos) };
  } finally {
    await fetch(`${GITHUB_API}/applications/${encodeURIComponent(env.GITHUB_CLIENT_ID ?? '')}/token`, {
      method: 'DELETE',
      headers: { ...headers, authorization: `Basic ${btoa(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ access_token: token }),
    }).catch(() => undefined);
  }
}

/** GitHub's repositories as we keep them: lowercase "owner/repo", sorted, each once. */
function names(repos: unknown): string[] {
  if (!Array.isArray(repos)) return [];
  return [...new Set(repos.map(r => (typeof r?.full_name === 'string' ? r.full_name.toLowerCase() : '')).filter(Boolean))].sort();
}

/** POST /v1/github/app/finish { state, code }: the Mac that got the browser back links the install. */
export async function githubInstallFinish(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (typeof body?.state !== 'string') return fail(400, 'bad_request', 'Send { state, code }.');
  const flow = await env.DB.prepare('SELECT * FROM github_install_flows WHERE state = ? AND account_id = ?').bind(body.state, me.account_id).first<InstallFlow>();
  if (!flow || flow.expires_at < now()) return fail(410, 'expired', 'That link expired. Click Enable again.');
  const may = flow.found ? await checkCode(flow, body.code) : flow.error ? 'ok' : 'waiting';
  if (may === 'waiting') return json({ status: 'waiting' }, 202);
  if (may === 'wrong') return fail(403, 'wrong_code');
  const took = await env.DB.prepare('DELETE FROM github_install_flows WHERE state = ?').bind(flow.state).run();
  if (!took.meta.changes) return fail(410, 'expired', 'That link expired. Click Enable again.');
  if (!flow.found) return fail(400, 'link_failed', flow.error || 'Linking GitHub didn’t finish. Try again.');

  const seen = JSON.parse(flow.found) as Seen;
  const t = now();
  await env.DB.prepare(
    `INSERT INTO github_installations (installation_id, account_id, account_login, repos, github_user, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
     ON CONFLICT(installation_id, account_id) DO UPDATE SET account_login = ?3, repos = ?4, github_user = ?5, updated_at = ?6`,
  )
    .bind(flow.installation_id, me.account_id, seen.login, seen.repos === '*' ? '*' : JSON.stringify(seen.repos), seen.user, t)
    .run();
  await notifyRoomGitHubApp(env, me.account_id);
  return githubAppStatus(env, me);
}

/** DELETE /v1/github/app/:installationId: stops forwarding PR webhooks for this installation to this account. */
export async function githubUninstall(env: Env, me: DeviceRow, installationId: string): Promise<Response> {
  await env.DB.prepare('DELETE FROM github_installations WHERE installation_id = ? AND account_id = ?')
    .bind(installationId, me.account_id)
    .run();
  await notifyRoomGitHubApp(env, me.account_id);
  return new Response(null, { status: 204 });
}

/** Verifies GitHub's X-Hub-Signature-256 header ("sha256=<hex>") using constant-time comparison. */
export async function verifyGitHubSignature(secret: string, rawBody: string, header: string | null): Promise<boolean> {
  if (!header || !header.startsWith('sha256=')) return false;
  const given = header.slice('sha256='.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)));
  const expected = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  return sameString(expected, given);
}

/** Seals a PR nudge to one Mac's X25519 public key: ephemeral X25519 -> HKDF-SHA256 -> AES-256-GCM (AAD = nudgeId). */
export async function sealPrNudge(publicKey: string, nudgeId: string, plain: PrNudgePlain): Promise<{ epk: string; sealed: string } | null> {
  const rawPub = fromB64url(publicKey);
  if (!rawPub || rawPub.length !== 32) return null;
  const theirs = await crypto.subtle.importKey('raw', rawPub, { name: 'X25519' }, false, []);
  const mine = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm, mine.privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const idBytes = new TextEncoder().encode(nudgeId);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: NUDGE_SALT, info: idBytes }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: idBytes }, key, new TextEncoder().encode(JSON.stringify(plain))));
  const box = new Uint8Array(12 + ct.length);
  box.set(iv);
  box.set(ct, 12);
  const epk = new Uint8Array((await crypto.subtle.exportKey('raw', mine.publicKey)) as ArrayBuffer);
  return { epk: b64url(epk), sealed: b64url(box) };
}

const PR_EVENTS = new Set(['pull_request', 'check_run', 'check_suite', 'status', 'pull_request_review', 'pull_request_review_comment', 'issue_comment']);

/** Extracts a compact PR nudge from a verified GitHub webhook payload, or null if unrelated. */
export function extractPrNudge(event: string, payload: Record<string, any>, at = now()): PrNudgePlain | null {
  if (!PR_EVENTS.has(event)) return null;
  const repo = typeof payload.repository?.full_name === 'string' ? payload.repository.full_name : '';
  if (!repo) return null;
  // issue_comment fires on plain issues too; only forward comments on pull requests.
  if (event === 'issue_comment' && !payload.issue?.pull_request) return null;

  const prNumber =
    typeof payload.pull_request?.number === 'number'
      ? payload.pull_request.number
      : event === 'issue_comment' && typeof payload.issue?.number === 'number'
        ? payload.issue.number
        : typeof payload.check_run?.pull_requests?.[0]?.number === 'number'
          ? payload.check_run.pull_requests[0].number
          : typeof payload.check_suite?.pull_requests?.[0]?.number === 'number'
            ? payload.check_suite.pull_requests[0].number
            : undefined;

  const headSha =
    typeof payload.pull_request?.head?.sha === 'string'
      ? payload.pull_request.head.sha
      : typeof payload.check_run?.head_sha === 'string'
        ? payload.check_run.head_sha
        : typeof payload.check_suite?.head_sha === 'string'
          ? payload.check_suite.head_sha
          : typeof payload.sha === 'string'
            ? payload.sha
            : undefined;

  const action =
    typeof payload.action === 'string'
      ? payload.action
      : event === 'status' && typeof payload.state === 'string'
        ? payload.state
        : undefined;

  return {
    repo,
    ...(prNumber !== undefined ? { prNumber } : {}),
    ...(headSha ? { headSha } : {}),
    event,
    ...(action ? { action } : {}),
    at,
  };
}

/** POST /v1/webhooks/github: verifies GitHub HMAC signature, seals compact PR nudges E2E, and forwards to Room DO. */
export async function receiveGitHubWebhook(env: Env, req: Request): Promise<Response> {
  if (!env.GITHUB_WEBHOOK_SECRET) return fail(503, 'github_app_not_set_up', 'GitHub webhooks are not configured.');
  // Refused before it is read when GitHub's content-length is over the limit; read only up to the limit without one.
  const raw = await readBody(req, MAX_WEBHOOK_BYTES);
  if (raw === null) return fail(413, 'too_large', 'Webhook payload too large.');
  const ok = await verifyGitHubSignature(env.GITHUB_WEBHOOK_SECRET, raw, req.headers.get('x-hub-signature-256'));
  if (!ok) return fail(401, 'invalid_signature', 'Invalid webhook signature.');

  const event = (req.headers.get('x-github-event') || '').trim();
  if (event === 'ping') return json({ ok: true, pong: true });

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(raw);
  } catch {
    return fail(400, 'bad_json', 'Invalid JSON.');
  }

  const installationId = payload.installation?.id !== undefined ? String(payload.installation.id) : '';
  if (!installationId) return json({ ok: true, ignored: true });

  // Installation lifecycle events keep the covered repo list current.
  if (event === 'installation') {
    const linked = await env.DB.prepare('SELECT account_id FROM github_installations WHERE installation_id = ?').bind(installationId).all<{ account_id: string }>();
    const accounts = (linked.results || []).map((r) => r.account_id);
    if (payload.action === 'deleted') {
      await env.DB.prepare('DELETE FROM github_installations WHERE installation_id = ?').bind(installationId).run();
      await Promise.all(accounts.map((id) => notifyRoomGitHubApp(env, id)));
      return json({ ok: true, removed: accounts.length });
    }
    const login = typeof payload.installation?.account?.login === 'string' ? payload.installation.account.login : null;
    const t = now();
    await env.DB.prepare('UPDATE github_installations SET account_login = COALESCE(?, account_login), updated_at = ? WHERE installation_id = ?').bind(login, t, installationId).run();
    // A confirmed link keeps the list GitHub gave for that person. One from before the check follows the install.
    const all = payload.installation?.repository_selection === 'all';
    if (all || Array.isArray(payload.repositories)) {
      await env.DB.prepare('UPDATE github_installations SET repos = ? WHERE installation_id = ? AND github_user IS NULL')
        .bind(all ? '*' : JSON.stringify(names(payload.repositories)), installationId)
        .run();
    }
    await Promise.all(accounts.map((id) => notifyRoomGitHubApp(env, id)));
    return json({ ok: true, updated: accounts.length });
  }

  if (event === 'installation_repositories') {
    const rows = await env.DB.prepare('SELECT * FROM github_installations WHERE installation_id = ?').bind(installationId).all<InstallationRow>();
    const added = names(payload.repositories_added);
    const removed = new Set(names(payload.repositories_removed));
    const selAll = payload.repository_selection === 'all';
    const owner = String(payload.installation?.account?.id ?? '');
    const sender = String(payload.sender?.id ?? '');
    const t = now();
    for (const row of rows.results || []) {
      // Someone's own account follows the install. In an organisation, a repository joins only the list of the person
      // who added it: the others may not be able to see it, and Manage in Settings asks GitHub again for them.
      const own = !row.github_user || row.github_user === owner;
      const cur = parseRepos(row.repos);
      const set = new Set<string>(cur === '*' ? [] : cur);
      if (own || row.github_user === sender) for (const r of added) set.add(r);
      for (const r of removed) set.delete(r);
      const next = own && selAll ? '*' : JSON.stringify([...set].sort());
      await env.DB.prepare('UPDATE github_installations SET repos = ?, updated_at = ? WHERE installation_id = ? AND account_id = ?')
        .bind(next, t, installationId, row.account_id)
        .run();
      await notifyRoomGitHubApp(env, row.account_id);
    }
    return json({ ok: true, updated: (rows.results || []).length });
  }

  const nudge = extractPrNudge(event, payload);
  if (!nudge) return json({ ok: true, ignored: true });

  const installs = await env.DB.prepare(`SELECT account_id, repos FROM github_installations WHERE installation_id = ?${counts(env)}`)
    .bind(installationId)
    .all<{ account_id: string; repos: string }>();
  const repo = nudge.repo.toLowerCase();
  const covers = (raw: string) => {
    const list = parseRepos(raw);
    return list === '*' || list.includes(repo);
  };
  const accountIds = (installs.results || []).filter((r) => covers(r.repos)).map((r) => r.account_id);
  if (!accountIds.length) return json({ ok: true, delivered: 0, queued: 0 });

  let delivered = 0;
  let queued = 0;
  const nudgeId = randomId(12);
  for (const accountId of accountIds) {
    // Seal individually to every approved Mac on this account; Room DO and storage never see plaintext.
    const devices = await env.DB.prepare(
      "SELECT id, public_key FROM devices WHERE account_id = ? AND kind = 'mac' AND approved_at IS NOT NULL AND denied_at IS NULL",
    )
      .bind(accountId)
      .all<{ id: string; public_key: string }>();
    const byDevice: Record<string, { epk: string; sealed: string }> = {};
    for (const d of devices.results || []) {
      const box = await sealPrNudge(d.public_key, nudgeId, nudge).catch(() => null);
      if (box) byDevice[d.id] = box;
    }
    if (!Object.keys(byDevice).length) continue;

    // Hash the coalesce key so offline DO storage doesn't even hold repo names in plaintext.
    const coalesceKey = await sha256b64url(`${accountId}:${nudge.repo.toLowerCase()}:${nudge.prNumber ?? nudge.headSha ?? ''}`);
    const room = env.ROOMS.get(env.ROOMS.idFromName(accountId));
    const res = await room.fetch('https://room/pr-nudge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: nudgeId, coalesceKey, byDevice, at: nudge.at }),
    });
    if (res.headers.get('x-delivered') === '1') delivered++;
    else queued++;
  }
  return json({ ok: true, delivered, queued }, 202);
}

async function notifyRoomGitHubApp(env: Env, accountId: string): Promise<void> {
  const room = env.ROOMS.get(env.ROOMS.idFromName(accountId));
  await room.fetch('https://room/notify?event=github_app', { method: 'POST' }).catch(() => undefined);
}
