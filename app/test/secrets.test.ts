import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileSecrets, KeychainSecrets, WindowsSecrets, keychainProblem, makeSecrets, splitValue } from '../src/server/secrets.js';

describe('makeSecrets', () => {
  it('uses FileSecrets under Vitest so tests never touch the login Keychain', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-makesec-'));
    try {
      expect(makeSecrets(d)).toBeInstanceOf(FileSecrets);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('splitValue', () => {
  it('keeps every part under the limit once quoted, and joins back to the value', () => {
    const v = 'ab"c\\d'.repeat(500) + 'é🙂'.repeat(300);
    const parts = splitValue(v, 100);
    expect(parts.join('')).toBe(v);
    for (const p of parts) expect(Buffer.byteLength(p.replace(/\\/g, '\\\\').replace(/"/g, '\\"'))).toBeLessThanOrEqual(100);
  });

  it('never splits inside a character', () => {
    for (const p of splitValue('🙂'.repeat(50), 9)) expect(p).toMatch(/^(🙂)+$/u);
  });
});

describe('keychainProblem', () => {
  it("never repeats security's output, which holds the secret", () => {
    const err = 'security: unknown command "_tracking_write super-secret-token": returned 1';
    expect(keychainProblem(err)).not.toContain('secret');
    expect(keychainProblem(err)).not.toContain('_tracking_write');
  });

  it('says when the Keychain is locked', () => {
    expect(keychainProblem('User interaction is not allowed.')).toMatch(/locked/);
  });
});

// A throwaway keychain file, so nothing touches the login keychain.
describe.skipIf(process.platform !== 'darwin')('KeychainSecrets', () => {
  let dir = '';
  let file = '';
  let k: KeychainSecrets;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-keychain-'));
    file = path.join(dir, 'test.keychain-db');
    execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', file]);
    k = new KeychainSecrets(file);
  });

  afterAll(() => {
    try {
      execFileSync('/usr/bin/security', ['delete-keychain', file]);
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('saves a short value as one entry', async () => {
    await k.set('mcp:short', 'pa"ss\\word');
    expect(await k.get('mcp:short')).toBe('pa"ss\\word');
  });

  it('saves a sign-in longer than security -i can read in one line', async () => {
    // Like Datadog's: a long scope list. Past 4096 bytes, security ran the rest as a command.
    const scopes = Array.from({ length: 400 }, (_, i) => `scope_${i}_error_tracking_write`).join(' ');
    const v = JSON.stringify({ tokens: { access_token: 'x'.repeat(900), scope: scopes } });
    expect(v.length).toBeGreaterThan(8000);
    await k.set('mcp:datadog:oauth', v);
    expect(await k.get('mcp:datadog:oauth')).toBe(v);
  });

  it('drops leftover parts when a long value gets shorter, and on remove', async () => {
    await k.set('mcp:shrink', 'y'.repeat(9000));
    await k.set('mcp:shrink', 'y'.repeat(4500));
    expect(await k.get('mcp:shrink')).toBe('y'.repeat(4500));
    await k.set('mcp:shrink', 'short');
    expect(await k.get('mcp:shrink')).toBe('short');
    expect(() => execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'Surfers', '-a', 'mcp:shrink#1', file], { stdio: 'ignore' })).toThrow();
    await k.set('mcp:shrink', 'z'.repeat(9000));
    await k.remove('mcp:shrink');
    expect(await k.get('mcp:shrink')).toBeUndefined();
    expect(() => execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'Surfers', '-a', 'mcp:shrink#2', file], { stdio: 'ignore' })).toThrow();
  });

  it('keeps a value that looks like the split marker, old or new', async () => {
    await k.set('mcp:odd', 'surfers-split:3');
    expect(await k.get('mcp:odd')).toBe('surfers-split:3');
    await k.set('mcp:odd2', 'ao-split:3');
    expect(await k.get('mcp:odd2')).toBe('ao-split:3');
  });

  // Secrets saved by Agent Orchestrator builds, under the old service name.
  const has = (service: string, account: string) => {
    try {
      execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, file], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const addOld = (account: string, value: string) => execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', 'Agent Orchestrator', '-a', account, '-w', value, file]);

  it('moves a secret from the old Agent Orchestrator service on first read', async () => {
    addOld('claude', 'sk-old');
    expect(await k.get('claude')).toBe('sk-old');
    expect(has('Surfers', 'claude')).toBe(true);
    expect(has('Agent Orchestrator', 'claude')).toBe(false);
    expect(await k.get('claude')).toBe('sk-old');
  });

  it('moves a split secret, with the old marker, and all its parts', async () => {
    addOld('mcp:big', 'ao-split:2');
    addOld('mcp:big#1', 'a'.repeat(1500));
    addOld('mcp:big#2', 'b'.repeat(1500));
    expect(await new KeychainSecrets(file).get('mcp:big')).toBe('a'.repeat(1500) + 'b'.repeat(1500));
    expect(has('Agent Orchestrator', 'mcp:big')).toBe(false);
    expect(has('Agent Orchestrator', 'mcp:big#1')).toBe(false);
    expect(await new KeychainSecrets(file).get('mcp:big')).toBe('a'.repeat(1500) + 'b'.repeat(1500));
  });

  it('prefers the new entry and removes both on remove', async () => {
    addOld('openai', 'old');
    await k.set('openai', 'new');
    expect(await k.get('openai')).toBe('new');
    await k.remove('openai');
    expect(has('Agent Orchestrator', 'openai')).toBe(false);
    expect(await new KeychainSecrets(file).get('openai')).toBeUndefined();
  });

  it('keeps Surfers Dev apart: neither reads, changes or removes the other’s, or takes an old name’s over', async () => {
    const dev = new KeychainSecrets(file, true);
    await k.set('xai', 'real');
    addOld('openai', 'old');
    expect(await dev.get('xai')).toBeUndefined();
    expect(await dev.get('openai')).toBeUndefined();
    await dev.set('xai', 'dev');
    await dev.remove('openai');
    expect(has('Agent Orchestrator', 'openai')).toBe(true);
    expect(await new KeychainSecrets(file).get('xai')).toBe('real');
    await dev.remove('xai');
    expect(await new KeychainSecrets(file).get('xai')).toBe('real');
    await k.remove('xai');
    await k.remove('openai');
  });

  it('keeps what it read in memory, and forgets it on set and remove', async () => {
    await k.set('xai', 'one');
    expect(await k.get('xai')).toBe('one');
    // Changed behind its back: the remembered value stands (no new security process).
    execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', 'Surfers', '-a', 'xai', '-w', 'two', file]);
    expect(await k.get('xai')).toBe('one');
    expect(await new KeychainSecrets(file).get('xai')).toBe('two');
    await k.set('xai', 'three');
    expect(await k.get('xai')).toBe('three');
    await k.remove('xai');
    expect(await k.get('xai')).toBeUndefined();
  });

  it('lets go of a remembered secret when its time is up, read again or not (review)', async () => {
    const fresh = new KeychainSecrets(file);
    // Long enough that slow CI Macs, where each Keychain call can take a few hundred ms, still find it cached.
    fresh.cacheMs = 1500;
    await fresh.set('gemini', 'g');
    expect(await fresh.get('gemini')).toBe('g');
    expect((fresh as any).cache.size).toBe(1);
    await new Promise((r) => setTimeout(r, 2000));
    expect((fresh as any).cache.size).toBe(0);
    await fresh.remove('gemini');
  });
});

describe.runIf(process.platform === 'win32')('WindowsSecrets', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-winsec-'));

  it('seals values for this Windows account and reads them back, long and non-English ones too', async () => {
    const d = dir();
    const s = new WindowsSecrets(d);
    const long = 'tok_' + 'x'.repeat(6000);
    await s.set('openai', 'sk-test "quoted" & more');
    await s.set('mcp:big', long);
    await s.set('xai', 'ключ 🔑 ñ');
    // Nothing readable in the file.
    const raw = fs.readFileSync(path.join(d, 'secrets.win.json'), 'utf8');
    expect(raw).not.toContain('sk-test');
    expect(raw).not.toContain('xxxxxxxx');
    // A new start (nothing in memory) opens them again.
    const again = new WindowsSecrets(d);
    expect(await again.get('openai')).toBe('sk-test "quoted" & more');
    expect(await again.get('mcp:big')).toBe(long);
    expect(await again.get('xai')).toBe('ключ 🔑 ñ');
    expect(await again.get('gemini')).toBeUndefined();
  });

  it('removes one and keeps the others, and treats a value it cannot open as not there', async () => {
    const d = dir();
    const s = new WindowsSecrets(d);
    await s.set('openai', 'one');
    await s.set('xai', 'two');
    await s.remove('openai');
    const again = new WindowsSecrets(d);
    expect(await again.get('openai')).toBeUndefined();
    expect(await again.get('xai')).toBe('two');
    fs.writeFileSync(path.join(d, 'secrets.win.json'), JSON.stringify({ gemini: Buffer.from('not sealed by Windows').toString('base64') }));
    expect(await new WindowsSecrets(d).get('gemini')).toBeUndefined();
  });
});
