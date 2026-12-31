import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Message, Run, RunPhase } from '../shared/types';
import { noteLabel, updatesLabel } from '../shared/progress';
import { shimmerTitle } from '../shared/task-meta';
import { timeOf } from '../shared/format';
export { runShowsAtEnd } from '../shared/run-at-end';
import { JobReports, JobsBit } from './app-sent';
import { jobsTitle } from '../shared/app-sent';
import { Icon, Text } from './ui';
import { WorkPill } from './working';
import { APP_AVATAR, type AvatarId } from '../shared/avatars';
import { jobOf } from '../shared/job-look';

/** "38s", "1m 52s". */
export function duration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** "10:02", a progress note's time. */
const clock = timeOf;

/** An icon for a step, from how its line starts. */
function stepIcon(step: string): string {
  if (/^(Edited|Wrote)\b/.test(step)) return 'edit';
  if (/^Ran (git|gh)\b/.test(step)) return 'git';
  if (/^Ran\b/.test(step)) return 'term';
  if (/^(Searched|Looked for)\b/.test(step)) return 'search';
  if (/^Read\b/.test(step)) return 'file';
  if (/^Made “/.test(step)) return 'page';
  if (/sandbox/.test(step)) return 'screen';
  return 'check';
}

/** Groups the app makes are named in the past tense; while live they read as now. */
const LIVE_TITLE: Record<string, string> = {
  'Looked around': 'Looking around',
  'Edited files': 'Editing files',
  'Ran commands': 'Running commands',
  'Used git': 'Using git',
  'Searched the web': 'Searching the web',
  'Used the sandbox': 'Using the sandbox',
  'Used tools': 'Using tools',
  'Used helpers': 'Using helpers',
  'Made images': 'Making images',
};

function Dot({ state }: { state: RunPhase['state'] }) {
  return (
    <span className={'run-dot is-' + state} aria-hidden="true">
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        {state === 'live' ? (
          <path className="run-spin" d="M8 2a6 6 0 1 1-6 6" strokeWidth="1.8" />
        ) : state === 'done' ? (
          <>
            <circle cx="8" cy="8" r="6.2" strokeWidth="1.3" />
            <path d="M5.3 8.2l1.9 1.8 3.5-3.6" strokeWidth="1.8" />
          </>
        ) : (
          <circle cx="8" cy="8" r="6.2" strokeWidth="1.3" strokeDasharray="2.2 2.2" />
        )}
      </svg>
    </span>
  );
}

/** Picks the single cleanest human-readable shimmer phrase for a live run. */
export function liveRunTitle(run: Run, liveNote?: string): string {
  const note = noteLabel(liveNote || '');
  if (note) return note;
  const active = run.phases.find((p) => p.state === 'live');
  if (active) {
    if (!active.auto && active.title.trim()) return active.title.trim();
    const lastStep = active.steps[active.steps.length - 1];
    if (lastStep) return shimmerTitle(lastStep);
    return LIVE_TITLE[active.title] || shimmerTitle(active.title);
  }
  return 'Thinking';
}

/** " · 3m" on a live line that says what it does, not what it wrote: long work then never looks stuck. From a minute on. */
export function liveFor(run: Pick<Run, 'startedAt'>, now: number): string {
  const m = Math.floor((now - run.startedAt) / 60_000);
  return m < 1 ? '' : ` · ${m < 60 ? m + 'm' : `${Math.floor(m / 60)}h ${m % 60}m`}`;
}

/** The finished turns you opened, by their message: the reply under one opens it, and it draws above that reply. */
const opened = new Set<string>();
const openSubs = new Set<() => void>();
const subOpened = (f: () => void) => (openSubs.add(f), () => void openSubs.delete(f));
function flipRun(id: string) {
  if (!opened.delete(id)) opened.add(id);
  openSubs.forEach((f) => f());
}
const useRunOpen = (id: string) => useSyncExternalStore(subOpened, () => opened.has(id), () => false);

/** The last reply of each finished turn, by its message, with the turn's own message: that reply says how long it took. */
export function runsUnder(msgs: Message[]): Map<string, Message> {
  const out = new Map<string, Message>();
  let run: Message | undefined;
  let reply = '';
  const end = () => {
    if (run && reply) out.set(reply, run);
    run = undefined;
    reply = '';
  };
  for (const m of msgs) {
    if (m.role === 'user') end();
    else if (m.role === 'run') ((end(), (run = m.run?.live ? undefined : m)));
    else if (run && m.role === 'assistant' && !m.progress && !m.news && !m.fromTask && m.text.trim()) reply = m.id;
  }
  end();
  return out;
}

const tookOf = (run: Run) => `${run.cut ? 'Stopped after' : 'Worked for'} ${duration((run.endedAt || Date.now()) - run.startedAt)}`;

/** Under a message while you point at it: how long the turn took (a click shows what it did), and when it was said. */
export function Under({ at, run }: { at: number; run?: Message }) {
  const open = useRunOpen(run?.id || '');
  return (
    <span className="under">
      {run?.run && (run.run.phases.length > 0 || !!run.run.endedAt) && (
        <button type="button" aria-expanded={open} disabled={!run.run.phases.length} onClick={() => flipRun(run.id)}>{tookOf(run.run)}</button>
      )}
      <time dateTime={new Date(at).toISOString()}>{clock(at)}</time>
    </span>
  );
}

/**
 * What the agent did during one turn: while live, one calm line that expands on click to show full phases, technical
 * steps and thinking. Once the turn ends its reply says how long it took, under it while you point at it (Under), and
 * this draws nothing until you open it there. A turn with no reply, one that was cut short, or one a background job
 * reported in keeps one quiet line.
 */
export function RunBlock({ id = '', run, fresh, notes = [], jobs: reports = [], under, liveNote, waiting, replying, cat }: { /** Whose turn it is, for its mark. */ cat?: AvatarId; /** Its reply is being written: the reply took the line's place. */ replying?: boolean; /** Its message, which its reply opens it by. */ id?: string; run: Run; fresh?: boolean; notes?: Message[]; /** The job reports this turn was about (jobLayout). */ jobs?: Message[]; /** A reply under it says how long it took. */ under?: boolean; liveNote?: string; /** It stands still, waiting for you. */ waiting?: boolean }) {
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [liveOpen, setLiveOpen] = useState(false);
  const doneOpen = useRunOpen(id);
  // Collapse when the turn transitions from live to finished.
  useEffect(() => {
    if (!run.live) setLiveOpen(false);
  }, [run.live]);
  const [now, setNow] = useState(() => Date.now());
  const counts = !!run.live && !waiting && !noteLabel(liveNote || '');
  useEffect(() => {
    if (!counts) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [counts]);
  const folded = !(run.live ? liveOpen : doneOpen);
  const jobs = reports.flatMap((m) => (m.app?.job ? [m.app.job] : []));
  if (!run.phases.length && !notes.length && (run.live || !jobs.length)) return null;
  if (!run.live && folded && under && !jobs.length && !run.cut) return null;
  if (run.live && folded && replying) return null;
  const toggle = (i: number) =>
    setOpen((o) => {
      const n = new Set(o);
      n.has(i) ? n.delete(i) : n.add(i);
      return n;
    });
  const total = (run.endedAt || Date.now()) - run.startedAt;
  const title = run.live ? liveRunTitle(run, liveNote) + (counts ? liveFor(run, now) : '') : '';
  return (
    <div className={'run' + (fresh && !run.live ? ' fresh' : '')}>
      {run.live ? (
        <button
          type="button"
          className="shimmer-row"
          aria-expanded={!folded}
          aria-label={`${title}. ${folded ? 'Show' : 'Hide'} technical details`}
          onClick={() => setLiveOpen((f) => !f)}
        >
          <WorkPill words={title} cat={cat || APP_AVATAR} job={waiting ? 'ask' : jobOf(title, run.phases.find((p) => p.state === 'live')?.steps.at(-1))} chevron={<Icon name="chev" size={13} sw={1.8} className="shimmer-chev" />} />
        </button>
      ) : (
        <button
          className="run-sum"
          aria-expanded={!folded}
          onClick={() => flipRun(id)}
          aria-label={`${tookOf(run)}${jobs.length ? ', ' + jobsTitle(jobs) : ''}${notes.length ? ', ' + updatesLabel(notes.length) : ''}`}
        >
          <span>{jobs.length ? duration(total) : tookOf(run)}</span>
          {jobs.length > 0 && <JobsBit jobs={jobs} />}
          <Icon name="chev" size={12} sw={1.8} />
        </button>
      )}
      {!folded && (
        <div className={'run-phases' + (run.live ? ' run-live-drawer' : '') + (notes.length || (jobs.length && !run.live) ? ' has-notes' : '')}>
          {jobs.length > 0 && <JobReports jobs={jobs} />}
          {withNotes(notes, run.phases, (p, i) => {
            if (p.state === 'todo') {
              return (
                <div key={i} className="run-ph is-todo">
                  <div className="run-row">
                    <Dot state="todo" />
                    <span className="run-label">{p.title}</span>
                  </div>
                </div>
              );
            }
            const isOpen = open.has(i);
            const took = p.startedAt && p.endedAt ? duration(p.endedAt - p.startedAt) : '';
            const stepsCount = p.steps.length || p.stepCount || 0;
            const hasBody = p.steps.length > 0 || !!p.thinking;
            return (
              <div key={i} className={'run-ph is-' + p.state}>
                <button className="run-row" aria-expanded={isOpen} disabled={!hasBody} onClick={() => toggle(i)}>
                  <Dot state={p.state} />
                  <span className="run-label">{p.auto && p.state === 'live' ? LIVE_TITLE[p.title] || p.title : p.title}</span>
                  {p.state === 'done' && (
                    <span className="run-meta">
                      {stepsCount ? `${stepsCount} ${stepsCount === 1 ? 'step' : 'steps'}` : ''}
                      {stepsCount && took ? ' · ' : ''}
                      {took}
                    </span>
                  )}
                  {hasBody && <Icon name="chev" size={14} sw={1.6} />}
                </button>
                {isOpen && hasBody && (
                  <div className="run-body">
                    {p.thinking && (
                      <div className="run-think">
                        <small>Thinking</small>
                        {p.thinking}
                      </div>
                    )}
                    {p.steps.map((s, j) => (
                      <span key={j} className="step">
                        <Icon name={stepIcon(s)} size={14} />
                        {s}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The order a finished turn shows in when open: each note before the first phase that started after it. */
export function interleave<N extends { at: number }>(notes: N[], phases: Pick<RunPhase, 'startedAt'>[]): ({ note: N } | { phase: number })[] {
  const out: ({ note: N } | { phase: number })[] = [];
  let n = 0;
  phases.forEach((p, i) => {
    while (n < notes.length && notes[n].at < (p.startedAt ?? Infinity)) out.push({ note: notes[n++] });
    out.push({ phase: i });
  });
  while (n < notes.length) out.push({ note: notes[n++] });
  return out;
}

function withNotes(notes: Message[], phases: RunPhase[], phase: (p: RunPhase, i: number) => ReactNode): ReactNode[] {
  return interleave(notes, phases).map((x) =>
    'note' in x ? (
      <div key={x.note.id} className="run-note" data-note={x.note.id}>
        <time dateTime={new Date(x.note.at).toISOString()}>{clock(x.note.at)}</time>
        <div className="run-note-text"><Text text={x.note.text} /></div>
      </div>
    ) : (
      phase(phases[x.phase], x.phase)
    ),
  );
}
