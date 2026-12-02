import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agyMethod, agySignedIn } from '../src/server/antigravity';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-agy-'));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
const cache = path.join(home, '.gemini', 'antigravity-cli', 'cache');

describe('Antigravity sign-in check', () => {
  it('counts a Google sign-in only when agy signed in that way and still keeps it', async () => {
    expect(agyMethod(home)).toBe('');
    expect(await agySignedIn(home, true)).toBe(false);
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(path.join(cache, 'acp-auth-state.json'), JSON.stringify({ methodId: 'gemini-api-key' }));
    fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'x');
    expect(await agySignedIn(home, true)).toBe(false); // last signed in with a key
    fs.writeFileSync(path.join(cache, 'acp-auth-state.json'), JSON.stringify({ methodId: 'oauth-personal' }));
    expect(agyMethod(home)).toBe('oauth-personal');
    expect(await agySignedIn(home, true)).toBe(true);
  });
});

describe('Antigravity quota notice', () => {
  it('is an error, not the answer', async () => {
    const { limitNotice } = await import('../src/server/acp-engine');
    expect(limitNotice('⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h26m0s.')).toMatch(/^⚠ Individual quota/);
    expect(limitNotice('Deleted 12 branches. The quota of branches is fine.')).toBe('');
    expect(limitNotice('⚠ Careful: this deletes branches.')).toBe('');
  });
});
