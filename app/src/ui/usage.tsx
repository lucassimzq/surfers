import { useEffect, useState } from 'react';
import { AGENTS, fullestWindow, leftLabel, livePct, resetLabel, usageState, type AgentId, type PlanUsage, type PlanWindow } from '../shared/types';
import type { Ctx } from './App';
import { AgentMark } from './agents';
import { useOutside } from './ui';
import { usePresence } from './motion';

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

/** Each limit of a plan: name, how full, when it resets. Shared by the card beside Send, bottom dock and Settings. */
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

/**
 * Plan usage beside Send, for the AI this chat runs on, when its program reports limits (Claude on Claude Code,
 * ChatGPT on a ChatGPT plan, Antigravity on a Google AI plan): a ring for the fuller window and its percent.
 * "92% · resets 4:10 PM" once the AI says you're close, "Back at 4:10 PM" while a limit is reached. Click for every limit.
 */
export function UsageTag({ ctx, agent }: { ctx: Ctx; agent: AgentId }) {
  const usage = ctx.snap.usage?.[agent];
  const now = useNow();
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  const [shown, leaving] = usePresence(open);
  const w = fullestWindow(usage, now);
  if (!usage || !w) return null;
  const state = usageState(usage, now);
  const pct = state === 'limited' ? 100 : livePct(w, now);
  const label = state === 'limited' ? `Back at ${resetLabel(usage.limitedUntil!, now)}` : state === 'warning' && w.resetsAt && w.resetsAt > now ? `${pct}% · resets ${resetLabel(w.resetsAt, now)}` : `${pct}%`;
  const name = AGENTS[agent].label;
  const rows = limitRows(usage, now, agent);
  const tip = rows.map((r) => `${r.name.toLowerCase()} ${r.pct}%`).join(', ');
  return (
    <div className="usage-wrap" ref={ref}>
      <button
        type="button"
        className={'usage-tag' + (state === 'limited' ? ' limited' : state === 'warning' ? ' near' : '') + (open ? ' open' : '')}
        aria-expanded={open}
        aria-label={`${name} plan: ${tip}`}
        data-tip={open ? undefined : `${name} plan: ${tip}`}
        data-usage={agent}
        onClick={() => setOpen((o) => !o)}
      >
        <Ring pct={pct} />
        <span>{label}</span>
      </button>
      {shown && (
        <div className={'usage-pop' + (leaving ? ' leaving' : '')} role="dialog" aria-label={`${name} plan`}>
          <h4><AgentMark id={agent} />{name} plan</h4>
          {state === 'limited' && <p className="usage-note">Limit reached. Work waits and picks up at {resetLabel(usage.limitedUntil!, now)}.</p>}
          {rows.map((r) => (
            <div className="u" key={r.name}>
              <div className="u-top"><span>{r.name}</span><b>{r.pct}%</b></div>
              <Bar pct={r.pct} />
              <small>{r.sub}</small>
            </div>
          ))}
          <div className="u-foot">
            <span>{usage.checkedAt ? 'Checked ' + resetLabel(usage.checkedAt, now) : ''}</span>
            <button type="button" className="linkbtn" onClick={() => (setOpen(false), ctx.openSettings('models'))}>Settings</button>
          </div>
        </div>
      )}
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
