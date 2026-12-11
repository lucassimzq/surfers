import { useEffect, useState, type ReactNode } from 'react';
import type { Message, Project, Run, RunPhase } from '../shared/types';
import { agentLabel } from '../shared/types';
import { updatesLabel } from '../shared/progress';
import { phaseSpan, slowSteps, stepMs, stepTime } from '../shared/run-timeline';
import { costLabel, tokensLabel, totalTokens } from '../shared/token-use';
import { shimmerTitle } from '../shared/task-meta';
import { timeOf } from '../shared/format';
export { runShowsAtEnd } from '../shared/run-at-end';
import { ProjectAvatar } from './avatar';
import { Icon, Text } from './ui';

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
  const note = (liveNote || '').trim().replace(/[\s.…:;,]+$/, '');
  if (note && note.length <= 72) return note;
  const active = run.phases.find((p) => p.state === 'live');
  if (active) {
    if (!active.auto && active.title.trim()) return active.title.trim();
    const lastStep = active.steps[active.steps.length - 1];
    if (lastStep) return shimmerTitle(lastStep);
    return LIVE_TITLE[active.title] || shimmerTitle(active.title);
  }
  return 'Thinking';
}

/**
 * What the agent did during one turn: while live, a single calm crew-avatar + shimmer status line
 * that expands on click to show full phases, technical steps and thinking. Once the turn ends it
 * folds into the quiet duration toggle ("27m 0s · 3") that opens the same details.
 */
export function RunBlock({ run, fresh, notes = [], project, liveNote, waiting }: { run: Run; fresh?: boolean; notes?: Message[]; project?: Project; liveNote?: string; /** The turn is paused on a question to the owner: the line says so and stands still. */ waiting?: boolean }) {
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [folded, setFolded] = useState(true);
  // Collapse when the turn transitions from live to finished.
  useEffect(() => {
    if (!run.live) setFolded(true);
  }, [run.live]);
  if (!run.phases.length && !notes.length) return null;
  const toggle = (i: number) =>
    setOpen((o) => {
      const n = new Set(o);
      n.has(i) ? n.delete(i) : n.add(i);
      return n;
    });
  const now = Date.now();
  const total = (run.endedAt || now) - run.startedAt;
  const title = run.live ? liveRunTitle(run, liveNote) : '';
  const slow = folded ? undefined : slowSteps(run, now);
  return (
    <div className={'run' + (fresh ? ' fresh' : '')}>
      {run.live ? (
        <button
          type="button"
          className="shimmer-row"
          aria-expanded={!folded}
          aria-label={`${title}. ${folded ? 'Show' : 'Hide'} technical details`}
          onClick={() => setFolded((f) => !f)}
        >
          <span className="shimmer-av" aria-hidden="true">
            {project ? <ProjectAvatar project={project} size={22} /> : <span className="shimmer-dot" />}
          </span>
          <span className={'shimmer-text' + (waiting ? ' waiting' : '')} key={title}>{title}</span>
          <Icon name="chev" size={13} sw={1.8} className="shimmer-chev" />
        </button>
      ) : (
        <button
          className="run-sum"
          aria-expanded={!folded}
          onClick={() => setFolded((f) => !f)}
          aria-label={`${run.cut ? 'Stopped after' : 'Worked for'} ${duration(total)}${notes.length ? ', ' + updatesLabel(notes.length) : ''}`}
          data-tip={`${run.cut ? 'Stopped after' : 'Worked for'} ${duration(total)}${notes.length ? ' · ' + updatesLabel(notes.length) : ''}`}
        >
          <Icon name="chev" size={14} sw={1.6} />
          <Icon name={run.cut ? 'circle-stop' : 'timer'} size={13} className="run-ic" />
          <span>{duration(total)}</span>
          {notes.length > 0 && (
            <span className="run-count"><span aria-hidden="true">·</span><Icon name="message-square-text" size={13} className="run-ic" />{notes.length}</span>
          )}
        </button>
      )}
      {!folded && (
        <div className={'run-phases' + (run.live ? ' run-live-drawer' : '') + (notes.length ? ' has-notes' : '')}>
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
            const hasBody = p.steps.length > 0 || !!p.thinking;
            const failed = p.marks?.filter((m) => m.err).length || 0;
            return (
              <div key={i} className={'run-ph is-' + p.state}>
                <button className="run-row" aria-expanded={isOpen} disabled={!hasBody} onClick={() => toggle(i)}>
                  <Dot state={p.state} />
                  <span className="run-label">{p.auto && p.state === 'live' ? LIVE_TITLE[p.title] || p.title : p.title}</span>
                  {p.state === 'done' && (
                    <span className="run-meta">
                      {p.steps.length ? `${p.steps.length} ${p.steps.length === 1 ? 'step' : 'steps'}` : ''}
                      {failed > 0 && <span className="run-meta-fail"> · {failed} failed</span>}
                      {p.steps.length && took ? ' · ' : ''}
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
                    {p.marks?.length ? (
                      <Timeline phase={p} index={i} slow={slow!} now={now} />
                    ) : (
                      p.steps.map((s, j) => (
                        <span key={j} className="step">
                          <Icon name={stepIcon(s)} size={14} />
                          {s}
                        </span>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {!run.live && <RunFoot run={run} total={total} />}
        </div>
      )}
    </div>
  );
}

/**
 * A phase's steps on one time axis: each with a thin bar for when it ran and how long it took. Slow steps
 * (shared/run-timeline.ts) get a dark bar and bold time; failed ones a cross and the word Failed.
 */
function Timeline({ phase: p, index, slow, now }: { phase: RunPhase; index: number; slow: Set<string>; now: number }) {
  const { from, span } = phaseSpan(p, now);
  return (
    <div className="tl">
      {p.steps.map((s, j) => {
        const m = p.marks?.[j];
        const ms = stepMs(p, j, now);
        const isSlow = slow.has(`${index}:${j}`);
        const running = !!m && m.ms === undefined;
        const left = m ? ((m.at - from) / span) * 100 : 0;
        const width = ms !== undefined ? (ms / span) * 100 : 0;
        return (
          <div key={j} className={'tl-step' + (isSlow ? ' is-slow' : '') + (m?.err ? ' is-err' : '') + (running ? ' is-running' : '')}>
            <Icon name={m?.err ? 'circle-x' : stepIcon(s)} size={14} className="tl-ic" />
            <span className="tl-text">
              {s}
              {m?.err && <span className="tl-fail">Failed</span>}
            </span>
            {m && ms !== undefined && (
              <>
                <span className="tl-track" aria-hidden="true">
                  <span className="tl-bar" style={{ left: `min(${Math.max(0, left).toFixed(2)}%, calc(100% - 3px))`, width: `${Math.max(0, Math.min(width, 100 - left)).toFixed(2)}%` }} />
                </span>
                <span className="tl-time" data-tip={isSlow ? 'One of the slow steps' : undefined}>
                  {running ? '' : stepTime(ms)}
                  {isSlow && !running && <span className="sr">, slow</span>}
                </span>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Under a finished turn's phases: which AI ran it, how long it took, and its tokens and cost when known. */
function RunFoot({ run, total }: { run: Run; total: number }) {
  const parts: ReactNode[] = [];
  if (run.by) parts.push(<span key="by">{run.by.label || agentLabel(run.by.agent)}</span>);
  parts.push(<span key="t">{duration(total)}</span>);
  if (run.tokens) parts.push(<span key="k">{tokensLabel(totalTokens(run.tokens))} tokens</span>);
  if (run.tokens?.cost) parts.push(<span key="c" data-tip="What these calls cost at API prices, by the agent program's own estimate">{costLabel(run.tokens.cost)}</span>);
  return (
    <div className="run-foot">
      {parts.flatMap((x, i) => (i ? [<span key={'d' + i} aria-hidden="true">·</span>, x] : [x]))}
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
