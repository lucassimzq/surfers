// Official Surfers GitHub App webhook receiver & 1-click installation link flow.
// Users never paste webhook URLs or secrets: GITHUB_WEBHOOK_SECRET lives only on the relay.
//
// 1. Mac:    GET  /v1/github/app                       -> { configured, slug?, installations }
// 2. Mac:    POST /v1/github/app/install               -> { state, url, expiresAt }
// 3. GitHub: GET  /v1/github/callback?installation_id=&state= -> links installation to account, notifies Room
// 4. Mac:    DELETE /v1/github/app/:installationId     -> unlinks installation from account
// 5. GitHub: POST /v1/webhooks/github                  -> verifies X-Hub-Signature-256, seals compact nudge to each
//                                                         approved Mac's X25519 public key (AES-256-GCM, salt
//                                                         "surfers-pr-nudge-v1"), delivers live or coalesces in DO.

import type { DeviceRow } from './accounts';
import { type Env, b64url, esc, fail, fromB64url, json, now, page, randomId, rateLimit, readBody, sameString, sha256b64url } from './util';

const FLOW_TTL_MS = 15 * 60 * 1000;
const MAX_WEBHOOK_BYTES = 512 * 1024;
const NUDGE_SALT = new TextEncoder().encode('surfers-pr-nudge-v1');

export interface InstallationRow {
  installation_id: string;
  account_id: string;
  account_login: string | null;
  repos: string;
  created_at: number;
  updated_at: number;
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
  const rows = await env.DB.prepare('SELECT * FROM github_installations WHERE account_id = ? ORDER BY updated_at DESC')
    .bind(me.account_id)
    .all<InstallationRow>();
  return json({
    configured: true,
    slug: env.GITHUB_APP_SLUG,
    installations: (rows.results || []).map(installationView),
  });
}

/** POST /v1/github/app/install: creates a 15-minute state token and returns GitHub's 1-click install URL. */
export async function githubInstallStart(env: Env, me: DeviceRow): Promise<Response> {
  if (!appConfigured(env)) return fail(503, 'github_app_not_set_up', 'Instant GitHub PR webhooks are not configured on this relay yet.');
  if (!(await rateLimit(env, `github:install:${me.id}`, 30, 60 * 60 * 1000))) return fail(429, 'slow_down', 'Too many tries. Wait a few minutes.');
  const t = now();
  await env.DB.prepare('DELETE FROM github_install_flows WHERE expires_at < ?').bind(t).run();
  const state = randomId(24);
  const expiresAt = t + FLOW_TTL_MS;
  await env.DB.prepare('INSERT INTO github_install_flows (state, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(state, me.account_id, t, expiresAt)
    .run();
  const slug = encodeURIComponent(env.GITHUB_APP_SLUG!);
  return json({
    state,
    url: `https://github.com/apps/${slug}/installations/new?state=${encodeURIComponent(state)}`,
    expiresAt,
  });
}

/** GET /v1/github/callback: GitHub Setup URL redirect after the owner installs or updates the Surfers GitHub App. */
export async function githubInstallCallback(env: Env, req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const state = q.get('state') || '';
  const installationId = (q.get('installation_id') || '').trim();
  if (!state || !/^\d{1,20}$/.test(installationId)) {
    return page('Not linked', '<h1>Could not link GitHub</h1><p>Missing installation details. Go back to Surfers and try again.</p>', 400);
  }
  const flow = await env.DB.prepare('SELECT state, account_id, expires_at FROM github_install_flows WHERE state = ?')
    .bind(state)
    .first<{ state: string; account_id: string; expires_at: number }>();
  if (!flow || flow.expires_at < now()) {
    return page('Expired', '<h1>That link expired</h1><p>Go back to Surfers and click Enable again.</p>', 410);
  }
  await env.DB.prepare('DELETE FROM github_install_flows WHERE state = ?').bind(state).run();

  const t = now();
  await env.DB.prepare(
    `INSERT INTO github_installations (installation_id, account_id, repos, created_at, updated_at)
     VALUES (?1, ?2, '*', ?3, ?3)
     ON CONFLICT(installation_id, account_id) DO UPDATE SET updated_at = ?3`,
  )
    .bind(installationId, flow.account_id, t)
    .run();
  await notifyRoomGitHubApp(env, flow.account_id);
  return page('Instant PR updates on', `<h1>Instant PR updates are on</h1><p>Linked GitHub installation ${esc(installationId)}. Go back to Surfers — you can close this tab.</p>`);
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
    const repos =
      payload.installation?.repository_selection === 'all'
        ? '*'
        : JSON.stringify(((payload.repositories as { full_name?: string }[] | undefined) || []).map((r) => r.full_name?.toLowerCase()).filter(Boolean));
    await env.DB.prepare('UPDATE github_installations SET account_login = COALESCE(?, account_login), repos = ?, updated_at = ? WHERE installation_id = ?')
      .bind(login, repos, now(), installationId)
      .run();
    await Promise.all(accounts.map((id) => notifyRoomGitHubApp(env, id)));
    return json({ ok: true, updated: accounts.length });
  }

  if (event === 'installation_repositories') {
    const rows = await env.DB.prepare('SELECT * FROM github_installations WHERE installation_id = ?').bind(installationId).all<InstallationRow>();
    const added = ((payload.repositories_added as { full_name?: string }[] | undefined) || []).map((r) => r.full_name?.toLowerCase()).filter((x): x is string => !!x);
    const removed = new Set(((payload.repositories_removed as { full_name?: string }[] | undefined) || []).map((r) => r.full_name?.toLowerCase()).filter((x): x is string => !!x));
    const selAll = payload.repository_selection === 'all';
    const t = now();
    for (const row of rows.results || []) {
      let next = '*';
      if (!selAll) {
        const cur = parseRepos(row.repos);
        const set = new Set<string>(cur === '*' ? [] : cur);
        for (const r of added) set.add(r);
        for (const r of removed) set.delete(r);
        next = JSON.stringify([...set].sort());
      }
      await env.DB.prepare('UPDATE github_installations SET repos = ?, updated_at = ? WHERE installation_id = ? AND account_id = ?')
        .bind(next, t, installationId, row.account_id)
        .run();
      await notifyRoomGitHubApp(env, row.account_id);
    }
    return json({ ok: true, updated: (rows.results || []).length });
  }

  const nudge = extractPrNudge(event, payload);
  if (!nudge) return json({ ok: true, ignored: true });

  const installs = await env.DB.prepare('SELECT account_id FROM github_installations WHERE installation_id = ?')
    .bind(installationId)
    .all<{ account_id: string }>();
  const accountIds = (installs.results || []).map((r) => r.account_id);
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
