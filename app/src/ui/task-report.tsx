import { useState } from 'react';
import type { Task } from '../shared/types';
import type { Ctx } from './App';
import { Icon } from './ui';
import { onMenu } from './menu';
import { formatBytes, timeOf } from '../shared/format';
import { FileViewer, openOutside, showInFinder, taskSource, viewsInApp } from './file-viewer';
import { SHOW_IN_FINDER } from './platform';

/** A task with no repo has no diff, so you check and close it here, at the end of its thread. */
/** Also a code task that ended without changing anything, or that only made something to look at: there is nothing to merge. */
export const reviewsInThread = (t: Task) => t.worktrees.length === 0 || t.hasChanges === false;

/**
 * The end of a finished task's thread: the files it wrote and its notes. No buttons: it is Done by itself when there
 * is nothing to merge, and anything more is a message to it (its Next card, or the message box).
 */
export function TaskReport({ ctx, task: t }: { ctx: Ctx; task: Task }) {
  const r = t.report;
  const ready = t.status === 'ready';
  const files = r?.files || [];
  const notes = r?.notes ?? 0;
  // Files the app can show open in the viewer over the window; the rest open in the Mac's own app.
  const [viewing, setViewing] = useState<number | null>(null);
  const outside = (p: string) => void ctx.run(() => openOutside(t.id, p));
  const reveal = (p: string) => void ctx.run(() => showInFinder(t.id, p));
  const view = (i: number) => (viewsInApp(files[i].path) ? setViewing(i) : outside(files[i].path));
  const when = t.readyAt ? timeOf(t.readyAt) : '';

  return (
    <div className={'qblock report' + (ready ? '' : ' closed')}>
      <span className="report-head"><b>{ready ? 'Finished' : 'Resolved'}</b><em>{[t.worktrees.length ? (r?.addedToRepo ? 'No code changed' : 'No files changed in your repos') : '', when ? 'Ended ' + when : ''].filter(Boolean).join(' · ')}</em></span>
      {r?.incomplete && (
        <span className="report-warn" role="note"><Icon name="warn" size={15} sw={1.6} /><span>{r.incomplete} Write to it to have it try again.</span></span>
      )}
      {(files.length > 0 || notes > 0) && (
        <span className="report-outs">
          {files.map((f, i) => (
            <span
              key={f.path}
              className={'report-out file' + (viewing === i ? ' viewing' : '')}
              onClick={(e) => !(e.target as HTMLElement).closest('button') && view(i)}
              onContextMenu={onMenu(() => [
                ...(viewsInApp(f.path) ? [{ label: 'View', run: () => setViewing(i) }] : []),
                { label: 'Open in another app', run: () => outside(f.path) },
                { label: SHOW_IN_FINDER, run: () => reveal(f.path) },
              ])}
            >
              <span className="report-ico"><Icon name="file" size={14} /></span>
              <span className="report-txt"><b title={f.path}>{f.path}</b><span>{formatBytes(f.size)}</span></span>
              {viewsInApp(f.path) ? (
                <button className="btn small quiet" onClick={() => setViewing(i)}>View</button>
              ) : (
                <button className="btn small quiet" onClick={() => outside(f.path)}>Open</button>
              )}
            </span>
          ))}
          {notes > 0 && (
            <span className="report-out">
              <span className="report-ico"><Icon name="memory" size={14} /></span>
              <span className="report-txt"><b>{notes} {notes === 1 ? 'note' : 'notes'} for memory</b><span>Saved to memory. Edit or delete them there</span></span>
              <button className="btn small quiet" onClick={() => ctx.openMemory()}>View</button>
            </span>
          )}
        </span>
      )}
      {viewing !== null && files[viewing] && (
        <FileViewer source={taskSource(t.id)} files={files} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} onLink={(u, w) => ctx.openLink(t.projectId, u, w, true)} />
      )}
    </div>
  );
}
