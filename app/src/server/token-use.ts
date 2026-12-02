/**
 * Tokens a turn used, as Claude Code reports them (docs/token-usage.md). Not the plan's limits: those are plan-usage.ts.
 *
 * Claude Code's result message carries `modelUsage`: every call of the session so far, by model, with the calls the main
 * loop never shows (summarising a long session, helpers). After `--resume` the totals carry on from the earlier turns, so
 * one turn's use is the difference from the totals kept at the turn before.
 */
import type { SessionTokens, TokenUse } from '../shared/types.js';
import { COMPACT_WINDOW } from '../shared/token-use.js';

export { COMPACT_WINDOW };

/**
 * The environment that sets the window: CLAUDE_CODE_AUTO_COMPACT_WINDOW, which Claude Code reads in every mode
 * (code.claude.com/docs/en/model-config, "Set the auto-compact window"). An older Claude Code ignores it. Yours wins when you set one.
 */
export function compactEnv(role: 'lead' | 'task', env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) return {};
  return { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(COMPACT_WINDOW[role]) };
}

const ZERO: TokenUse = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The session's totals so far, from a result message. Null when it carries none (an older Claude Code, another agent). */
export function totalsOf(result: any): TokenUse | null {
  const models = result?.modelUsage;
  if (!models || typeof models !== 'object') return null;
  const t = { ...ZERO };
  for (const m of Object.values(models) as any[]) {
    t.input += num(m?.inputTokens);
    t.cacheWrite += num(m?.cacheCreationInputTokens);
    t.cacheRead += num(m?.cacheReadInputTokens);
    t.output += num(m?.outputTokens);
  }
  if (!t.input && !t.cacheWrite && !t.cacheRead && !t.output) return null;
  const cost = num(result.total_cost_usd);
  return cost ? { ...t, cost } : t;
}

/**
 * The context window of the model the session mostly runs on, from a result message's modelUsage (Claude Code reports
 * contextWindow per model: 1,000,000 for today's models). Helpers on other models read far less, so the one that read
 * the most is the session's own. Undefined when none reports it.
 */
export function windowOf(result: any): number | undefined {
  const models = result?.modelUsage;
  if (!models || typeof models !== 'object') return undefined;
  let best: { read: number; window: number } | undefined;
  for (const m of Object.values(models) as any[]) {
    const window = num(m?.contextWindow);
    if (!window) continue;
    const read = num(m?.inputTokens) + num(m?.cacheReadInputTokens) + num(m?.cacheCreationInputTokens);
    if (!best || read > best.read) best = { read, window };
  }
  return best?.window;
}

/** How much one call's prompt held: what the session carries now. */
export function contextOf(usage: any): number {
  return num(usage?.input_tokens) + num(usage?.cache_creation_input_tokens) + num(usage?.cache_read_input_tokens);
}

export function addUse(a: TokenUse | undefined, b: TokenUse): TokenUse {
  if (!a) return { ...b };
  const cost = (a.cost || 0) + (b.cost || 0);
  return { input: a.input + b.input, cacheWrite: a.cacheWrite + b.cacheWrite, cacheRead: a.cacheRead + b.cacheRead, output: a.output + b.output, ...(cost ? { cost } : {}) };
}

/**
 * One turn's use: the session's totals now, less the totals kept after the turn before. A new session, or totals that
 * went down (Claude Code started counting again), count in full.
 */
export function turnUse(before: SessionTokens | undefined, sessionId: string | undefined, total: TokenUse): TokenUse {
  if (!before || !sessionId || before.sessionId !== sessionId) return { ...total };
  const d = { input: total.input - before.input, cacheWrite: total.cacheWrite - before.cacheWrite, cacheRead: total.cacheRead - before.cacheRead, output: total.output - before.output };
  if (d.input < 0 || d.cacheWrite < 0 || d.cacheRead < 0 || d.output < 0) return { ...total };
  const cost = total.cost !== undefined && before.cost !== undefined ? Math.max(0, total.cost - before.cost) : total.cost;
  return { ...d, ...(cost ? { cost } : {}) };
}
