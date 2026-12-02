import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { FileSecrets } from '../src/server/secrets';
import { McpOAuth, NeedsSignIn } from '../src/server/mcp-oauth';
import { missingScopes, type GoogleBroker } from '../src/server/google-relay';

const GMAIL = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'];

/** Seals the way relay/src/google.ts does, so this checks the Mac opens exactly that. */
function sealLikeRelay(publicKey: string, flow: string, plain: unknown) {
  const mine = crypto.generateKeyPairSync('x25519');
  const theirs = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: publicKey }, format: 'jwk' });
  const secret = crypto.diffieHellman({ privateKey: mine.privateKey, publicKey: theirs });
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.from('surfers-google-v1'), Buffer.from(flow), 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(flow));
  const ct = Buffer.concat([c.update(JSON.stringify(plain), 'utf8'), c.final(), c.getAuthTag()]);
  return { epk: mine.publicKey.export({ format: 'jwk' }).x!, sealed: Buffer.concat([iv, ct]).toString('base64url') };
}

class FakeRelay implements GoogleBroker {
  publicKey = '';
  scopes: string[] = [];
  polls = 0;
  granted = GMAIL.join(' ');
  refreshed: string[] = [];
  refreshFails = false;
  async googleStart(scopes: string[], publicKey: string) {
    this.scopes = scopes;
    this.publicKey = publicKey;
    return { flow: 'flow1', url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=surfers' };
  }
  async googleFinish(flow: string) {
    if (++this.polls < 2) return { status: 'waiting' as const };
    return { status: 'done' as const, ...sealLikeRelay(this.publicKey, flow, { access_token: 'ya29.first', refresh_token: '1//r', expires_in: 3599, scope: this.granted }) };
  }
  async googleRefresh(refreshToken: string): Promise<OAuthTokens> {
    this.refreshed.push(refreshToken);
    if (this.refreshFails) throw new Error('Google ended this sign-in. Sign in with Google again.');
    return { access_token: 'ya29.renewed', expires_in: 3599, token_type: 'Bearer' };
  }
}

let tmp: string;
let oauth: McpOAuth;
let opened: string[];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-google-'));
  oauth = new McpOAuth(new FileSecrets(tmp));
  opened = [];
  oauth.open = (u) => opened.push(u);
});

afterEach(() => {
  oauth.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function signIn(t: Parameters<McpOAuth['start']>[0]) {
  return new Promise<Error | undefined>((resolve) => {
    void oauth.start(t, resolve).catch(resolve);
  });
}

describe('Google through the relay', () => {
  it('opens the relay’s Google link, collects the sealed tokens and renews through the relay', async () => {
    const relay = new FakeRelay();
    const t = { id: 'gmail1', url: 'https://gmailmcp.googleapis.com/mcp/v1', scopes: GMAIL, google: true, broker: relay };
    expect(await signIn(t)).toBeUndefined();
    expect(opened).toEqual(['https://accounts.google.com/o/oauth2/v2/auth?client_id=surfers']);
    expect(relay.scopes).toEqual(GMAIL);
    expect(await oauth.accessToken(t)).toBe('ya29.first');
    const saved = (await oauth.store.load('gmail1')).tokens!;
    expect(saved.via).toBe('relay');
    expect(saved.refresh_token).toBe('1//r');

    expect(await oauth.accessToken(t, true)).toBe('ya29.renewed');
    expect(relay.refreshed).toEqual(['1//r']);
    // Google sends no new refresh token on renewal: the old one stays.
    expect((await oauth.store.load('gmail1')).tokens!.refresh_token).toBe('1//r');

    relay.refreshFails = true;
    await expect(oauth.accessToken(t, true)).rejects.toBeInstanceOf(NeedsSignIn);
    // Signed out of Surfers: nothing to renew with.
    await expect(oauth.accessToken({ ...t, broker: undefined }, true)).rejects.toThrow(/Sign in to Surfers/);
  });

  it('refuses a sign-in where boxes were unticked at Google', async () => {
    const relay = new FakeRelay();
    relay.granted = GMAIL[0]!;
    const err = await signIn({ id: 'gmail2', url: 'https://gmailmcp.googleapis.com/mcp/v1', scopes: GMAIL, google: true, broker: relay });
    expect(err?.message).toMatch(/every box/);
    expect(await oauth.hasTokens('gmail2')).toBe(false);
  });

  it('can be cancelled while waiting', async () => {
    const relay = new FakeRelay();
    relay.googleFinish = async () => ({ status: 'waiting' as const });
    const done = signIn({ id: 'gmail3', url: 'https://gmailmcp.googleapis.com/mcp/v1', scopes: GMAIL, google: true, broker: relay });
    await new Promise((r) => setTimeout(r, 50));
    expect(oauth.waiting('gmail3')).toBe(true);
    oauth.cancel('gmail3');
    expect((await done)?.message).toBe('Cancelled');
    expect(oauth.waiting('gmail3')).toBe(false);
  });

  it('works out missing scopes', () => {
    expect(missingScopes(GMAIL, GMAIL.join(' '))).toEqual([]);
    expect(missingScopes(GMAIL, GMAIL[1])).toEqual([GMAIL[0]]);
    expect(missingScopes(GMAIL, undefined)).toEqual([]);
  });
});
