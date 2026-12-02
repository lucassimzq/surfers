import { describe, expect, it } from 'vitest';
import { adoptLegacyKeys } from '../src/ui/storage.js';
import { adoptLegacyEnv } from '../src/server/legacy-env.js';
import { header } from '../src/server/main.js';
import { ownToolName } from '../src/server/tools-server.js';

/** A Storage stand-in that keeps keys in insertion order, like the browser's. */
function storage(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    m,
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('names from before the rename to Surfers', () => {
  it('moves saved UI choices from ao- and ao. keys to surfers- and surfers. ones, once', () => {
    const s = storage({ 'ao-panel': 'open', 'ao.foldedBriefs': '["m1"]', 'ao-plan-risk-seen:claude': '1', 'ao-project': 'p_new', 'surfers-project': 'p_kept', other: 'x', aoz: 'y' });
    adoptLegacyKeys(s);
    expect(Object.fromEntries(s.m)).toEqual({ 'surfers-panel': 'open', 'surfers.foldedBriefs': '["m1"]', 'surfers-plan-risk-seen:claude': '1', 'surfers-project': 'p_kept', other: 'x', aoz: 'y' });
    adoptLegacyKeys(s);
    expect(s.m.size).toBe(6);
  });

  it('takes AO_ environment variables when the SURFERS_ ones are not set', () => {
    const env: NodeJS.ProcessEnv = { AO_DATA_DIR: '/old', AO_PORT: '1', SURFERS_PORT: '2', PATH: '/bin' };
    adoptLegacyEnv(env);
    expect(env.SURFERS_DATA_DIR).toBe('/old');
    expect(env.SURFERS_PORT).toBe('2');
    expect(env.PATH).toBe('/bin');
  });

  it('reads x-surfers- headers, then x-ao- ones', () => {
    expect(header({ headers: { 'x-ao-token': 'a' } }, 'token')).toBe('a');
    expect(header({ headers: { 'x-ao-token': 'a', 'x-surfers-token': 'b' } }, 'token')).toBe('b');
    expect(header({ headers: {} }, 'name')).toBeUndefined();
  });

  it("knows the app's own tools under the new and old server names", () => {
    expect(ownToolName('mcp__surfers__show_artifact')).toBe('show_artifact');
    expect(ownToolName('mcp__ao__show_artifact')).toBe('show_artifact');
    expect(ownToolName('mcp__github__search')).toBe('mcp__github__search');
  });
});
