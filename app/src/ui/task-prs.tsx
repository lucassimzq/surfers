import type { PullRequest, Snapshot, Task, Worktree } from '../shared/types';
import { api } from './api';
import { Icon, PrPillIcon } from './ui';
import { prOfTask, prPillSays } from '../shared/pr-status';
import { togglePrWorkspace, usePrWorkspaceOpen } from './pr-workspace';

/* A task's pull requests open in the PR workspace beside its chat (pr-workspace.tsx), with their checks, files and reviews,
   from Changes in the Work column and at the end of the task's talk. Before there is any pull request, the same button
   shows the work as it is in its copy. A group thread, which has no Work column, keeps a PRs pill. */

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

/** Every open or untracked pull request in a project (the PR viewer's + adds them as tabs). */
export function projectOpenPrs(snap: Snapshot, projectId: string): PullRequest[] {
  return snap.prs.filter((r) => r.projectId === projectId && isOpen(r));
}

/** Every open or untracked pull request across a group's member bots (for + in a group thread's viewer). */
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

/**
 * The PRs pill over a group thread's message box, for every bot's pull requests there: opens the PR workspace beside the
 * chat named by `chat`, or closes it. changes: work not in a pull request yet, so the pill shows
 * (as Changes) before there is one.
 */
export function PrsListPill({ prs, chat, changes }: { prs: PullRequest[]; chat: string; changes?: boolean }) {
  const open = usePrWorkspaceOpen(chat);
  if (!prs.length && !changes) return null;
  const says = prs.length ? prPillSays(prs) : undefined;
  return (
    <button className="pill pr-pill" aria-expanded={open} aria-label={says ? `Pull requests: ${says.main}${says.note ? ', ' + says.note : ''}` : 'Changes'} data-tip={open ? 'Hide the changes' : 'Show the changes'} onClick={() => togglePrWorkspace(chat)}>
      {says ? <PrPillIcon tone={says.tone} /> : <Icon name="code" size={14} />}
      <b>{says ? says.main : 'Changes'}</b>
      {says?.note && <span className={'pill-' + says.tone}>{says.note}</span>}
    </button>
  );
}
