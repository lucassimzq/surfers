import { useEffect, useState, type ReactNode } from 'react';
import type { Message, Run, RunPhase } from '../shared/types';
import { updatesLabel } from '../shared/progress';
import { timeOf } from '../shared/format';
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

/**
 * What the agent did during one turn: its phases, each collapsed to one line. Click a
 * phase to see its thinking summary and steps. Phases not started yet show in grey.
 * When the turn ends the whole block folds into "Worked for 4m 12s", or "Worked for 4m 12s · 3 updates" when the
 * agent wrote progress notes on the way (shared/progress.ts). Open, the notes show with their times between the
 * phases, in the order they came, on a quiet rule. While the turn runs they are the chat's live line instead.
 */
export function RunBlock({ run, fresh, notes = [] }: { run: Run; fresh?: boolean; notes?: Message[] }) {
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [folded, setFolded] = useState(!run.live);
  // Fold once the turn ends.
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
  const total = (run.endedAt || Date.now()) - run.startedAt;
  return (
    <div className={'run' + (fresh ? ' fresh' : '')}>
      {!run.live && (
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
      {(run.live || !folded) && (
        <div className={'run-phases' + (!run.live && notes.length ? ' has-notes' : '')}>
          {withNotes(run.live ? [] : notes, run.phases, (p, i) => {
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
            return (
              <div key={i} className={'run-ph is-' + p.state}>
                <button className="run-row" aria-expanded={isOpen} disabled={!hasBody} onClick={() => toggle(i)}>
                  <Dot state={p.state} />
                  <span className="run-label">{p.auto && p.state === 'live' ? LIVE_TITLE[p.title] || p.title : p.title}</span>
                  {p.state === 'done' && (
                    <span className="run-meta">
                      {p.steps.length ? `${p.steps.length} ${p.steps.length === 1 ? 'step' : 'steps'}` : ''}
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

/**
 * Whether the chat's last item is a live run with something in it, so its spinning phase already
 * shows what the agent is doing. When it isn't (no step yet, or the agent wrote a line since its
 * last step) the chat shows a working line at the bottom instead.
 */
export function runShowsAtEnd(msgs: { role: string; run?: Run }[]): boolean {
  const last = msgs[msgs.length - 1];
  return !!(last && last.role === 'run' && last.run?.live && last.run.phases.some((p) => p.state === 'live'));
}

/** The run of the current turn, if one is still going. */
export function liveRun(msgs: { run?: Run }[]): Run | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].run?.live) return msgs[i].run;
  return undefined;
}
