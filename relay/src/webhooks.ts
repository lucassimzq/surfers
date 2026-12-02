// Webhook endpoints for event-driven Routines (Loops).
// PUT /v1/webhooks { routineId, token } -> registers token hash for this account's routine
// DELETE /v1/webhooks/:routineId        -> unregisters it
// POST /v1/hook/:token                  -> public webhook receiver; delivers live to connected Mac or queues in Room DO

import type { DeviceRow } from './accounts';
import { type Env, fail, json, now, readJson, sha256b64url } from './util';

const MAX_HOOK_BYTES = 64 * 1024;
const MAX_HOOKS_PER_ACCOUNT = 50;

export async function registerWebhook(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body) return fail(400, 'bad_request', 'Send JSON.');
  const routineId = typeof body.routineId === 'string' ? body.routineId.trim() : '';
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!/^rt_[\w-]+$/.test(routineId)) return fail(400, 'bad_routine', 'Invalid routine id.');
  if (!/^hk_[A-Za-z0-9_-]{16,80}$/.test(token)) return fail(400, 'bad_token', 'Invalid webhook token.');

  const count = await env.DB.prepare('SELECT COUNT(*) as n FROM webhooks WHERE account_id = ?').bind(me.account_id).first<{ n: number }>();
  const existing = await env.DB.prepare('SELECT token_hash FROM webhooks WHERE account_id = ? AND routine_id = ?')
    .bind(me.account_id, routineId)
    .first<{ token_hash: string }>();
  if (!existing && (count?.n ?? 0) >= MAX_HOOKS_PER_ACCOUNT) {
    return fail(429, 'too_many_webhooks', 'Webhook limit reached for this account.');
  }

  const hash = await sha256b64url(token);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM webhooks WHERE account_id = ? AND routine_id = ?').bind(me.account_id, routineId),
    env.DB.prepare('INSERT INTO webhooks (token_hash, account_id, routine_id, created_at) VALUES (?, ?, ?, ?)')
      .bind(hash, me.account_id, routineId, now()),
  ]);
  const origin = new URL(req.url).origin;
  return json({ ok: true, url: `${origin}/v1/hook/${token}` });
}

export async function deleteWebhook(env: Env, me: DeviceRow, routineId: string): Promise<Response> {
  await env.DB.prepare('DELETE FROM webhooks WHERE account_id = ? AND routine_id = ?').bind(me.account_id, routineId).run();
  return new Response(null, { status: 204 });
}

export async function receiveWebhook(env: Env, req: Request, token: string): Promise<Response> {
  if (!/^hk_[A-Za-z0-9_-]{16,80}$/.test(token)) return fail(404, 'not_found');
  const hash = await sha256b64url(token);
  const row = await env.DB.prepare('SELECT account_id, routine_id FROM webhooks WHERE token_hash = ?')
    .bind(hash)
    .first<{ account_id: string; routine_id: string }>();
  if (!row) return fail(404, 'not_found');

  const raw = await req.text();
  if (raw.length > MAX_HOOK_BYTES) return fail(413, 'too_large', 'Webhook payload exceeds 64 KB.');

  const eventHeader = req.headers.get('x-github-event') || req.headers.get('x-event-type') || undefined;
  const contentType = req.headers.get('content-type') || undefined;
  const payload = {
    routineId: row.routine_id,
    token,
    event: eventHeader,
    contentType,
    body: raw.slice(0, MAX_HOOK_BYTES),
    at: now(),
  };

  const room = env.ROOMS.get(env.ROOMS.idFromName(row.account_id));
  const res = await room.fetch('https://room/hook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const delivered = res.headers.get('x-delivered') === '1';
  return json({ ok: true, delivered, queued: !delivered }, 202);
}
