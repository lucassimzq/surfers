import { useEffect, useState } from 'react';
import { AGENTS, leftLabel, resetLabel, type AgentId, type AgentView, type PlanUsage } from '../shared/types';
import { costLabel, tokensLabel, totalTokens } from '../shared/token-use';
import type { SpendRow, UsageSpend } from '../shared/usage-spend';
import type { Ctx } from './App';
import { api } from './api';
import { AgentMark, useAgents } from './agents';
import { LoadFailed, useLoaded } from './load-failed';
import { Icon } from './ui';
import { useNow } from './usage';
import { CLOSE_PCT, HOUR, cardState, hasPlan, metersOf, runsOutAt, usageAlerts, type Meter } from '../shared/usage-view';

/**
 * Settings, Usage (option A, "Limits first"): warnings, then one card per connected AI with its plan limits and reset
 * times, then where this week's tokens went by crew member or task. Plan numbers come from Snapshot.usage
 * (plan-usage.ts); tokens from GET /api/usage/spend (shared/usage-spend.ts).
 */

const STATE_WORD = { limit: 'At limit', close: 'Close', ok: 'Fine' } as const;


const ago = (at: number, now: number) => {
  const m = Math.round((now - at) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : resetLabel(at, now);
};

/** Why an AI shows no limits, in one line. */
function quietLine(a: AgentView | undefined, agent: AgentId): string {
  const label = AGENTS[agent].label;
  if (a && !a.plan && a.key) return `API key: no plan limit. ${agent === 'gemini' || agent === 'antigravity' ? 'Google' : agent === 'codex' ? 'OpenAI' : agent === 'grok' ? 'xAI' : 'Anthropic'} bills each token.`;
  if (agent === 'grok') return 'Grok Build doesn’t tell programs how much of your plan is left.';
  if (agent === 'gemini') return 'Gemini runs on an API key, which has no plan limit.';
  return `No numbers from ${label} yet. They show after its next check.`;
}

function Countdown({ at, now, word = 'in' }: { at?: number; now: number; word?: string }) {
  if (!at) return null;
  return <span className="ut-cd">{word} {at - now >= 24 * HOUR ? Math.floor((at - now) / (24 * HOUR)) + 'd ' + Math.floor(((at - now) % (24 * HOUR)) / HOUR) + 'h' : leftLabel(at, now)}</span>;
}

/** "This week · Opus" → "Opus this week", "5-hour session" → "the 5-hour session". */
function paceName(name: string): string {
  if (name === '5-hour session') return 'the 5-hour session';
  if (name === 'This week · all models') return 'the week';
  const m = /^This week · (.+)$/.exec(name);
  return m ? `${m[1]} this week` : name;
}

function PlanCard({ agent, u, view, now }: { agent: AgentId; u: PlanUsage; view?: AgentView; now: number }) {
  const st = cardState(u, agent, now);
  const meters = metersOf(u, agent, now);
  const limits = (u.limits || []).filter((l) => l.until > now);
  const whole = u.limitedUntil && u.limitedUntil > now ? u.limitedUntil : undefined;
  const pace = meters
    .map((m) => ({ m, at: runsOutAt(m, now) }))
    .filter((x): x is { m: Meter; at: number } => !!x.at)
    .sort((a, b) => a.at - b.at)[0];
  return (
    <div className="ut-card" data-usage-card={agent}>
      <div className="ut-head">
        <AgentMark id={agent} />
        <b>{AGENTS[agent].label}</b>
        {view && <span className="ut-via">{view.plan ? 'Plan' : view.key ? 'API key' : ''}</span>}
        <span className={'ut-pill ' + st}>{STATE_WORD[st]}</span>
      </div>
      {meters.map((m) => {
        const hit = m.pct >= 100 || !!whole || limits.some((l) => m.name.includes(l.name));
        const back = whole || limits.find((l) => m.name.includes(l.name))?.until || m.resetsAt;
        const tone = hit ? ' limit' : m.pct >= CLOSE_PCT || (st === 'close' && m.pct === Math.max(...meters.map((x) => x.pct))) ? ' close' : '';
        return (
          <div className="ut-meter" key={m.name}>
            <div className="ut-top"><span>{m.name}</span><b>{hit ? 100 : m.pct}%</b></div>
            <span className={'ubar ut-bar' + tone}><i style={{ width: (hit ? 100 : m.pct) + '%' }} /></span>
            <small>
              <span>{back ? <>{hit ? 'Back' : 'Resets'} <Countdown at={back} now={now} /></> : 'Reset'}</span>
              {back && <span>{resetLabel(back, now)}</span>}
            </small>
          </div>
        );
      })}
      {pace && (
        <p className="ut-pace" data-usage-pace>
          <Icon name="trending-up" size={14} />
          <span>At this pace, {paceName(pace.m.name)} runs out around {resetLabel(pace.at, now)}</span>
        </p>
      )}
    </div>
  );
}

function QuietCard({ agent, view, spend }: { agent: AgentId; view?: AgentView; spend?: UsageSpend }) {
  const t = spend?.byAgent[agent];
  return (
    <div className="ut-card quiet" data-usage-card={agent}>
      <div className="ut-head">
        <AgentMark id={agent} />
        <b>{AGENTS[agent].label}</b>
        {view && <span className="ut-via">{view.plan ? 'Plan' : view.key ? 'API key' : ''}</span>}
        <span className="ut-pill none">No limits reported</span>
      </div>
      <p className="ut-quiet">{quietLine(view, agent)}</p>
      {t && totalTokens(t) > 0 ? (
        <div className="ut-seen">
          <div><b>{tokensLabel(totalTokens(t))}</b><span>tokens, last 7 days</span></div>
          {t.cost ? <div><b>{costLabel(t.cost)}</b><span>at API prices</span></div> : null}
        </div>
      ) : spend ? (
        <p className="ut-quiet faint">{agent === 'claude' ? 'No tokens counted in the last 7 days.' : 'Its program doesn’t report tokens to Surfers yet.'}</p>
      ) : null}
    </div>
  );
}

const SPLIT_ORDER: AgentId[] = ['claude', 'codex', 'antigravity', 'grok', 'gemini'];

function Split({ by }: { by: SpendRow['byAgent'] }) {
  const parts = SPLIT_ORDER.filter((a) => (by[a] || 0) > 0);
  return (
    <span className="ut-split" aria-label={parts.map((a) => `${AGENTS[a].label} ${tokensLabel(by[a] || 0)}`).join(', ')}>
      {parts.map((a) => <i key={a} className={'ai-' + a} style={{ flexGrow: by[a] }} />)}
    </span>
  );
}

const TOP = 6;

function WhereItWent({ spend, failed, loading, onRetry }: { spend: UsageSpend | null; failed?: string; loading?: boolean; onRetry: () => void }) {
  const [by, setBy] = useState<'crew' | 'task'>('crew');
  const rows = spend ? (by === 'crew' ? spend.crew : spend.tasks) : [];
  const shown = rows.slice(0, TOP);
  const rest = rows.slice(TOP);
  const restTokens = rest.reduce((n, r) => n + totalTokens(r.tokens), 0);
  const restCost = rest.reduce((n, r) => n + (r.tokens.cost || 0), 0);
  const restBy: SpendRow['byAgent'] = {};
  for (const r of rest) for (const [a, n] of Object.entries(r.byAgent) as [AgentId, number][]) restBy[a] = (restBy[a] || 0) + n;
  const agents = SPLIT_ORDER.filter((a) => spend?.byAgent[a]);
  return (
    <div data-usage-spend>
      <div className="gcap">
        <span>Where it went · last 7 days</span>
        <span className="set-seg ut-by" role="radiogroup" aria-label="Group by">
          {(['crew', 'task'] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={by === k} aria-selected={by === k} onClick={() => setBy(k)}>
              {k === 'crew' ? 'Crew' : 'Task'}
            </button>
          ))}
        </span>
      </div>
      {!spend && failed ? (
        <LoadFailed what="where your tokens went" error={failed} loading={loading} onRetry={onRetry} />
      ) : !spend ? (
        <div className="group"><div className="grow"><span className="frow-name"><span>Adding it up…</span></span></div></div>
      ) : !rows.length ? (
        <div className="group">
          <div className="grow">
            <span className="frow-name">
              <b>Nothing counted in the last 7 days</b>
              <span>Tokens show here after a turn on an AI that reports them.</span>
            </span>
          </div>
        </div>
      ) : (
        <div className="ut-rows" role="table" aria-label={by === 'crew' ? 'Tokens by crew member' : 'Tokens by task'}>
          <div className="ut-row ut-hd" role="row">
            <span role="columnheader">{by === 'crew' ? 'Crew member' : 'Task'}</span>
            <span role="columnheader" className="ut-splitcell">By AI</span>
            <span role="columnheader" className="num">Tokens</span>
            <span role="columnheader" className="num" data-tip="What the same work would cost at API prices, by the AI’s own estimate. Plans don’t charge this.">At API prices</span>
          </div>
          {shown.map((r) => (
            <div className="ut-row" role="row" key={r.id}>
              <span className="ut-name" role="cell">
                <span>{r.name}</span>
                {r.crew && <small>{r.crew}</small>}
              </span>
              <span className="ut-splitcell" role="cell"><Split by={r.byAgent} /></span>
              <span className="num" role="cell">{tokensLabel(totalTokens(r.tokens))}</span>
              <span className="num" role="cell">{r.tokens.cost ? costLabel(r.tokens.cost) : '—'}</span>
            </div>
          ))}
          {rest.length > 0 && (
            <div className="ut-row" role="row">
              <span className="ut-name" role="cell"><span>{rest.length} more</span></span>
              <span className="ut-splitcell" role="cell"><Split by={restBy} /></span>
              <span className="num" role="cell">{tokensLabel(restTokens)}</span>
              <span className="num" role="cell">{restCost ? costLabel(restCost) : '—'}</span>
            </div>
          )}
        </div>
      )}
      {spend && rows.length > 0 && (
        <div className="ut-keys">
          {agents.length > 1 && agents.map((a) => <span key={a}><i className={'ai-' + a} />{AGENTS[a].label}</span>)}
          <span className="faint">Counted from each turn. Only AIs whose programs report tokens show up; today that’s Claude Code.</span>
        </div>
      )}
    </div>
  );
}

export function UsageSettings({ ctx }: { ctx: Ctx }) {
  const now = useNow();
  // Loading the AIs also asks each one for fresh plan numbers (at most once a minute, GET /api/agents).
  const { view } = useAgents();
  const { data: spend, error: spendError, loading: spendLoading, reload: loadSpend } = useLoaded(() => api<UsageSpend>('GET', '/api/usage/spend?days=7'));
  useEffect(() => {
    const t = setInterval(() => void loadSpend(), 60_000);
    return () => clearInterval(t);
  }, [loadSpend]);
  const usage = ctx.snap.usage || {};
  const views = new Map((view?.agents || []).map((a) => [a.id, a]));
  const connected = (Object.keys(AGENTS) as AgentId[]).filter((a) => (view ? views.get(a)?.ready || views.get(a)?.plan || views.get(a)?.key : hasPlan(usage[a])));
  const withPlan = connected.filter((a) => hasPlan(usage[a]));
  const quiet = connected.filter((a) => !hasPlan(usage[a]));
  const alerts = usageAlerts(Object.fromEntries(withPlan.map((a) => [a, usage[a]!])), now);
  const checked = Math.max(0, ...withPlan.map((a) => usage[a]?.checkedAt || 0));
  return (
    <div className="set-detail" data-usage-settings>
      <div className="set-narrow">
        <div className="im-title">
          <div>
            <h2 className="set-h">Usage</h2>
            <p className="set-intro">How close each AI is to its limit, and where the work went.</p>
          </div>
          {checked > 0 && <span className="faint ut-checked">Checked {ago(checked, now)}</span>}
        </div>
        {!connected.length && view ? (
          <div className="group">
            <div className="grow">
              <span className="frow-name"><b>No AI connected yet</b><span>Connect one and its limits show here.</span></span>
              <button type="button" className="btn small" onClick={() => ctx.openSettings('models')}>Connect an AI</button>
            </div>
          </div>
        ) : (
          <>
            {alerts.length > 0 && (
              <div className="ut-alerts" data-usage-alerts>
                {alerts.map((a) => (
                  <div className={'ut-alert ' + a.tone} key={a.tone + a.what}>
                    <span className="ut-alert-ico" aria-hidden="true">
                      {/* Drawn symmetric about the middle (1.5 to 10.5 of 12), so it sits exactly centred in the dot. */}
                      <svg width="12" height="12" viewBox="0 0 12 12"><path d="M6 2.5v4.25" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><circle cx="6" cy="9.5" r="1" fill="currentColor" /></svg>
                    </span>
                    <span className="ut-alert-text"><b>{a.what}</b> {a.line}</span>
                    <Countdown at={a.until} now={now} />
                  </div>
                ))}
              </div>
            )}
            <div>
              <div className="gcap"><span>Plan limits</span><span>Every connected AI</span></div>
              <div className="ut-grid">
                {withPlan.map((a) => <PlanCard key={a} agent={a} u={usage[a]!} view={views.get(a)} now={now} />)}
                {quiet.map((a) => <QuietCard key={a} agent={a} view={views.get(a)} spend={spend || undefined} />)}
              </div>
            </div>
            <WhereItWent spend={spend} failed={spend ? undefined : spendError} loading={spendLoading} onRetry={() => void loadSpend()} />
          </>
        )}
      </div>
    </div>
  );
}
