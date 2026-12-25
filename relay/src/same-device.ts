// Back to the app: how a browser step (signing in, linking another way in, a Google connector, the GitHub App) ends on
// the device that started it. Contract: docs/relay-api.md, "Back to the app".
//
// 1. The app's start call says where the browser should come back to:
//      a computer: { returnTo: "local", port }        -> http://127.0.0.1:<port>/back
//      an iPhone:  { returnTo: "app", returnCode: true } -> surfers://signed-in
// 2. When the step is done, the relay makes a one-time code, keeps its hash and sends the browser there with
//    ?flow=<flow>&code=<code>, or &error=1 when it didn't work.
// 3. The app's finish call needs that code. Without it the answer stays 202 waiting.
//
// Apps before 0.4.0 don't ask for a code. They keep working until vars.SAME_DEVICE is "1" (README.md).

import { type Env, randomId, sameString, sha256b64url } from './util';

const PHONE = 'surfers://signed-in';

/** Where the app wants the browser back. The port is the app's to pick; the rest is ours. Null: an app without codes. */
export function backAddress(body: Record<string, unknown> | null): string | null | 'bad_port' {
  if (body?.returnTo === 'local') {
    const port = body.port;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) return 'bad_port';
    return `http://127.0.0.1:${port}/back`;
  }
  return body?.returnTo === 'app' && body.returnCode === true ? PHONE : null;
}

export const BAD_PORT = 'port must be the app’s own local port, 1024 to 65535.';

/** Whether this relay only finishes a browser step with the app's one-time code. */
export const sameDeviceOnly = (env: Env) => env.SAME_DEVICE === '1';

/** Whether a flow ends with a code ("page" and "app" are apps from before it). */
export const endsWithCode = (returnTo: string | null): returnTo is string => !!returnTo && returnTo !== 'page' && returnTo !== 'app';

export async function newCode(): Promise<{ code: string; hash: string }> {
  const code = randomId(32);
  return { code, hash: await sha256b64url(code) };
}

/** Sends the browser to the app, with the code that finishes the flow or with word that it didn't work. */
export function sendBack(returnTo: string, flow: string, code: string | null): Response {
  const q = new URLSearchParams({ flow, ...(code ? { code } : { error: '1' }) });
  return new Response(null, { status: 303, headers: { location: `${returnTo}?${q}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

/** What a finish call may do: go on, keep waiting (the code hasn't reached the app yet), or be refused. */
export async function checkCode(row: { return_to: string | null; return_hash: string | null }, given: unknown): Promise<'ok' | 'waiting' | 'wrong'> {
  if (!endsWithCode(row.return_to)) return 'ok';
  if (given === undefined || !row.return_hash) return 'waiting';
  return typeof given === 'string' && given.length <= 128 && sameString(await sha256b64url(given), row.return_hash) ? 'ok' : 'wrong';
}
