import { useEffect, useState, type ReactNode } from 'react';
import type { CopySettingsView, CopyView, Project, Task } from '../shared/types';
import type { Ctx } from './App';
import { api } from './api';
import { Cap } from './set-row';
import { Icon } from './ui';
import { withUndo } from './menu';
import { MAC } from './platform';

/** A quiet line on a task card when another open task changed some of the same files. Grey, since nothing is needed from you yet. */
export function OverlapLine({ ctx, task }: { ctx: Ctx; task: Task }) {
  const [open, setOpen] = useState(false);
  if (!task.overlaps?.length || task.status === 'done') return null;
  const o = task.overlaps[0];
  const n = task.overlaps.reduce((a, x) => a + x.files.length, 0);
  return (
    <span className="overlap-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="overlap" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="6" cy="8" r="4.5" /><circle cx="10" cy="8" r="4.5" /></svg>
        Overlaps with "{o.title}"{task.overlaps.length > 1 ? ` and ${task.overlaps.length - 1} more` : ''} · {n} {n === 1 ? 'file' : 'files'}
      </button>
      {open && (
        <span className="overlap-note">
          {task.overlaps.map((x) => (
            <span key={x.taskId}>
              <button className="cp-link" onClick={() => ctx.openTask(x.taskId)}>{x.title}</button> also changed <span className="mono">{x.files.join(', ')}</span>.
            </span>
          ))}
          <span className="faint">Each task has its own copy, so they don't overwrite each other. Whichever you merge second may need Update from main first.</span>
        </span>
      )}
    </span>
  );
}

/** Project settings: where tasks work, the setup for each copy, and what happens when a task is done. */
export function ProjectCopySettings({ ctx, project }: { ctx: Ctx; project: Project }) {
  const [view, setView] = useState<CopySettingsView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState('');
  const repos = project.folders.filter((f) => f.isGit);
  const load = () => void api<CopySettingsView>('GET', `/api/projects/${project.id}/copy-settings`).then(setView, () => undefined);
  useEffect(load, [project.id, project.folders.length, JSON.stringify(project.setup || {}), JSON.stringify(project.copyFiles || null)]);
  if (!repos.length) return null;
  const patch = (b: object) => ctx.run(async () => (await api('PATCH', `/api/projects/${project.id}`, b), load()));
  const inFolder = project.workIn === 'folder';
  const saveCmd = (path: string, guess: string) => {
    const v = (drafts[path] ?? '').trim();
    setDrafts((d) => {
      const n = { ...d };
      delete n[path];
      return n;
    });
    void patch({ setup: { [path]: v === guess ? null : v } });
  };
  const files = view?.copyFiles || [];
  const setFiles = (list: string[]) => void patch({ copyFiles: list });
  const choice = (on: boolean, value: 'copy' | 'folder', title: ReactNode, sub: string) => (
    <button className="grow cp-choice" role="radio" aria-checked={on} onClick={() => !on && void patch({ workIn: value })}>
      <span className="cm-radio" />
      <span className="frow-name cp-col"><b>{title}</b><span>{sub}</span></span>
    </button>
  );
  return (
    <div data-project-copies>
      <div className="gcap"><span>Where tasks work</span></div>
      <div className="group" role="radiogroup" aria-label="Where tasks work">
        {choice(!inFolder, 'copy', <>A separate copy per task <span className="cp-rec">Recommended</span></>, 'Each task works in its own copy (a git worktree in .surfers/worktrees). Tasks run side by side and you merge each one.')}
        {choice(inFolder, 'folder', 'Same folder', 'Tasks edit your folder directly, one at a time.')}
      </div>
      <p className="cp-note">You can still ask the crew member to run one task {inFolder ? 'in its own copy' : 'in the same folder'}.</p>
      {!inFolder && (
        <>
          <div className="gcap" style={{ marginTop: 14 }}><span>Setting up each copy</span></div>
          <div className="group">
            {(view?.folders || []).map((f) => (
              <div className="grow cp-stack" key={f.path}>
                <span className="frow-name cp-col">
                  <b>Setup command{view && view.folders.length > 1 ? ' for ' + f.name : ''}</b>
                  <span>{f.custom ? (f.command ? 'Runs in every new copy before the task starts.' : "Nothing runs. Clear the box to use the app's guess.") : f.guess ? "Guessed from your lock files. Runs in every new copy." : 'No lock file found, so nothing runs.'}</span>
                </span>
                <input
                  className="mono cp-cmd"
                  aria-label={'Setup command for ' + f.name}
                  value={drafts[f.path] ?? f.command}
                  placeholder={f.guess || 'Like npm ci'}
                  onChange={(e) => setDrafts((d) => ({ ...d, [f.path]: e.target.value }))}
                  data-ends-on-press
                  onBlur={() => drafts[f.path] !== undefined && saveCmd(f.path, f.guess)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
                />
              </div>
            ))}
            <div className="grow cp-stack">
              <span className="frow-name cp-col">
                <b>Also copy these files</b>
                <span>{view?.copyGuess ? (files.length ? 'Env files git ignores, found in your repo.' : 'Git-ignored files a task copy needs, like env files. None found.') : 'Git-ignored files a task copy needs.'}</span>
              </span>
              <span className="cp-files">
                {files.map((x) => (
                  <span className="cp-file mono" key={x}>
                    {x}
                    <button aria-label={'Stop copying ' + x} onClick={() => setFiles(files.filter((y) => y !== x))}><Icon name="close" size={11} sw={1.8} /></button>
                  </span>
                ))}
                <input
                  className="mono cp-add"
                  aria-label="Add a file to copy"
                  placeholder="Add, like .env.local"
                  value={adding}
                  onChange={(e) => setAdding(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && adding.trim()) {
                      setFiles([...files, adding.trim()]);
                      setAdding('');
                    }
                  }}
                />
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Settings, Storage: every task copy on this Mac, and removing the ones left behind. */
export function CopiesStorage({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<CopyView[] | null>(null);
  const [gone, setGone] = useState<string[]>([]);
  const load = () => void api<CopyView[]>('GET', '/api/copies?sizes=1').then(setList, () => setList([]));
  useEffect(load, [ctx.snap.tasks.length]);
  const shown = (list || []).filter((c) => !gone.includes(c.path));
  const left = shown.filter((c) => c.leftover);
  // Hidden at once, removed when the Undo toast goes.
  const remove = (paths: string[], what: string) => {
    setGone((g) => [...g, ...paths]);
    withUndo(what, {
      undo: () => setGone((g) => g.filter((x) => !paths.includes(x))),
      commit: () => ctx.run(async () => (await api('POST', '/api/copies/remove', { paths }), load())),
    });
  };
  const size = (mb?: number) => (mb === undefined ? '' : mb < 1 ? 'Under 1 MB' : mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB');
  return (
    <div data-copies>
      <Cap info="Each task works in its own copy of your repo, a git worktree in its .surfers/worktrees folder (.ao/worktrees for older ones). Removing one keeps its branch, and saves unfinished work to it first.">Task copies</Cap>
      {list === null ? (
        <div className="group"><div className="grow"><span className="sr-v">Measuring…</span></div></div>
      ) : shown.length === 0 ? (
        <div className="group"><div className="grow"><span className="sr-v">None on this {MAC}</span></div></div>
      ) : (
        <div className="group">
          {shown.map((c) => (
            <div className="grow" key={c.path}>
              <span className="frow-name cp-col">
                <b>{c.taskTitle || 'From a task that is gone'}</b>
                <span>
                  {c.projectName ? c.projectName + ' · ' : ''}
                  {/* The repo too: a task working in two repos has a worktree in each, alike in everything else. */}
                  <span className="mono">{c.folderName}</span>
                  {c.branch && <>{' · '}<span className="mono">{c.branch}</span></>}
                  {' · '}
                  {c.leftover ? 'Left behind' : c.status === 'ready' ? 'Ready' : c.status === 'needs' ? 'Needs you' : 'Working'}
                </span>
              </span>
              <span className="faint cp-mb">{size(c.mb)}</span>
              {c.leftover ? <button className="btn small quiet" onClick={() => remove([c.path], 'Removed the copy')}>Remove</button> : <span className="faint cp-mb">In use</span>}
            </div>
          ))}
        </div>
      )}
      {left.length > 1 && (
        <div style={{ marginTop: 10 }}>
          <button className="btn small quiet" onClick={() => remove(left.map((c) => c.path), `Removed ${left.length} copies`)}>Remove {left.length} leftover copies</button>
        </div>
      )}
    </div>
  );
}
