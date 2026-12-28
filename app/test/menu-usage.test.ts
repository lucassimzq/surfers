import { describe, expect, it } from 'vitest';
import { menuUsage } from '../src/ui/usage';

const now = Date.now();
const win = (pct: number) => ({ pct, resetsAt: now + 3600_000 });

describe("a plan's usage in the model menu", () => {
  it('shows the fuller limit, amber from 85%', () => {
    expect(menuUsage({ session: win(18), week: win(27) }, now, 'codex')).toMatchObject({ pct: 27, state: 'ok', short: '27%', words: '27% of plan used' });
    expect(menuUsage({ session: win(88), week: win(54) }, now, 'antigravity')).toMatchObject({ pct: 88, state: 'warning' });
  });

  it('is full at the limit', () => {
    expect(menuUsage({ session: win(97), limitedUntil: now + 60_000 }, now, 'claude')).toMatchObject({ pct: 100, state: 'limited' });
  });

  it('says what is left of a credit, with a bar only when the key has a limit', () => {
    expect(menuUsage({ credit: { used: 3.2, limit: 10, left: 6.8 } }, now, 'openrouter')).toMatchObject({ pct: 32, state: 'ok', short: '$6.80 left' });
    expect(menuUsage({ credit: { used: 10, limit: 10, left: 0 } }, now, 'openrouter')?.state).toBe('limited');
    const open = menuUsage({ credit: { used: 3.2 } }, now, 'openrouter');
    expect(open?.short).toBe('$3.20 used');
    expect(open?.pct).toBeUndefined();
  });

  it('has nothing for an AI without a plan', () => {
    expect(menuUsage(undefined, now, 'custom')).toBeNull();
    expect(menuUsage({}, now, 'gemini')).toBeNull();
  });
});
