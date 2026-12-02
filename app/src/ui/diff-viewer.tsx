import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DiffFileView, TaskDiffView } from '../shared/types';
import { api } from './api';
import type { Ctx } from './App';
import { useEscape } from './escape';
import { colourFile } from './review-colour';
import { Icon, PrDot, PrWords } from './ui';
import { openCopyInEditor, prLabel } from './task-prs';

/** Global store so any PR pill, task card, or Repos panel can open the read-only Diff Quick Look sheet. */
interface OpenDiffTarget {
  taskId: string;
  folderName?: string;
}
let openTarget: OpenDiffTarget | null = null;
const subs = new Set<() => void>();
export function openDiffViewer(taskId: string, folderName?: string) {
  openTarget = { taskId, folderName };
  subs.forEach((f) => f());
}
export function closeDiffViewer() {
  if (!openTarget) return;
  openTarget = null;
  subs.forEach((f) => f());
}
export function useOpenDiffTarget(): OpenDiffTarget | null {
  const [target, setTarget] = useState<OpenDiffTarget | null>(openTarget);
  useEffect(() => {
    const fn = () => setTarget(openTarget);
    subs.add(fn);
    return () => void subs.delete(fn);
  }, []);
  return target;
}

interface ParsedLine {
  kind: 'hunk' | 'add' | 'del' | 'ctx' | 'meta';
  oldNo?: number;
  newNo?: number;
  text: string;
}

function parseUnifiedDiff(raw: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      continue;
    }
    const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (m) {
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      out.push({ kind: 'hunk', text: line });
      continue;
    }
    if (line.startsWith('+')) {
      out.push({ kind: 'add', newNo: newNo++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      out.push({ kind: 'del', oldNo: oldNo++, text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      out.push({ kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text: line.slice(1) });
    } else if (line.startsWith('\\')) {
      out.push({ kind: 'meta', text: line });
    }
  }
  return out;
}

function DiffCode({ file }: { file: DiffFileView }) {
  const lines = useMemo(() => parseUnifiedDiff(file.diff), [file.diff]);
  const [coloured, setColoured] = useState<(string | null)[] | null>(null);

  useEffect(() => {
    setColoured(null);
    if (file.binary || !lines.length) return;
    let alive = true;
    const rawCode = lines.map((l) => (l.kind === 'hunk' || l.kind === 'meta' ? '' : l.text)).join('\n');
    void colourFile(file.path, rawCode).then((htmlLines) => {
      if (alive && htmlLines && htmlLines.length === lines.length) setColoured(htmlLines);
    });
    return () => {
      alive = false;
    };
  }, [file.path, file.binary, lines]);

  if (file.binary) return <div className="df-empty">Binary file changed — open in VS Code or Finder to inspect.</div>;
  if (!lines.length) return <div className="df-empty">No textual diff lines for this file.</div>;

  return (
    <div className="df-code mono" role="region" aria-label={`Diff of ${file.path}`}>
      {lines.map((l, i) => {
        if (l.kind === 'hunk' || l.kind === 'meta') {
          return (
            <div key={i} className="df-line hunk">
              <span className="df-ln" />
              <span className="df-ln" />
              <span className="df-sg" />
              <span className="df-tx">{l.text}</span>
            </div>
          );
        }
        const sg = l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' ';
        return (
          <div key={i} className={'df-line ' + l.kind}>
            <span className="df-ln">{l.oldNo ?? ''}</span>
            <span className="df-ln">{l.newNo ?? ''}</span>
            <span className="df-sg">{sg}</span>
            {coloured && coloured[i] != null ? (
              <span className="df-tx" dangerouslySetInnerHTML={{ __html: coloured[i] || '&nbsp;' }} />
            ) : (
              <span className="df-tx">{l.text || ' '}</span>
            )}
          </div>
        );
      })}
      {file.truncated && <div className="df-empty">Diff truncated at 160 KB — open in VS Code to view the full file.</div>}
    </div>
  );
}

/**
 * Read-only Diff Quick Look & PR Evidence sheet (over the window, like FileViewer).
 * Keeps all git actions (merge, open PR, update) with the agent — zero hardcoded action buttons.
 */
export function DiffViewerHost({ ctx }: { ctx: Ctx }) {
  const target = useOpenDiffTarget();
  if (!target) return null;
  return <DiffViewerSheet ctx={ctx} taskId={target.taskId} initialFolder={target.folderName} onClose={closeDiffViewer} />;
}

function DiffViewerSheet({ ctx, taskId, initialFolder, onClose }: { ctx: Ctx; taskId: string; initialFolder?: string; onClose: () => void }) {
  const [data, setData] = useState<TaskDiffView | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'diff' | 'evidence'>('diff');
  const [repoIdx, setRepoIdx] = useState(0);
  const [fileIdx, setFileIdx] = useState(0);
  const sheetRef = useRef<HTMLDivElement>(null);

  useEscape(true, () => (onClose(), true));

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus();
    return () => before?.focus?.();
  }, []);

  useEffect(() => {
    setData(null);
    setError('');
    setRepoIdx(0);
    setFileIdx(0);
    setTab('diff');
    let alive = true;
    api<TaskDiffView>('GET', `/api/tasks/${taskId}/diff`)
      .then((d) => {
        if (!alive) return;
        setData(d);
        const byName = initialFolder ? d.repos.findIndex((r) => r.folderName === initialFolder) : -1;
        const firstChanged = d.repos.findIndex((r) => r.files.length > 0);
        setRepoIdx(byName >= 0 ? byName : firstChanged >= 0 ? firstChanged : 0);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [taskId, initialFolder]);

  const repo = data?.repos[repoIdx];
  const files = repo?.files || [];
  const file = files[fileIdx];
  const task = ctx.snap.tasks.find((t) => t.id === taskId);
  const wt = task?.worktrees.find((w) => w.folderName === repo?.folderName && !w.removed);
  const totalAdded = files.reduce((n, f) => n + f.added, 0);
  const totalRemoved = files.reduce((n, f) => n + f.removed, 0);

  return createPortal(
    <div className="fv-dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fv-sheet df-sheet" ref={sheetRef} role="dialog" aria-modal="true" aria-label="Changes and evidence" tabIndex={-1}>
        <div className="fv-head">
          <div className="df-title">
            <b>{data?.title || task?.title || 'Changes'}</b>
            {repo && (
              <span className="faint mono">
                {repo.folderName}
                {repo.branch ? ` · ${repo.branch}` : ''}
                {repo.baseBranch ? ` ← ${repo.baseBranch}` : ''}
              </span>
            )}
          </div>
          <div className="df-head-acts">
            {wt && (
              <button type="button" className="btn small quiet" onClick={() => void ctx.run(() => openCopyInEditor(taskId, wt))}>
                <Icon name="code" size={14} /> Open in VS Code
              </button>
            )}
            <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          </div>
        </div>

        {error ? (
          <div className="df-empty">{error}</div>
        ) : !data ? (
          <div className="df-empty">Loading changes…</div>
        ) : (
          <>
            <div className="df-bar">
              <div className="df-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === 'diff'} className={'df-tab' + (tab === 'diff' ? ' on' : '')} onClick={() => setTab('diff')}>
                  Diff ({files.length})
                </button>
                <button type="button" role="tab" aria-selected={tab === 'evidence'} className={'df-tab' + (tab === 'evidence' ? ' on' : '')} onClick={() => setTab('evidence')}>
                  Evidence &amp; checks
                </button>
              </div>
              {data.repos.length > 1 && (
                <div className="df-repos">
                  {data.repos.map((r, i) => (
                    <button key={r.folderName} type="button" className={'df-rbtn' + (i === repoIdx ? ' on' : '')} onClick={() => (setRepoIdx(i), setFileIdx(0))}>
                      {r.folderName} <span>{r.files.length}</span>
                    </button>
                  ))}
                </div>
              )}
              {tab === 'diff' && files.length > 0 && (
                <span className="df-totals mono">
                  <span className="df-add">+{totalAdded}</span> <span className="df-del">−{totalRemoved}</span>
                </span>
              )}
            </div>

            {tab === 'diff' ? (
              files.length ? (
                <div className="df-body">
                  <div className="df-files" role="listbox" aria-label="Changed files">
                    {files.map((f, i) => (
                      <button key={f.path} type="button" role="option" aria-selected={i === fileIdx} className={'df-fbtn' + (i === fileIdx ? ' on' : '')} onClick={() => setFileIdx(i)} title={f.path}>
                        <span className="df-fname">{f.path.split('/').pop()}</span>
                        <span className="df-fdir faint">{f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''}</span>
                        <span className="df-fstat mono">
                          {f.added > 0 && <span className="df-add">+{f.added}</span>}
                          {f.removed > 0 && <span className="df-del">−{f.removed}</span>}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="df-pane">{file && <DiffCode file={file} />}</div>
                </div>
              ) : (
                <div className="df-empty">{repo?.merged ? 'Already merged.' : 'No file changes in this repo yet.'}</div>
              )
            ) : (
              <div className="df-ev">
                {data.summary && (
                  <div className="df-ev-sec">
                    <div className="gcap"><span>Summary</span></div>
                    <div className="group"><div className="grow"><span>{data.summary}</span></div></div>
                  </div>
                )}
                {data.prs.length > 0 && (
                  <div className="df-ev-sec">
                    <div className="gcap"><span>Pull requests &amp; checks</span><span>{data.prs.length}</span></div>
                    <div className="group">
                      {data.prs.map((r) => (
                        <button key={r.id} type="button" className="grow ps-row" onClick={() => r.url && ctx.openLink(r.projectId, r.url, 'external', true)}>
                          <span><b>{r.title || prLabel(r)}</b> <span className="faint">· {prLabel(r)}</span></span>
                          <span className="prrow-st"><PrDot pr={r} /><PrWords pr={r} /></span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {data.checklist.length > 0 && (
                  <div className="df-ev-sec">
                    <div className="gcap"><span>Fixed and left</span><span>{data.checklist.filter((c) => c.done).length} of {data.checklist.length} done</span></div>
                    <div className="group">
                      {data.checklist.map((c, i) => (
                        <div key={i} className="grow">
                          <span>{c.done ? '✓ ' : '○ '}{c.text}</span>
                          <span className="faint">{c.done ? 'Done' : 'Open'}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <p className="faint" style={{ fontSize: 13 }}>
                  Actions stay in the chat — ask the crew to merge, open a pull request, or change anything you spotted here.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>,
    document.querySelector('.app') || document.body,
  );
}
