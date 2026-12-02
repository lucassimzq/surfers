// Checks RS256 JSON Web Tokens against a published key set (JWKS): Apple's sign-in tokens and Cloudflare Access.

import { fromB64url, now } from './util';

interface Jwk extends JsonWebKey {
  kid?: string;
}

/** Keys are kept this long per URL; a token with an unknown kid fetches them again at once. */
const KEYS_FOR_MS = 60 * 60 * 1000;
const keySets = new Map<string, { at: number; keys: Jwk[] }>();

async function keysFrom(url: string, fetcher: typeof fetch, fresh: boolean): Promise<Jwk[]> {
  const hit = keySets.get(url);
  if (hit && !fresh && now() - hit.at < KEYS_FOR_MS) return hit.keys;
  const res = await fetcher(url);
  if (!res.ok) throw new Error(`keys at ${url} answered ${res.status}`);
  const keys = ((await res.json()) as { keys?: Jwk[] }).keys ?? [];
  keySets.set(url, { at: now(), keys });
  return keys;
}

function part(s: string | undefined): Record<string, unknown> | null {
  const bytes = s ? fromB64url(s) : null;
  if (!bytes) return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

export interface JwtCheck {
  jwksUrl: string;
  issuer: string;
  /** The token's aud must be (or include) one of these. */
  audience: string[];
  fetcher?: typeof fetch;
}

/** The token's claims if its signature, issuer, audience and expiry are good; otherwise null. */
export async function verifyJwt(token: string, check: JwtCheck): Promise<Record<string, unknown> | null> {
  const [h, p, s] = token.split('.');
  const head = part(h);
  const claims = part(p);
  const sig = s ? fromB64url(s) : null;
  if (!head || !claims || !sig || head.alg !== 'RS256' || typeof head.kid !== 'string') return null;

  const fetcher = check.fetcher ?? fetch;
  let jwk = (await keysFrom(check.jwksUrl, fetcher, false)).find(k => k.kid === head.kid);
  if (!jwk) jwk = (await keysFrom(check.jwksUrl, fetcher, true)).find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;

  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const t = now() / 1000;
  if (claims.iss !== check.issuer) return null;
  if (!auds.some(a => typeof a === 'string' && check.audience.includes(a))) return null;
  if (typeof claims.exp !== 'number' || claims.exp < t) return null;
  if (typeof claims.nbf === 'number' && claims.nbf > t + 60) return null;
  return claims;
}

/** For tests: forget cached key sets. */
export function forgetKeys(): void {
  keySets.clear();
}
