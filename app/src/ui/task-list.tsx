import { useRef, useState } from 'react';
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
import { dayMonthOf, timeOf } from '../shared/format';
import { heldOrder } from '../shared/order';
import { FOLDED_AT_FIRST, SECTIONS, SECTION_LABEL, SECTION_SHOWN, finishedIdle, lastReply, replyAge, sections, type Section } from '../shared/task-sections';

/*
 * The open project's tasks in the sidebar, in sections (owner's pick, 2026-12-24): Needs you, Ready, Working, Idle,
 * Resolved (shared/task-sections.ts). Each row says when its task last replied; only what waits for you to act (Needs
 * you and Ready) has a second line. Idle and Resolved start folded. The iPhone's ProjectsViews.swift is the same list.
 */

const FOLDS_KEY = 'surfers-sections';

/** Which sections you folded or opened, by project; anything not in it is as it starts. */
function readFolds(): Record<string, boolean> {
  try {
    const v = JSON.parse(recallFor(getActiveRemote(), FOLDS_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** The line under a task you can act on: what it asks, where its pull request is, or what it made. */
function RowSays({ ctx, t, now }: { ctx: Ctx; t: Task; now: number }) {
  if (t.status === 'needs') return <span className="srow-says">{askOf(t)}</span>;
  const pr = taskMeta(t, { prs: ctx.snap.prs, msgs: [], now }).pr;
  if (pr) return <span className={'srow-says pr-' + pr.tone}>{pr.text}</span>;
  const said = replyText(t.summary || '');
  return said ? <span className="srow-says">{said}</span> : null;
}

function TaskRow({ ctx, t, now, fresh, says }: { ctx: Ctx; t: Task; now: number; fresh: number; says: boolean }) {
  const at = lastReply(t);
  const second = says ? RowSays({ ctx, t, now }) : null;
  return (
    <button
      className={'srow job' + (second ? ' two' : '')}
      aria-current={ctx.taskId === t.id ? 'page' : undefined}
      data-job={t.id}
      data-tip={t.title}
      data-tip-cut=""
      data-tip-pos="right"
      onClick={() => ctx.openTask(t.id)}
      onContextMenu={onMenu(() => taskMenu(ctx, t))}
      onKeyDown={(e) => {
        if (!cmd(e) || e.key !== 'Backspace') return;
        e.preventDefault();
        deleteTask(ctx, t);
      }}
    >
      <JobMark t={t} usage={ctx.snap.usage} />
      <span className="srow-main">
        <span className="srow-top">
          <span className="srow-name" data-cut="">{t.title}</span>
          {fresh > 0 && <Badge n={fresh} />}
          <time className="srow-at" dateTime={new Date(at).toISOString()} aria-label={`Last reply ${dayMonthOf(at)}, ${timeOf(at)}`}>{replyAge(at, now)}</time>
        </span>
        {second}
      </span>
    </button>
  );
}

export function TaskSections({ ctx, project, tasks, newIn }: { ctx: Ctx; project: { id: string; name: string }; tasks: Task[]; newIn: (t: Task) => number }) {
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

  if (!tasks.length) return null;
  const isFolded = (s: Section) => folds[`${project.id}:${s}`] ?? FOLDED_AT_FIRST.includes(s);
  const fold = (s: Section) => {
    const next = { ...folds, [`${project.id}:${s}`]: !isFolded(s) };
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

  return (
    <div
      className="subs"
      aria-label={'Tasks of ' + project.name}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={(e) => setKeys(e.target.matches(':focus-visible'))}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setKeys(false)}
    >
      {SECTIONS.map((s) => {
        const list = by[s];
        // Nothing waits for you: one quiet line says so, so an empty top never leaves you wondering.
        if (!list.length) return s === 'needs' ? <p key={s} className="ssec-none">Nothing needs you</p> : null;
        const folded = isFolded(s);
        const cut = !folded && !all[s] && list.length > SECTION_SHOWN[s];
        // The task you are in always shows, also from a folded section or past the cut.
        const rows = folded ? list.filter((t) => t.id === ctx.taskId) : cut ? list.filter((t, i) => i < SECTION_SHOWN[s] || t.id === ctx.taskId) : list;
        const waiting = s === 'idle' ? list.filter((t) => t.status === 'needs').length : 0;
        const hidden = folded ? list.reduce((n, t) => n + (t.id === ctx.taskId ? 0 : newIn(t)), 0) : 0;
        return (
          <section key={s} className="ssec" data-section={s}>
            <button type="button" className="srow ssec-h" aria-expanded={!folded} onClick={() => fold(s)}>
              <span>{SECTION_LABEL[s]}</span>
              <span className="ssec-n"><Num v={list.length} /></span>
              <Icon name={folded ? 'fwd' : 'chev'} size={12} sw={1.8} />
              {waiting > 0 && <span className="ssec-note">{waiting} still waiting</span>}
              {hidden > 0 && <Badge n={hidden} />}
            </button>
            {rows.map((t) => <TaskRow key={t.id} ctx={ctx} t={t} now={now} fresh={newIn(t)} says={s === 'needs' || s === 'ready'} />)}
            {cut && <button type="button" className="srow job more" onClick={() => setAll({ ...all, [s]: true })}><span className="srow-name">Show all {list.length}</span></button>}
            {s === 'idle' && !folded && finished.length > 0 && <button type="button" className="srow job more" onClick={resolveFinished}><span className="srow-name">Resolve {finished.length} finished…</span></button>}
          </section>
        );
      })}
    </div>
  );
}
