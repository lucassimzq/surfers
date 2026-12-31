import { useRef, useState } from 'react';
import { agentLabel, resetLabel, type Project, type PullRequest, type Task } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { getActiveRemote } from './active-remote';
import { OverlapLine } from './copy-ui';
import { mergeable } from './job';
import { confirmFirst, onMenu } from './menu';
import { Num } from './num';
import { mergeTap } from './offers';
import { cmd } from './platform';
import { openPrWorkspace } from './pr-workspace';
import { recallFor, rememberFor } from './storage';
import { TapButton } from './tap';
import { useRowsTravel } from './travel';
import { prLabel, taskPrs } from './task-prs';
import { Badge, Icon, JobMark } from './ui';
import { QuestionBody, deleteTask, taskMenu, useMinute } from './views';
import { stepLine } from './workflows';
import { heldOrder } from '../shared/order';
import { autofixing, prStatus, prTone } from '../shared/pr-status';
import { replyText } from '../shared/reply-text';
import { askOf, endLook, pausedUntil, settledLook, shimmerTitle } from '../shared/task-meta';
import { SECTIONS, SECTION_LABEL, SECTION_SHOWN, finishedIdle, lastReply, replyAge, sectionOf, sections, type Section } from '../shared/task-sections';

/*
 * The Work column (owner's pick 2026-12-28, "B"): a project's tasks beside its chat, so the chat is only talk. What
 * needs you is on top with its answers right there, then what is ready with Merge and Changes, then what is working.
 * What is over waits behind one quiet line. A press opens a task in the chat's place, and this list stays beside it.
 * The one place tasks are listed: the sidebar only marks a project that needs you.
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

/** The pull request a task's line is about: the open one, else one that is pushed but not opened. */
const prOf = (prs: PullRequest[]) => prs.find((p) => p.state === 'open') || prs.find((p) => p.state === 'untracked');

/** The one line under a task's name: what it asks, what it made, where its pull request is, or what it does now. */
function lineOf(ctx: Ctx, t: Task, s: Section, prs: PullRequest[]): { text: string; bad?: boolean } {
  if (t.status === 'working') {
    const paused = pausedUntil(t, ctx.snap.usage);
    if (paused) return { text: `Waits for ${agentLabel(t.agent)}, back at ${resetLabel(paused)}` };
    return { text: t.appStep || stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting' };
  }
  if (t.status === 'needs') return { text: replyText(t.question?.text || t.line || '') || askOf(t) };
  if (s === 'resolved') return { text: endLook(t.line).word };
  if (t.settled) return { text: settledLook(t, ctx.snap.prs).text };
  const pr = prOf(prs);
  // Ready to go in, or nothing to merge: what it made. Anything else is what it waits for.
  if (pr && !mergeable(prs)) return autofixing(pr) ? { text: 'Fixing the checks' } : { text: prStatus(pr), bad: prTone(pr) === 'fail' };
  const over = !pr && prs.some((p) => p.state === 'merged');
  return { text: over ? 'Merged' : replyText(t.summary || '') || (pr ? 'Ready to merge' : 'Ready') };
}

/** How long ago it last replied, said by pointing at its mark, so nothing on the row moves. */
const ageTip = (at: number, now: number) => {
  const age = replyAge(at, now);
  return age === 'now' ? 'last reply just now' : /^\d+[mhd]$/.test(age) ? `last reply ${age} ago` : `last reply ${age}`;
};

function WorkRow({ ctx, t, s, now, fresh, first }: { ctx: Ctx; t: Task; s: Section; now: number; fresh: number; /** The first one that can be merged: its button is the black one. */ first: boolean }) {
  const open = ctx.taskId === t.id;
  const prs = taskPrs(ctx.snap, t.id);
  const toMerge = s === 'ready' && !open ? mergeable(prs) : undefined;
  // The question with its answers, unless it is a form (answered in the task) or the task is open right there.
  const asks = s === 'needs' && !open && !!t.question && t.question.kind !== 'form';
  const line = lineOf(ctx, t, s, prs);
  const openIt = () => ctx.openTask(t.id);
  return (
    <div
      className={'wrow ' + s + (open ? ' on' : '')}
      data-task={t.id}
      data-thread={t.title}
      data-section={s}
      data-press
      data-list-group
      // A button inside (an answer, Merge, the overlap note) does its own thing; anywhere else opens the task, as you press.
      onClick={(e) => !(e.target as Element).closest('button, a, input, textarea, .overlap-note') && openIt()}
      onContextMenu={onMenu(() => taskMenu(ctx, t))}
    >
      <span className="wrow-ic"><JobMark t={t} usage={ctx.snap.usage} tip={ageTip(lastReply(t), now)} /></span>
      <div className="wrow-m">
        <div className="wrow-top">
          <button
            type="button"
            className="wrow-t"
            data-press
            data-list-item
            aria-current={open ? 'page' : undefined}
            onClick={openIt}
            onKeyDown={(e) => {
              if (!cmd(e) || e.key !== 'Backspace') return;
              e.preventDefault();
              deleteTask(ctx, t);
            }}
          >
            <span>{t.title}</span>
          </button>
          {fresh > 0 && s !== 'needs' && <Badge n={fresh} />}
        </div>
        {asks ? (
          <div className="wrow-q"><QuestionBody ctx={ctx} task={t} /></div>
        ) : (
          line.text && <p className={'wrow-ln' + (line.bad ? ' bad' : '') + (t.status === 'working' ? ' live' : '')} title={line.text}>{line.text}</p>
        )}
        <OverlapLine ctx={ctx} task={t} />
        {toMerge && (
          <div className="wrow-acts">
            <TapButton tap={mergeTap(t, toMerge, 'Asked the crew to merge')} className={'btn small' + (first ? '' : ' quiet')} tip={'Merge ' + prLabel(toMerge)}>Merge</TapButton>
            <button type="button" className="btn small quiet" onClick={() => (openIt(), openPrWorkspace('task:' + t.id))}>Changes</button>
          </div>
        )}
      </div>
    </div>
  );
}

export function Work({ ctx, project, tasks, newIn }: { ctx: Ctx; project: Pick<Project, 'id' | 'name'>; tasks: Task[]; newIn: (t: Task) => number }) {
  const now = useMinute();
  const [folds, setFolds] = useState(readFolds);
  const [all, setAll] = useState<Partial<Record<Section, boolean>>>({});
  const [hover, setHover] = useState(false);
  const [keys, setKeys] = useState(false);
  // While the pointer is on the list (or you tab through it) every row keeps its place and its section, so nothing
  // moves under a click. A task you resolve goes at once.
  const was = useRef<Record<Section, string[]> | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useRowsTravel(box, '.wrow, h3, .work-more', project.id);
  const by = sections(tasks, now);
  if ((hover || keys) && was.current) {
    const kept = was.current;
    const home = new Map(SECTIONS.flatMap((s) => kept[s].map((id) => [id, s] as const)));
    const open = SECTIONS.filter((s) => s !== 'resolved');
    const live = open.flatMap((s) => by[s].map((t) => ({ t, s: home.get(t.id) ?? s })));
    for (const s of open) by[s] = heldOrder(kept[s], live.filter((x) => x.s === s).map((x) => x.t));
  }
  was.current = Object.fromEntries(SECTIONS.map((s) => [s, by[s].map((t) => t.id)])) as Record<Section, string[]>;

  if (!tasks.length) return <p className="work-none">Tasks show here once {project.name} starts on something.</p>;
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
  const firstMerge = by.ready.find((t) => t.id !== ctx.taskId && mergeable(taskPrs(ctx.snap, t.id)))?.id;
  // Held in its place, a row still looks like what it is now.
  const row = (t: Task) => <WorkRow key={t.id} ctx={ctx} t={t} s={sectionOf(t, now)} now={now} fresh={newIn(t)} first={t.id === firstMerge} />;
  const rowsOf = (s: Section) => {
    const cut = !all[s] && by[s].length > SECTION_SHOWN[s];
    // The task you are in always shows, also past the cut.
    const list = cut ? by[s].filter((t, i) => i < SECTION_SHOWN[s] || t.id === ctx.taskId) : by[s];
    return (
      <>
        {list.map(row)}
        {cut && <button type="button" className="work-more" data-list-item onClick={() => setAll({ ...all, [s]: true })}>Show all {by[s].length} {SECTION_LABEL[s].toLowerCase()}</button>}
      </>
    );
  };
  const group = (s: Section) => by[s].length > 0 && <section key={s} aria-label={SECTION_LABEL[s]}><h3>{SECTION_LABEL[s]}</h3>{rowsOf(s)}</section>;
  const resting = [...by.idle, ...by.resolved];
  const waiting = by.idle.filter((t) => t.status === 'needs').length;
  const hidden = restOpen ? 0 : resting.reduce((n, t) => n + (t.id === ctx.taskId ? 0 : newIn(t)), 0);

  return (
    <div
      ref={box}
      className="work"
      data-list
      aria-label={'Tasks of ' + project.name}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={(e) => setKeys(e.target.matches(':focus-visible'))}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setKeys(false)}
    >
      {(['needs', 'ready', 'working'] as const).map(group)}
      {resting.length > 0 && (
        <section aria-label="Idle and resolved">
          <button type="button" className="work-more rest" data-row="rest" data-list-item aria-expanded={restOpen} onClick={foldRest}>
            <span><Num v={resting.length} /> {!by.resolved.length ? 'idle' : !by.idle.length ? 'resolved' : 'idle and resolved'}</span>
            <Icon name={restOpen ? 'chev' : 'fwd'} size={12} sw={1.8} />
            {!restOpen && waiting > 0 && <span>{waiting} still waiting</span>}
            {hidden > 0 && <Badge n={hidden} />}
          </button>
          {restOpen ? (
            <>
              {rowsOf('idle')}
              {finished.length > 0 && <button type="button" className="work-more" data-list-item onClick={resolveFinished}>Resolve {finished.length} finished…</button>}
              {rowsOf('resolved')}
            </>
          ) : (
            // The task you are in stays in the list, whatever became of it.
            resting.filter((t) => t.id === ctx.taskId).map(row)
          )}
        </section>
      )}
    </div>
  );
}
