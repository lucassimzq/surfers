import { useSyncExternalStore } from 'react';
import { AGENTS, fullestWindow, leftLabel, livePct, resetLabel, usageState, type AgentId, type PlanUsage, type PlanWindow } from '../shared/types';
import type { Ctx } from './App';
import { Num } from './num';

let nowVal = Date.now();
const nowSubs = new Set<() => void>();
let nowTimer: ReturnType<typeof setInterval> | null = null;
function subNow(fn: () => void) {
  nowSubs.add(fn);
  if (!nowTimer) {
    nowVal = Date.now();
    nowTimer = setInterval(() => {
      nowVal = Date.now();
      for (const s of nowSubs) s();
    }, 30_000);
  }
  return () => {
    nowSubs.delete(fn);
    if (!nowSubs.size && nowTimer) {
      clearInterval(nowTimer);
      nowTimer = null;
    }
  };
}
const getNow = () => nowVal;

/** The time now, again every 30 seconds (one shared timer across the app), so a warning or limit clears itself. */
export function useNow(): number {
  return useSyncExternalStore(subNow, getNow, getNow);
}

/** A 16px ring, `ink` on `edge`: how full the window is. Never yellow, which only means needs you. */
export function Ring({ pct }: { pct: number }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  return (
    <svg className="usage-ring" width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="2.2" aria-hidden="true">
      <circle className="track" cx="8" cy="8" r={r} />
      <circle className="arc" cx="8" cy="8" r={r} strokeDasharray={`${(c * Math.min(100, pct)) / 100} ${c}`} />
    </svg>
  );
}

export function Bar({ pct }: { pct: number }) {
  return <span className="ubar"><i style={{ width: Math.max(0, Math.min(100, pct)) + '%' }} /></span>;
}

const resets = (w: PlanWindow, now: number, relative = false) =>
  !w.resetsAt || w.resetsAt <= now ? 'Reset' : relative ? 'Resets in ' + leftLabel(w.resetsAt, now) : 'Resets ' + resetLabel(w.resetsAt, now);

/** Each limit of a plan: name, how full, when it resets. Shared by the + menu, bottom dock and Settings. */
export function limitRows(u: PlanUsage, now: number, agent?: AgentId): { name: string; sub: string; pct: number }[] {
  const out: { name: string; sub: string; pct: number }[] = [];
  if (u.session) out.push({ name: 'This session', sub: resets(u.session, now, true), pct: livePct(u.session, now) });
  if (u.week) out.push({ name: 'This week', sub: (agent === 'antigravity' ? 'Gemini models · ' : 'All models · ') + resets(u.week, now).replace(/^R/, 'r'), pct: livePct(u.week, now) });
  for (const m of u.models || []) {
    const short = m.window === 'session';
    out.push({ name: (short ? 'This session, ' : 'This week, ') + m.name, sub: resets(m, now, short), pct: livePct(m, now) });
  }
  return out;
}

/** Summary of an AI's current plan usage for the inline model chip (underline %, warning/limit tone, and hover tip). */
export function chipUsageInfo(u: PlanUsage | undefined, now: number, agent: AgentId): {
  pct: number;
  state: 'ok' | 'warning' | 'limited';
  tip: string;
} | null {
  if (!u || (!u.session && !u.week && !u.models?.length)) return null;
  const state = usageState(u, now);
  const fullest = fullestWindow(u, now);
  const pct = state === 'limited' ? 100 : livePct(fullest, now);
  if (state === 'limited' && u.limitedUntil) {
    return { pct, state, tip: `${AGENTS[agent].label} limit reached · back at ${resetLabel(u.limitedUntil, now)}` };
  }
  const parts = limitRows(u, now, agent).slice(0, 2).map((r) => `${r.name.toLowerCase()} ${r.pct}%`);
  return {
    pct,
    state,
    tip: parts.length ? `${AGENTS[agent].label} plan: ${parts.join(', ')}` : `${AGENTS[agent].label} plan: ${pct}%`,
  };
}

/** How much of its plan an AI used, as a small ring beside the model's name. Only once it runs short: until then the name is enough. */
export function ModelUsageRing({ ctx, agent }: { ctx: Ctx; agent: AgentId }) {
  const now = useNow();
  const info = chipUsageInfo(ctx.snap.usage?.[agent], now, agent);
  if (!info || info.state === 'ok') return null;
  const pct = Math.max(0, Math.min(100, info.pct));
  return (
    <svg className="mchip-ring" width="14" height="14" viewBox="0 0 16 16" fill="none" data-model-usage-ring={agent} data-pct={info.pct} aria-hidden="true">
      <circle className="tr" cx="8" cy="8" r="5.8" strokeWidth="2" />
      <circle className="ar" cx="8" cy="8" r="5.8" strokeWidth="2" pathLength={100} strokeDasharray="100" strokeDashoffset={100 - pct} />
    </svg>
  );
}

/** The tone class for a plan's usage: close to its limit, or at it. */
export const usageTone = (state: 'ok' | 'warning' | 'limited' | undefined) => (state === 'limited' ? ' u-limit' : state === 'warning' ? ' u-close' : '');

/**
 * One AI's plan in the model menu: how full it is (the short bar under its logo; none when nothing limits it), the
 * short words beside its name, and the words for its tip. Close from 85%, even before the AI warns. Pay-per-use credit
 * (OpenRouter) says what's left.
 */
export function menuUsage(u: PlanUsage | undefined, now: number, agent: AgentId): { pct?: number; state: 'ok' | 'warning' | 'limited'; short: string; words: string } | null {
  const c = u?.credit;
  if (c) {
    const pct = c.limit ? Math.round((c.used / c.limit) * 100) : undefined;
    const short = c.left !== undefined ? `$${c.left.toFixed(2)} left` : `$${c.used.toFixed(2)} used`;
    return { pct, state: c.left !== undefined && c.left <= 0 ? 'limited' : (pct ?? 0) >= 85 ? 'warning' : 'ok', short, words: short };
  }
  const info = chipUsageInfo(u, now, agent);
  if (!info) return null;
  return { pct: info.pct, state: info.state === 'ok' && info.pct >= 85 ? 'warning' : info.state, short: info.pct + '%', words: `${info.pct}% of plan used` };
}

/** An AI's plan limits inside the model picker: one thin line each, for whichever AI you're looking at. */
export function PickerUsageCard({ usage, agent }: { usage: PlanUsage | undefined; agent: AgentId }) {
  const now = useNow();
  const info = chipUsageInfo(usage, now, agent);
  // Pay-per-use credit (OpenRouter): what's used and left, and a bar when the key has a limit.
  const c = usage?.credit;
  if (c) {
    const pct = c.limit ? Math.round((c.used / c.limit) * 100) : undefined;
    const tone = pct !== undefined && pct >= 85 ? ' u-close' : '';
    const usd = (n: number) => '$' + n.toFixed(2);
    return (
      <div className="tm-usage-card" data-picker-usage={agent} data-picker-credit>
        <div className="tm-usage-row tm-usage-credit">
          <div className="tm-usage-top">
            <span className="tm-usage-n">Credit</span>
            <small>{c.limit !== undefined ? `${usd(c.used)} of ${usd(c.limit)}` : `${usd(c.used)} used`}{c.today !== undefined ? ` · today ${usd(c.today)}` : ''}</small>
            {c.left !== undefined && <b className={tone}>{usd(c.left)} left</b>}
          </div>
          {pct !== undefined && (
            <div className={'tm-usage-bar' + tone}>
              <i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
            </div>
          )}
        </div>
      </div>
    );
  }
  if (!usage || !info) return null;
  const rows = limitRows(usage, now, agent);
  if (!rows.length) return null;
  return (
    <div className="tm-usage-card" data-picker-usage={agent}>
      {rows.map((r) => {
        const tone = info.state === 'limited' && r.pct >= 100 ? ' u-limit' : r.pct >= 85 || (info.state === 'warning' && r.pct === info.pct) ? ' u-close' : '';
        return (
          <div className="tm-usage-row" key={r.name}>
            <div className="tm-usage-top">
              <span className="tm-usage-n">{r.name}</span>
              <small>{r.sub}</small>
              <b className={tone}><Num v={r.pct + '%'} /></b>
            </div>
            <div className={'tm-usage-bar' + tone}>
              <i style={{ width: `${Math.max(0, Math.min(100, r.pct))}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Quiet strip shown above the message box only when this chat's AI has hit its plan limit. */
export function LimitStrip({ ctx, agent, onSwitch }: { ctx: Ctx; agent: AgentId; onSwitch: () => void }) {
  const now = useNow();
  const usage = ctx.snap.usage?.[agent];
  if (!usage || usageState(usage, now) !== 'limited' || !usage.limitedUntil) return null;
  return (
    <div className="composer-limit" role="status" data-limit-strip={agent}>
      <span><b>{AGENTS[agent].label} ran out.</b> This carries on by itself at {resetLabel(usage.limitedUntil, now)}.</span>
      <button type="button" className="btn small quiet" onClick={onSwitch}>Use another AI</button>
    </div>
  );
}
