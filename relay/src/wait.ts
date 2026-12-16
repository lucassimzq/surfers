// Getting in without your other device. A device waiting to be allowed can start a 24-hour wait; every device already
// in is told at once, and the account's email too. If none of them says no, the device is in the next time it calls.
// Contract: docs/relay-api.md, "Without your other device".

import { type DeviceRow, LET_IN_FOR_MS, LONG_WAIT_MS, markActive, pairNumber, stateOf, tellRoom, waitIsOver } from './accounts';
import { tellEmails } from './email';
import { deviceWord, tellPhones } from './push';
import { type Env, fail, json, now, rateLimit } from './util';

const DAY = 24 * 60 * 60 * 1000;
/** Waits one account may start in a day, so a stranger can't fill your phone and inbox. */
export const WAITS_PER_DAY = 5;

/** POST /v1/me/wait, from the waiting device itself. Asking again keeps the time it already has. */
export async function startWait(env: Env, me: DeviceRow): Promise<Response> {
  const t = now();
  const state = stateOf(me);
  if (state === 'approved') return fail(409, 'already_allowed', 'This device is already in.');
  if (state === 'denied') return fail(403, 'denied', 'Your other device said no.');
  if (waitIsOver(me, t)) return fail(410, 'expired', 'That request expired. Sign in again.');
  // A remote server has no screen to ask from, and you pair it from a device you have.
  if (me.kind === 'computer') return fail(403, 'not_for_computers', 'Allow this computer on your Mac or iPhone.');
  if (me.wait_until) return json({ waitUntil: me.wait_until });
  if (!(await rateLimit(env, `wait:${me.account_id}`, WAITS_PER_DAY, DAY))) {
    return fail(429, 'slow_down', 'Too many devices asked today. Try again tomorrow, or allow this one on your other device.');
  }
  const until = t + LONG_WAIT_MS;
  // Only while it still waits: an answer that came in meanwhile stands.
  const set = await env.DB.prepare('UPDATE devices SET wait_until = ? WHERE id = ? AND approved_at IS NULL AND denied_at IS NULL AND wait_until IS NULL')
    .bind(until, me.id)
    .run();
  if (!set.meta.changes) {
    const is = await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(me.id).first<DeviceRow>();
    if (is && stateOf(is) === 'waiting' && is.wait_until) return json({ waitUntil: is.wait_until });
    return fail(409, 'already_answered', 'Your other device already answered.');
  }
  await tellRoom(env, me.account_id);
  await tellPhones(env, me.account_id, startedPayload(me, await pairNumber(me.public_key)), `allow-${me.id}`);
  await tellEmails(env, me.account_id, startedEmail(me));
  return json({ waitUntil: until });
}

/** The wait is over and nobody said no: the device is in. Returns it as it is now. */
export async function letInWhenDue(env: Env, me: DeviceRow): Promise<DeviceRow> {
  const t = now();
  if (stateOf(me) !== 'waiting' || !me.wait_until || me.wait_until > t || waitIsOver(me, t)) return me;
  const done = await env.DB.prepare(
    'UPDATE devices SET approved_at = ?1, let_in_at = ?1 WHERE id = ?2 AND approved_at IS NULL AND denied_at IS NULL AND wait_until <= ?1 AND wait_until > ?3',
  )
    .bind(t, me.id, t - LET_IN_FOR_MS)
    .run();
  const is = (await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(me.id).first<DeviceRow>()) ?? me;
  if (!done.meta.changes) return is;
  await markActive(env, me.account_id);
  await tellRoom(env, me.account_id);
  await tellPhones(env, me.account_id, gotInPayload(is), `allow-${me.id}`, me.id);
  return is;
}

const near = (d: DeviceRow) => (d.place ? ` near ${d.place}` : '');

export function startedPayload(d: DeviceRow, number: string) {
  return {
    aps: {
      alert: {
        title: `A new ${deviceWord(d)} wants in`,
        body: `“${d.name}”${near(d)} says it doesn’t have your other device. It gets in 24 hours from now unless you say no. Its number is ${number}.`,
      },
      sound: 'default',
      category: 'ALLOW_DEVICE',
    },
    surfers: { allow: d.id },
  };
}

export function gotInPayload(d: DeviceRow) {
  return {
    aps: {
      alert: { title: `A new ${deviceWord(d)} got in`, body: `“${d.name}”${near(d)} waited 24 hours and nobody said no. Not yours? Open Surfers to remove it.` },
      sound: 'default',
      category: 'ALLOW_DEVICE',
    },
    surfers: { allow: d.id },
  };
}

/** The device's own name stays out: whoever signed in picked it, and an email is an easy place to be fooled. */
export function startedEmail(d: DeviceRow) {
  const what = `A new ${deviceWord(d)}${near(d)}`;
  return {
    subject: `A new ${deviceWord(d)} wants into your Surfers account`,
    lines: [
      `${what} signed in to your Surfers account and says it doesn’t have your other device. It gets in 24 hours from now unless you say no.`,
      'If this is you, there’s nothing to do.',
      'If it isn’t, open Surfers on a device you already use and choose Don’t allow.',
    ],
  };
}
