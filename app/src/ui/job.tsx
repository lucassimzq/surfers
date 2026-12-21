import type { PullRequest, Task } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { Icon } from './ui';
import { prLabel } from './task-prs';
import { prStage } from '../shared/pr-status';
import { mergeBlocked } from './pr-ask';
import { clearNotes, notesMessage, useNotes } from './job-state';
import { toast } from './menu';

/*
 * A project's jobs (its tasks) on the Mac. They are listed under their project in the Projects sidebar (App.tsx,
 * owner's pick 2026-12-20); a job opens straight into its talk, and its Changes open beside it (the PR workspace).
 */

/** The pull request a Merge button merges: the task's one open, mergeable pull request. */
export function mergeable(prs: PullRequest[]): PullRequest | undefined {
  const open = prs.filter((p) => p.state === 'open');
  return open.length === 1 && !mergeBlocked(prStage(open[0])) && prStage(open[0]) !== 'run' ? open[0] : undefined;
}

/** Merging is the crew's job (owner's rule: actions stay with the agent), so Merge asks for it in words. */
export const mergeAsk = (pr: PullRequest) => `Merge ${prLabel(pr)}${pr.url ? ` (${pr.url})` : ''}.`;

export const sendToTask = (ctx: Ctx, t: Task, text: string) => ctx.run(() => api('POST', `/api/tasks/${t.id}/messages`, { text }));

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
