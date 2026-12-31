import { useState } from 'react';
import type { CardSent, Message, Task } from '../shared/types';
import type { Ctx } from './App';
import { taskMessages } from './msg-index';
import { taskPrs } from './task-prs';
import { onMenu } from './menu';
import { Icon, JobMark, StatusIcon, Text } from './ui';
import { mergeable } from './job';
import { QuestionBody, taskMenu, useMinute } from './views';
import { replyText } from '../shared/reply-text';
import { endLook, shimmerTitle } from '../shared/task-meta';
import { needsNow } from '../shared/task-sections';
import { stepLine } from './workflows';
import { timeOf } from '../shared/format';
import { digestLine, lastSaid, runSaid, workLine } from '../shared/crew-chat';

/*
 * The crew's side of its own chat (shared/crew-chat.ts). A project's chat is only talk: its tasks are in the Work column
 * (work.tsx), what a message started hangs under the reply as a small branch (TaskBranch), and one quiet line at the end
 * says what waits. A plain crew's work is quiet lines in its reply.
 * Routine runs speak as the crew, quiet ones in one digest line. No face beside what it says: it is in the header.
 */

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** What waits in the Work column, as the last line of a project's chat. A name opens its task. */
export function WorkLine({ ctx, tasks, since }: { ctx: Ctx; tasks: Task[]; since: number }) {
  const now = useMinute();
  const said = workLine(tasks, since, now, (t) => !!mergeable(taskPrs(ctx.snap, t.id)));
  if (!said.length) return null;
  return (
    <p className="told" data-told>
      {said.map((x, i) => (
        <span key={x.id + x.says}>
          {i > 0 && (i === said.length - 1 ? ', and ' : ', ')}
          <button type="button" onClick={() => ctx.openTask(x.id)}>{x.what}</button> {x.says}
        </span>
      ))}
      .
    </p>
  );
}

/**
 * The tasks a message of yours started, where you read about them (owner's pick 2026-12-29): a thin line out of the
 * crew's bubble that ends in the task's mark, then its name. A press opens the task. Every row is one 20px line whatever
 * the task does, so nothing moves when it changes. joined: it hangs from the bubble right above it; with no reply there
 * is no line. Only a task that waits for you says so in words; the others say it when you point at the mark.
 */
export function TaskBranch({ ctx, tasks, sent, joined, fresh }: { ctx: Ctx; tasks: Task[]; sent?: (t: Task) => CardSent | undefined; joined?: boolean; fresh?: boolean }) {
  const now = useMinute();
  return (
    <div className={'branch' + (joined ? ' joined' : '') + (fresh ? ' fresh' : '')} data-branch>
      {tasks.map((t) => {
        const how = sent?.(t);
        const over = t.status === 'done' ? endLook(t.line).word : t.settled?.kind === 'merged' ? 'Merged' : '';
        return (
          <button key={t.id} type="button" className={'branch-t' + (over ? ' over' : '')} data-press data-task={t.id} onClick={() => ctx.openTask(t.id)} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
            {over ? <StatusIcon of={t.id} status={t.status} mark="resolved" says={over} /> : <JobMark t={t} usage={ctx.snap.usage} />}
            <span className="branch-n">{how && <i>{how === 'reopened' ? 'Reopened ' : 'Sent to '}</i>}{t.title}</span>
            {needsNow(t, now) && <span className="branch-need" aria-hidden="true">Needs you</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * In a plain chat (a crew with no repo, shared/crew-chat.ts chatShape) a piece of work is one quiet line: what it does
 * now, that it waits on your answer below, or its name once it is over. A question only the app can ask (an error, a
 * permission) shows right here. Nothing opens: what the work says lands in the chat itself.
 */
function PlainRow({ ctx, t, asking }: { ctx: Ctx; t: Task; asking: boolean }) {
  const menu = onMenu(() => taskMenu(ctx, t, true));
  if (t.status === 'needs' && !asking && t.question) {
    return <div className="pline needs asks" data-task={t.id} data-plain onContextMenu={menu}><QuestionBody ctx={ctx} task={t} /></div>;
  }
  const working = t.status === 'working';
  const text = working ? (t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting') : t.status === 'needs' ? 'Waiting on your answer below' : t.title;
  return (
    <div className={'pline ' + t.status} data-task={t.id} data-plain onContextMenu={menu}>
      {/* Over is over: Ready and Resolved differ only for work with something to merge. */}
      <span className="pline-ic"><StatusIcon status={t.status === 'ready' ? 'done' : t.status} /></span>
      <span className={'pline-t' + (working ? ' live' : '')} title={text}>{text}</span>
    </div>
  );
}

/** The work a plain crew started from your message, inside its reply. */
export function PlainRows({ ctx, tasks, asking }: { ctx: Ctx; tasks: Task[]; asking: Map<string, string> }) {
  return <div className="plines" data-work>{tasks.map((t) => <PlainRow key={t.id} ctx={ctx} t={t} asking={asking.has(t.id)} />)}</div>;
}

/** Work with no reply of the crew to sit in (older chats, or a reply that never came). */
export function LooseWork({ ctx, tasks, asking, sent, fresh, plain }: { ctx: Ctx; tasks: Task[]; asking: Map<string, string>; sent?: (t: Task) => CardSent | undefined; fresh: boolean; plain?: boolean }) {
  if (!plain) return <TaskBranch ctx={ctx} tasks={tasks} sent={sent} fresh={fresh} />;
  return (
    <div className={'reply crew-loose' + (fresh ? ' fresh' : '')}>
      <PlainRows ctx={ctx} tasks={tasks} asking={asking} />
    </div>
  );
}

/** A plain crew's work that waits on you (Message.news 'ask'): the question, right here. Once answered it reads as what was asked. */
export function NewsReply({ ctx, m, live, fresh, onLink }: { ctx: Ctx; m: Message; live: boolean; fresh: boolean; onLink: (u: string, w: 'here' | 'external') => void }) {
  const t = ctx.snap.tasks.find((x) => x.id === m.fromTask!.id);
  const asks = m.news!.kind === 'ask' && live;
  return (
    <div className={'reply news ' + m.news!.kind + (live ? ' live' : '') + (fresh ? ' fresh' : '')} data-msg={m.id}>
      <div className={'ab news-ab' + (asks ? ' asking' : '')}>
        {asks && <span className="news-eye plain-eye"><span className="news-dot" aria-hidden="true" /><span>Needs you</span></span>}
        {asks && t?.question ? <div className="news-q"><QuestionBody ctx={ctx} task={t} /></div> : <Text text={m.text} onLink={onLink} />}
      </div>
    </div>
  );
}

/** The clock and routine name on top of a routine's message. */
function RunEye({ ctx, t }: { ctx: Ctx; t: Task }) {
  const r = (ctx.snap.routines || []).find((x) => x.id === t.routineId);
  return (
    <span className="news-eye run-eye">
      <Icon name="clock" size={12} sw={1.8} />
      <span>{r?.name || t.title} · {timeOf(t.createdAt)}</span>
    </span>
  );
}

/**
 * A routine run, said by the crew: while it runs, one quiet working line; when it waits on you, the question; when it
 * found something, what it found. Quiet runs never get here (they fold into RunDigest).
 */
export function RunMessage({ ctx, t, fresh, plain }: { ctx: Ctx; t: Task; fresh: boolean; plain?: boolean }) {
  const open = ctx.taskId === t.id;
  const mine = taskMessages(ctx.snap.messages, t.id);
  const said = mine.filter((m) => m.role === 'assistant' && !m.progress).length;
  const openIt = () => !window.getSelection()?.toString() && ctx.openTask(t.id);
  // A plain chat has no run to open: the routine says what it found in full, right here.
  if (plain) {
    const menu = onMenu(() => taskMenu(ctx, t, true));
    if (t.status === 'working') {
      const live = t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting';
      return (
        <div className={'reply run-msg working plain' + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={menu}>
          <div className="ab run-typing">
            <span className="typing-in" aria-hidden="true"><i /><i /><i /></span>
            <span className="run-typing-t"><b>{(ctx.snap.routines || []).find((x) => x.id === t.routineId)?.name || t.title}</b> · {live}</span>
          </div>
        </div>
      );
    }
    const asks = t.status === 'needs';
    return (
      <div className={'reply run-msg plain ' + t.status + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={menu}>
        <div className={'ab news-ab' + (asks ? ' asking' : '')}>
          <RunEye ctx={ctx} t={t} />
          {asks && t.question ? <div className="news-q"><QuestionBody ctx={ctx} task={t} /></div> : <Text text={lastSaid(mine) || runSaid(t) || 'Finished.'} reply onLink={(u, w) => ctx.openLink(t.projectId, u, w)} onFile={(href, action) => ctx.openFile({ projectId: t.projectId, taskId: t.id, href, action })} />}
        </div>
      </div>
    );
  }
  if (t.status === 'working') {
    const live = t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting';
    return (
      <div className={'reply run-msg working' + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
        <button type="button" className="ab run-typing" onClick={openIt}>
          <span className="typing-in" aria-hidden="true"><i /><i /><i /></span>
          <span className="run-typing-t"><b>{(ctx.snap.routines || []).find((x) => x.id === t.routineId)?.name || t.title}</b> · {live}</span>
        </button>
      </div>
    );
  }
  const asks = t.status === 'needs';
  return (
    <div className={'reply run-msg ' + t.status + (open ? ' open' : '') + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
      <div className={'ab news-ab' + (asks ? ' asking' : '')} onClick={asks ? undefined : openIt}>
        <RunEye ctx={ctx} t={t} />
        {asks && t.question ? (
          <div className="news-q"><QuestionBody ctx={ctx} task={t} /></div>
        ) : (
          <Text text={runSaid(t) || 'Finished.'} />
        )}
        <button type="button" className="run-n" onClick={(e) => (e.stopPropagation(), ctx.openTask(t.id))}>{said ? plural(said, 'reply', 'replies') : 'Open'}</button>
      </div>
    </div>
  );
}

/** Quiet routine runs: one line that says nothing is new, and what each one checked once you open it. */
export function RunDigest({ ctx, runs, fresh, plain }: { ctx: Ctx; runs: Task[]; fresh: boolean; plain?: boolean }) {
  const [open, setOpen] = useState(false);
  const name = (id: string) => (ctx.snap.routines || []).find((r) => r.id === id)?.name;
  // One routine: the line already names it, so each row is its time.
  const one = new Set(runs.map((x) => x.routineId)).size === 1;
  return (
    <div className={'run run-digest' + (fresh ? ' fresh' : '')} data-digest={runs.length}>
      <button type="button" className="run-sum" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="run-line">{digestLine(runs, name)}</span>
        <Icon name="chev" size={12} sw={1.8} />
      </button>
      {open && (
        <div className="digest-rows">
          {runs.map((t) => {
            const row = (
              <>
                <b>{one ? timeOf(t.createdAt) : name(t.routineId!) || t.title}</b>
                <span title={replyText(runSaid(t))}>{replyText(runSaid(t)) || 'Nothing new.'}</span>
              </>
            );
            return plain ? <div key={t.id} className="digest-row">{row}</div> : <button key={t.id} type="button" className="digest-row" onClick={() => ctx.openTask(t.id)}>{row}</button>;
          })}
        </div>
      )}
    </div>
  );
}
