import type { PullRequest, Snapshot, Task, Worktree } from '../shared/types';
import { api } from './api';
import { Icon, PrPillIcon } from './ui';
import { prOfTask, prPillNote } from '../shared/pr-status';
import { togglePrWorkspace, usePrWorkspaceOpen } from './pr-workspace';

/* A chat's pull requests: the PRs pill over its message box opens the PR workspace beside the chat (pr-workspace.tsx),
   with every pull request's checks, files and reviews. Before there is any pull request, the same pill says Changes
   and opens the task's work as it is in its copy. There is no Review page and no separate Changes button. */

/** This task's pull requests, open ones first, then merged. Closed ones are left out. */
export function taskPrs(snap: Snapshot, taskId: string): PullRequest[] {
  const mine = snap.prs.filter((r) => prOfTask(r, taskId) && r.state !== 'closed');
  const rank = (r: PullRequest) => (r.state === 'merged' ? 1 : 0);
  return mine.sort((a, b) => rank(a) - rank(b) || (a.number || 0) - (b.number || 0));
}

/** Open or untracked pull requests belonging to a bot's direct tasks (leaving out group-thread work, like the Tasks pill). */
export function projectDirectPrs(snap: Snapshot, projectId: string): PullRequest[] {
  const threadTasks = new Set(snap.tasks.filter((t) => t.projectId === projectId && t.threadId).map((t) => t.id));
  return snap.prs.filter((r) => r.projectId === projectId && isOpen(r) && !threadTasks.has(r.taskId));
}

/** Every open or untracked pull request in a project (for the optional "All open" scope toggle). */
export function projectOpenPrs(snap: Snapshot, projectId: string): PullRequest[] {
  return snap.prs.filter((r) => r.projectId === projectId && isOpen(r));
}

/** Every open or untracked pull request across a group's member bots (for a group thread's "All open" toggle). */
export function groupOpenPrs(snap: Snapshot, memberIds: string[]): PullRequest[] {
  const set = new Set(memberIds);
  return snap.prs.filter((r) => set.has(r.projectId) && isOpen(r));
}

/** Opens the copy in VS Code (the app says so if VS Code isn't installed). */
export const openCopyInEditor = (taskId: string, w: Worktree) => api('POST', `/api/tasks/${taskId}/copy/editor`, { folder: w.folderName });

const isOpen = (r: PullRequest) => r.state === 'open' || r.state === 'untracked';

/** The short name of a pull request: its repo folder and number, like "slowjar #214". */
export const prLabel = (r: PullRequest) => r.folderName + (r.number ? ' #' + r.number : '');

/** Whether any of these tasks changed files in a copy that isn't merged yet: the pill shows as Changes then. */
export const hasChanges = (tasks: Task[]) => tasks.some((t) => t.worktrees.some((w) => !w.merged && (w.changed?.length || 0) > 0));

/** Over the task's message box. Goes inside a `.pills` row. */
export function PrsPill({ ctx, task }: { ctx: { snap: Snapshot }; task: Task }) {
  return <PrsListPill prs={taskPrs(ctx.snap, task.id)} chat={'task:' + task.id} changes={hasChanges([task])} />;
}

/**
 * The PRs pill for any list of pull requests (a task's, a bot chat's, or every bot's in a group thread): opens the PR
 * workspace beside the chat named by `chat`, or closes it. changes: work not in a pull request yet, so the pill shows
 * (as Changes) before there is one.
 */
export function PrsListPill({ prs, chat, changes }: { prs: PullRequest[]; chat: string; changes?: boolean }) {
  const open = usePrWorkspaceOpen(chat);
  if (!prs.length && !changes) return null;
  const live = prs.filter(isOpen);
  const note = prPillNote(prs);
  return (
    <button className="pill" aria-expanded={open} aria-label={prs.length ? `${live.length || prs.length} pull requests${note ? ', ' + note.text : ''}` : 'Changes'} data-tip={prs.length ? 'Pull requests' : undefined} onClick={() => togglePrWorkspace(chat)}>
      {prs.length ? <PrPillIcon prs={prs} /> : <Icon name="code" size={14} />}
      {prs.length ? <b>{live.length || prs.length}</b> : 'Changes'}
      {prs.length > 0 && !note && <span className="pill-word">{(live.length || prs.length) === 1 ? 'PR' : 'PRs'}</span>}
      {note && <span className={'pill-' + note.tone}>{note.text}</span>}
    </button>
  );
}
