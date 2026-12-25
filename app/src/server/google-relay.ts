/**
 * Google sign-in for the Gmail, Calendar and Drive connectors through the relay, with Surfers' own Google client
 * (relay/src/google.ts has the whole flow). The relay trades the code and renews tokens, because both need the
 * client's secret; it hands the tokens back sealed to a key made for that one sign-in, and keeps none of them.
 */
import crypto from 'node:crypto';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { BackHere } from './browser-step.js';

/** What the relay offers. RelayLink is one, once signed in. */
export interface GoogleBroker {
  googleStart(scopes: string[], publicKey: string, back: BackHere): Promise<{ flow: string; url: string; expiresAt?: number }>;
  /** `code`: what the browser brought back (browser-step.ts). */
  googleFinish(flow: string, code?: string): Promise<{ status: 'waiting' } | { status: 'done'; epk: string; sealed: string }>;
  googleRefresh(refreshToken: string): Promise<OAuthTokens>;
}

export interface LinkKey {
  publicKey: string;
  privateKey: crypto.KeyObject;
}

/** A throwaway X25519 key for one sign-in. The relay seals Google's answer to it. */
export function newLinkKey(): LinkKey {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { publicKey: publicKey.export({ format: 'jwk' }).x!, privateKey };
}

/** Opens what the relay sealed: X25519 -> HKDF-SHA256 -> AES-256-GCM, with the flow as additional data. */
export function openTokens(key: LinkKey, flow: string, epk: string, sealed: string): OAuthTokens {
  const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: epk }, format: 'jwk' });
  const secret = crypto.diffieHellman({ privateKey: key.privateKey, publicKey: pub });
  const aes = Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.from('surfers-google-v1'), Buffer.from(flow), 32));
  const box = Buffer.from(sealed, 'base64url');
  if (box.length < 28) throw new Error('The relay sent back something that isn’t a sign-in');
  const d = crypto.createDecipheriv('aes-256-gcm', aes, box.subarray(0, 12));
  d.setAAD(Buffer.from(flow));
  d.setAuthTag(box.subarray(box.length - 16));
  const text = Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]).toString('utf8');
  const t = JSON.parse(text) as OAuthTokens;
  if (typeof t.access_token !== 'string') throw new Error('Google sent no access token');
  return t;
}

/** Scopes asked for that Google didn't give (someone unticked a box on the consent screen). */
export function missingScopes(asked: string[] | undefined, granted: string | undefined): string[] {
  if (!asked?.length || granted === undefined) return [];
  const got = new Set(granted.split(/\s+/));
  return asked.filter((s) => !got.has(s));
}
