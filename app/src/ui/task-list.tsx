import { Fragment, useRef, useState } from 'react';
import type { Task } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { confirmFirst, onMenu } from './menu';
import { Num } from './num';
import { Badge, Icon, JobMark } from './ui';
import { deleteTask, taskMenu, useMinute } from './views';
import { cmd } from './platform';
import { getActiveRemote } from './active-remote';
import { recallFor, rememberFor } from './storage';
import { askOf, taskMeta } from '../shared/task-meta';
import { replyText } from '../shared/reply-text';
import { clip, dayMonthOf, timeOf } from '../shared/format';
import { heldOrder } from '../shared/order';
import { SECTIONS, SECTION_LABEL, SECTION_SHOWN, finishedIdle, lastReply, replyAge, sectionOf, sections, type Section } from '../shared/task-sections';

/*
 * A project's tasks under its row in the sidebar (owner's pick 2026-12-28, after the iPhone's list): one line each, what
 * needs you first, then ready, then working. The mark says which, so there are no headings between them. What rests
 * (idle and resolved) waits behind one quiet line. Pointing at a row says when it last replied and what it asks.
 */

const FOLDS_KEY = 'surfers-sections';

/** The projects whose idle and resolved tasks you opened, as `<id>:rest`: false (not folded). */
function readFolds(): Record<string, boolean> {
  try {
    const v = JSON.parse(recallFor(getActiveRemote(), FOLDS_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** What a task you can act on says: what it asks, where its pull request is, or what it made. */
function saysOf(ctx: Ctx, t: Task, now: number): string {
  if (t.status === 'needs') return askOf(t);
  return taskMeta(t, { prs: ctx.snap.prs, msgs: [], now }).pr?.text || replyText(t.summary || '');
}

function TaskRow({ ctx, t, now, fresh }: { ctx: Ctx; t: Task; now: number; fresh: number }) {
  const s = sectionOf(t, now);
  const act = s === 'needs' || s === 'ready';
  const at = lastReply(t);
  return (
    <button
      className={'srow job' + (act ? ' act' : s === 'working' ? '' : ' rests')}
      aria-current={ctx.taskId === t.id ? 'page' : undefined}
      data-job={t.id}
      data-tip={t.title}
      data-tip-cut=""
      data-tip-more={act ? clip(saysOf(ctx, t, now), 160) : undefined}
      data-tip-pos="right"
      data-needs={s === 'needs' ? '' : undefined}
      onClick={() => ctx.openTask(t.id)}
      onContextMenu={onMenu(() => taskMenu(ctx, t))}
      onKeyDown={(e) => {
        if (!cmd(e) || e.key !== 'Backspace') return;
        e.preventDefault();
        deleteTask(ctx, t);
      }}
    >
      <JobMark t={t} usage={ctx.snap.usage} />
      <span className="srow-name" data-cut="">{t.title}</span>
      <time className="srow-at" dateTime={new Date(at).toISOString()} aria-label={`Last reply ${dayMonthOf(at)}, ${timeOf(at)}`}>{replyAge(at, now)}</time>
      {fresh > 0 && <span className="row-mark"><Badge n={fresh} /></span>}
    </button>
  );
}

/** `only`: just what needs you, under a project you aren't in. */
export function TaskRows({ ctx, project, tasks, newIn, only }: { ctx: Ctx; project: { id: string; name: string }; tasks: Task[]; newIn: (t: Task) => number; only?: 'needs' }) {
  const now = useMinute();
  const [folds, setFolds] = useState(readFolds);
  const [all, setAll] = useState<Partial<Record<Section, boolean>>>({});
  const [hover, setHover] = useState(false);
  const [keys, setKeys] = useState(false);
  // While the pointer is on the list (or you tab through it) every row keeps its place and its section, so nothing
  // moves under a click. A task you resolve goes at once.
  const was = useRef<Record<Section, string[]> | null>(null);
  const by = sections(tasks, now);
  if ((hover || keys) && was.current) {
    const kept = was.current;
    const home = new Map(SECTIONS.flatMap((s) => kept[s].map((id) => [id, s] as const)));
    const open = SECTIONS.filter((s) => s !== 'resolved');
    const live = open.flatMap((s) => by[s].map((t) => ({ t, s: home.get(t.id) ?? s })));
    for (const s of open) by[s] = heldOrder(kept[s], live.filter((x) => x.s === s).map((x) => x.t));
  }
  was.current = Object.fromEntries(SECTIONS.map((s) => [s, by[s].map((t) => t.id)])) as Record<Section, string[]>;

  if (!tasks.length || (only && !by[only].length)) return null;
  const restKey = `${project.id}:rest`;
  const restOpen = folds[restKey] === false;
  const foldRest = () => {
    const next = { ...folds, [restKey]: restOpen };
    setFolds(next);
    rememberFor(getActiveRemote(), FOLDS_KEY, JSON.stringify(next));
  };
  const finished = finishedIdle(by.idle, ctx.snap.prs);
  const resolveFinished = () =>
    confirmFirst({
      title: finished.length === 1 ? 'Resolve 1 finished task?' : `Resolve ${finished.length} finished tasks?`,
      body: 'They move to Resolved, and writing to one opens it again. Anything still waiting for you stays in Idle.',
      action: 'Resolve',
      done: finished.length === 1 ? '1 task resolved' : `${finished.length} tasks resolved`,
      calm: true,
      run: async () => {
        for (const t of finished) await api('POST', `/api/tasks/${t.id}/done`);
      },
    });
  const rowsOf = (s: Section) => {
    const cut = !all[s] && by[s].length > SECTION_SHOWN[s];
    // The task you are in always shows, also past the cut.
    const list = cut ? by[s].filter((t, i) => i < SECTION_SHOWN[s] || t.id === ctx.taskId) : by[s];
    return (
      <Fragment key={s}>
        {list.map((t) => <TaskRow key={t.id} ctx={ctx} t={t} now={now} fresh={newIn(t)} />)}
        {cut && <button type="button" className="srow job more" onClick={() => setAll({ ...all, [s]: true })}><span className="srow-name">Show all {by[s].length} {SECTION_LABEL[s].toLowerCase()}</span></button>}
      </Fragment>
    );
  };
  const resting = [...by.idle, ...by.resolved];
  const waiting = by.idle.filter((t) => t.status === 'needs').length;
  const hidden = restOpen ? 0 : resting.reduce((n, t) => n + (t.id === ctx.taskId ? 0 : newIn(t)), 0);

  return (
    <div
      className="subs"
      aria-label={'Tasks of ' + project.name}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={(e) => setKeys(e.target.matches(':focus-visible'))}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setKeys(false)}
    >
      {only ? rowsOf(only) : (['needs', 'ready', 'working'] as const).map(rowsOf)}
      {!only && resting.length > 0 && (
        <>
          <button type="button" className="srow job more rest" aria-expanded={restOpen} onClick={foldRest}>
            <span className="srow-name"><Num v={resting.length} /> {!by.resolved.length ? 'idle' : !by.idle.length ? 'resolved' : 'idle and resolved'}</span>
            <Icon name={restOpen ? 'chev' : 'fwd'} size={12} sw={1.8} />
            {waiting > 0 && !restOpen && <span className="ssec-note">{waiting} still waiting</span>}
            {hidden > 0 && <span className="row-mark"><Badge n={hidden} /></span>}
          </button>
          {restOpen ? (
            <>
              {rowsOf('idle')}
              {finished.length > 0 && <button type="button" className="srow job more" onClick={resolveFinished}><span className="srow-name">Resolve {finished.length} finished…</span></button>}
              {rowsOf('resolved')}
            </>
          ) : (
            resting.filter((t) => t.id === ctx.taskId).map((t) => <TaskRow key={t.id} ctx={ctx} t={t} now={now} fresh={newIn(t)} />)
          )}
        </>
      )}
    </div>
  );
}
