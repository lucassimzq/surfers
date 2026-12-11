/**
 * The same rules and the same session size on every AI.
 *
 * Claude Code gets the app's rules (TurnRequest.system) as its system prompt with every turn, and summarises a long
 * session itself (token-use.ts). Codex and the ACP agents (Grok, Gemini, Antigravity) read the rules only when a
 * session starts, and summarise on their own terms, if at all. So for them:
 * - Rules: the app keeps a short hash of the rules each saved session last got (Task.sessionRules,
 *   Project.leadSessionRules, Thread.coordSessionRules). A resumed session whose rules changed since gets the whole
 *   block again before the prompt (rulesUpdate); unchanged, nothing extra is sent.
 * - Size: before a turn, a session that holds nearly the size it is kept under (sessionWindow: the app's window, or
 *   the model's own when smaller) is not resumed. A new one starts from the app's recap, and the run shows TRIMMED,
 *   the way it shows Claude's summary (engine.ts COMPACTED).
 */
import crypto from 'node:crypto';
import type { AgentId, TokenUse } from '../shared/types.js';
import { sessionWindow } from '../shared/token-use.js';

/** The step a run shows when a long session of an AI that doesn't summarise itself for the app starts over from a recap. */
export const TRIMMED = 'Started a new session from a recap to keep it small';

/** How full (of sessionWindow) a session may be before its next turn starts a new one instead of resuming. */
export const TRIM_AT = 0.8;

/** Counts in the rules that move as work goes on (the data store's revision and row counts), so not a change of rules. */
const MOVING = [/\(rev #\d+, /g, /\(\d+ items/g];

/** A short fingerprint of the rules, kept per saved session. */
export function rulesHash(system: string): string {
  let s = system;
  for (const re of MOVING) s = s.replace(re, '(');
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
}

/** The rules at the start of a new session, for agents with no other place for them. */
export const rulesBlock = (system: string) => `<instructions from Surfers>\n${system}\n</instructions from Surfers>\n\n`;

/**
 * What a resumed session gets before the prompt: the whole rules block when the rules changed since it last got them
 * (or it isn't known what it got), else nothing.
 */
export function rulesUpdate(req: { system: string; rulesSent?: string }): string {
  if (!req.system.trim() || req.rulesSent === rulesHash(req.system)) return '';
  return `<instructions from Surfers, updated: these replace the earlier ones>\n${req.system}\n</instructions from Surfers>\n\n`;
}

/**
 * The rules hash to keep for the saved session after a turn. A turn that went through leaves the session with these
 * rules. One that failed keeps what was known for the same session, and nothing for a new one (it may never have got
 * its first message).
 */
export function rulesAfter(res: { sessionId?: string; error?: string }, before: { sessionId?: string; rules?: string }, system: string): string | undefined {
  if (!res.sessionId) return before.rules;
  if (!res.error) return rulesHash(system);
  return res.sessionId === before.sessionId ? before.rules : undefined;
}

/**
 * Whether the next turn starts a new session from a recap instead of resuming: only for AIs other than Claude (Claude
 * Code summarises itself), and only when the AI reported how much its session holds.
 */
export function needsTrim(agent: AgentId, role: 'lead' | 'task', context?: number, modelWindow?: number): boolean {
  if (agent === 'claude' || !context || context <= 0) return false;
  return context >= TRIM_AT * sessionWindow(role, modelWindow);
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Codex's thread/tokenUsage/updated (app-server v2: ThreadTokenUsage). total is the thread's so far, last the latest
 * call: its input (cached included) is what the thread holds now. OpenAI counts cached input inside input.
 */
export function codexUsage(u: any): { total?: TokenUse; context?: number; window?: number } {
  const t = u?.total;
  const out: { total?: TokenUse; context?: number; window?: number } = {};
  if (t && typeof t === 'object') {
    const cached = num(t.cachedInputTokens);
    const total = { input: Math.max(0, num(t.inputTokens) - cached), cacheWrite: num(t.cacheWriteInputTokens), cacheRead: cached, output: num(t.outputTokens) };
    if (total.input || total.cacheRead || total.cacheWrite || total.output) out.total = total;
  }
  const context = num(u?.last?.inputTokens);
  if (context) out.context = context;
  const window = num(u?.modelContextWindow);
  if (window) out.window = window;
  return out;
}

/** ACP's usage_update session update: `used`, the tokens in the session's context now, and `size`, its window. */
export function acpContext(u: any): { context?: number; window?: number } {
  const out: { context?: number; window?: number } = {};
  if (num(u?.used)) out.context = num(u.used);
  if (num(u?.size)) out.window = num(u.size);
  return out;
}

/**
 * An ACP turn's token use, from session/prompt's answer (ACP's draft end-turn usage: totalTokens, inputTokens,
 * outputTokens, cachedReadTokens, cachedWriteTokens). Read as this turn's use. Null when the agent reports none.
 */
export function acpTurnUsage(done: any): TokenUse | null {
  const u = done?.usage;
  if (!u || typeof u !== 'object') return null;
  const read = num(u.cachedReadTokens);
  const write = num(u.cachedWriteTokens);
  const input = num(u.inputTokens);
  const output = num(u.outputTokens);
  // The draft doesn't say whether input holds the cached part. A totalTokens that covers them all apart says it doesn't.
  const apart = num(u.totalTokens) >= input + output + read + write && read + write > 0;
  // Thought tokens are left out: they may already be inside output.
  const use = { input: apart ? input : Math.max(0, input - read - write), cacheWrite: write, cacheRead: read, output };
  return use.input || use.cacheRead || use.cacheWrite || use.output ? use : null;
}
