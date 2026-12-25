/**
 * Sealing messages between your devices, so the relay passes them along without reading them.
 * The iPhone does the same with CryptoKit (see docs/relay-api.md, "What the apps put inside data").
 *
 * Each device has an X25519 key pair; the relay only hands out the public halves. Two devices get the
 * same 32-byte key from their own private key and the other's public key, then seal with ChaCha20-Poly1305.
 */
import crypto from 'node:crypto';

const SALT = Buffer.from('ao-relay-v1');
/** Sealed text longer than this goes in several room messages (the room takes 512 KB at most, envelope included). */
export const PART_CHARS = 256 * 1024;

export interface KeyPair {
  /** Raw 32-byte public key, base64url. Sent to the relay. */
  publicKey: string;
  /** Raw 32-byte private key, base64url. Kept in the Keychain. */
  privateKey: string;
}

export function newKeyPair(): KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { publicKey: publicKey.export({ format: 'jwk' }).x!, privateKey: privateKey.export({ format: 'jwk' }).d! };
}

/** The key two devices share. Same answer on both sides, whichever is "mine". */
export function sharedKey(mine: KeyPair, theirPublic: string): Buffer {
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', x: mine.publicKey, d: mine.privateKey }, format: 'jwk' });
  const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: theirPublic }, format: 'jwk' });
  const secret = crypto.diffieHellman({ privateKey: priv, publicKey: pub });
  const a = Buffer.from(mine.publicKey, 'base64url');
  const b = Buffer.from(theirPublic, 'base64url');
  const info = Buffer.compare(a, b) <= 0 ? Buffer.concat([a, b]) : Buffer.concat([b, a]);
  return Buffer.from(crypto.hkdfSync('sha256', secret, SALT, info, 32));
}

/** The key each device was first seen with, by device id, oldest first. */
export type KnownKeys = [id: string, publicKey: string][];
/** How many are remembered: far more than an account can have devices, removed ones included. */
const MAX_KNOWN = 500;

/**
 * The devices the relay lists, each with the key it was first seen with. A device has one key for as long as it's on
 * the account (signing in again makes a new device with a new id), so whatever the relay says later about an id we
 * know, we keep talking to the key we know. Save `known` and pass it in next time.
 */
export function firstKeys<T extends { id: string; publicKey: string }>(devices: T[], known: KnownKeys = []): { devices: T[]; known: KnownKeys } {
  const keys = new Map(known);
  for (const d of devices) if (!keys.has(d.id)) keys.set(d.id, d.publicKey);
  return {
    devices: devices.map((d) => (keys.get(d.id) === d.publicKey ? d : { ...d, publicKey: keys.get(d.id)! })),
    known: [...keys].slice(-MAX_KNOWN),
  };
}

/** Ties a sealed message to who sent it, who it's for and its id, so the relay can't bounce it back or swap it. */
function aad(from: string, to: string, id: string) {
  return Buffer.from(`ao1\n${from}\n${to}\n${id}`);
}

/** base64url(nonce ‖ ciphertext ‖ tag), the same layout as CryptoKit's ChaChaPoly.SealedBox.combined. */
export function seal(key: Buffer, plain: unknown, from: string, to: string, id: string): string {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  c.setAAD(aad(from, to, id), { plaintextLength: 0 });
  const body = Buffer.concat([c.update(JSON.stringify(plain), 'utf8'), c.final()]);
  return Buffer.concat([nonce, body, c.getAuthTag()]).toString('base64url');
}

/** The message, or null when it wasn't sealed with this key for this sender, receiver and id. */
export function open(key: Buffer, sealed: string, from: string, to: string, id: string): unknown {
  try {
    const box = Buffer.from(sealed, 'base64url');
    if (box.length < 28) return null;
    const d = crypto.createDecipheriv('chacha20-poly1305', key, box.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(aad(from, to, id), { plaintextLength: 0 });
    d.setAuthTag(box.subarray(box.length - 16));
    const text = Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]).toString('utf8');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export interface PrNudge {
  repo: string;
  prNumber?: number;
  headSha?: string;
  event: string;
  action?: string;
  at: number;
}

const PR_NUDGE_SALT = Buffer.from('surfers-pr-nudge-v1');

/**
 * Opens an E2E-sealed PR webhook nudge from the Relay (relay/src/github-app.ts):
 * ephemeral X25519 -> HKDF-SHA256 (salt "surfers-pr-nudge-v1", info id) -> AES-256-GCM (AAD = id).
 */
export function openPrNudge(mine: KeyPair, id: string, epk: string, sealed: string): PrNudge | null {
  try {
    const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', x: mine.publicKey, d: mine.privateKey }, format: 'jwk' });
    const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: epk }, format: 'jwk' });
    const secret = crypto.diffieHellman({ privateKey: priv, publicKey: pub });
    const aes = Buffer.from(crypto.hkdfSync('sha256', secret, PR_NUDGE_SALT, Buffer.from(id), 32));
    const box = Buffer.from(sealed, 'base64url');
    if (box.length < 28) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', aes, box.subarray(0, 12));
    d.setAAD(Buffer.from(id));
    d.setAuthTag(box.subarray(box.length - 16));
    const text = Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]).toString('utf8');
    const parsed = JSON.parse(text) as PrNudge;
    return typeof parsed?.repo === 'string' && typeof parsed?.event === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/** Splits sealed text into room messages: "<part>/<parts>/<text>", counting from 1. */
export function split(sealed: string): string[] {
  const n = Math.max(1, Math.ceil(sealed.length / PART_CHARS));
  return Array.from({ length: n }, (_, i) => `${i + 1}/${n}/${sealed.slice(i * PART_CHARS, (i + 1) * PART_CHARS)}`);
}

/**
 * The biggest sealed request the Mac puts back together. A file from the phone is base64 inside the request's JSON,
 * and the sealed request is base64 again: 30 MB of file is about 53.4 million characters. The limit was 40 million,
 * so a file over about 22 MB was dropped without an answer and the phone's chip spun for two minutes before
 * "didn't answer in time", though the app says 30 MB. Now the largest file allowed fits, with room for its headers.
 */
export const MAX_SEALED_CHARS = 64 * 1024 * 1024;

/** How many characters a body of this many bytes takes once it is base64 in the request and the request is sealed. */
export function sealedChars(bytes: number): number {
  const b64 = (n: number) => Math.ceil(n / 3) * 4;
  return b64(b64(bytes));
}

/** Puts parts back together, in the order they arrive. The room keeps order on one connection. */
export class Parts {
  private open = new Map<string, { chunks: string[]; n: number; at: number }>();
  /** The whole sealed text once the last part is in, else null. Drops anything malformed. */
  add(key: string, data: string, maxChars = MAX_SEALED_CHARS): string | null {
    const m = /^(\d{1,5})\/(\d{1,5})\/(.*)$/s.exec(data);
    if (!m) return null;
    const i = Number(m[1]);
    const n = Number(m[2]);
    if (n < 1 || i < 1 || i > n || n * PART_CHARS > maxChars + PART_CHARS) return null;
    if (n === 1) return m[3];
    const now = Date.now();
    for (const [k, v] of this.open) if (now - v.at > 120_000) this.open.delete(k);
    let p = this.open.get(key);
    if (i === 1 || !p) {
      if (i !== 1) return null;
      p = { chunks: [], n, at: now };
      this.open.set(key, p);
    }
    if (p.n !== n || p.chunks.length !== i - 1) {
      this.open.delete(key);
      return null;
    }
    p.chunks.push(m[3]);
    p.at = now;
    if (p.chunks.length < n) return null;
    this.open.delete(key);
    return p.chunks.join('');
  }
}

/** A sealed request's `ts` may be this far from the receiver's clock, either way. Its id is remembered that long. */
export const FRESH_MS = 2 * 60 * 1000;
/** A request without `ts` (an app from before it was added) can't be dated, so its id is remembered this long. */
const UNDATED_MS = 10 * 60 * 1000;
const MAX_REMEMBERED = 100_000;

/**
 * Stops a sealed request from running twice. The relay can record a message and send it again later: the seal still
 * opens, because sender, receiver and id are the same. So each sender puts `ts` (its clock, in milliseconds) inside
 * what it seals, and the receiver refuses a request whose `ts` is more than FRESH_MS off and remembers the ids it
 * has run for as long as their `ts` stays acceptable.
 *
 * Call check() only with a message that opened, so nobody without the key can fill the memory.
 * A request without `ts` is still run, once: its id is remembered for 10 minutes, and a copy sent after that would
 * run again. Follow-up: refuse those once every app in use sends `ts`.
 */
export class Replays {
  private seen = new Map<string, number>();
  private swept = 0;

  /** 'ok': run it. 'seen': this sender already sent this id. 'stale': its `ts` is too far from this clock. */
  check(from: string, id: string, ts: unknown, now = Date.now()): 'ok' | 'seen' | 'stale' {
    const dated = typeof ts === 'number' && Number.isFinite(ts);
    if (dated && Math.abs(now - (ts as number)) > FRESH_MS) return 'stale';
    if (now - this.swept > 30_000 || this.seen.size > MAX_REMEMBERED) {
      this.swept = now;
      for (const [k, until] of this.seen) if (until <= now) this.seen.delete(k);
      // Far more than any device sends in the window: drop the oldest rather than grow without end.
      for (const k of this.seen.keys()) {
        if (this.seen.size <= MAX_REMEMBERED) break;
        this.seen.delete(k);
      }
    }
    const key = `${from}\n${id}`;
    const until = this.seen.get(key);
    if (until !== undefined && until > now) return 'seen';
    // One past the last moment its `ts` passes, so a copy is always either remembered or stale.
    this.seen.set(key, dated ? (ts as number) + FRESH_MS + 1 : now + UNDATED_MS);
    return 'ok';
  }
}
