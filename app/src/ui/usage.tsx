import { useEffect, useState } from 'react';
import { AGENTS, fullestWindow, leftLabel, livePct, resetLabel, usageState, type AgentId, type PlanUsage, type PlanWindow } from '../shared/types';
import type { Ctx } from './App';
import { AgentMark } from './agents';

/** The time now, again every 30 seconds, so a warning or limit goes away by itself when its time passes. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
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

/** How full this AI's plan is, for the ring around the message box's +: null when its program reports no limits. */
export function planLook(usage: PlanUsage | undefined, now: number, agent: AgentId): { pct: number; near: boolean; limited: boolean; tip: string } | null {
  const w = fullestWindow(usage, now);
  if (!usage || !w) return null;
  const state = usageState(usage, now);
  const limited = state === 'limited';
  const name = AGENTS[agent].label;
  const tip = limited
    ? `${name} plan: limit reached, back at ${resetLabel(usage.limitedUntil!, now)}`
    : `${name} plan: ` + limitRows(usage, now, agent).map((r) => `${r.name.toLowerCase()} ${r.pct}%`).join(', ');
  return { pct: limited ? 100 : livePct(w, now), near: state === 'warning' || limited, limited, tip };
}

/**
 * The ring around the message box's +: a thin arc that fills clockwise with the AI's plan use, grey while it's fine,
 * bright once the AI says you're close (with the % in a tiny tag under the +), full at the limit. Never yellow,
 * which only means needs you. Nothing when the AI reports no limits.
 */
export function PlusRing({ ctx, agent }: { ctx: Ctx; agent: AgentId }) {
  const now = useNow();
  const look = planLook(ctx.snap.usage?.[agent], now, agent);
  if (!look) return null;
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <span className={'plus-ring' + (look.near ? ' near' : '')} data-tip={look.tip} data-plus-ring={agent} data-pct={look.pct}>
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <circle className="track" cx="16" cy="16" r={r} />
        {look.pct > 0 && <circle className="arc" cx="16" cy="16" r={r} strokeDasharray={`${(c * Math.min(100, look.pct)) / 100} ${c}`} />}
      </svg>
      {look.near && !look.limited && <span className="plus-pct">{look.pct}%</span>}
    </span>
  );
}

/** The plan's limits at the bottom of the + menu: each limit with its bar and reset time. */
export function PlanLimits({ ctx, agent, onSettings }: { ctx: Ctx; agent: AgentId; onSettings: () => void }) {
  const now = useNow();
  const usage = ctx.snap.usage?.[agent];
  if (!usage || !fullestWindow(usage, now)) return null;
  const limited = usageState(usage, now) === 'limited';
  return (
    <div className="plus-plan" data-plus-plan={agent}>
      <div className="plus-cap">
        <span><AgentMark id={agent} />{AGENTS[agent].label} plan</span>
        <button type="button" className="linkbtn" onClick={onSettings}>Settings</button>
      </div>
      {limited && <p className="usage-note">Limit reached. Work waits and picks up at {resetLabel(usage.limitedUntil!, now)}.</p>}
      {limitRows(usage, now, agent).map((r) => (
        <div className="u" key={r.name}>
          <div className="u-top"><span>{r.name}</span><b>{r.pct}%</b></div>
          <Bar pct={r.pct} />
          <small>{r.sub}</small>
        </div>
      ))}
    </div>
  );
}

/** Settings, AI & Usage: compact summary cards of every plan's limits, for the AIs that report them. */
export function PlanUsageGroups({ ctx }: { ctx: Ctx }) {
  const now = useNow();
  const plans = (Object.entries(ctx.snap.usage || {}) as [AgentId, PlanUsage][]).filter(([, u]) => u && (u.session || u.week || u.models?.length));
  if (!plans.length) return null;
  return (
    <div className="plan-usage-sec">
      <div className="gcap"><span>Plan usage</span><span>Auto-refreshed every 15m</span></div>
      <div className={'plan-usage-grid' + (plans.length > 1 ? ' multi' : '')}>
        {plans.map(([agent, u]) => {
          const st = usageState(u, now);
          return (
            <div key={agent} className="plan-usage-card" data-plan-usage={agent}>
              <div className="plan-usage-head">
                <span className="row" style={{ gap: 7 }}><AgentMark id={agent} /><b>{AGENTS[agent].label}</b></span>
                {u.checkedAt && <span className="faint" style={{ fontSize: 12 }}>Checked {resetLabel(u.checkedAt, now)}</span>}
              </div>
              {st === 'limited' && u.limitedUntil && (
                <p className="usage-note">Limit reached. Picks up at {resetLabel(u.limitedUntil, now)}.</p>
              )}
              <div className="plan-usage-rows">
                {limitRows(u, now, agent).map((r) => (
                  <div className="u" key={r.name}>
                    <div className="u-top"><span>{r.name}</span><b>{r.pct}%</b></div>
                    <Bar pct={r.pct} />
                    <small>{r.sub}</small>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
