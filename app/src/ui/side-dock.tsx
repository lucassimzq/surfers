import { useEffect, useState, type ReactNode } from 'react';
import { AGENTS, agentLabel, fullestWindow, livePct, resetLabel, usageState, type AgentId, type Group, type PlanUsage, type Project } from '../shared/types';
import { liveActivityItems, type LiveActivityItem } from '../shared/active-chats';
import { accessoryOf, avatarOf } from '../shared/avatars';
import type { Ctx } from './App';
import { api } from './api';
import { Avatar } from './avatar';
import { AgentMark, useAgents } from './agents';
import { SettingsGear } from './app-update';
import { useEscape } from './escape';
import { GroupFace } from './groups';
import { usePresence } from './motion';
import { Icon, WorkDots, useOutside } from './ui';
import { Bar, Ring, limitRows, useNow } from './usage';

/**
 * Bottom-left control dock replacing the static "This Mac" footer:
 * 1. Live Activity strip (only shown when something is working or needs you): overlapping crew faces + live count;
 *    click opens a jump-and-stop popover listing Needs-you first, then Working runs across all groups & crew.
 * 2. Bottom row: clickable Plan Usage pill (works everywhere, including Group chats) or "Connect an AI" when none is ready,
 *    plus the Settings gear (keeping the Claude Code update dot & card).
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
  const dockRef = useOutside(pop !== null, () => setPop(null));
  useEscape(pop !== null, () => {
    setPop(null);
    return true;
  });

  // Refresh elapsed labels while any run is active.
  const [tick, setTick] = useState(() => Date.now());
  const rawItems = liveActivityItems(ctx.snap, tick);
  const activeCount = rawItems.length;
  useEffect(() => {
    if (!activeCount) return;
    const t = setInterval(() => setTick(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [activeCount]);

  // Close the activity popover automatically once everything finishes.
  useEffect(() => {
    if (pop === 'activity' && !activeCount) setPop(null);
  }, [pop, activeCount]);

  const now = useNow();
  const items = rawItems;
  const workingItems = items.filter((i) => i.status === 'working');
  const needsItems = items.filter((i) => i.status === 'needs');

  // Unique avatars for the live activity strip (at most 3).
  const faces: Project[] = [];
  for (const it of items) {
    if (it.bot && !faces.some((b) => b.id === it.bot!.id)) faces.push(it.bot);
    if (faces.length >= 3) break;
  }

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

  const [actShown, actLeaving] = usePresence(pop === 'activity' && items.length > 0);
  const [useShown, useLeaving] = usePresence(pop === 'usage');

  const jumpTo = (it: LiveActivityItem) => {
    setPop(null);
    if (it.kind === 'thread' && it.group) onOpenGroup(it.group, it.threadId || null);
    else if (it.kind === 'task' && it.bot) onOpenProject(it.bot, it.taskId || null);
    else if (it.bot) onOpenProject(it.bot, null);
  };

  const stopItem = (e: React.MouseEvent, it: LiveActivityItem) => {
    e.stopPropagation();
    if (it.kind === 'thread' && it.threadId) void ctx.run(() => api('POST', `/api/threads/${it.threadId}/stop`));
    else if (it.kind === 'task' && it.taskId) void ctx.run(() => api('POST', `/api/tasks/${it.taskId}/stop`));
    else if (it.kind === 'lead' && it.projectId) void ctx.run(() => api('POST', `/api/projects/${it.projectId}/stop`));
  };

  const paused = ctx.snap.tasks.filter((t) => t.status === 'working' && usageState(ctx.snap.usage?.[t.agent || 'claude']) === 'limited').length;
  const actLabel =
    workingItems.length > 0
      ? paused && paused === workingItems.length
        ? `${paused} paused`
        : `${workingItems.length} working`
      : `${needsItems.length} needs you`;

  const daemon = ctx.snap.daemon;
  const pendingSwap = daemon?.pendingUpdate;
  const swapping = !!daemon?.swapping;

  return (
    <div className="side-dock" ref={dockRef}>
      {top}
      {(pendingSwap || swapping) && (
        <div
          className="daemon-swap"
          data-daemon-swap={swapping ? 'swapping' : 'pending'}
          data-tip={swapping ? 'Switching to the new build…' : 'New build ready. Restarts automatically once active work finishes.'}
        >
          <span className="daemon-swap-t">
            {swapping ? 'Updating Surfers…' : 'Update ready'}
          </span>
          {!swapping && (
            <button
              type="button"
              className="daemon-swap-btn"
              onClick={() => void ctx.run(() => api('POST', '/api/daemon/restart-now'))}
            >
              Restart now
            </button>
          )}
        </div>
      )}
      {items.length > 0 && (
        <button
          type="button"
          className={'act-strip' + (pop === 'activity' ? ' open' : '') + (needsItems.length > 0 ? ' has-needs' : '')}
          aria-expanded={pop === 'activity'}
          aria-label={`Live activity: ${actLabel}${needsItems.length && workingItems.length ? `, ${needsItems.length} needs you` : ''}`}
          data-live-activity
          onClick={() => setPop((p) => (p === 'activity' ? null : 'activity'))}
        >
          {faces.length > 0 ? (
            <span className="act-faces" aria-hidden="true">
              {faces.map((b) => (
                <Avatar key={b.id} id={avatarOf(b)} accessory={accessoryOf(b)} size={18} />
              ))}
            </span>
          ) : workingItems.length > 0 ? (
            <WorkDots />
          ) : null}
          {workingItems.length > 0 && faces.length > 0 && <WorkDots />}
          {/* The moving dots already say working: just the number, the words in the tip. Paused and needs you keep theirs. */}
          <span className="act-lbl" data-tip={actLabel}>{actLabel.endsWith(' working') ? workingItems.length : actLabel}</span>
          {needsItems.length > 0 && (
            workingItems.length > 0
              ? <span className="act-needs" aria-label={`${needsItems.length} needs you`}>{needsItems.length}</span>
              : <span className="dot" aria-hidden="true" />
          )}
          <Icon name="chev" size={12} className="act-chev" />
        </button>
      )}

      <div className="side-foot-wrap">
        {/* Nothing connected yet: the button shows every AI and both ways in (plan or key), not one AI's sign-in. */}
        {view && !ready.length ? (
          <button className="side-status need" onClick={() => ctx.openSettings('models')} data-connect-ai>
            <span className="dot" aria-hidden="true" />
            <span style={{ flex: 1 }}>Connect an AI</span>
          </button>
        ) : down ? (
          <div className="side-status">
            <span className="faint">Reconnecting…</span>
          </div>
        ) : topPlan ? (
          <button
            type="button"
            className={
              'usage-dock-pill' +
              (topPlan.state === 'limited' ? ' limited' : topPlan.state === 'warning' ? ' near' : '') +
              (pop === 'usage' ? ' open' : '')
            }
            aria-expanded={pop === 'usage'}
            aria-label="Plan usage across connected AIs"
            data-usage-dock
            onClick={() => setPop((p) => (p === 'usage' ? null : 'usage'))}
          >
            {/* The AI's logo says which plan; the word lives in the tip. The other AIs show as their logos. */}
            <AgentMark id={topPlan.agent} />
            <Ring pct={topPlan.pct} />
            <span className="usage-dock-t" data-tip={`${AGENTS[topPlan.agent].label} · ${topPlan.pct}% used`}>
              {topPlan.state === 'limited' && topPlan.u.limitedUntil
                ? `Back at ${resetLabel(topPlan.u.limitedUntil, now)}`
                : `${topPlan.pct}%`}
            </span>
            {rankedPlans.length > 1 && (
              <span className="usage-dock-more side-logos" aria-hidden="true">
                {rankedPlans.slice(1, 3).map((p) => <AgentMark key={p.agent} id={p.agent} />)}
              </span>
            )}
          </button>
        ) : (
          <button
            type="button"
            className={'usage-dock-pill quiet' + (pop === 'usage' ? ' open' : '')}
            aria-expanded={pop === 'usage'}
            aria-label="Connected AIs and usage"
            data-usage-dock
            onClick={() => setPop((p) => (p === 'usage' ? null : 'usage'))}
          >
            {ready.length > 0 && (
              <span className="side-logos" aria-hidden="true">
                {ready.map((a) => <AgentMark key={a.id} id={a.id} />)}
              </span>
            )}
            <span className="usage-dock-t">
              {ctx.acc.engine === 'fake' ? 'Fake engine' : ready.length === 1 ? agentLabel(ready[0].id) : `${ready.length} AIs ready`}
            </span>
          </button>
        )}
        <SettingsGear ctx={ctx} onSettings={onSettings} />
      </div>

      {actShown && (
        <div className={'dock-pop act-pop' + (actLeaving ? ' leaving' : '')} role="dialog" aria-label="Running right now">
          <div className="dock-pop-head">
            <b>Running right now</b>
            <span className="faint">{items.length} active</span>
          </div>
          <div className="act-list">
            {items.map((it) => (
              <div
                key={it.id}
                role="button"
                tabIndex={0}
                className={'act-item' + (it.status === 'needs' ? ' is-needs' : '')}
                onClick={() => jumpTo(it)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    jumpTo(it);
                  }
                }}
              >
                <span className="act-av">
                  {it.bot ? (
                    <Avatar id={avatarOf(it.bot)} accessory={accessoryOf(it.bot)} size={28} />
                  ) : it.group ? (
                    <GroupFace ctx={ctx} group={it.group} size={28} />
                  ) : null}
                </span>
                <span className="act-main">
                  <span className="act-row-top">
                    <b>{it.title}</b>
                    {it.status === 'needs' ? <span className="dot" aria-label="Needs you" /> : <WorkDots />}
                  </span>
                  <span className="act-where">{it.where}</span>
                  <span className="act-sub">{it.subtitle}</span>
                </span>
                {it.canStop && (
                  <button
                    type="button"
                    className="act-stop"
                    aria-label={`Stop ${it.title}`}
                    title="Stop"
                    onClick={(e) => stopItem(e, it)}
                  >
                    Stop
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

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
