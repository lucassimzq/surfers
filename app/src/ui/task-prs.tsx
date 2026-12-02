import type { PullRequest, Snapshot, Task, Worktree } from '../shared/types';
import { api } from './api';
import type { Ctx } from './App';
import { Icon, PrDot, PrPillIcon, PrWords } from './ui';
import { prCopy, prOfTask, prPillNote, shortPath } from '../shared/pr-status';
import { copyText, onMenu, toast } from './menu';
import { Glide, usePresence } from './motion';
import { openDiffViewer } from './diff-viewer';

/* A task's pull requests: the PRs pill over its message box opens the list.
   Each PR is one row (title, status, short name, branch) that opens it in your browser. There is no Review page and no
   box of fixed buttons: the agent suggests next steps under its final reply, and does them when you tap one or ask. */

/** This task's pull requests, open ones first, then merged. Closed ones are left out. */
export function taskPrs(snap: Snapshot, taskId: string): PullRequest[] {
  const mine = snap.prs.filter((r) => prOfTask(r, taskId) && r.state !== 'closed');
  const rank = (r: PullRequest) => (r.state === 'merged' ? 1 : 0);
  return mine.sort((a, b) => rank(a) - rank(b) || (a.number || 0) - (b.number || 0));
}

/** Opens the copy in VS Code (the app says so if VS Code isn't installed). */
export const openCopyInEditor = (taskId: string, w: Worktree) => api('POST', `/api/tasks/${taskId}/copy/editor`, { folder: w.folderName });

const isOpen = (r: PullRequest) => r.state === 'open' || r.state === 'untracked';

/** The short name of a pull request: its repo folder and number, like "slowjar #214". */
export const prLabel = (r: PullRequest) => r.folderName + (r.number ? ' #' + r.number : '');

/**
 * The list the pill opens. One row per PR: click opens it in your browser, right-click for the rest. Merged ones below a line.
 * While the task's copy is on this Mac, the row shows its folder path on one short line (click copies it) and a button
 * that opens it in VS Code.
 */
function PrList({ ctx, prs, head = "This task's pull requests", onClose }: { ctx: Ctx; prs: PullRequest[]; head?: string; onClose?: () => void }) {
  const open = prs.filter(isOpen);
  const done = prs.filter((r) => !isOpen(r));
  const viewDiff = (r: PullRequest) => {
    onClose?.();
    openDiffViewer(r.taskId, r.folderName);
  };
  const row = (r: PullRequest) => {
    const local = isOpen(r) ? prCopy(ctx.snap, r) : undefined;
    const edit = local && (() => void ctx.run(() => openCopyInEditor(local.taskId, local.copy)));
    return (
      <div key={r.id} className="prrow-wrap">
        <button
          type="button"
          className={'prrow' + (isOpen(r) ? '' : ' merged')}
          disabled={!r.url}
          title={r.state === 'untracked' ? 'Opens the page to create this pull request' : r.url}
          onClick={() => r.url && ctx.openLink(r.projectId, r.url, 'external', true)}
          onContextMenu={onMenu(() => [
            ...(r.url
              ? [
                  { label: 'View changes & evidence', run: () => viewDiff(r) },
                  { label: r.state === 'untracked' ? 'Create pull request in your browser' : 'Open in your browser', run: () => ctx.openLink(r.projectId, r.url, 'external', true) },
                  { label: 'Open in the sandbox', run: () => ctx.openLink(r.projectId, r.url, 'here', true) },
                  '-' as const,
                  { label: 'Copy link', run: () => void copyText(r.url) },
                ]
              : [{ label: 'View changes & evidence', run: () => viewDiff(r) }]),
            ...(r.branch ? [{ label: 'Copy branch name', run: () => void copyText(r.branch!) }] : []),
            ...(local
              ? [
                  '-' as const,
                  { label: 'Open in VS Code', run: edit! },
                  { label: 'Copy folder path', run: () => void copyText(local.copy.path) },
                  { label: 'Show in Finder', run: () => void ctx.run(() => api('POST', `/api/tasks/${local.taskId}/copy/show`, { folder: local.copy.folderName })) },
                ]
              : []),
          ])}
        >
          <span className="prrow-ic"><Icon name={r.state === 'merged' ? 'merged' : 'pr'} size={16} sw={1.5} /></span>
          <span className="prrow-t">
            <b>{r.title || prLabel(r)}</b>
            <span className="prrow-st"><PrDot pr={r} /><PrWords pr={r} /><span className="faint">· {prLabel(r)}</span></span>
            {r.branch && <span className="prrow-br mono">{r.branch}</span>}
            {local && (
              // One short line; hover shows the whole path and a click copies it (instead of opening the PR).
              <span
                className="prrow-path mono"
                data-tip={local.copy.path + ' · click to copy'}
                onClick={(e) => (e.stopPropagation(), void copyText(local.copy.path).then((ok) => ok && toast('Folder path copied')))}
              >
                <Icon name="folder" size={13} />
                <span>{shortPath(local.copy.path)}</span>
              </span>
            )}
          </span>
        </button>
        <button type="button" className="iconbtn prrow-ed" aria-label="View diff" data-tip="View changes" onClick={() => viewDiff(r)}>
          <Icon name="page" size={15} />
        </button>
        {edit && (
          <button type="button" className="iconbtn prrow-ed" aria-label="Open in VS Code" data-tip="Open in VS Code" onClick={edit}>
            <Icon name="code" size={16} />
          </button>
        )}
      </div>
    );
  };
  return (
    <>
      <div className="prlist-head"><span>{head}</span><span>{open.length ? `${open.length} open` : `${done.length} merged`}</span></div>
      {open.map(row)}
      {open.length > 0 && done.length > 0 && <div className="prlist-line" />}
      {done.map(row)}
    </>
  );
}

/** Opens the read-only Diff Quick Look sheet for a task with git worktrees. */
export function ChangesPill({ task }: { task: Task }) {
  if (!task.worktrees.length) return null;
  return (
    <button type="button" className="pill" onClick={() => openDiffViewer(task.id)}>
      <Icon name="code" size={14} />
      Changes
    </button>
  );
}

/** Over the task's message box, like the Tasks pill in the lead chat. Shows once the task has a pull request. Goes inside a `.pills` row. */
export function PrsPill({ ctx, task, open, onToggle }: { ctx: Ctx; task: Task; open: boolean; onToggle: () => void }) {
  return <PrsListPill ctx={ctx} prs={taskPrs(ctx.snap, task.id)} open={open} onToggle={onToggle} />;
}

/** The PRs pill for any list of pull requests (a task's, or every bot's in a group thread). */
export function PrsListPill({ ctx, prs, open, onToggle, head = "This task's pull requests" }: { ctx: Ctx; prs: PullRequest[]; open: boolean; onToggle: () => void; head?: string }) {
  const [shown, closing] = usePresence(open, 100);
  if (!prs.length) return null;
  const live = prs.filter(isOpen);
  const note = prPillNote(prs);
  return (
    <>
      <button className="pill" aria-expanded={open} onClick={onToggle}>
        <PrPillIcon prs={prs} />
        PRs <b>{live.length || prs.length}</b>
        {note && <span className={'pill-' + note.tone}>{note.text}</span>}
      </button>
      {shown && (
        <Glide items=".prrow" className={'pop prs-pop' + (closing ? ' closing' : '')} role="group" aria-label={head}>
          <PrList ctx={ctx} prs={prs} head={head} onClose={onToggle} />
        </Glide>
      )}
    </>
  );
}
