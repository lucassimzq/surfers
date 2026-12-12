import { useMemo, useState } from 'react';
import type { Message, Project, Routine, RoutineGithubEvent, RoutineMissedPolicy, RoutineNotifyMode, RoutineSchedule, RoutineScheduleKind, RoutineTrigger } from '../shared/types';
import { GITHUB_EVENT_LABELS, formatNextRun, formatSchedule, formatTrigger } from '../shared/routines';
import { api } from './api';
import type { Ctx } from './App';
import { ProjectAvatar } from './avatar';
import { LoadFailed, useLoaded } from './load-failed';
import { confirmFirst, toast, copyToast } from './menu';
import { Icon, when } from './ui';
import { MAC } from './platform';

const NOTIFY_LABEL: Record<RoutineNotifyMode, string> = {
  changes: 'When something is new',
  always: 'Every run',
  needs_only: 'Only if it needs you',
};

const MISSED_LABEL: Record<RoutineMissedPolicy, string> = {
  catch_up: 'Catch up once',
  skip: 'Skip if missed',
};

const WEEKDAYS = [
  { d: 1, short: 'M', label: 'Mon' },
  { d: 2, short: 'T', label: 'Tue' },
  { d: 3, short: 'W', label: 'Wed' },
  { d: 4, short: 'T', label: 'Thu' },
  { d: 5, short: 'F', label: 'Fri' },
  { d: 6, short: 'S', label: 'Sat' },
  { d: 0, short: 'S', label: 'Sun' },
];

const TIME_PRESETS = [
  { label: '8:00 AM', hour: 8, minute: 0 },
  { label: '9:00 AM', hour: 9, minute: 0 },
  { label: '12:00 PM', hour: 12, minute: 0 },
  { label: '6:00 PM', hour: 18, minute: 0 },
];

type IntervalUnit = 'minutes' | 'hours' | 'days';

interface Draft {
  projectId: string;
  name: string;
  prompt: string;
  triggerKind: 'schedule' | 'github' | 'webhook';
  githubEvent: RoutineGithubEvent;
  githubRepo: string;
  webhookToken: string;
  kind: RoutineScheduleKind;
  hour: number;
  minute: number;
  daysOfWeek: number[];
  dayOfMonth: number;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  notify: RoutineNotifyMode;
  missedPolicy: RoutineMissedPolicy;
  readOnly: boolean;
}

function splitInterval(mins = 240): { value: number; unit: IntervalUnit } {
  if (mins >= 1440 && mins % 1440 === 0) return { value: mins / 1440, unit: 'days' };
  if (mins >= 60 && mins % 60 === 0) return { value: mins / 60, unit: 'hours' };
  return { value: Math.max(15, mins), unit: 'minutes' };
}

function joinInterval(value: number, unit: IntervalUnit): number {
  const n = Math.max(1, Math.round(value || 1));
  if (unit === 'days') return Math.min(7, n) * 1440;
  if (unit === 'hours') return Math.min(168, n) * 60;
  return Math.max(15, Math.min(10080, n));
}

function draftFrom(projectId: string, r?: Routine): Draft {
  const s = r?.schedule;
  const iv = splitInterval(s?.everyMinutes ?? 240);
  const kind: RoutineScheduleKind = s?.kind === 'weekdays' ? 'weekly' : s?.kind || 'weekly';
  const daysOfWeek =
    s?.kind === 'weekdays'
      ? [1, 2, 3, 4, 5]
      : s?.daysOfWeek?.length
        ? [...s.daysOfWeek]
        : [1, 2, 3, 4, 5];
  return {
    projectId: r?.projectId || projectId,
    name: r?.name || '',
    prompt: r?.prompt || '',
    triggerKind: r?.trigger?.kind || 'schedule',
    githubEvent: r?.trigger?.kind === 'github' ? r.trigger.event : 'ci_failed',
    githubRepo: r?.trigger?.kind === 'github' ? r.trigger.repo || '' : '',
    webhookToken: r?.trigger?.kind === 'webhook' ? r.trigger.token : '',
    kind,
    hour: s?.hour ?? 9,
    minute: s?.minute ?? 0,
    daysOfWeek,
    dayOfMonth: s?.dayOfMonth ?? 1,
    intervalValue: iv.value,
    intervalUnit: iv.unit,
    notify: r?.notify || 'changes',
    missedPolicy: r?.missedPolicy || (s?.kind === 'interval' ? 'skip' : 'catch_up'),
    readOnly: !!r?.readOnly,
  };
}

function triggerFrom(d: Draft): RoutineTrigger {
  if (d.triggerKind === 'github') {
    return { kind: 'github', event: d.githubEvent, ...(d.githubRepo.trim() ? { repo: d.githubRepo.trim() } : {}) };
  }
  if (d.triggerKind === 'webhook') {
    return { kind: 'webhook', token: d.webhookToken };
  }
  return { kind: 'schedule' };
}

/** Where webhooks arrive (the relay's address, else this computer's), or why it couldn't be read. */
function useWebhookBase(): { base: string; error: string; loading: boolean; reload: () => void } {
  const { data, error, loading, reload } = useLoaded(() => api<{ relayWebhookBase?: string; localWebhookBase?: string }>('GET', '/api/cli-bridge'));
  return { base: data?.relayWebhookBase || data?.localWebhookBase || '', error, loading, reload: () => void reload() };
}

function scheduleFrom(d: Draft): RoutineSchedule {
  if (d.kind === 'interval') return { kind: 'interval', everyMinutes: joinInterval(d.intervalValue, d.intervalUnit) };
  if (d.kind === 'weekly') {
    const days = [...new Set(d.daysOfWeek)].sort((a, b) => a - b);
    if (days.length === 7) return { kind: 'daily', hour: d.hour, minute: d.minute };
    if (days.length === 5 && days.join(',') === '1,2,3,4,5') return { kind: 'weekdays', hour: d.hour, minute: d.minute };
    return { kind: 'weekly', hour: d.hour, minute: d.minute, daysOfWeek: days.length ? days : [1] };
  }
  if (d.kind === 'monthly') return { kind: 'monthly', hour: d.hour, minute: d.minute, dayOfMonth: Math.max(1, Math.min(31, d.dayOfMonth || 1)) };
  return { kind: 'daily', hour: d.hour, minute: d.minute };
}

function toggleRoutine(ctx: Ctx, r: Routine) {
  void ctx.run(() => api('PATCH', `/api/routines/${r.id}`, { enabled: !r.enabled }));
}

function runNow(ctx: Ctx, r: Routine) {
  void ctx.run(async () => {
    const task = await api<{ id: string }>('POST', `/api/routines/${r.id}/run`);
    toast(`Started "${r.name}"`);
    return task;
  });
}

function removeRoutine(ctx: Ctx, r: Routine, after?: () => void) {
  confirmFirst({
    title: `Delete "${r.name}"?`,
    body: 'This routine will stop running on its schedule. Past run tasks and App data stay.',
    action: 'Delete',
    done: `Deleted "${r.name}"`,
    run: async () => {
      await api('DELETE', `/api/routines/${r.id}`);
      after?.();
    },
  });
}

/** Inline form for creating or editing a routine (used in both Details side panel and Settings). */
function RoutineForm({
  ctx,
  initial,
  editing,
  projects,
  onDone,
  onCancel,
}: {
  ctx: Ctx;
  initial: Draft;
  editing?: Routine;
  projects?: Project[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);

  const timeVal = `${String(d.hour).padStart(2, '0')}:${String(d.minute).padStart(2, '0')}`;
  const setTime = (v: string) => {
    const [h, m] = v.split(':').map(Number);
    if (Number.isFinite(h) && Number.isFinite(m)) setD((x) => ({ ...x, hour: h, minute: m }));
  };
  const toggleDay = (day: number) => {
    setD((x) => {
      const has = x.daysOfWeek.includes(day);
      const next = has ? x.daysOfWeek.filter((v) => v !== day) : [...x.daysOfWeek, day];
      return { ...x, daysOfWeek: next.length ? next : [day] };
    });
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!d.name.trim() || !d.prompt.trim() || busy) return;
    setBusy(true);
    const body = {
      projectId: d.projectId,
      name: d.name.trim(),
      prompt: d.prompt.trim(),
      schedule: scheduleFrom(d),
      trigger: triggerFrom(d),
      notify: d.notify,
      missedPolicy: d.missedPolicy,
      readOnly: d.readOnly,
    };
    const ok = await ctx.run(() => (editing ? api('PATCH', `/api/routines/${editing.id}`, body) : api('POST', '/api/routines', body)));
    setBusy(false);
    if (ok) {
      toast(editing ? 'Routine saved' : 'Routine created');
      onDone();
    }
  };

  return (
    <form className="rt-form" onSubmit={save}>
      {projects && !editing && (
        <label className="rt-field">
          <span>Crew member</span>
          <select value={d.projectId} onChange={(e) => setD((x) => ({ ...x, projectId: e.target.value }))}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="rt-field">
        <span>Name</span>
        <input value={d.name} onChange={(e) => setD((x) => ({ ...x, name: e.target.value }))} placeholder="Daily Staff iOS job search" required />
      </label>
      <label className="rt-field">
        <span>What it does</span>
        <textarea rows={3} value={d.prompt} onChange={(e) => setD((x) => ({ ...x, prompt: e.target.value }))} placeholder="Search HN and LinkedIn for new Staff iOS roles and add them to my job tracker App." required />
      </label>
      <div className="rt-sched-box">
        <div className="rt-sched-seg" role="tablist" aria-label="Trigger type">
          {(
            [
              { id: 'schedule', label: 'Schedule' },
              { id: 'github', label: 'GitHub event' },
              { id: 'webhook', label: 'Webhook' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={d.triggerKind === opt.id}
              className={'rt-seg-btn' + (d.triggerKind === opt.id ? ' on' : '')}
              onClick={() => setD((x) => ({ ...x, triggerKind: opt.id }))}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {d.triggerKind === 'github' ? (
          <>
            <label className="rt-field">
              <span>Event</span>
              <select value={d.githubEvent} onChange={(e) => setD((x) => ({ ...x, githubEvent: e.target.value as RoutineGithubEvent }))}>
                {(Object.keys(GITHUB_EVENT_LABELS) as RoutineGithubEvent[]).map((k) => (
                  <option key={k} value={k}>
                    {GITHUB_EVENT_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="rt-field">
              <span>Repository (optional, blank watches all crew repos)</span>
              <input value={d.githubRepo} onChange={(e) => setD((x) => ({ ...x, githubRepo: e.target.value }))} placeholder="surfers" />
            </label>
            <div className="rt-sched-preview">
              <span>Uses Surfers PR polling. No GitHub webhook setup needed.</span>
            </div>
          </>
        ) : d.triggerKind === 'webhook' ? (
          <div className="rt-sched-preview">
            <span>
              {d.webhookToken
                ? 'Personal webhook URL is ready after saving (copied from routine details).'
                : `Creates a secret webhook URL on your Surfers Relay (queued if your ${MAC} is asleep).`}
            </span>
          </div>
        ) : (
          <>
            <div className="rt-sched-seg" role="tablist" aria-label="Repeat cadence">
              {(
                [
                  { id: 'weekly', label: 'Days' },
                  { id: 'daily', label: 'Every day' },
                  { id: 'monthly', label: 'Monthly' },
                  { id: 'interval', label: 'Interval' },
                ] as { id: RoutineScheduleKind; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={d.kind === opt.id}
                  className={'rt-seg-btn' + (d.kind === opt.id ? ' on' : '')}
                  onClick={() => setD((x) => ({ ...x, kind: opt.id, missedPolicy: opt.id === 'interval' ? 'skip' : x.missedPolicy }))}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {d.kind === 'weekly' && (
              <div className="rt-day-block">
                <div className="rt-days" role="group" aria-label="Days of week">
                  {WEEKDAYS.map((w) => (
                    <button key={w.d} type="button" title={w.label} className={'rt-day' + (d.daysOfWeek.includes(w.d) ? ' on' : '')} onClick={() => toggleDay(w.d)}>
                      {w.label}
                    </button>
                  ))}
                </div>
                <div className="rt-presets">
                  <button type="button" className="rt-chip" onClick={() => setD((x) => ({ ...x, daysOfWeek: [1, 2, 3, 4, 5] }))}>
                    Weekdays
                  </button>
                  <button type="button" className="rt-chip" onClick={() => setD((x) => ({ ...x, daysOfWeek: [0, 6] }))}>
                    Weekends
                  </button>
                  <button type="button" className="rt-chip" onClick={() => setD((x) => ({ ...x, daysOfWeek: [0, 1, 2, 3, 4, 5, 6] }))}>
                    All days
                  </button>
                </div>
              </div>
            )}

            {d.kind === 'monthly' && (
              <label className="rt-field">
                <span>Day of month</span>
                <input type="number" min={1} max={31} value={d.dayOfMonth} onChange={(e) => setD((x) => ({ ...x, dayOfMonth: Number(e.target.value) || 1 }))} />
              </label>
            )}

            {d.kind === 'interval' ? (
              <div className="rt-row2">
                <label className="rt-field">
                  <span>Every</span>
                  <input
                    type="number"
                    min={d.intervalUnit === 'minutes' ? 15 : 1}
                    max={d.intervalUnit === 'days' ? 7 : d.intervalUnit === 'hours' ? 168 : 10080}
                    value={d.intervalValue}
                    onChange={(e) => setD((x) => ({ ...x, intervalValue: Number(e.target.value) || 1 }))}
                  />
                </label>
                <label className="rt-field">
                  <span>Unit</span>
                  <select
                    value={d.intervalUnit}
                    onChange={(e) => {
                      const unit = e.target.value as IntervalUnit;
                      setD((x) => ({ ...x, intervalUnit: unit, intervalValue: unit === 'minutes' ? Math.max(15, x.intervalValue) : Math.min(unit === 'days' ? 7 : 24, x.intervalValue) }));
                    }}
                  >
                    <option value="minutes">Minutes</option>
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                  </select>
                </label>
              </div>
            ) : (
              <div className="rt-time-block">
                <label className="rt-field">
                  <span>Time</span>
                  <input type="time" value={timeVal} onChange={(e) => setTime(e.target.value)} />
                </label>
                <div className="rt-presets">
                  {TIME_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      className={'rt-chip' + (d.hour === p.hour && d.minute === p.minute ? ' on' : '')}
                      onClick={() => setD((x) => ({ ...x, hour: p.hour, minute: p.minute }))}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="rt-sched-preview">
              <Icon name="clock" size={13} />
              <span>{formatSchedule(scheduleFrom(d))}</span>
            </div>
          </>
        )}
      </div>
      <div className="rt-row2">
        <label className="rt-field">
          <span>Notify</span>
          <select value={d.notify} onChange={(e) => setD((x) => ({ ...x, notify: e.target.value as RoutineNotifyMode }))}>
            {(Object.keys(NOTIFY_LABEL) as RoutineNotifyMode[]).map((k) => (
              <option key={k} value={k}>
                {NOTIFY_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="rt-field">
          <span>If {MAC} asleep</span>
          <select value={d.missedPolicy} onChange={(e) => setD((x) => ({ ...x, missedPolicy: e.target.value as RoutineMissedPolicy }))}>
            {(Object.keys(MISSED_LABEL) as RoutineMissedPolicy[]).map((k) => (
              <option key={k} value={k}>
                {MISSED_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="rt-check">
        <input type="checkbox" checked={d.readOnly} onChange={(e) => setD((x) => ({ ...x, readOnly: e.target.checked }))} />
        <span>Read-only safe mode (only read commands run without asking)</span>
      </label>
      <div className="rt-actions">
        <button type="submit" className="btn small" disabled={busy || !d.name.trim() || !d.prompt.trim()}>
          {busy ? 'Saving…' : editing ? 'Save changes' : 'Create routine'}
        </button>
        <button type="button" className="btn quiet small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Per-bot / per-project Routines sub-page inside the side panel's Details tab (under Sandbox / Computer). */
export function ProjectRoutinesPage({ ctx, project }: { ctx: Ctx; project: Project }) {
  const routines = useMemo(() => (ctx.snap.routines || []).filter((r) => r.projectId === project.id), [ctx.snap.routines, project.id]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const hookBases = useWebhookBase();

  const selected = selectedId ? routines.find((r) => r.id === selectedId) || null : null;

  if (creating) {
    return <RoutineForm ctx={ctx} initial={draftFrom(project.id)} onDone={() => setCreating(false)} onCancel={() => setCreating(false)} />;
  }

  if (selected && editing) {
    return <RoutineForm ctx={ctx} initial={draftFrom(project.id, selected)} editing={selected} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />;
  }

  if (selected) {
    const hookUrl = selected.trigger?.kind === 'webhook' && hookBases.base ? `${hookBases.base}/${selected.trigger.token}` : '';
    return (
      <div className="rt-detail">
        <button className="ps-back" onClick={() => setSelectedId(null)}>
          <Icon name="back" size={14} />
          <span>{selected.name}</span>
        </button>
        <div className="group ps-list">
          <div className="grow ps-row">
            <span className="lbl">Active</span>
            <button type="button" role="switch" aria-checked={selected.enabled} className={'rt-switch' + (selected.enabled ? ' on' : '')} onClick={() => toggleRoutine(ctx, selected)} />
          </div>
          <div className="grow ps-row">
            <span className="lbl">{selected.trigger?.kind && selected.trigger.kind !== 'schedule' ? 'Trigger' : 'Schedule'}</span>
            <span className="ps-val">{formatTrigger(selected)}</span>
          </div>
          {selected.trigger?.kind === 'webhook' && !hookUrl && hookBases.error && (
            <LoadFailed row what="the webhook URL" error={hookBases.error} loading={hookBases.loading} onRetry={hookBases.reload} />
          )}
          {selected.trigger?.kind === 'webhook' && hookUrl && (
            <div className="grow ps-row">
              <span className="frow-name">
                <b>Webhook URL</b>
                <span className="mono" style={{ fontSize: 11.5 }}>{hookUrl}</span>
              </span>
              <button type="button" className="btn small quiet" onClick={() => void copyToast(hookUrl, 'Webhook URL copied')}>
                Copy
              </button>
            </div>
          )}
          {(!selected.trigger || selected.trigger.kind === 'schedule') && (
            <div className="grow ps-row">
              <span className="lbl">Next run</span>
              <span className="ps-val">{selected.enabled ? formatNextRun(selected.nextRunAt) : 'Paused'}</span>
            </div>
          )}
          <div className="grow ps-row">
            <span className="lbl">Notify</span>
            <span className="ps-val">{NOTIFY_LABEL[selected.notify]}</span>
          </div>
          <div className="grow ps-row">
            <span className="lbl">If {MAC} asleep</span>
            <span className="ps-val">{MISSED_LABEL[selected.missedPolicy]}</span>
          </div>
        </div>
        {selected.pausedReason && <p className="rt-warn">{selected.pausedReason}</p>}
        <p className="rt-prompt-preview">{selected.prompt}</p>
        <div className="rt-actions">
          <button type="button" className="btn small" onClick={() => runNow(ctx, selected)}>
            Run now
          </button>
          <button type="button" className="btn quiet small" onClick={() => setEditing(true)}>
            Edit
          </button>
        </div>
        {!!selected.runs?.length && (
          <div>
            <div className="gcap">
              <span>Recent runs</span>
            </div>
            <div className="group ps-list">
              {selected.runs.slice(0, 6).map((run) => (
                <button
                  key={run.id}
                  type="button"
                  className="grow ps-row"
                  disabled={!run.taskId}
                  onClick={() => run.taskId && ctx.openTask(run.taskId, { steps: true })}
                >
                  <span className={'rt-dot ' + (run.outcome === 'failed' ? 'del' : run.outcome === 'running' ? 'work' : run.outcome === 'done' || run.outcome === 'ready' ? 'add' : 'ink3')} />
                  <span className="lbl">{when(run.startedAt)}</span>
                  <span className="ps-val"><span>{run.outcome === 'quiet' ? 'Quiet' : run.outcome === 'running' ? 'Working' : run.outcome === 'failed' ? 'Failed' : run.summary || run.outcome}</span></span>
                  {run.taskId && <Icon name="fwd" size={14} />}
                </button>
              ))}
            </div>
          </div>
        )}
        <button type="button" className="ps-delete" onClick={() => removeRoutine(ctx, selected, () => setSelectedId(null))}>
          Delete routine…
        </button>
      </div>
    );
  }

  return (
    <div className="rt-panel" data-computer-routines>
      <div className="rt-panel-top">
        <span className="rt-sec-title">
          Routines{routines.length ? <span className="faint"> · {routines.filter((r) => r.enabled).length} active</span> : null}
        </span>
        <button type="button" className="btn quiet small" onClick={() => setCreating(true)}>
          + New
        </button>
      </div>
      {!routines.length ? (
        <p className="faint" style={{ margin: '6px 0 0', fontSize: 13 }}>
          No routines yet. Tell {project.name} in chat, like “Every weekday at 9am, …”, or add one here.
        </p>
      ) : (
        <div className="rt-cards">
          {routines.map((r) => (
            <div key={r.id} className={'rt-card tap' + (!r.enabled ? ' paused' : '')} onClick={() => setSelectedId(r.id)}>
              <div className="rt-card-head">
                <strong>
                  {r.name}
                  {!r.enabled && r.pausedReason && <span className="rt-dot needs" style={{ marginLeft: 6, display: 'inline-block' }} title={r.pausedReason} />}
                </strong>
                <button
                  type="button"
                  role="switch"
                  aria-checked={r.enabled}
                  aria-label={`Toggle ${r.name}`}
                  className={'rt-switch' + (r.enabled ? ' on' : '')}
                  onClick={(e) => (e.stopPropagation(), toggleRoutine(ctx, r))}
                />
              </div>
              <div className="rt-card-sched">{formatTrigger(r)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Global "All routines" section inside Settings (right under Computers). */
export function RoutinesSettings({ ctx }: { ctx: Ctx }) {
  const routines = ctx.snap.routines || [];
  const projects = ctx.snap.projects || [];
  const byProject = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Routine | null>(null);
  const active = routines.filter((r) => r.enabled);
  const paused = routines.filter((r) => !r.enabled);
  const skipAbove90 = !!ctx.snap.routineSettings?.skipAbove90;

  const renderRow = (r: Routine) => {
    const p = byProject.get(r.projectId);
    return (
      <div key={r.id} className={'rt-set-row' + (!r.enabled ? ' paused' : '')}>
        {p && <ProjectAvatar project={p} size={32} />}
        <div className="rt-set-info tap" onClick={() => setEditing(r)}>
          <div className="rt-set-name">
            <strong>{r.name}</strong>
            {p && <span className="faint">{p.name}</span>}
            {!r.enabled && r.pausedReason && <span className="rt-dot needs" title={r.pausedReason} />}
          </div>
          <div className="rt-set-sched">
            {formatTrigger(r)} · {r.enabled ? (r.trigger && r.trigger.kind !== 'schedule' ? 'Listening' : `Next ${formatNextRun(r.nextRunAt)}`) : r.pausedReason || 'Paused'}
          </div>
        </div>
        <div className="rt-set-acts">
          <button type="button" className="btn quiet small" onClick={() => runNow(ctx, r)}>
            Run
          </button>
          <button type="button" role="switch" aria-checked={r.enabled} aria-label={`Toggle ${r.name}`} className={'rt-switch' + (r.enabled ? ' on' : '')} onClick={() => toggleRoutine(ctx, r)} />
        </div>
      </div>
    );
  };

  return (
    <div className="rt-settings">
      <div className="rt-set-bar">
        <p className="set-intro">
          Recurring work across your whole crew. You can also create or change routines by chatting.
        </p>
        {!!projects.length && !creating && !editing && (
          <button type="button" className="btn pri small" onClick={() => setCreating(true)}>
            + New routine
          </button>
        )}
      </div>

      {creating && projects.length > 0 && (
        <div className="rt-set-box">
          <RoutineForm ctx={ctx} initial={draftFrom(projects[0].id)} projects={projects} onDone={() => setCreating(false)} onCancel={() => setCreating(false)} />
        </div>
      )}

      {editing && (
        <div className="rt-set-box">
          <RoutineForm ctx={ctx} initial={draftFrom(editing.projectId, editing)} editing={editing} onDone={() => setEditing(null)} onCancel={() => setEditing(null)} />
          <button type="button" className="ps-delete" style={{ marginTop: 8 }} onClick={() => removeRoutine(ctx, editing, () => setEditing(null))}>
            Delete routine…
          </button>
        </div>
      )}

      {!routines.length && !creating && (
        <div className="rt-empty">
          No routines yet. Tell any crew member what to do on a schedule, like “Every weekday at 9am, check for new jobs and add them to my job tracker App.”
        </div>
      )}

      {!!active.length && (
        <div>
          <div className="gcap">
            <span>Active · {active.length}</span>
          </div>
          <div className="rt-set-list">{active.map(renderRow)}</div>
        </div>
      )}

      {!!paused.length && (
        <div>
          <div className="gcap">
            <span>Paused · {paused.length}</span>
          </div>
          <div className="rt-set-list">{paused.map(renderRow)}</div>
        </div>
      )}

      <div>
        <div className="gcap">
          <span>Safeguards</span>
        </div>
        <div className="group ps-list">
          <div className="grow ps-row">
            <span className="lbl">Skip routines when plan usage is above 90%</span>
            <button
              type="button"
              role="switch"
              aria-checked={skipAbove90}
              className={'rt-switch' + (skipAbove90 ? ' on' : '')}
              onClick={() => void ctx.run(() => api('PATCH', '/api/routine-settings', { skipAbove90: !skipAbove90 }))}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

const ROUTINE_ACTION_VERB: Record<string, string> = {
  created: 'Created routine',
  updated: 'Updated routine',
  paused: 'Paused routine',
  resumed: 'Resumed routine',
};

function ClockMark() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.8V8.2L10.3 9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Quiet centered status line shown in chat when a bot/lead creates or updates a routine; click expands controls. */
export function RoutineChatCard({ ctx, m }: { ctx: Ctx; m: Message }) {
  const [open, setOpen] = useState(false);
  const id = m.routine?.routineId;
  const r = id ? (ctx.snap.routines || []).find((x) => x.id === id) : undefined;
  const verb = (m.routine?.action && ROUTINE_ACTION_VERB[m.routine.action]) || 'Routine';
  if (!r) {
    return (
      <div className="rt-line-wrap">
        <span className="rt-line deleted">
          <span>Removed routine</span>
          <ClockMark />
          <strong>{m.text}</strong>
        </span>
      </div>
    );
  }
  return (
    <div className="rt-line-wrap">
      <button type="button" className="rt-line" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{verb}</span>
        <ClockMark />
        <strong>{r.name}</strong>
      </button>
      {open && (
        <div className="rt-drawer">
          <div className="rt-drawer-top">
            <b>{r.name}</b>
            <span className={'rt-state' + (r.enabled ? ' on' : '')}>{r.enabled ? 'Active' : 'Paused'}</span>
          </div>
          <div className="rt-drawer-sub">
            {formatTrigger(r)} · {r.enabled ? `Next: ${formatNextRun(r.nextRunAt)}` : 'Paused'} · {NOTIFY_LABEL[r.notify]}
          </div>
          <div className="rt-actions">
            <button type="button" className="btn small" onClick={() => runNow(ctx, r)}>
              Run now
            </button>
            <button type="button" className="btn quiet small" onClick={() => toggleRoutine(ctx, r)}>
              {r.enabled ? 'Pause' : 'Resume'}
            </button>
            <button type="button" className="btn quiet small" onClick={() => ctx.openBrowser()}>
              Edit
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
