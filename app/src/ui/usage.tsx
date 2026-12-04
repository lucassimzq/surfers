import { useEffect, useState } from 'react';
import { AGENTS, leftLabel, livePct, resetLabel, usageState, type AgentId, type PlanUsage, type PlanWindow } from '../shared/types';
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

/** Quiet strip shown above the message box only when this chat's AI has hit its plan limit. */
export function LimitStrip({ ctx, agent, onSwitch }: { ctx: Ctx; agent: AgentId; onSwitch: () => void }) {
  const now = useNow();
  const usage = ctx.snap.usage?.[agent];
  if (!usage || usageState(usage, now) !== 'limited' || !usage.limitedUntil) return null;
  return (
    <div className="composer-limit" role="status" data-limit-strip={agent}>
      <span><b>{AGENTS[agent].label} limit reached</b> · Picks up at {resetLabel(usage.limitedUntil, now)}, or switch model.</span>
      <button type="button" className="linkbtn" onClick={onSwitch}>Switch model</button>
    </div>
  );
}

/** Settings, AI & Usage → Plan usage: compact summary cards of every plan's limits, for the AIs that report them. */
export function PlanUsageGroups({ ctx, showEmpty }: { ctx: Ctx; showEmpty?: boolean }) {
  const now = useNow();
  const plans = (Object.entries(ctx.snap.usage || {}) as [AgentId, PlanUsage][]).filter(([, u]) => u && (u.session || u.week || u.models?.length));
  if (!plans.length) {
    if (!showEmpty) return null;
    return (
      <div className="plan-usage-sec" data-plan-usage-empty>
        <div className="gcap"><span>Plan usage</span></div>
        <div className="group">
          <div className="grow">
            <span className="frow-name">
              <b>No plan limits reported yet</b>
              <span>Claude Code, ChatGPT, and Antigravity plans report live session and weekly limits here. API keys don’t report plan quotas.</span>
            </span>
          </div>
        </div>
      </div>
    );
  }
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
