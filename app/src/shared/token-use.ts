import type { TokenUse } from './types.js';

/**
 * How big a Claude Code session may grow, in tokens, before it summarises its older part (docs/token-usage.md).
 * Claude Code's own default is about 967,000. It acts a little before the window is full (about 70 to 80%).
 * Tasks get 500,000: today's Claude models hold 1,000,000, and a task that summarises often loses the detail it works on.
 * Claude Code caps the window at the model's own, so a model that holds less summarises at its own limit instead.
 */
export const COMPACT_WINDOW = { lead: 150_000, task: 500_000 } as const;

/**
 * The size a session is kept under: the app's window, or the model's own when that is smaller (Claude Code reports it
 * with each turn as contextWindow). Unknown model window: the app's.
 */
export function sessionWindow(role: 'lead' | 'task', modelWindow?: number): number {
  const app = COMPACT_WINDOW[role];
  return modelWindow && modelWindow > 0 ? Math.min(app, modelWindow) : app;
}

/** "950", "12k", "137k", "1.3M", "12.6M": a token count short enough for a row. */
export function tokensLabel(n: number): string {
  if (n < 1000) return String(Math.max(0, Math.round(n)));
  if (n < 999_500) return Math.round(n / 1000) + 'k';
  const m = n / 1e6;
  return (m < 100 ? m.toFixed(1).replace(/\.0$/, '') : String(Math.round(m))) + 'M';
}

/** "$5.57", "$124", or "under $0.01". */
export function costLabel(cost: number): string {
  if (cost < 0.005) return 'under $0.01';
  return '$' + (cost < 100 ? cost.toFixed(2) : String(Math.round(cost)));
}

export const totalTokens = (t: TokenUse) => t.input + t.cacheWrite + t.cacheRead + t.output;

/** The one value a Usage row shows: the cost at API prices when the agent's program gave one, else the tokens. */
export function usageLabel(t: TokenUse): string {
  return t.cost ? costLabel(t.cost) : tokensLabel(totalTokens(t)) + ' tokens';
}
