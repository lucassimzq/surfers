// The relay's front door. Contract: docs/relay-api.md.

import { accountView, authDevice, type AccountRow, type DeviceRow, deviceView, markActive, loginsOf, pairNumber, stateOf, tellRoom, WAIT_IS_OVER, waitIsOver } from './accounts';
import { admin } from './admin';
import { canPush, clearToken, send, sendLive, setToken } from './push';
import { appleCallback, appleNative, finish, googleCallback, linkApple, linkFinish, linkStart, providers, start, testPage, unlink } from './auth';
import { emailStart, emailVerify } from './email';
import { googleFinish, googleRefresh, googleStart } from './google';
import { claimPair, createPair, joinPage } from './pair';
import { letInWhenDue, startWait } from './wait';
import { deleteWebhook, receiveWebhook, registerWebhook } from './webhooks';
import { githubAppStatus, githubInstallCallback, githubInstallFinish, githubInstallStart, githubUninstall, receiveGitHubWebhook } from './github-app';
import { type Env, fail, json, now, readJson } from './util';

export { Room } from './room';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env);
    } catch (err) {
      console.error('relay error', err);
      return fail(500, 'server_error');
    }
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(req.url);
  const method = req.method;

  if (pathname === '/' && method === 'GET') return json({ service: 'surfers-relay', signIn: providers(env, req) });

  // Sign-in
  if (pathname === '/v1/auth/start' && method === 'POST') return start(env, req);
  if (pathname === '/v1/auth/google/callback' && method === 'GET') return googleCallback(env, req);
  if (pathname === '/v1/auth/test' && method === 'GET') return testPage(env, req);
  if (pathname === '/v1/auth/finish' && method === 'POST') return finish(env, req);
  if (pathname === '/v1/auth/apple' && method === 'POST') return appleNative(env, req);
  if (pathname === '/v1/auth/apple/callback' && method === 'POST') return appleCallback(env, req);
  if (pathname === '/v1/auth/email/start' && method === 'POST') return emailStart(env, req);
  if (pathname === '/v1/auth/email/verify' && method === 'POST') return emailVerify(env, req);
  if (pathname === '/v1/pair/claim' && method === 'POST') return claimPair(env, req);
  // The page the Mac's iPhone QR code opens: it hands the code to Surfers on the phone.
  if (pathname === '/join' && method === 'GET') return joinPage(env);
  const hook = /^\/v1\/hook\/([A-Za-z0-9_-]+)$/.exec(pathname);
  if (hook && method === 'POST') return receiveWebhook(env, req, hook[1]!);
  // Official Surfers GitHub App webhooks (HMAC-SHA256 verified) & 1-click install callback.
  if (pathname === '/v1/webhooks/github' && method === 'POST') return receiveGitHubWebhook(env, req);
  if (pathname === '/v1/github/callback' && method === 'GET') return githubInstallCallback(env, req);

  if (pathname === '/admin' && method === 'GET') return admin(env, req);

  // Everything below needs a device token.
  if (!pathname.startsWith('/v1/')) return fail(404, 'not_found');
  const found = await authDevice(env, req);
  if (!found) return fail(401, 'signed_out', 'Sign in again.');
  const me = await letInWhenDue(env, found);

  if (pathname === '/v1/me' && method === 'GET') return whoAmI(env, me);

  // Without your other device: this one gets in after 24 hours unless another says no.
  if (pathname === '/v1/me/wait' && method === 'POST') return startWait(env, me);

  // A device that hasn't been allowed yet may only ask how it stands, start that wait, or give up.
  if (stateOf(me) !== 'approved') {
    if (pathname === '/v1/signout' && method === 'POST') return signOut(env, me);
    return fail(403, stateOf(me) === 'denied' ? 'denied' : 'waiting_for_approval', 'Allow this device on one already signed in.');
  }

  // A remote computer (surfers-node) is a tool of the account, not a way to run it: it may see the device list
  // (GET /v1/me, above), sit in the room and sign itself out. Never 401 here: the apps read 401 as "signed out".
  if (me.kind === 'computer') {
    const mayConnect = pathname === '/v1/connect' && method === 'GET';
    const maySignOut = pathname === '/v1/signout' && method === 'POST';
    if (!mayConnect && !maySignOut) return fail(403, 'not_for_computers', 'A remote computer can’t do this. Use your Mac or iPhone.');
  }

  // A remote viewer (another computer signed in only to view and drive your host computer) may read /v1/me, report
  // its own system version, sit in the room and sign itself out. Account changes stay on your main computer or iPhone.
  if (me.kind === 'viewer') {
    const mayReport = pathname === '/v1/me' && method === 'PUT';
    const mayConnect = pathname === '/v1/connect' && method === 'GET';
    const maySignOut = pathname === '/v1/signout' && method === 'POST';
    if (!mayReport && !mayConnect && !maySignOut) {
      return fail(403, 'not_for_viewers', 'Manage your account from your main computer or iPhone.');
    }
  }

  if (pathname === '/v1/me' && method === 'PUT') return tellAboutMe(env, me, req);
  if (pathname === '/v1/account' && method === 'DELETE') return deleteAccount(env, me);

  // Settings: link another way in (Google, Apple) to this account, or remove one.
  if (pathname === '/v1/account/link/start' && method === 'POST') return linkStart(env, me, req);
  if (pathname === '/v1/account/link/finish' && method === 'POST') return linkFinish(env, me, req);
  if (pathname === '/v1/account/link/apple' && method === 'POST') return linkApple(env, me, req);
  const login = /^\/v1\/account\/logins\/([a-z]+)$/.exec(pathname);
  if (login && method === 'DELETE') return unlink(env, me, login[1]!);

  if (pathname === '/v1/connect' && method === 'GET') {
    if (req.headers.get('upgrade') !== 'websocket') return fail(426, 'expected_websocket');
    const room = env.ROOMS.get(env.ROOMS.idFromName(me.account_id));
    const headers = new Headers({ upgrade: 'websocket', 'x-device-id': me.id, 'x-device-kind': me.kind });
    return room.fetch('https://room/connect', { headers });
  }

  if (pathname === '/v1/signout' && method === 'POST') return signOut(env, me);

  // iPhone notifications: a phone signs itself up; any device of the account can send it a sealed one.
  if (pathname === '/v1/push' && method === 'PUT') return setToken(env, me, req);
  if (pathname === '/v1/push' && method === 'DELETE') return clearToken(env, me);
  if (pathname === '/v1/push/send' && method === 'POST') return send(env, me, req);
  // Work shown on a phone's Lock Screen: how far it is, nothing else.
  if (pathname === '/v1/push/live' && method === 'POST') return sendLive(env, me, req);

  // Google sign-in for the Gmail, Calendar and Drive connectors (google.ts).
  if (pathname === '/v1/google/start' && method === 'POST') return googleStart(env, me, req);
  if (pathname === '/v1/google/finish' && method === 'POST') return googleFinish(env, me, req);
  if (pathname === '/v1/google/refresh' && method === 'POST') return googleRefresh(env, me, req);

  // Remote computer pairing (BYO VPS / Cloud), or your iPhone from the Mac's QR code: a 10-minute single-use code.
  if (pathname === '/v1/pair' && method === 'POST') return createPair(env, me, req);

  // Event-driven routine webhooks: register or remove a personal hook URL.
  if (pathname === '/v1/webhooks' && method === 'PUT') return registerWebhook(env, me, req);
  const delHook = /^\/v1\/webhooks\/([\w-]+)$/.exec(pathname);
  if (delHook && method === 'DELETE') return deleteWebhook(env, me, delHook[1]!);

  // Instant GitHub PR webhooks via the official Surfers GitHub App (github-app.ts).
  if (pathname === '/v1/github/app' && method === 'GET') return githubAppStatus(env, me);
  if (pathname === '/v1/github/app/install' && method === 'POST') return githubInstallStart(env, me, req);
  if (pathname === '/v1/github/app/finish' && method === 'POST') return githubInstallFinish(env, me, req);
  const delGh = /^\/v1\/github\/app\/(\d{1,20})$/.exec(pathname);
  if (delGh && method === 'DELETE') return githubUninstall(env, me, delGh[1]!);

  const m = /^\/v1\/devices\/([A-Za-z0-9_-]+)$/.exec(pathname);
  if (m && method === 'DELETE') {
    const target = await env.DB.prepare('SELECT id FROM devices WHERE id = ? AND account_id = ?')
      .bind(m[1], me.account_id)
      .first<{ id: string }>();
    if (!target) return fail(404, 'no_such_device');
    await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(target.id).run();
    await tellRoom(env, me.account_id, { kick: target.id });
    return new Response(null, { status: 204 });
  }

  const answer = /^\/v1\/devices\/([A-Za-z0-9_-]+)\/(allow|deny)$/.exec(pathname);
  if (answer && method === 'POST') return allowOrDeny(env, me, answer[1]!, answer[2] === 'allow');

  return fail(404, 'not_found');
}

async function signOut(env: Env, me: DeviceRow): Promise<Response> {
  await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(me.id).run();
  await tellRoom(env, me.account_id, { kick: me.id });
  return new Response(null, { status: 204 });
}

/** POST /v1/devices/:id/allow or /deny, from a device already in. Works both ways: a phone allows a Mac and back. */
async function allowOrDeny(env: Env, me: DeviceRow, id: string, allow: boolean): Promise<Response> {
  const target = await env.DB.prepare('SELECT * FROM devices WHERE id = ? AND account_id = ?').bind(id, me.account_id).first<DeviceRow>();
  if (!target) return fail(404, 'no_such_device');
  const state = stateOf(target);
  if (state === 'approved') return allow ? new Response(null, { status: 204 }) : fail(409, 'already_allowed', 'Remove it instead.');
  if (state === 'waiting' && waitIsOver(target)) return fail(410, 'expired', 'That request expired.');
  if (allow) {
    if (state === 'denied') return fail(409, 'denied', 'That device was refused. It can sign in again to ask again.');
    await env.DB.prepare('UPDATE devices SET approved_at = ?, wait_until = NULL WHERE id = ? AND approved_at IS NULL AND denied_at IS NULL').bind(now(), target.id).run();
    await markActive(env, me.account_id);
  } else {
    const said = await env.DB.prepare('UPDATE devices SET denied_at = ?, wait_until = NULL WHERE id = ? AND approved_at IS NULL').bind(now(), target.id).run();
    // Its wait ran out a moment before: it's in, so saying no means removing it.
    if (!said.meta.changes) return fail(409, 'already_allowed', 'It just got in. Remove it instead.');
  }
  await tellRoom(env, me.account_id);
  return new Response(null, { status: 204 });
}

/** PUT /v1/me { appVersion?, osVersion?, model?, ais? }: what Surfers counts about this device. Sent at launch. */
async function tellAboutMe(env: Env, me: DeviceRow, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body) return fail(400, 'bad_request', 'Send JSON.');
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined);
  const set: Record<string, string> = {};
  for (const [field, column, max] of [['appVersion', 'app_version', 40], ['osVersion', 'os_version', 40], ['model', 'model', 60]] as const) {
    const v = text(body[field], max);
    if (v) set[column] = v;
  }
  if (Array.isArray(body.ais)) {
    const names = body.ais.filter((a): a is string => typeof a === 'string' && /^[A-Za-z0-9 ._-]{1,32}$/.test(a)).map(a => a.toLowerCase());
    set.ais = [...new Set(names)].slice(0, 12).join(',');
  }
  const columns = Object.keys(set);
  if (columns.length) {
    await env.DB.prepare(`UPDATE devices SET ${columns.map(c => `${c} = ?`).join(', ')} WHERE id = ?`)
      .bind(...columns.map(c => set[c]), me.id)
      .run();
  }
  return new Response(null, { status: 204 });
}

/** DELETE /v1/account: signs every device out and erases the account, its sign-in ways and its counts. */
async function deleteAccount(env: Env, me: DeviceRow): Promise<Response> {
  const emails = await env.DB.prepare('SELECT DISTINCT email FROM identities WHERE account_id = ? AND email IS NOT NULL').bind(me.account_id).all<{ email: string }>();
  await env.DB.batch([
    ...emails.results.map(r => env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(r.email)),
    env.DB.prepare('DELETE FROM computer_pairs WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM webhooks WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM github_install_flows WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM github_installations WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM google_links WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM active_days WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM identities WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM devices WHERE account_id = ?').bind(me.account_id),
    env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(me.account_id),
  ]);
  await tellRoom(env, me.account_id, { kick: '*' });
  return new Response(null, { status: 204 });
}

/**
 * GET /v1/me. A waiting or refused device sees only its own state and number. A device that is in sees every device,
 * including ones waiting to be allowed (with their number), but not refused ones. `can`: what this relay does beyond
 * the first version ('live': POST /v1/push/live).
 */
async function whoAmI(env: Env, me: DeviceRow): Promise<Response> {
  const account = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(me.account_id).first<AccountRow>();
  const accountOut = account ? accountView(account, await loginsOf(env, account.id)) : null;
  if (stateOf(me) !== 'approved') {
    // Nobody answered in time: the app offers to try again.
    const status = stateOf(me) === 'waiting' && waitIsOver(me) ? 'expired' : stateOf(me);
    return json({ status, account: accountOut, device: deviceView(me), number: await pairNumber(me.public_key) });
  }
  const devices = await env.DB.prepare('SELECT * FROM devices WHERE account_id = ? AND denied_at IS NULL AND (approved_at IS NOT NULL OR NOT (' + WAIT_IS_OVER + ')) ORDER BY created_at')
    .bind(me.account_id, now())
    .all<DeviceRow>();
  const list = await Promise.all(
    devices.results.map(async d => ({ ...deviceView(d), ...(stateOf(d) === 'waiting' ? { number: await pairNumber(d.public_key) } : {}) })),
  );
  // What this relay can do that an older one can't, so an app doesn't start something that would stand still.
  return json({ status: 'approved', account: accountOut, device: deviceView(me), devices: list, can: canPush(env) ? ['live'] : [] });
}
