/**
 * Telling an expired or revoked sign-in apart from everything else an AI's program can fail with.
 *
 * Every program words it its own way: Claude Code says "Not logged in · Please run /login", "OAuth token has
 * expired" or an API "authentication_error" (401); Codex "401 Unauthorized", "refresh token was already used" or
 * "login required"; Grok Build, Gemini CLI and Antigravity answer ACP's "Authentication required" (auth_required),
 * or pass on a 401 or "API key not valid". Only these get the "sign-in expired" card: network drops keep retrying
 * (isTransientError) and plan limits keep their own card (planLimit), so neither ever matches here.
 */

const SIGN_IN = new RegExp(
  [
    String.raw`not (logged|signed) in`,
    String.raw`isn.t (logged|signed) in`,
    String.raw`please (run )?\/?login`,
    String.raw`please sign in`,
    String.raw`login required`,
    String.raw`log ?in again`,
    String.raw`sign ?in again`,
    String.raw`re-?authenticate`,
    String.raw`auth(entication)?[ _]required`,
    String.raw`authentication[ _](error|failed)`,
    String.raw`unauthenticated`,
    String.raw`unauthori[sz]ed`,
    String.raw`\b401\b`,
    String.raw`oauth token (has )?(expired|been revoked)`,
    String.raw`(token|session|credentials?|sign-?in|login) (has |have |is )?(expired|been revoked|revoked)`,
    String.raw`refresh token`,
    String.raw`invalid[ _](api[ _]?key|x-api-key|bearer token|access token|token|credentials|grant)`,
    String.raw`api key not valid`,
    String.raw`incorrect api key`,
  ].join('|'),
  'i',
);

/** Words that mean a limit or the network, never a sign-in, even when a 401-looking number shows up beside them. */
const NOT_SIGN_IN = /\b429\b|usage limit|rate limit|quota|resource exhausted|overloaded|econnreset|etimedout|enotfound|econnrefused|socket hang up|fetch failed|network error/i;

/** Does this error from an AI's program say its sign-in (or API key) no longer works? */
export function isSignInError(text: string | undefined): boolean {
  if (!text) return false;
  return SIGN_IN.test(text) && !NOT_SIGN_IN.test(text);
}

/** The line an engine returns for it. The chat shows its own card; this is what a log or an older phone shows. */
export function signInLine(label: string, via: 'plan' | 'key' = 'plan'): string {
  return via === 'key' ? `${label} didn’t accept your API key. Update it in Settings, AI & Usage.` : `Your ${label} sign-in expired. Sign in again to carry on.`;
}

/**
 * The fake engine's expired sign-ins (demo, e2e): SURFERS_FAKE_SIGNIN_EXPIRED=claude (or a comma list of AIs) makes
 * every turn on them fail as Claude Code does when its sign-in has expired, until Sign in again "finishes".
 */
export const fakeSignIn = { expired: new Set((process.env.SURFERS_FAKE_SIGNIN_EXPIRED || '').split(',').map((s) => s.trim()).filter(Boolean)) };
