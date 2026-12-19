import { useEffect, useState, type ReactNode } from 'react';
import { AGENTS, agentLabel, fullestWindow, livePct, resetLabel, usageState, type AgentId, type Group, type PlanUsage, type Project } from '../shared/types';
import type { Ctx } from './App';
import { CaptainAvatar } from './avatar';
import { YOU_NAME } from './threads';
import { AgentMark, useAgents } from './agents';
import { SettingsGear } from './app-update';
import { useEscape } from './escape';
import { usePresence } from './motion';
import { useOutside } from './ui';
import { Bar, limitRows, useNow } from './usage';

/**
 * Bottom-left control dock. One status line: what is running (or what needs you), otherwise plan usage
 * or "Connect an AI". Updates live in Settings, About. The gear opens Settings.
 */
export function SideDock({
  ctx,
  down,
  onSettings,
  onOpenGroup,
  onOpenProject,
  top,
}: {
  ctx: Ctx;
  /** Shown above the dock's own rows: the setup ring (setup.tsx). */
  top?: ReactNode;
  down: boolean;
  onSettings: () => void;
  onOpenGroup: (g: Group, threadId?: string | null) => void;
  onOpenProject: (p: Project, taskId?: string | null) => void;
}) {
  const { view } = useAgents();
  const ready = view?.agents.filter((a) => a.ready) || [];
  const [pop, setPop] = useState<null | 'activity' | 'usage'>(null);
  // A lost connection shows whatever else the dock says (it used to hide behind running work), after a moment
  // so a blink of the stream says nothing.
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!down) return setLost(false);
    const t = window.setTimeout(() => setLost(true), 1200);
    return () => window.clearTimeout(t);
  }, [down]);
  const dockRef = useOutside(pop !== null, () => setPop(null));
  useEscape(pop !== null, () => {
    setPop(null);
    return true;
  });

  const now = useNow();
  // All connected plans reporting live usage windows.
  const plans = (Object.entries(ctx.snap.usage || {}) as [AgentId, PlanUsage][]).filter(
    ([, u]) => u && (u.session || u.week || u.models?.length),
  );
  const rankedPlans = plans
    .map(([agent, u]) => {
      const w = fullestWindow(u, now);
      const state = usageState(u, now);
      const pct = state === 'limited' ? 100 : w ? livePct(w, now) : 0;
      return { agent, u, w, state, pct };
    })
    .sort((a, b) => (a.state === 'limited' ? -1 : b.state === 'limited' ? 1 : b.pct - a.pct));
  const topPlan = rankedPlans[0];

  const [useShown, useLeaving] = usePresence(pop === 'usage');
  const meLine = topPlan
    ? topPlan.state === 'limited' && topPlan.u.limitedUntil
      ? `${AGENTS[topPlan.agent].label} · Back at ${resetLabel(topPlan.u.limitedUntil, now)}`
      : `${AGENTS[topPlan.agent].label} · ${topPlan.pct}% used`
    : ctx.acc.engine === 'fake'
      ? 'Fake engine'
      : ready.length === 1
        ? agentLabel(ready[0].id) + ' ready'
        : `${ready.length} AIs ready`;

  return (
    <div className="side-dock" ref={dockRef}>
      {top}
      {lost && (
        <div className="side-status conn-lost" role="status" data-conn-lost data-tip="Surfers lost its background server. What you see may be out of date until it is back.">
          <span className="dot" aria-hidden="true" />
          <span className="conn-lost-t">Reconnecting…</span>
        </div>
      )}
      <div className="side-foot-wrap">
        {/* Bottom left is you (owner's pick, 2026-12-19): your face, and how much of your plans is used. What runs
            and what needs you show on each crew's row and in its chat, so nothing here asks to be opened. */}
        {view && !ready.length ? (
          <button className="side-status need" onClick={() => ctx.openSettings('models')} data-connect-ai>
            <span className="dot" aria-hidden="true" />
            <span style={{ flex: 1 }}>Connect an AI</span>
          </button>
        ) : (
          <button
            type="button"
            className={'me-btn' + (topPlan?.state === 'limited' ? ' limited' : topPlan?.state === 'warning' ? ' near' : '') + (pop === 'usage' ? ' open' : '')}
            aria-expanded={pop === 'usage'}
            aria-label={`${YOU_NAME}: plan usage`}
            data-usage-dock
            onClick={() => setPop((p) => (p === 'usage' ? null : 'usage'))}
          >
            <CaptainAvatar size={30} />
            <span className="me-t">
              <b>{YOU_NAME}</b>
              <small>{meLine}</small>
            </span>
          </button>
        )}
        <SettingsGear ctx={ctx} onSettings={onSettings} />
      </div>

      {useShown && (
        <div className={'dock-pop usage-dock-pop' + (useLeaving ? ' leaving' : '')} role="dialog" aria-label="Plan usage">
          <div className="dock-pop-head">
            <b>Plan usage</b>
            <button
              type="button"
              className="linkbtn"
              onClick={() => (setPop(null), ctx.openSettings('usage'))}
            >
              Usage →
            </button>
          </div>
          {rankedPlans.length > 0 ? (
            <div className="usage-dock-plans">
              {rankedPlans.map(({ agent, u, state }) => (
                <div className="usage-dock-plan" key={agent}>
                  <div className="usage-dock-plan-h">
                    <span className="row" style={{ gap: 6 }}><AgentMark id={agent} /><b>{AGENTS[agent].label}</b></span>
                    {u.checkedAt && <span className="faint">{resetLabel(u.checkedAt, now)}</span>}
                  </div>
                  {state === 'limited' && u.limitedUntil && (
                    <p className="usage-note">Limit reached. Picks up at {resetLabel(u.limitedUntil, now)}.</p>
                  )}
                  {limitRows(u, now, agent).map((r) => (
                    <div className="u" key={r.name}>
                      <div className="u-top"><span>{r.name}</span><b>{r.pct}%</b></div>
                      <Bar pct={r.pct} />
                      <small>{r.sub}</small>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div className="usage-dock-empty">
              {ready.length > 0 && (
                <div className="usage-dock-ready">
                  {ready.map((a) => (
                    <span key={a.id} className="usage-dock-chip">
                      <AgentMark id={a.id} />
                      {agentLabel(a.id)}
                    </span>
                  ))}
                </div>
              )}
              <p className="faint" style={{ margin: 0, fontSize: 13 }}>
                Plan limits show here automatically when connected via a Claude Code, ChatGPT, or Google AI plan.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
