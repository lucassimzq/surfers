import type { KeyboardEvent, MouseEvent } from 'react';
import type { CardSent, Message, Project, Task } from '../shared/types';
import type { UpdateLine } from '../shared/crew-chat';
import type { Ctx } from './App';
import { ProjectAvatar } from './avatar';
import { taskMessages } from './msg-index';
import { prLabel, taskPrs } from './task-prs';
import { onMenu } from './menu';
import { api } from './api';
import { Icon, PrDot, PrWords, StatusIcon, Text } from './ui';
import { mergeAsk, mergeable, sendToTask } from './job';
import { setReplyTo, useReplyTo } from './job-state';
import { openPrWorkspace } from './pr-workspace';
import { toast } from './menu';
import { CardMeta, QuestionBody, taskMenu, useMinute } from './views';
import { OverlapLine } from './copy-ui';
import { countsOf } from './threads';
import { taskUnread } from '../shared/unread';
import { replyText } from '../shared/reply-text';
import { shimmerTitle } from '../shared/task-meta';
import { stepLine } from './workflows';
import { timeOf } from '../shared/format';
import { digestLine, lastSaid, runSaid, updatesTitle } from '../shared/crew-chat';
import { prOfTask } from '../shared/pr-status';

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

/** What a task row says under its title: the question, what it does now, or how it ended (the board's own line). */
function RowLine({ ctx, t, asking }: { ctx: Ctx; t: Task; asking: boolean }) {
  const now = useMinute();
  if (t.status === 'needs') {
    // Its question is on the updates card below, and in full in the job.
    if (asking) return <span className="wrow-ln ask">{replyText(t.line || 'Waiting on you')}</span>;
    if (t.question) return <span className="wrow-q" onClick={(e) => e.stopPropagation()}><QuestionBody ctx={ctx} task={t} /></span>;
    return <span className="wrow-ln ask">{replyText(t.line || 'Waiting on you')}</span>;
  }
  if (t.status === 'working') {
    const live = t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting';
    return <span className="wrow-ln live" title={live}>{live}</span>;
  }
  // Ready with a pull request: its chip, as on the board. Otherwise what it got done, in its own words.
  const said = replyText(t.summary || '');
  const pr = t.status === 'ready' && ctx.snap.prs.some((r) => prOfTask(r, t.id) && r.state === 'open');
  if (pr || !said) return <span className="wrow-ln"><CardMeta ctx={ctx} t={t} now={now} prIcon /></span>;
  return <span className="wrow-ln" title={said}><span className="wrow-said">{said}</span></span>;
}

/**
 * One piece of work the crew started, as a card that changes in place: where it's at, what it has ticked off, and its
 * pull request with Changes and Merge. A click opens the job's talk in the chat's place; Changes opens it with the diff
 * beside the talk; Reply lets you write to it from this chat's own message box.
 */
function WorkRow({ ctx, t, asking, sent }: { ctx: Ctx; t: Task; asking: boolean; sent?: CardSent }) {
  const open = ctx.taskId === t.id;
  const mine = taskMessages(ctx.snap.messages, t.id);
  const said = mine.filter((m) => m.role === 'assistant' && !m.progress).length;
  const fresh = taskUnread(t) && !open;
  const prs = taskPrs(ctx.snap, t.id);
  const c = countsOf([t], mine, prs);
  const bar = t.status === 'working' && c.total > 0 ? Math.round((c.done / c.total) * 100) : -1;
  // A card opens its job straight into the talk; Changes opens it with the diff beside the talk.
  const openIt = () => !window.getSelection()?.toString() && ctx.openTask(t.id);
  const changes = () => (ctx.openTask(t.id), openPrWorkspace('task:' + t.id));
  const list = t.checklist || [];
  const shown = list.length > 4 ? [...list.filter((x) => !x.done).slice(0, 2), ...list.filter((x) => x.done).slice(-2)].slice(0, 4) : list;
  const pr = prs.find((p) => p.state === 'open') || prs.find((p) => p.state === 'untracked') || prs.find((p) => p.state === 'merged');
  const changed = t.worktrees.reduce((n, w) => n + (w.merged ? 0 : w.changed?.length || 0), 0);
  const toMerge = t.status !== 'done' ? mergeable(prs) : undefined;
  const replying = useReplyTo(t.projectId) === t.id;
  const stop = (f: () => void) => (e: MouseEvent) => (e.stopPropagation(), f());
  return (
    <div className={'wrow wcard ' + t.status + (open ? ' open' : '') + (replying ? ' replying' : '')} data-task={t.id} data-thread={t.title} role="button" tabIndex={0} onClick={openIt} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && openIt()} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
      <span className="wrow-ic"><StatusIcon status={t.status} /></span>
      <span className="wrow-t">
        {sent && <span className={'sent-tag' + (sent === 'reopened' ? ' reopened' : '')}>{sent === 'reopened' ? 'Reopened' : 'Sent'}</span>}
        {t.title}
      </span>
      <span className={'wrow-n' + (fresh ? ' fresh' : '')}>
        {fresh && <i aria-label="New" />}
        {said ? plural(said, 'reply', 'replies') : ''}
        <button type="button" className="wcard-reply" aria-label={'Reply to ' + t.title} data-tip="Reply from here" onClick={stop(() => setReplyTo(t.projectId, replying ? '' : t.id))}>
          <Icon name="corner-down-right" size={13} sw={1.8} />
        </button>
      </span>
      <RowLine ctx={ctx} t={t} asking={asking} />
      {bar >= 0 && <span className="wrow-bar" role="progressbar" aria-valuenow={c.done} aria-valuemax={c.total} aria-label={`${c.done} of ${c.total} done`}><i style={{ width: bar + '%' }} /></span>}
      {shown.length > 0 && (
        <ul className="wcard-list" aria-label="Fixed and left">
          {shown.map((x, i) => (
            <li key={i} className={x.done ? 'done' : undefined}>
              <span className="wcard-mark" aria-label={x.done ? 'Done' : 'Open'}>{x.done ? <Icon name="check" size={12} sw={2.2} /> : <i />}</span>
              <span>{x.text}</span>
            </li>
          ))}
          {list.length > shown.length && <li className="more">{list.length - shown.length} more</li>}
        </ul>
      )}
      {(pr || changed > 0) && (
        <span className="wcard-foot" onClick={(e) => e.stopPropagation()}>
          {pr ? <PrDot pr={pr} /> : <i className="pr-dot quiet" aria-hidden="true" />}
          <span className="wcard-foot-t">
            {pr ? <><span className="mono">{prLabel(pr)}</span> · <PrWords pr={pr} /></> : `${plural(changed, 'file')} changed · no pull request yet`}
          </span>
          <button type="button" className="btn small" onClick={changes}><Icon name="file" size={13} />Changes</button>
          {toMerge && <button type="button" className="btn small primary" onClick={() => void sendToTask(ctx, t, mergeAsk(toMerge)).then((ok) => ok && toast('Asked the crew to merge'))}><Icon name="merged" size={13} />Merge</button>}
        </span>
      )}
      <span className="wrow-ov" onClick={(e) => e.stopPropagation()}><OverlapLine ctx={ctx} task={t} /></span>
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

/** The work the crew started from your message, inside its reply (or in a bubble of its own when it said nothing). */
export function WorkRows({ ctx, tasks, asking, sent, plain }: { ctx: Ctx; tasks: Task[]; asking: Map<string, string>; sent?: (t: Task) => CardSent | undefined; plain?: boolean }) {
  if (plain) return <div className="plines" data-work>{tasks.map((t) => <PlainRow key={t.id} ctx={ctx} t={t} asking={asking.has(t.id)} />)}</div>;
  return (
    <div className="ab work" data-work>
      {tasks.map((t) => <WorkRow key={t.id} ctx={ctx} t={t} asking={asking.has(t.id)} sent={sent?.(t)} />)}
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
  const steps = !ask && latest && t?.status === 'ready' ? t.nextSteps || [] : [];
  const send = (text: string) => t && void ctx.run(() => api('POST', `/api/tasks/${t.id}/messages`, { text }));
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
        <div className="next news-next">
          {steps.map((s) => <button key={s.label} type="button" onClick={() => send(s.label)} data-tip={s.line}>{s.label}</button>)}
        </div>
      )}
    </div>
  );
}

/**
 * A work chat's news since your last message, as one card (shared/crew-chat.ts updates): one line per job at its latest
 * state. A job that asks says its question in one line with Open; one with a pull request to merge has Merge; the rest
 * read the board's own line (PR, live step, how it ended). A click opens the job, where the detail is.
 */
export function UpdatesCard({ ctx, project, m, lines, face, fresh }: { ctx: Ctx; project: Project; m: Message; lines: UpdateLine[]; face: boolean; fresh: boolean }) {
  const now = useMinute();
  return (
    <div className={'reply news updates' + (face ? ' crew-head' : '') + (fresh ? ' fresh' : '')} data-msg={m.id} data-updates>
      {face && <CrewFace project={project} />}
      <div className="ab upd-card">
        <div className="upd-head"><span>{updatesTitle(lines)}</span><span className="upd-at">{timeOf(lines.reduce((a, l) => Math.max(a, l.at), 0))}</span></div>
        {lines.map((l) => <UpdateRow key={l.task.id} ctx={ctx} line={l} now={now} />)}
      </div>
    </div>
  );
}

function UpdateRow({ ctx, line, now }: { ctx: Ctx; line: UpdateLine; now: number }) {
  const t = ctx.snap.tasks.find((x) => x.id === line.task.id) || line.task;
  const prs = taskPrs(ctx.snap, t.id);
  const toMerge = t.status !== 'done' && !line.ask ? mergeable(prs) : undefined;
  const openIt = () => !window.getSelection()?.toString() && ctx.openTask(t.id);
  const stop = (f: () => void) => (e: MouseEvent) => (e.stopPropagation(), f());
  const fresh = taskUnread(t) && ctx.taskId !== t.id;
  return (
    <div className={'upd-row ' + t.status} data-task={t.id} role="button" tabIndex={0} onClick={openIt} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && openIt()} onContextMenu={onMenu(() => taskMenu(ctx, t))}>
      <span className="upd-ic"><StatusIcon status={t.status} /></span>
      <span className="upd-t">
        <b>{fresh && <i className="upd-new" aria-label="New" />}<span>{t.title}</span></b>
        {line.ask ? <span className="upd-ln ask" title={replyText(line.text)}>{replyText(line.text)}</span> : <span className="upd-ln"><CardMeta ctx={ctx} t={t} now={now} prIcon /></span>}
      </span>
      {line.ask && <button type="button" className="btn small" onClick={stop(openIt)}>Open</button>}
      {toMerge && <button type="button" className="btn small primary" onClick={stop(() => void sendToTask(ctx, t, mergeAsk(toMerge)).then((ok) => ok && toast('Asked the crew to merge')))}><Icon name="merged" size={13} />Merge</button>}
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
            <span className="wrow-t">{one ? timeOf(t.createdAt) : name(t.routineId!) || t.title}</span>
            <span className="wrow-n">{one ? '' : timeOf(t.createdAt)}</span>
            <span className="wrow-ln" title={replyText(runSaid(t))}><span className="wrow-said">{replyText(runSaid(t)) || 'Nothing new.'}</span></span>
          </div>
          );
        })}
      </div>
    </div>
  );
}
