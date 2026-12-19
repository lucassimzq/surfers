import type { Message, Project, PullRequest, Task } from '../shared/types';
import { STATUS_LABEL } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { Icon, PrDot, PrWords, StatusIcon, Text } from './ui';
import { prLabel } from './task-prs';
import { prStage } from '../shared/pr-status';
import { mergeBlocked } from './pr-ask';
import { ChecklistCard, NextCard } from './task-cards';
import { nextCardPlace } from '../shared/next-steps';
import { replyText } from '../shared/reply-text';
import { shimmerTitle } from '../shared/task-meta';
import { stepLine } from './workflows';
import { QuestionBody } from './views';
import { clearNotes, notesMessage, setJobTab, useNotes, type JobTab } from './job-state';
import { toast } from './menu';

/*
 * A job (a task) opened from its card in the chat: one page in the chat's place with three views.
 * - Overview: where it's at in words, the question it waits on, what it has done, its pull requests, what's next.
 * - Changes: the diff (pr-workspace.tsx JobChanges), where a click on a line leaves a note.
 * - Talk: everything you and the crew said in it.
 * The message box stays under all three, so you can always answer it.
 */

/** The pull request a Merge button merges: the task's one open, mergeable pull request. */
export function mergeable(prs: PullRequest[]): PullRequest | undefined {
  const open = prs.filter((p) => p.state === 'open');
  return open.length === 1 && !mergeBlocked(prStage(open[0])) && prStage(open[0]) !== 'run' ? open[0] : undefined;
}

/** Merging is the crew's job (owner's rule: actions stay with the agent), so Merge asks for it in words. */
export const mergeAsk = (pr: PullRequest) => `Merge ${prLabel(pr)}${pr.url ? ` (${pr.url})` : ''}.`;

export const sendToTask = (ctx: Ctx, t: Task, text: string) => ctx.run(() => api('POST', `/api/tasks/${t.id}/messages`, { text }));

/** What the job is doing right now, in one line. */
export function liveLine(t: Task): string {
  if (t.status === 'working') return t.appStep ? t.appStep + '…' : stepLine(t) || shimmerTitle(replyText(t.line || '')) || 'Starting';
  if (t.status === 'needs') return t.question ? 'Waiting on your answer' : replyText(t.line || 'Waiting on you');
  if (t.status === 'ready') return replyText(t.summary || '') || 'Done. Waiting for you to look';
  return replyText(t.summary || '') || 'Resolved';
}

/** The three views, as round capsules under the job's header. */
export function JobTabs({ t, tab, files, talkNew }: { t: Task; tab: JobTab; files: number; talkNew: boolean }) {
  const code = t.worktrees.length > 0;
  const items: { id: JobTab; label: string; extra?: string }[] = [
    { id: 'overview', label: 'Overview' },
    ...(code ? [{ id: 'changes' as const, label: 'Changes', extra: files ? String(files) : undefined }] : []),
    { id: 'talk', label: 'Talk' },
  ];
  return (
    <div className="job-tabs" role="tablist" aria-label="Job">
      {items.map((x) => (
        <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={'job-tab' + (tab === x.id ? ' on' : '')} onClick={() => setJobTab(t.id, x.id)}>
          {x.label}
          {x.extra && <span className="job-tab-n">{x.extra}</span>}
          {x.id === 'talk' && talkNew && tab !== 'talk' && <i className="job-tab-dot" aria-label="New" />}
        </button>
      ))}
    </div>
  );
}

/** The job's Overview. */
export function JobOverview({ ctx, t, project, prs, msgs, onComputer }: { ctx: Ctx; t: Task; project?: Project; prs: PullRequest[]; msgs: Message[]; onComputer?: () => void }) {
  const send = (text: string) => void sendToTask(ctx, t, text);
  let last: Message | undefined;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'assistant' && !m.progress && m.text.trim()) {
      last = m;
      break;
    }
  }
  const next = nextCardPlace(t, msgs);
  const live = t.status === 'working';
  return (
    <div className="chatcol job-ov">
      <section className={'job-hero ' + t.status} aria-label="Where it's at">
        <span className="job-hero-ic"><StatusIcon status={t.status} /></span>
        <span className="job-hero-t">
          <b>{STATUS_LABEL[t.status]}</b>
          <span className={live ? 'live' : ''}>{liveLine(t)}</span>
        </span>
      </section>
      {t.question && t.question.kind !== 'form' && (
        <section className="job-sec job-ask" aria-label="It asks">
          <QuestionBody ctx={ctx} task={t} onComputer={onComputer} />
        </section>
      )}
      {prs.filter((p) => p.state !== 'closed').length > 0 && (
        <section className="job-sec" aria-label="Pull requests">
          <h3>Pull request{prs.length > 1 ? 's' : ''}</h3>
          {prs.filter((p) => p.state !== 'closed').map((p) => {
            const can = p.state === 'open' && !mergeBlocked(prStage(p)) && prStage(p) !== 'run';
            return (
              <div key={p.id} className="job-pr">
                <PrDot pr={p} />
                <span className="job-pr-t">
                  <b>{p.title || prLabel(p)}</b>
                  <span><span className="mono">{prLabel(p)}</span> · <PrWords pr={p} /></span>
                </span>
                <button type="button" className="btn small" onClick={() => setJobTab(t.id, 'changes')}><Icon name="file" size={13} />Changes</button>
                {can && <button type="button" className="btn small primary" onClick={() => (send(mergeAsk(p)), toast('Asked the crew to merge'))}><Icon name="merged" size={13} />Merge</button>}
              </div>
            );
          })}
        </section>
      )}
      {next && t.nextSteps && t.nextSteps.length > 0 && (
        <section className="job-sec job-next">
          <NextCard steps={t.nextSteps} place={next} onPick={send} />
        </section>
      )}
      <ChecklistCard task={t} />
      {last && (
        <section className="job-sec job-last" aria-label="Latest from the crew">
          <h3>
            Latest from {project?.name || 'the crew'}
            <button type="button" className="job-link" onClick={() => setJobTab(t.id, 'talk')}>See the whole talk</button>
          </h3>
          <div className="reply"><Text text={last.text} reply onLink={(u, w) => ctx.openLink(t.projectId, u, w, true)} onFile={(href, action) => ctx.openFile({ projectId: t.projectId, taskId: t.id, href, action })} /></div>
        </section>
      )}
      <section className="job-sec job-brief" aria-label="What you asked">
        <h3>What it was asked</h3>
        <p>{t.brief}</p>
      </section>
    </div>
  );
}

/** Notes you left on the changes, over the message box: send them all in one message, or drop them. */
export function NotesTray({ ctx, t }: { ctx: Ctx; t: Task }) {
  const notes = useNotes(t.id);
  if (!notes.length) return null;
  const sendAll = () =>
    void sendToTask(ctx, t, notesMessage(notes)).then((ok) => {
      if (ok === false) return;
      clearNotes(t.id);
      toast(notes.length === 1 ? 'Sent your note' : `Sent your ${notes.length} notes`);
    });
  return (
    <div className="notes-tray" role="status">
      <Icon name="chat" size={14} />
      <span className="notes-tray-t">{notes.length === 1 ? '1 note on the changes' : `${notes.length} notes on the changes`}</span>
      <button type="button" className="btn small quiet" onClick={() => clearNotes(t.id)}>Clear</button>
      <button type="button" className="btn small primary" onClick={sendAll}>Send {notes.length === 1 ? 'note' : `${notes.length} notes`}</button>
    </div>
  );
}
