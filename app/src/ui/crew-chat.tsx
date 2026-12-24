import type { KeyboardEvent, MouseEvent } from 'react';
import { agentLabel, resetLabel, type CardSent, type Message, type Project, type PullRequest, type Task } from '../shared/types';
import type { UpdateLine } from '../shared/crew-chat';
import type { Ctx } from './App';
import { ProjectAvatar } from './avatar';
import { taskMessages } from './msg-index';
import { prLabel, taskPrs } from './task-prs';
import { onMenu } from './menu';
import { api } from './api';
import { Badge, Icon, JobMark, PrDot, PrWords, StatusIcon, Text } from './ui';
import { mergeable } from './job';
import { lastOfYours, mergeTap } from './offers';
import { TapButton, type Tap } from './tap';
import { IdeaRow } from './task-cards';
import { setReplyTo, useReplyTo } from './job-state';
import { openPrWorkspace } from './pr-workspace';

import { CardMeta, QuestionBody, taskMenu, useMinute } from './views';
import { OverlapLine } from './copy-ui';
import { taskNew } from '../shared/unread';
import { replyText } from '../shared/reply-text';
import { pausedUntil, shimmerTitle } from '../shared/task-meta';
import { lastReply, replyAge } from '../shared/task-sections';
import { stepLine } from './workflows';
import { timeOf } from '../shared/format';
import { takesSteps, tapKey } from '../shared/next-steps';
import { prStatus } from '../shared/pr-status';
import { digestLine, lastSaid, runSaid, updatesTitle } from '../shared/crew-chat';

/*
 * The crew's side of its own chat (shared/crew-chat.ts): its face on each burst, the work it started as rows inside
 * its reply, its "done" and "needs you" lines, and routine runs as its own messages, quiet ones in one digest a day.
 */

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** The crew's face in the chat's left gutter, on the first message of each burst. */
export function CrewFace({ project }: { project: Project }) {
  return (
    <span className="crew-face" aria-hidden="true">
      <ProjectAvatar project={project} size={28} />
    </span>
  );
}

/** The one line under a job's title: what it asks, what it does now, or what it got done, in its own words. */
function RowLine({ ctx, t, ask }: { ctx: Ctx; t: Task; ask?: string }) {
  const now = useMinute();
  if (t.status === 'needs') {
    // Its question is in full in the job, or on the updates card further down.
    if (ask !== undefined || !t.question) return <span className="wrow-ln">{replyText(ask || t.line || 'Waiting on you')}</span>;
    return <span className="wrow-q" onClick={(e) => e.stopPropagation()}><QuestionBody ctx={ctx} task={t} /></span>;
  }
  if (t.status === 'working') {
    const paused = pausedUntil(t, ctx.snap.usage);
    const live = paused ? `Waits for ${agentLabel(t.agent)}, back at ${resetLabel(paused)}` : t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting';
    return <span className={'wrow-ln' + (paused ? '' : ' live')} title={live}>{live}</span>;
  }
  const said = t.status === 'ready' ? replyText(t.summary || '') : '';
  return <span className="wrow-ln" title={said || undefined}>{said || <CardMeta ctx={ctx} t={t} now={now} />}</span>;
}

/** The job's pull request at the end of its line: Merge when it can go in, else its number and state, which opens the changes. */
function RowPr({ ctx, t }: { ctx: Ctx; t: Task }) {
  const prs = taskPrs(ctx.snap, t.id);
  const pr = prs.find((p) => p.state === 'open') || prs.find((p) => p.state === 'untracked') || prs.find((p) => p.state === 'merged');
  const changed = t.worktrees.reduce((n, w) => n + (w.merged ? 0 : w.changed?.length || 0), 0);
  const toMerge = t.status === 'ready' ? mergeable(prs) : undefined;
  const stop = (f: () => void) => (e: MouseEvent) => (e.stopPropagation(), f());
  const changes = stop(() => (ctx.openTask(t.id), openPrWorkspace('task:' + t.id)));
  const no = (p: PullRequest) => (p.number ? '#' + p.number : p.folderName);
  if (toMerge) return <TapButton tap={mergeTap(t, toMerge, 'Asked the crew to merge')} className="btn small primary" tip={'Merge ' + prLabel(toMerge)}><Icon name="merged" size={13} />Merge {no(toMerge)}</TapButton>;
  if (pr) return <button type="button" className="btn small wrow-pr" onClick={changes} data-tip={`${prLabel(pr)} · ${prStatus(pr)}. Show the changes`}><PrDot pr={pr} />{no(pr)}<PrWords pr={pr} /></button>;
  if (changed > 0) return <button type="button" className="btn small wrow-pr" onClick={changes} data-tip="Show the changes">{plural(changed, 'file')}</button>;
  return null;
}

/**
 * One job, on one line of a card (owner's pick, 2026-12-22): its status, its name, one line of what it says, its pull
 * request, when it last spoke and how much is new in it. It changes in place. A click opens the job, where the rest is;
 * Reply, there while you point at the line, lets you write to it from this chat's own message box.
 */
function JobLine({ ctx, t, ask, at, sent }: { ctx: Ctx; t: Task; ask?: string; at?: number; sent?: CardSent }) {
  const open = ctx.taskId === t.id;
  const fresh = open ? 0 : taskNew(t, taskMessages(ctx.snap.messages, t.id));
  const openIt = () => !window.getSelection()?.toString() && ctx.openTask(t.id);
  const replying = useReplyTo(t.projectId) === t.id;
  const stop = (f: () => void) => (e: MouseEvent) => (e.stopPropagation(), f());
  const now = useMinute();
  const when = at || (t.status === 'working' ? 0 : lastReply(t));
  return (
    <div className={'wrow ' + t.status + (open ? ' open' : '') + (fresh ? ' fresh' : '') + (replying ? ' replying' : '')} data-task={t.id} data-thread={t.title} role="button" tabIndex={0} onClick={openIt} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && openIt()} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
      <span className="wrow-ic"><JobMark t={t} usage={ctx.snap.usage} /></span>
      <span className="wrow-m">
        <span className="wrow-t">
          <span className="wrow-name">{t.title}</span>
          {sent && <span className={'sent-tag' + (sent === 'reopened' ? ' reopened' : '')}>{sent === 'reopened' ? 'Reopened' : 'Sent'}</span>}
        </span>
        <RowLine ctx={ctx} t={t} ask={ask} />
        <span className="wrow-ov" onClick={(e) => e.stopPropagation()}><OverlapLine ctx={ctx} task={t} /></span>
      </span>
      <button type="button" className="wrow-reply" aria-label={'Reply to ' + t.title} data-tip="Reply from here" onClick={stop(() => setReplyTo(t.projectId, replying ? '' : t.id))}>
        <Icon name="corner-down-right" size={14} sw={1.8} />
      </button>
      {ask !== undefined && <button type="button" className="btn small" onClick={stop(openIt)}>Open</button>}
      <RowPr ctx={ctx} t={t} />
      {!!when && <span className="wrow-at">{replyAge(when, now)}</span>}
      {fresh > 0 && <Badge n={fresh} />}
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

/** What a job asked, in the words of its ask message. */
const askText = (ctx: Ctx, id: string) => ctx.snap.messages.find((m) => m.id === id)?.text || '';

/** The work the crew started from your message, inside its reply (or in a bubble of its own when it said nothing). */
export function WorkRows({ ctx, tasks, asking, sent, plain }: { ctx: Ctx; tasks: Task[]; asking: Map<string, string>; sent?: (t: Task) => CardSent | undefined; plain?: boolean }) {
  if (plain) return <div className="plines" data-work>{tasks.map((t) => <PlainRow key={t.id} ctx={ctx} t={t} asking={asking.has(t.id)} />)}</div>;
  return (
    <div className="ab work" data-work>
      {tasks.map((t) => <JobLine key={t.id} ctx={ctx} t={t} ask={asking.has(t.id) ? askText(ctx, asking.get(t.id)!) : undefined} sent={sent?.(t)} />)}
    </div>
  );
}

/** Work with no reply of the crew to sit in (older chats, or a reply that never came): its own crew bubble. */
export function LooseWork({ ctx, project, tasks, asking, sent, face, fresh, plain }: { ctx: Ctx; project: Project; tasks: Task[]; asking: Map<string, string>; sent?: (t: Task) => CardSent | undefined; face: boolean; fresh: boolean; plain?: boolean }) {
  return (
    <div className={'reply crew-loose' + (face ? ' crew-head' : '') + (fresh ? ' fresh' : '')}>
      {face && <CrewFace project={project} />}
      <WorkRows ctx={ctx} tasks={tasks} asking={asking} sent={sent} plain={plain} />
    </div>
  );
}

/**
 * The crew telling you its work is done, or waits on you (Message.news). An ask that still waits carries the question
 * itself; once answered it reads as what was asked. Done carries the task's next steps while it is Ready.
 */
export function NewsReply({ ctx, project, m, live, latest, face, fresh, onLink, plain }: { ctx: Ctx; project: Project; m: Message; live: boolean; latest: boolean; face: boolean; fresh: boolean; onLink: (u: string, w: 'here' | 'external') => void; plain?: boolean }) {
  const t = ctx.snap.tasks.find((x) => x.id === m.fromTask!.id);
  const ask = m.news!.kind === 'ask';
  const steps = !ask && latest && t && takesSteps(t) ? t.nextSteps || [] : [];
  const tap = (label: string): Tap => {
    const key = tapKey.step(t!.id, lastOfYours(taskMessages(ctx.snap.messages, t!.id)), label);
    return { chat: 'away:' + t!.id, key, label, text: label, away: 'Sent to ' + t!.title, run: () => api('POST', `/api/tasks/${t!.id}/messages`, { text: label, idempotencyKey: key }) };
  };
  const title = t?.title || m.fromTask!.title;
  const openIt = () => t && ctx.openTask(t.id);
  // A plain chat has no task to open: the question is asked right here, under a quiet label.
  if (plain) {
    return (
      <div className={'reply news ' + m.news!.kind + (live ? ' live' : '') + (face ? ' crew-head' : '') + (fresh ? ' fresh' : '')} data-msg={m.id}>
        {face && <CrewFace project={project} />}
        <div className={'ab news-ab' + (ask && live ? ' asking' : '')}>
          {ask && live && <span className="news-eye plain-eye"><span className="news-dot" aria-hidden="true" /><span>Needs you</span></span>}
          {ask && live && t?.question ? <div className="news-q"><QuestionBody ctx={ctx} task={t} /></div> : <Text text={m.text} onLink={onLink} />}
        </div>
      </div>
    );
  }
  return (
    <div className={'reply news ' + m.news!.kind + (live ? ' live' : '') + (face ? ' crew-head' : '') + (fresh ? ' fresh' : '')} data-msg={m.id}>
      {face && <CrewFace project={project} />}
      <div className={'ab news-ab' + (ask && live ? ' asking' : '')}>
        <button type="button" className="news-eye" onClick={openIt} data-tip={'Open ' + title}>
          {ask ? <span className="news-dot" aria-hidden="true" /> : <Icon name="check" size={12} sw={2.2} />}
          <span>{ask ? (live ? 'Needs you' : 'Asked') : 'Ready'} · {title}</span>
        </button>
        {/* A question that still waits says itself, with its answers (QuestionBody); otherwise the crew's words. */}
        {!(ask && live && t?.question) && <Text text={m.text} onLink={onLink} />}
        {ask && live && t?.question && (
          <div className="news-q">
            <QuestionBody ctx={ctx} task={t} />
          </div>
        )}
        {ask && live && !t?.question && (
          <div className="news-acts"><button type="button" className="btn small" onClick={openIt}>Open to pick</button></div>
        )}
      </div>
      {steps.length > 0 && (
        <IdeaRow className="news-next" steps={steps} tap={tap} />
      )}
    </div>
  );
}

/**
 * A work chat's news since your last message about jobs that don't show right above it (shared/crew-chat.ts updates), as
 * one card: one line per job at its latest state.
 */
export function UpdatesCard({ ctx, project, m, lines, face, fresh }: { ctx: Ctx; project: Project; m: Message; lines: UpdateLine[]; face: boolean; fresh: boolean }) {
  return (
    <div className={'reply news updates' + (face ? ' crew-head' : '') + (fresh ? ' fresh' : '')} data-msg={m.id} data-updates>
      {face && <CrewFace project={project} />}
      <div className="ab work upd-card">
        <div className="upd-head">{updatesTitle(lines)}</div>
        {lines.map((l) => <JobLine key={l.task.id} ctx={ctx} t={ctx.snap.tasks.find((x) => x.id === l.task.id) || l.task} ask={l.ask ? l.text : undefined} at={l.at} />)}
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
export function RunMessage({ ctx, project, t, face, fresh, plain }: { ctx: Ctx; project: Project; t: Task; face: boolean; fresh: boolean; plain?: boolean }) {
  const open = ctx.taskId === t.id;
  const mine = taskMessages(ctx.snap.messages, t.id);
  const said = mine.filter((m) => m.role === 'assistant' && !m.progress).length;
  const openIt = () => !window.getSelection()?.toString() && ctx.openTask(t.id);
  const head = face ? ' crew-head' : '';
  // A plain chat has no run to open: the routine says what it found in full, right here.
  if (plain) {
    const menu = onMenu(() => taskMenu(ctx, t, true));
    if (t.status === 'working') {
      const live = t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting';
      return (
        <div className={'reply run-msg working plain' + head + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={menu}>
          {face && <CrewFace project={project} />}
          <div className="ab run-typing">
            <span className="typing-in" aria-hidden="true"><i /><i /><i /></span>
            <span className="run-typing-t"><b>{(ctx.snap.routines || []).find((x) => x.id === t.routineId)?.name || t.title}</b> · {live}</span>
          </div>
        </div>
      );
    }
    const asks = t.status === 'needs';
    return (
      <div className={'reply run-msg plain ' + t.status + head + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={menu}>
        {face && <CrewFace project={project} />}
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
      <div className={'reply run-msg working' + head + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
        {face && <CrewFace project={project} />}
        <button type="button" className="ab run-typing" onClick={openIt}>
          <span className="typing-in" aria-hidden="true"><i /><i /><i /></span>
          <span className="run-typing-t"><b>{(ctx.snap.routines || []).find((x) => x.id === t.routineId)?.name || t.title}</b> · {live}</span>
        </button>
      </div>
    );
  }
  const asks = t.status === 'needs';
  return (
    <div className={'reply run-msg ' + t.status + head + (open ? ' open' : '') + (fresh ? ' fresh' : '')} data-task={t.id} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
      {face && <CrewFace project={project} />}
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

/** A day's quiet routine runs in one message: nothing new, and what each one checked. A row opens that run. */
export function RunDigest({ ctx, project, runs, face, fresh, plain }: { ctx: Ctx; project: Project; runs: Task[]; face: boolean; fresh: boolean; plain?: boolean }) {
  const name = (id: string) => (ctx.snap.routines || []).find((r) => r.id === id)?.name;
  return (
    <div className={'reply run-digest' + (face ? ' crew-head' : '') + (fresh ? ' fresh' : '')} data-digest={runs.length}>
      {face && <CrewFace project={project} />}
      <div className="ab news-ab">
        <span className="news-eye run-eye"><Icon name="clock" size={12} sw={1.8} /><span>Quiet routines</span></span>
        <span className="digest-line">{digestLine(runs, name)}</span>
      </div>
      <div className={'ab work digest-rows' + (plain ? ' plain' : '')}>
        {runs.map((t) => {
          // One routine: the line above already names it, so each row is its time.
          const one = new Set(runs.map((x) => x.routineId)).size === 1;
          return (
          <div key={t.id} className={'wrow done' + (plain ? ' still' : ctx.taskId === t.id ? ' open' : '')} {...(plain ? {} : { role: 'button', tabIndex: 0, onClick: () => ctx.openTask(t.id), onKeyDown: (e: KeyboardEvent) => e.key === 'Enter' && ctx.openTask(t.id) })} data-task={t.id} onContextMenu={onMenu(() => taskMenu(ctx, t, plain))}>
            <span className="wrow-ic"><StatusIcon status="done" /></span>
            <span className="wrow-m">
              <span className="wrow-t"><span className="wrow-name">{one ? timeOf(t.createdAt) : name(t.routineId!) || t.title}</span></span>
              <span className="wrow-ln" title={replyText(runSaid(t))}>{replyText(runSaid(t)) || 'Nothing new.'}</span>
            </span>
            {!one && <span className="wrow-at">{timeOf(t.createdAt)}</span>}
          </div>
          );
        })}
      </div>
    </div>
  );
}
