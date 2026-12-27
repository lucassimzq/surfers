/**
 * What Settings, Usage shows for each AI's plan limits (ui/usage-settings.tsx): its windows by name, when one runs out
 * at the pace so far, and the warnings at the top. Plan numbers come from Snapshot.usage (server/plan-usage.ts).
 */
import { AGENTS, livePct, resetLabel, usageState, type AgentId, type PlanUsage, type PlanWindow } from './types.js';

export const HOUR = 3_600_000;
/** How long each kind of window runs, for the pace line. */
const WINDOW_LEN = { session: 5 * HOUR, week: 7 * 24 * HOUR } as const;
/** From here on a window counts as close, for every AI (ChatGPT and Antigravity have no warning of their own). */
export const CLOSE_PCT = 90;

export interface Meter {
  name: string;
  pct: number;
  resetsAt?: number;
  len: number;
}

/** Each window of a plan, named for the card. */
export function metersOf(u: PlanUsage, agent: AgentId, now: number): Meter[] {
  const out: Meter[] = [];
  const add = (name: string, w: PlanWindow, len: number) => out.push({ name, pct: livePct(w, now), resetsAt: w.resetsAt && w.resetsAt > now ? w.resetsAt : undefined, len });
  if (u.session) add(agent === 'antigravity' ? 'Gemini models · 5 hours' : '5-hour session', u.session, WINDOW_LEN.session);
  if (u.week) add(agent === 'antigravity' ? 'This week · Gemini models' : 'This week · all models', u.week, WINDOW_LEN.week);
  for (const m of u.models || []) {
    const short = m.window === 'session';
    const name = agent === 'antigravity' ? `${m.name} · ${short ? '5 hours' : 'this week'}` : short ? `${m.name} · 5 hours` : `This week · ${m.name}`;
    add(name, m, short ? WINDOW_LEN.session : WINDOW_LEN.week);
  }
  // OpenRouter: how much of the key's own limit is spent. A key without one has nothing to fill up.
  if (u.credit?.limit) out.push({ name: 'Credit', pct: Math.max(0, Math.min(100, Math.round((u.credit.used / u.credit.limit) * 100))), len: 0 });
  return out;
}

/**
 * When a window runs out if use carries on as it has since the window started, or undefined when it resets first,
 * is too new to tell (under a tenth gone) or barely used.
 */
export function runsOutAt(m: Meter, now: number): number | undefined {
  if (!m.resetsAt || m.pct < 30 || m.pct >= 100) return undefined;
  const gone = m.len - (m.resetsAt - now);
  if (gone < m.len / 10) return undefined;
  const at = now + ((100 - m.pct) * gone) / m.pct;
  return at < m.resetsAt - 15 * 60_000 ? at : undefined;
}

export interface UsageAlert {
  agent: AgentId;
  tone: 'limit' | 'close';
  what: string;
  line: string;
  until?: number;
}

/** Limits reached and windows close to full, across every AI, limits first. */
export function usageAlerts(usage: Partial<Record<AgentId, PlanUsage>>, now: number): UsageAlert[] {
  const out: UsageAlert[] = [];
  for (const [agent, u] of Object.entries(usage) as [AgentId, PlanUsage][]) {
    if (!u) continue;
    const label = AGENTS[agent]?.label || agent;
    if (u.limitedUntil && u.limitedUntil > now) {
      out.push({ agent, tone: 'limit', what: label, line: `reached its limit. Work on it waits until ${resetLabel(u.limitedUntil, now)}.`, until: u.limitedUntil });
      continue;
    }
    for (const l of u.limits || []) {
      if (l.until > now) out.push({ agent, tone: 'limit', what: `${label} · ${l.name}`, line: `reached its limit until ${resetLabel(l.until, now)}. Other models on ${label} still run.`, until: l.until });
    }
    const warned = usageState(u, now) === 'warning';
    const meters = metersOf(u, agent, now);
    if (u.credit?.left !== undefined && u.credit.left <= 0) out.push({ agent, tone: 'limit', what: label, line: 'used up its key’s credit. Raise the key’s limit on openrouter.ai to go on.' });
    const fullest = [...meters].sort((a, b) => b.pct - a.pct)[0];
    for (const m of meters) {
      if (m.pct >= 100 || (u.limits || []).some((l) => l.until > now && m.name.includes(l.name))) continue;
      if (m.pct >= CLOSE_PCT || (warned && m === fullest)) {
        out.push({ agent, tone: 'close', what: `${label} · ${m.name}`, line: `is at ${m.pct}%.${m.resetsAt ? ` Resets ${resetLabel(m.resetsAt, now)}.` : ''}`, until: m.resetsAt });
      }
    }
  }
  return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'limit' ? -1 : 1));
}

export function cardState(u: PlanUsage, agent: AgentId, now: number): 'limit' | 'close' | 'ok' {
  if (u.limitedUntil && u.limitedUntil > now) return 'limit';
  if ((u.limits || []).some((l) => l.until > now)) return 'limit';
  const meters = metersOf(u, agent, now);
  if (meters.some((m) => m.pct >= 100)) return 'limit';
  if (u.credit?.left !== undefined && u.credit.left <= 0) return 'limit';
  if (usageState(u, now) === 'warning' || meters.some((m) => m.pct >= CLOSE_PCT)) return 'close';
  return 'ok';
}

export const hasPlan = (u?: PlanUsage) => !!u && !!(u.session || u.week || u.models?.length);
