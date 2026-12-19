import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ChangeFile, DiffText, HostFile, PrCheck, PrComment, PrDetails, PrReview, PullRequest, RepoChanges, Task, TaskChanges } from '../shared/types';
import { prCopy, prOfTask, prStage, prStatus } from '../shared/pr-status';
import { autofixLabel, autoMergeLabel, checkCounts, commentsAt, fileTree, groupPrsForNav, navModeFor, parseUnifiedDiff, reviewVerdict, took, zebraRow } from '../shared/pr-view';
import { api } from './api';
import type { Ctx } from './App';
import { PR_VIEW, closeArtifact, openNow, openPrView, setArtifactMode, useOpenArtifact } from './artifact-window';
import { fitSplitWidth } from './artifact-place';
import { useEscape } from './escape';
import { colourFile } from './review-colour';
import { copyToast, openMenu, toast, toastError, type MenuItem } from './menu';
import { Icon, PrDot, PrWords, Text } from './ui';
import { openCopyInEditor, prLabel } from './task-prs';
import { FINDER, SHOW_IN_FINDER, MAC, drag } from './platform';
import { ASKED_MS, mergeBlocked } from './pr-ask';
import { addNote, dropNote, useNotes, type LineNote } from './job-state';

/*
 * The PR workspace: every pull request of a task (or a bot's chat, or a group thread) beside the chat, in the
 * artifact's split. One tab per pull request, plus "Not in a PR yet" for work no pull request has, merged ones last.
 * Each shows a summary strip (checks, review, merge state, size) and Overview, Checks, Files and Reviews.
 *
 * Changes come straight from the task's copy on this Mac (GET /api/prs/:id/changes, /api/tasks/:id/changes), so they
 * show at once; checks, reviews and comments come from the host (GET /api/prs/:id/details).
 *
 * Buttons come in two kinds (the owner's rule that git and host actions stay with the agent, 2026-12-03): safe or
 * Surfers-only ones act at once (re-run a check, untrack, open, copy); merging, closing, updating from the base,
 * fixing a check and answering a review are sent to the crew as a message in the chat beside it ("Ask crew").
 */

// ---------- opening ----------

/** The entry to show when the workspace opens next ("pr:<id>"), per chat. */
let want: { chat: string; key: string; n: number } | null = null;
const wantSubs = new Set<() => void>();
const subscribeWant = (f: () => void) => (wantSubs.add(f), () => void wantSubs.delete(f));

/** Opens the PR workspace beside a chat ('task:<id>', 'lead:<projectId>', 'thread-prs:<threadId>'), at a pull request when given. */
export function openPrWorkspace(chat: string, prId?: string) {
  if (prId) {
    want = { chat, key: 'pr:' + prId, n: (want?.n || 0) + 1 };
    wantSubs.forEach((f) => f());
  }
  openPrView(chat);
}

/** The PRs pill: opens the workspace, or closes it when it's already open beside this chat. */
export function togglePrWorkspace(chat: string) {
  const o = openNow();
  if (o?.id === PR_VIEW && o.chat === chat) closeArtifact();
  else openPrWorkspace(chat);
}

/** Whether the workspace is open beside this chat (the pill shows pressed). */
export function usePrWorkspaceOpen(chat: string): boolean {
  const o = useOpenArtifact();
  return o?.id === PR_VIEW && o.chat === chat;
}

/** Sends a request to the crew member that works on it: in a task's chat, or as a thread reply to its bot. */
export type AskCrew = (taskId: string, text: string) => Promise<unknown> | void;

/**
 * Asking the crew from a button: the request goes once, the button that sent it reads "Asked the crew…" and every
 * ask is held until the task starts working (or a few seconds pass), so a second click can't send a second request.
 */
function useAsk(ask: AskCrew, taskId: string, working: boolean): { asked: string | null; send: (text: string, key?: string) => void } {
  const [asked, setAsked] = useState<string | null>(null);
  const busy = useRef(false);
  const free = () => ((busy.current = false), setAsked(null));
  useEffect(() => {
    if (asked === null) return;
    const t = setTimeout(free, ASKED_MS);
    return () => clearTimeout(t);
  }, [asked]);
  useEffect(() => {
    if (working) free();
  }, [working]);
  const send = (text: string, key = '') => {
    if (busy.current) return;
    busy.current = true;
    setAsked(key);
    void Promise.resolve(ask(taskId, text)).then(
      // ctx.run answers false when the send failed, and has said so already.
      (ok) => (ok === false ? free() : toast('Sent to the crew')),
      (e: Error) => (free(), toastError(e.message)),
    );
  };
  return { asked, send };
}

const ASKED = 'Asked the crew…';

// ---------- diff ----------

function DiffCode({ path, diff, comments, onAsk, flash, wrap = true, noteTask }: { path: string; diff: DiffText; comments: PrComment[]; onAsk?: (c: PrComment) => void; flash?: number; wrap?: boolean; noteTask?: string }) {
  const lines = useMemo(() => parseUnifiedDiff(diff.diff), [diff.diff]);
  // Notes you leave on lines (job-state.ts): click a line, write, Add note. They go to the crew together.
  const allNotes = useNotes(noteTask);
  const mine = allNotes.filter((n) => n.path === path);
  const [editing, setEditing] = useState<number | null>(null);
  const [coloured, setColoured] = useState<(string | null)[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setColoured(null);
    if (diff.binary || !lines.length) return;
    let alive = true;
    const raw = lines.map((l) => (l.kind === 'hunk' || l.kind === 'meta' ? '' : l.text)).join('\n');
    void colourFile(path, raw).then((html) => alive && html && html.length === lines.length && setColoured(html));
    return () => void (alive = false);
  }, [path, diff.binary, lines]);
  // "Show on diff": scroll the line into view once it's drawn.
  useEffect(() => {
    if (flash === undefined) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-new="${flash}"]`);
    el?.scrollIntoView({ block: 'center' });
  }, [flash, lines]);
  if (diff.binary) return <div className="df-empty">A binary file. Open it in VS Code or {FINDER} to look at it.</div>;
  if (!lines.length) return <div className="df-empty">No line changes in this file.</div>;
  const placed = new Set<string>();
  return (
    <div className={'df-code mono ' + (wrap ? 'wrap' : 'nowrap')} role="region" aria-label={`Diff of ${path}`} ref={box}>
      {lines.map((l, i) => {
        const notes = commentsAt(l, comments);
        notes.forEach((c) => placed.add(c.id));
        if (l.kind === 'hunk' || l.kind === 'meta')
          return (
            <div key={i} className="df-line hunk">
              <span className="df-ln" />
              <span className="df-ln" />
              <span className="df-sg" />
              <span className="df-tx">{l.text}</span>
            </div>
          );
        const at = l.newNo ?? l.oldNo ?? 0;
        const pins = noteTask ? mine.filter((n) => n.line === at && n.code === l.text) : [];
        const noting = !!noteTask && editing === i;
        return (
          <div key={i}>
            <div className={'df-line ' + l.kind + (zebraRow(l, i) ? ' z' : '') + (flash !== undefined && l.newNo === flash ? ' flash' : '') + (noteTask ? ' notable' : '') + (noting || pins.length ? ' noted' : '')} data-new={l.newNo} onClick={noteTask ? () => !window.getSelection()?.toString() && setEditing(noting ? null : i) : undefined}>
              <span className="df-ln">{l.oldNo ?? ''}</span>
              <span className="df-ln">{l.newNo ?? ''}</span>
              <span className="df-sg">
                {noteTask && <span className="df-note-plus" aria-hidden="true"><Icon name="plus" size={12} sw={2.2} /></span>}
                <span className="df-sg-c">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
              </span>
              {coloured && coloured[i] != null ? <span className="df-tx" dangerouslySetInnerHTML={{ __html: coloured[i] || '&nbsp;' }} /> : <span className="df-tx">{l.text || ' '}</span>}
            </div>
            {notes.map((c) => <LineComment key={c.id} c={c} onAsk={onAsk} />)}
            {pins.map((n) => <NotePin key={n.id} n={n} no={allNotes.indexOf(n) + 1} onDrop={() => dropNote(noteTask!, n.id)} />)}
            {noting && <NoteBox line={at} onCancel={() => setEditing(null)} onAdd={(body) => (addNote(noteTask!, { path, line: at, code: l.text, body }), setEditing(null))} />}
          </div>
        );
      })}
      {comments.filter((c) => !placed.has(c.id)).map((c) => <LineComment key={c.id} c={c} onAsk={onAsk} lost />)}
      {diff.truncated && <div className="df-empty">Cut at 160 KB. Open it in VS Code to see all of it.</div>}
    </div>
  );
}

/** A note you left on a line, numbered as it will be sent. */
function NotePin({ n, no, onDrop }: { n: LineNote; no: number; onDrop: () => void }) {
  return (
    <div className="df-pin">
      <span className="df-pin-no" aria-label={`Note ${no}`}>{no}</span>
      <span className="df-pin-b">{n.body}</span>
      <button type="button" className="iconbtn df-pin-x" aria-label="Remove note" data-tip="Remove note" onClick={onDrop}><Icon name="close" size={13} /></button>
    </div>
  );
}

/** Writing a note on a line: Enter adds it (Shift+Enter for a new line), Esc cancels. */
function NoteBox({ line, onAdd, onCancel }: { line: number; onAdd: (body: string) => void; onCancel: () => void }) {
  const [v, setV] = useState('');
  const add = () => v.trim() && onAdd(v.trim());
  return (
    <div className="df-notebox" onClick={(e) => e.stopPropagation()}>
      <textarea
        autoFocus
        rows={2}
        value={v}
        placeholder={`What should change on line ${line}?`}
        aria-label={`Note on line ${line}`}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), add());
          if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onCancel());
        }}
      />
      <div className="df-notebox-acts">
        <button type="button" className="btn small quiet" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn small primary" disabled={!v.trim()} onClick={add}>Add note</button>
      </div>
    </div>
  );
}

function LineComment({ c, onAsk, lost }: { c: PrComment; onAsk?: (c: PrComment) => void; lost?: boolean }) {
  return (
    <div className="prw-cmt">
      <div className="prw-cmt-h">
        <b>{c.user}</b>
        <span className="faint">{ago(c.at)}{c.line && (lost || c.outdated) ? ` · line ${c.line}${c.outdated ? ', since changed' : ''}` : ''}</span>
      </div>
      <div className="prw-cmt-b">{c.body}</div>
      {onAsk && <button type="button" className="prw-mini crew" onClick={() => onAsk(c)}>Ask crew: answer</button>}
    </div>
  );
}

// ---------- small helpers ----------

function ago(at?: number): string {
  if (!at) return '';
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}

const CHECK_ICON: Record<PrCheck['state'], { icon: string; cls: string }> = {
  pass: { icon: 'check', cls: 'ok' },
  fail: { icon: 'close', cls: 'bad' },
  running: { icon: '', cls: 'run' },
  queued: { icon: 'clock', cls: 'wait' },
  skipped: { icon: 'minus', cls: 'quiet' },
  neutral: { icon: 'minus', cls: 'quiet' },
};

function CheckIcon({ state }: { state: PrCheck['state'] }) {
  const k = CHECK_ICON[state];
  if (state === 'running') return <i className="prw-spin" aria-label="Running" />;
  return <span className={'prw-ck ' + k.cls} aria-label={state}><Icon name={k.icon} size={13} sw={1.9} /></span>;
}

function hostIcon(host: PullRequest['host']): 'github' | 'bitbucket' | null {
  return host === 'github' ? 'github' : host === 'bitbucket' ? 'bitbucket' : null;
}

function hostName(host: PullRequest['host']): string {
  return host === 'bitbucket' ? 'Bitbucket' : 'GitHub';
}

function BranchPill({ branch, base }: { branch: string; base: string }) {
  return (
    <button
      type="button"
      className="prw-branch-pill mono"
      data-tip="Copy branch name"
      aria-label={`Branch ${branch} into ${base}`}
      onClick={() => void copyToast(branch, 'Copied branch name')}
    >
      <Icon name="git" size={12} />
      <span className="prw-branch-src" title={branch}>{branch}</span>
      <span className="prw-branch-arr" aria-hidden="true">→</span>
      <span className="prw-branch-tgt">{base}</span>
    </button>
  );
}

const DIFF_WRAP_KEY = 'surfers.prDiffWrap';

const STATUS_LETTER: Record<string, string> = { A: 'Added', M: 'Changed', D: 'Deleted', R: 'Renamed' };

function useNow(on: boolean, every = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [on, every]);
  return now;
}

/** Loads something when its key changes, keeping the last answer while the next one comes. */
function useLoad<T>(key: string | null, load: () => Promise<T>): { key: string | null; data?: T; error?: string; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ key: string | null; data?: T; error?: string; loading: boolean }>({ key: null, loading: false });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!key) return;
    let alive = true;
    setState((s) => ({ ...s, key, loading: true, ...(s.key?.split('|')[0] !== key.split('|')[0] ? { data: undefined, error: undefined } : {}) }));
    load().then(
      (data) => alive && setState({ key, data, loading: false }),
      (e: Error) => alive && setState((s) => ({ ...s, key, error: e.message, loading: false })),
    );
    return () => void (alive = false);
  }, [key, n]);
  return { key: state.key, data: state.data, error: state.error, loading: state.loading, reload: () => setN((x) => x + 1) };
}

// ---------- the host ----------

type Entry = { key: string; kind: 'pr'; pr: PullRequest } | { key: string; kind: 'local'; task: Task; repo: RepoChanges };

/**
 * The workspace for one chat. Put it next to that chat's ArtifactWindow; it shows only while open beside this chat.
 * prs: this thread/task's pull requests (closed ones are left out here). allPrs: wider project/group open PRs for the
 * optional 1-click scope switcher. tasks: whose work not in a pull request shows too.
 */
export function PrWorkspaceHost(props: { ctx: Ctx; chat: string; prs: PullRequest[]; allPrs?: PullRequest[]; scopeLabel?: string; tasks: Task[]; ask: AskCrew }) {
  const o = useOpenArtifact();
  if (!o || o.id !== PR_VIEW || o.chat !== props.chat) return null;
  return <Workspace {...props} mode={o.mode === 'full' ? 'full' : 'split'} />;
}

/** A job's Changes view: its pull requests and local changes in the job page itself, not beside a chat. */
export function JobChanges(props: { ctx: Ctx; task: Task; prs: PullRequest[]; ask: AskCrew }) {
  return <Workspace ctx={props.ctx} chat={'job:' + props.task.id} prs={props.prs} tasks={[props.task]} ask={props.ask} mode="inline" />;
}

const SPLIT_KEY = 'surfers.prSplitW';

function Workspace({ ctx, chat, prs, allPrs, scopeLabel, tasks, ask, mode }: { ctx: Ctx; chat: string; prs: PullRequest[]; allPrs?: PullRequest[]; scopeLabel?: string; tasks: Task[]; ask: AskCrew; mode: 'split' | 'full' | 'inline' }) {
  const win = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [wsW, setWsW] = useState(0);
  const [splitW, setSplitW] = useState<number | null>(() => {
    const n = Number(localStorage.getItem(SPLIT_KEY));
    return Number.isFinite(n) && n >= 320 ? n : null;
  });
  const [scope, setScope] = useState<'scoped' | 'all'>('scoped');
  const [popOpen, setPopOpen] = useState(false);
  const [search, setSearch] = useState('');

  useEffect(() => {
    setScope('scoped');
    setPopOpen(false);
    setSearch('');
  }, [chat]);

  useEffect(() => {
    if (!popOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setPopOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [popOpen]);

  useEffect(() => {
    if (popOpen) searchRef.current?.focus();
  }, [popOpen]);

  useLayoutEffect(() => {
    const app = document.querySelector('.app');
    if (!app) return;
    const side = app.querySelector('.side');
    const measure = () => setWsW(Math.max(0, app.clientWidth - (side ? side.getBoundingClientRect().width : 0)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(app);
    return () => ro.disconnect();
  }, []);
  // Wider than an artifact by default: code needs the room.
  const width = wsW ? fitSplitWidth(splitW ?? Math.round(wsW * 0.6), wsW) : splitW ?? 640;

  const dragSplit = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const startX = e.clientX;
    const startW = win.current?.getBoundingClientRect().width || width;
    let last = startW;
    const move = (ev: PointerEvent) => setSplitW((last = fitSplitWidth(startW - (ev.clientX - startX), wsW)));
    const up = () => {
      el.classList.remove('dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      localStorage.setItem(SPLIT_KEY, String(Math.round(last)));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  useEscape(true, (e) => {
    if (popOpen) return setPopOpen(false), true;
    if (mode === 'inline') return false;
    const t = e.target as HTMLElement | null;
    if (mode === 'full') return setArtifactMode('split'), true;
    const typing = !!t?.closest?.('input, textarea, select, [contenteditable="true"]');
    const inPanel = !!document.querySelector('.g-panel.g-promoted') && !typing;
    if (!inPanel && !win.current?.contains(t)) return false;
    closeArtifact();
    return true;
  });

  // Work that's in no pull request yet, from each task's copies (local, quick).
  const liveTasks = tasks.filter((t) => t.worktrees.some((w) => !w.merged));
  const sig = liveTasks.map((t) => t.id + ':' + t.status + ':' + t.worktrees.map((w) => `${w.folderName}/${w.branch || ''}/${w.changed?.length || 0}/${w.merged ? 1 : 0}`).join(',')).join('|');
  const local = useLoad<TaskChanges[]>(sig ? 'local|' + sig : null, () => Promise.all(liveTasks.map((t) => api<TaskChanges>('GET', `/api/tasks/${t.id}/changes`).catch(() => ({ taskId: t.id, repos: [] })))));

  const hasWider = !!allPrs && allPrs.some((r) => !prs.some((x) => x.id === r.id));
  const activeScope = hasWider ? scope : 'scoped';
  const shownPrs = activeScope === 'all' && allPrs ? allPrs : prs;

  const live = shownPrs.filter((r) => r.state === 'open' || r.state === 'untracked');
  const merged = shownPrs.filter((r) => r.state === 'merged');
  const localEntries: Entry[] =
    activeScope === 'all'
      ? []
      : (local.data || []).flatMap((c) => {
          const task = liveTasks.find((t) => t.id === c.taskId);
          if (!task) return [];
          return c.repos
            .filter((r) => r.files.length && !r.merged && !prs.some((p) => prOfTask(p, c.taskId) && p.folderName === r.folderName && (p.state === 'open' || p.state === 'untracked') && (!p.branch || !r.branch || p.branch === r.branch)))
            .map((repo) => ({ key: `local:${c.taskId}:${repo.folderName}`, kind: 'local' as const, task, repo }));
        });
  const entries: Entry[] = [
    ...live.map((pr) => ({ key: 'pr:' + pr.id, kind: 'pr' as const, pr })),
    ...localEntries,
    ...merged.map((pr) => ({ key: 'pr:' + pr.id, kind: 'pr' as const, pr })),
  ];

  const wanted = useSyncExternalStore(subscribeWant, () => (want?.chat === chat ? want : null));
  const [key, setKey] = useState<string>(() => wanted?.key || '');
  useEffect(() => {
    if (!wanted) return;
    setKey(wanted.key);
    if (wanted.key.startsWith('pr:') && hasWider && allPrs) {
      const id = wanted.key.slice(3);
      if (!prs.some((r) => r.id === id) && allPrs.some((r) => r.id === id)) setScope('all');
    }
  }, [wanted?.n]);
  const entry = entries.find((x) => x.key === key) || entries[0];
  const multiTask = new Set(shownPrs.map((r) => r.taskId)).size > 1;
  const navMode = navModeFor(entries.length);
  const scopedCount = prs.filter((r) => r.state === 'open' || r.state === 'untracked').length + localEntries.length || prs.length;
  const navGroups = useMemo(() => (navMode === 'switcher' && popOpen ? groupPrsForNav(shownPrs, search) : []), [navMode, popOpen, shownPrs, search]);

  const pickEntry = (k: string) => {
    setKey(k);
    setPopOpen(false);
    setSearch('');
  };

  const panel = (
    <div ref={win} className={mode === 'inline' ? 'prw prw-inline' : 'aw prw ' + (mode === 'split' ? 'aw-split' : 'aw-full')} role="region" aria-label="Pull requests" tabIndex={-1} style={mode === 'split' ? { width } : undefined}>
      {/* In a job's Changes, one entry needs no row of its own: its pane says what it is. */}
      {!(mode === 'inline' && navMode === 'single' && entries.length) && <div className="prw-top" data-tauri-drag-region={mode === 'full' ? drag('deep') : undefined} ref={popRef}>
        {!entries.length ? (
          <div className="prw-tabs"><span className="faint prw-none">{local.loading ? 'Looking…' : 'No pull requests or changes yet'}</span></div>
        ) : navMode === 'single' ? (
          <div className="prw-crumb">
            {entry.kind === 'pr' ? <PrDot pr={entry.pr} /> : <i className="pr-dot quiet" aria-hidden="true" />}
            {entry.kind === 'pr' && hostIcon(entry.pr.host) && <Icon name={hostIcon(entry.pr.host)!} size={13} className="prw-host-ic" />}
            <span className="mono">{entry.kind === 'pr' ? prLabel(entry.pr) : `${entry.repo.folderName} · not in a PR`}</span>
          </div>
        ) : navMode === 'pills' ? (
          <div className="prw-tabs" role="tablist" aria-label="Pull requests">
            {entries.map((x) => {
              const hi = x.kind === 'pr' ? hostIcon(x.pr.host) : null;
              return (
                <button
                  key={x.key}
                  type="button"
                  role="tab"
                  aria-selected={x === entry}
                  className={'prw-tab rich' + (x === entry ? ' on' : '') + (x.kind === 'pr' && x.pr.state === 'merged' ? ' merged' : '')}
                  onClick={() => setKey(x.key)}
                  title={x.kind === 'pr' ? `${x.pr.title || prLabel(x.pr)} (${prLabel(x.pr)})` : `${x.repo.folderName}: not in a pull request yet`}
                >
                  {x.kind === 'pr' ? <PrDot pr={x.pr} /> : <i className="pr-dot quiet" aria-hidden="true" />}
                  <span className="prw-tab-txt">
                    <span className="prw-tab-title">{x.kind === 'pr' ? x.pr.title || prLabel(x.pr) : `${x.repo.folderName} · not in a PR`}</span>
                    <span className="prw-tab-sub mono">
                      {hi && <Icon name={hi} size={11} className="prw-host-ic" />}
                      {x.kind === 'pr' ? prLabel(x.pr) : 'Local changes'}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="prw-sw-wrap">
            <button
              type="button"
              className={'prw-switcher' + (popOpen ? ' open' : '')}
              aria-haspopup="listbox"
              aria-expanded={popOpen}
              onClick={() => setPopOpen((o) => !o)}
            >
              {entry.kind === 'pr' ? <PrDot pr={entry.pr} /> : <i className="pr-dot quiet" aria-hidden="true" />}
              <span className="prw-sw-title">{entry.kind === 'pr' ? entry.pr.title || prLabel(entry.pr) : `${entry.repo.folderName} · not in a PR`}</span>
              <span className="prw-sw-meta mono">
                {entry.kind === 'pr' && entry.pr.number ? `#${entry.pr.number} · ` : ''}
                {entries.indexOf(entry) + 1}/{entries.length}
              </span>
              <Icon name="chev" size={13} />
            </button>
            {popOpen && (
              <div className="prw-pop" role="dialog" aria-label="Switch pull request">
                <div className="prw-pop-search">
                  <input
                    ref={searchRef}
                    type="text"
                    value={search}
                    placeholder="Search title, #number, repo, branch…"
                    aria-label="Filter pull requests"
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div className="prw-pop-list" role="listbox" aria-label="Pull requests">
                  {localEntries
                    .filter((x) => !search.trim() || x.kind === 'local' && x.repo.folderName.toLowerCase().includes(search.trim().toLowerCase()))
                    .map((x) =>
                      x.kind === 'local' ? (
                        <button key={x.key} type="button" role="option" aria-selected={x === entry} className={'prw-pop-row' + (x === entry ? ' on' : '')} onClick={() => pickEntry(x.key)}>
                          <i className="pr-dot quiet" aria-hidden="true" />
                          <span className="prw-pop-main">
                            <span className="prw-pop-t">{x.repo.folderName}: not in a pull request yet</span>
                            <span className="prw-pop-m">{x.repo.files.length} files · local changes</span>
                          </span>
                        </button>
                      ) : null,
                    )}
                  {navGroups.map((g) => (
                    <div key={g.key} className="prw-pop-grp">
                      <div className="prw-pop-glbl">{g.label} · {g.prs.length}</div>
                      {g.prs.map((r) => {
                        const k = 'pr:' + r.id;
                        const hi = hostIcon(r.host);
                        return (
                          <button key={k} type="button" role="option" aria-selected={entry?.key === k} className={'prw-pop-row' + (entry?.key === k ? ' on' : '')} onClick={() => pickEntry(k)}>
                            <PrDot pr={r} />
                            <span className="prw-pop-main">
                              <span className="prw-pop-t">{r.title || prLabel(r)}</span>
                              <span className="prw-pop-m">
                                {hi && <Icon name={hi} size={11} className="prw-host-ic" />}
                                <span className="mono">{prLabel(r)}</span>
                                <span>· {prStatus(r)}</span>
                                {r.autoMerge && !r.autoMerge.paused && <span>· Auto-merge</span>}
                                {r.state === 'open' && r.autofix?.state === 'fixing' && <span className="prw-pop-fixing">· Autofixing</span>}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                  {!navGroups.length && (!localEntries.length || !!search.trim()) && <div className="prw-pop-empty">No matching pull requests.</div>}
                </div>
              </div>
            )}
          </div>
        )}
        {hasWider && allPrs && (
          <div className="prw-scope" role="group" aria-label="Pull request scope">
            <button type="button" className={activeScope === 'scoped' ? 'on' : ''} onClick={() => (setScope('scoped'), setPopOpen(false))}>
              {scopeLabel || 'Scoped'} · {scopedCount}
            </button>
            <button type="button" className={activeScope === 'all' ? 'on' : ''} onClick={() => (setScope('all'), setPopOpen(false))}>
              All open · {allPrs.length}
            </button>
          </div>
        )}
        <button className="iconbtn" aria-label="Check now" data-tip="Check pull requests now" onClick={() => void ctx.run(() => api('POST', '/api/prs/refresh'))}>
          <Icon name="reload" size={15} />
        </button>
        {mode !== 'inline' && (
          <>
            <button className="iconbtn" aria-label={mode === 'full' ? 'Exit full screen' : 'Full screen'} data-tip={mode === 'full' ? 'Exit full screen  Esc' : 'Full screen'} onClick={() => setArtifactMode(mode === 'full' ? 'split' : 'full')}>
              <Icon name={mode === 'full' ? 'collapse' : 'expand'} size={15} />
            </button>
            <button className="iconbtn" aria-label="Close" data-tip="Close  Esc" onClick={closeArtifact}>
              <Icon name="close" size={16} />
            </button>
          </>
        )}
      </div>}
      {entry ? (
        entry.kind === 'pr' ? (
          <PrPane key={entry.key} ctx={ctx} pr={entry.pr} ask={ask} task={ctx.snap.tasks.find((t) => t.id === entry.pr.taskId)} showTask={multiTask} />
        ) : (
          <LocalPane key={entry.key} ctx={ctx} task={entry.task} repo={entry.repo} ask={ask} />
        )
      ) : (
        <div className="df-empty">{local.loading ? 'Looking at the changes…' : 'Nothing here yet. Pull requests and changes show here once the crew makes them.'}</div>
      )}
    </div>
  );

  if (mode === 'inline') return panel;
  const slot = mode === 'split' ? document.getElementById('artifact-split-slot') : null;
  return (
    <>
      <span ref={anchor} style={{ display: 'none' }} />
      {mode === 'split' && slot
        ? createPortal(
            <>
              <div className="aw-gutter" role="separator" aria-orientation="vertical" aria-label="Resize pull requests panel" onPointerDown={dragSplit} onDoubleClick={() => wsW && (setSplitW(null), localStorage.removeItem(SPLIT_KEY))} />
              {panel}
            </>,
            slot,
          )
        : createPortal(panel, document.body)}
    </>
  );
}

// ---------- one pull request ----------

type Sub = 'overview' | 'checks' | 'files' | 'reviews';

function PrPane({ ctx, pr, task, ask, showTask }: { ctx: Ctx; pr: PullRequest; task?: Task; ask: AskCrew; showTask: boolean }) {
  const opened = pr.state === 'open';
  const details = useLoad<PrDetails>(pr.number ? `d:${pr.id}|${pr.headSha || ''}:${pr.checks}:${pr.mergeable || ''}:${pr.state}` : null, () => api<PrDetails>('GET', `/api/prs/${pr.id}/details`));
  const d = details.data;
  const [liveChecks, setLiveChecks] = useState<{ prId: string; checks: PrCheck[] } | null>(null);
  const [amBusy, setAmBusy] = useState(false);
  // When the running checks were last read, and whether the latest look failed.
  const [checked, setChecked] = useState<{ at: number; failed: boolean }>({ at: 0, failed: false });
  const [pollN, setPollN] = useState(0);
  useEffect(() => {
    setLiveChecks(null);
  }, [pr.id, d?.at]);
  const changedSig = (task?.worktrees || []).map((w) => (w.changed?.length || 0) + (w.branch || '')).join(',');
  const changes = useLoad<RepoChanges & { source: 'copy' | 'host'; files: HostFile[] }>(`c:${pr.id}|${pr.headSha || ''}:${pr.state}:${changedSig}`, () => api('GET', `/api/prs/${pr.id}/changes`));
  const checks = liveChecks?.prId === pr.id ? liveChecks.checks : d?.checks || [];
  const running = checks.some((c) => c.state === 'running' || c.state === 'queued');
  const wasRunning = useRef(false);
  // While checks run, poll only the lighter CI endpoint (2 GitHub calls vs 7) every 20 seconds.
  useEffect(() => {
    if (!running || !opened || !pr.number) return;
    let alive = true;
    const look = () =>
      void api<{ checks: PrCheck[] }>('GET', `/api/prs/${pr.id}/checks`).then(
        (r) => alive && (setLiveChecks({ prId: pr.id, checks: r.checks }), setChecked({ at: Date.now(), failed: false })),
        // The checks on screen are old now: say since when, with a way to look again.
        () => alive && setChecked((c) => ({ at: c.at, failed: true })),
      );
    setChecked({ at: Date.now(), failed: false });
    const t = setInterval(look, 20_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [running, opened, pr.id, pr.number, pollN]);
  // Once CI finishes running, reload full details once so review/behind/mergeable stay fresh.
  useEffect(() => {
    if (wasRunning.current && !running && opened) details.reload();
    wasRunning.current = running;
  }, [running, opened]);
  const fails = checks.filter((c) => c.state === 'fail');
  const [sub, setSub] = useState<Sub | null>(null);
  const [showFile, setShowFile] = useState<{ path: string; line?: number; n: number } | null>(null);
  const tab: Sub = sub || (fails.length || pr.checks === 'fail' ? 'checks' : 'files');
  const files = changes.data?.files || [];
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const verdict = reviewVerdict(d?.reviews || []);
  const comments = d?.comments || [];
  const base = pr.base || changes.data?.baseBranch || 'main';
  const behind = d?.behindBy ?? changes.data?.behind;
  const stage = prStage(pr);
  const label = prLabel(pr);
  const asker = ctx.snap.tasks.find((t) => t.id === pr.taskId);
  const { asked, send } = useAsk(ask, pr.taskId, !!asker && (asker.busy || asker.status === 'working'));
  const holding = asked !== null;
  const blocked = mergeBlocked(stage, base);
  const local = opened || pr.state === 'untracked' ? prCopy(ctx.snap, pr) : undefined;
  const am = pr.autoMerge;
  const amArmed = !!am && !am.paused;
  const af = pr.state === 'open' ? pr.autofix : undefined;
  const afLook = af && autofixLabel(af);
  const fixing = af?.state === 'fixing';
  const autofixOff = ctx.snap.settings?.prAutofix === false || !!pr.autofixOff;

  const armAutoMerge = async () => {
    setAmBusy(true);
    try {
      const res = await api<{ note: string }>('POST', `/api/prs/${pr.id}/auto-merge`, { method: 'squash' });
      toast(res.note);
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      setAmBusy(false);
    }
  };
  const cancelAutoMerge = async () => {
    setAmBusy(true);
    try {
      await api('DELETE', `/api/prs/${pr.id}/auto-merge`);
      toast(`Auto-merge cancelled for ${label}`);
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      setAmBusy(false);
    }
  };

  // Fix checks: a try now with the failing logs (autofix's count starts over). No copy left on this Mac: ask in words.
  const fixNow = () =>
    void ctx.run(async () => {
      const r = await api<{ started: boolean }>('POST', `/api/prs/${pr.id}/fix`);
      if (r.started) toast(`Fixing checks on ${label}`);
      else askFix();
    });
  const setAutofix = (off: boolean) => void ctx.run(() => api<{ note: string }>('POST', `/api/prs/${pr.id}/autofix`, { off }).then((r) => toast(r.note)));

  const more = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = [
      ...(pr.url ? [{ label: pr.state === 'untracked' ? 'Create it in your browser' : 'Open in your browser', run: () => ctx.openLink(pr.projectId, pr.url, 'external', true) }, { label: 'Open in the sandbox', run: () => ctx.openLink(pr.projectId, pr.url, 'here', true) }, { label: 'Copy link', run: () => void copyToast(pr.url, 'Copied link') }] : []),
      ...(pr.branch ? [{ label: 'Copy branch name', run: () => void copyToast(pr.branch!, 'Copied branch name') }] : []),
      ...(opened && pr.number && !pr.draft
        ? [
            '-' as const,
            amArmed
              ? { label: 'Cancel auto-merge', run: () => void cancelAutoMerge() }
              : { label: 'Merge when CI passes', run: () => void armAutoMerge() },
            ...(stage === 'run' || stage === 'blocked' ? [{ label: 'Ask crew: merge now', disabled: holding, run: () => send(`Merge ${label} (${pr.url}).`, 'merge') }] : []),
          ]
        : []),
      ...(opened && pr.number ? [pr.autofixOff ? { label: 'Turn on autofix for this PR', run: () => setAutofix(false) } : { label: 'Turn off autofix for this PR', run: () => setAutofix(true) }] : []),
      ...(local
        ? ['-' as const, { label: 'Open in VS Code', run: () => void ctx.run(() => openCopyInEditor(local.taskId, local.copy)) }, { label: SHOW_IN_FINDER, run: () => void ctx.run(() => api('POST', `/api/tasks/${local.taskId}/copy/show`, { folder: local.copy.folderName })) }]
        : []),
      '-',
      { label: 'Untrack', run: () => void ctx.run(() => api('POST', `/api/prs/${pr.id}/untrack`).then(() => toast(`Stopped following ${label}`))) },
      ...(opened ? [{ label: 'Ask crew to close it', disabled: holding, run: () => send(`Close ${label} without merging (${pr.url}).`, 'close') }] : []),
    ];
    openMenu(r.right - 230, r.bottom + 6, items, e.currentTarget);
  };

  const askFix = (c?: PrCheck) =>
    send(c ? `The check "${c.name}" failed on ${label}. Read its log, fix it and push.` : `Checks are failing on ${label}${fails.length ? `: ${fails.map((x) => x.name).join(', ')}` : ''}. Fix them and push.`, 'fix');
  const askAnswer = (c: { user: string; body?: string; path?: string; line?: number }) =>
    send(`Answer ${c.user}'s review on ${label}${c.path ? ` (${c.path}${c.line ? ':' + c.line : ''})` : ''}: "${(c.body || '').replace(/\s+/g, ' ').slice(0, 400)}". Make the change if it's right, and reply on the pull request either way.`);

  const hi = hostIcon(pr.host);
  const hName = hostName(pr.host);

  return (
    <div className="prw-pane">
      <div className="prw-head">
        <div className="prw-title">
          <b>{pr.title || label}</b>
          <div className="prw-acts">
            {opened && pr.number && amArmed ? (
              <button type="button" className="btn small prw-auto armed" disabled={amBusy} onClick={() => void cancelAutoMerge()}>
                <Icon name="close" size={13} /> {amBusy ? 'Cancelling…' : 'Cancel auto-merge'}
              </button>
            ) : opened && pr.number && (stage === 'run' || stage === 'blocked') ? (
              <button type="button" className="btn small prw-auto" disabled={amBusy} data-tip="Enables GitHub auto-merge, or merges from Surfers once CI passes" onClick={() => void armAutoMerge()}>
                <Icon name="clock" size={13} /> {amBusy ? 'Arming…' : 'Auto-merge'}
              </button>
            ) : opened ? (
              // A disabled button gets no pointer, so the wrapper carries the tip that says why.
              <span className="tip-wrap" data-tip={blocked || 'Asks the crew to merge it'}>
                <button type="button" className="btn small prw-merge" disabled={!!blocked || holding} onClick={() => send(`Merge ${label} (${pr.url}).`, 'merge')}>
                  <Icon name="merged" size={14} /> {asked === 'merge' ? ASKED : 'Merge'}
                </button>
              </span>
            ) : null}
            {opened && stage === 'fail' &&
              (fixing ? (
                <button type="button" className="btn small prw-crew prw-fixing" disabled data-tip="Autofix is on it: the crew has the failing logs">
                  <span className="prw-af-spin" aria-hidden /> Fixing checks…
                </button>
              ) : (
                <button type="button" className="btn small prw-crew" data-tip={autofixOff ? 'Sends the crew the failing logs to fix and push' : 'Sends the crew the failing logs again, and starts autofix’s count over'} disabled={holding} onClick={fixNow}>
                  <Icon name="reload" size={13} /> {asked === 'fix' ? ASKED : 'Fix checks'}
                </button>
              ))}
            {opened && stage === 'conflicts' && (
              <button type="button" className="btn small prw-crew" data-tip={`Asks the crew to fix conflicts with ${base}`} disabled={holding} onClick={() => send(`${label} has conflicts with ${base}. Update it from ${base}, sort out the conflicts and push.`, 'conflicts')}>
                <Icon name="git" size={13} /> {asked === 'conflicts' ? ASKED : 'Fix conflicts'}
              </button>
            )}
            {pr.state === 'untracked' && (
              <button type="button" className="btn small prw-crew" data-tip="Asks the crew to open this pull request" disabled={holding} onClick={() => send(`Open the pull request for ${pr.branch || label}.`, 'open')}>
                <Icon name="pr" size={13} /> {asked === 'open' ? ASKED : 'Open PR'}
              </button>
            )}
            {pr.url && (
              <button
                type="button"
                className="iconbtn prw-host-btn"
                aria-label={`Open on ${hName}`}
                data-tip={`Open on ${hName}`}
                onClick={() => ctx.openLink(pr.projectId, pr.url, 'external', true)}
              >
                <Icon name={hi || 'link'} size={15} />
              </button>
            )}
            <button type="button" className="iconbtn" aria-label="More" data-tip="More" onClick={more}><Icon name="more" size={16} /></button>
          </div>
        </div>
        <div className="prw-meta">
          <span className={'prw-chip ' + stage}><PrWords pr={pr} /></span>
          {am && <span className={'prw-chip ' + (am.paused ? 'fail' : 'auto')}>{autoMergeLabel(am)}</span>}
          {afLook && (
            <span className={'prw-chip af-' + afLook.tone} data-tip={afLook.tip}>
              {fixing && <span className="prw-af-spin" aria-hidden />}
              {afLook.text}
            </span>
          )}
          {pr.branch && <BranchPill branch={pr.branch} base={base} />}
          {d?.commits !== undefined && <span>{d.commits} commit{d.commits === 1 ? '' : 's'}</span>}
          {d?.createdAt && <span>· {ago(d.createdAt)}{d.author ? ` by ${d.author}` : ''}</span>}
          {showTask && task && task.title.trim() !== (pr.title || '').trim() && <span>· {task.title}</span>}
        </div>
      </div>

      <div className="prw-strip">
        <button
          type="button"
          className={'prw-sp ' + (fails.length ? 'fail' : running ? 'wait' : checks.length ? 'ok' : 'quiet')}
          onClick={() => setSub('checks')}
          data-tip="View checks"
        >
          {fails.length ? <CheckIcon state="fail" /> : running ? <CheckIcon state="running" /> : checks.length ? <CheckIcon state="pass" /> : <Icon name="check" size={13} />}
          <span>{d ? (checks.length ? checkCounts(checks) : 'No checks') : pr.number ? 'Checking…' : 'No checks'}</span>
        </button>
        <button
          type="button"
          className={'prw-sp ' + (d ? verdict.tone : 'quiet')}
          onClick={() => setSub('reviews')}
          data-tip="View reviews"
        >
          <Icon name="chat" size={13} />
          <span>{d ? verdict.text : pr.number ? 'Checking…' : 'No reviews'}</span>
        </button>
        <button
          type="button"
          className={'prw-sp ' + (pr.mergeable === 'conflicts' ? 'fail' : behind || pr.mergeable === 'blocked' ? 'wait' : pr.state === 'merged' ? 'merged' : 'ok')}
          onClick={() => setSub('overview')}
          data-tip="Merge status"
        >
          <Icon name={pr.mergeable === 'conflicts' ? 'warn' : 'merged'} size={13} />
          <span>{pr.state === 'merged' ? 'Merged' : pr.mergeable === 'conflicts' ? 'Conflicts' : behind ? `${behind} behind ${base}` : pr.mergeable === 'blocked' ? 'Blocked' : 'Up to date'}</span>
        </button>
        <button
          type="button"
          className="prw-sp quiet"
          onClick={() => setSub('files')}
          data-tip="View changed files"
        >
          <Icon name="file" size={13} />
          <span>
            {changes.data ? (
              <>
                {files.length} {files.length === 1 ? 'file' : 'files'} <span className="df-add mono">+{added}</span> <span className="df-del mono">−{removed}</span>
              </>
            ) : (
              'Files…'
            )}
          </span>
        </button>
      </div>

      <div className="prw-subs" role="tablist">
        {(['overview', 'checks', 'files', 'reviews'] as Sub[]).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={tab === s} className={'prw-sub' + (tab === s ? ' on' : '')} onClick={() => setSub(s)}>
            {s === 'overview' && <Icon name="note" size={13} />}
            {s === 'checks' && (fails.length ? <CheckIcon state="fail" /> : running ? <CheckIcon state="running" /> : <Icon name="check" size={13} />)}
            {s === 'files' && <Icon name="file" size={13} />}
            {s === 'reviews' && <Icon name="chat" size={13} />}
            {s[0].toUpperCase() + s.slice(1)}
            {s === 'checks' && checks.length > 0 && <span>{checks.length}</span>}
            {s === 'files' && changes.data && <span>{files.length}</span>}
            {s === 'reviews' && d && (d.reviews.length + comments.length > 0) && <span>{d.reviews.length + comments.length}</span>}
          </button>
        ))}
      </div>

      <div className="prw-body">
        {details.error && tab !== 'files' && (
          <div className="prw-note prw-note-row">
            <span>Couldn’t load this pull request from {hName}. {details.error}</span>
            <button type="button" className="btn small quiet" disabled={details.loading} onClick={details.reload}>{details.loading ? 'Trying…' : 'Try again'}</button>
          </div>
        )}
        {checked.failed && running && tab !== 'files' && (
          <div className="prw-note prw-note-row" data-checks-stale>
            <span>Couldn’t refresh the checks. Last checked {ago(checked.at)}.</span>
            <button type="button" className="btn small quiet" onClick={() => setPollN((n) => n + 1)}>Try again</button>
          </div>
        )}
        {d?.error && tab !== 'files' && <div className="prw-note">{d.error}</div>}
        {tab === 'overview' && (
          <Overview
            pr={pr}
            d={d}
            task={task}
            base={base}
            behind={behind}
            uncommitted={changes.data?.uncommitted}
            onUpdate={() => send(`Update ${label} from ${base} and push.`, 'update')}
            onLink={(u, w) => ctx.openLink(pr.projectId, u, w, true)}
          />
        )}
        {tab === 'checks' && <Checks pr={pr} checks={checks} loading={!d && !!pr.number} onFix={askFix} onLink={(u) => ctx.openLink(pr.projectId, u, 'external', true)} onRerun={() => details.reload()} />}
        {tab === 'files' && (
          <Files
            key={pr.id}
            files={files}
            loading={changes.loading && !changes.data}
            error={changes.error}
            empty={pr.state === 'merged' ? 'Merged. The host has no files to show.' : 'No file changes yet.'}
            diffOf={(f) => (changes.data?.source === 'host' ? Promise.resolve({ diff: (f as HostFile).patch || '', binary: !(f as HostFile).patch && f.added + f.removed === 0 }) : api<DiffText>('GET', `/api/prs/${pr.id}/file?path=${encodeURIComponent(f.path)}`))}
            sig={pr.headSha + ':' + changedSig}
            comments={comments}
            onAsk={askAnswer}
            show={showFile}
            note={changes.data?.uncommitted ? `${changes.data.uncommitted} not committed yet` : undefined}
            noteTask={pr.state !== 'merged' && task ? task.id : undefined}
          />
        )}
        {tab === 'reviews' && <Reviews d={d} loading={!d && !!pr.number} onAsk={askAnswer} onShow={(c) => (setShowFile({ path: c.path!, line: c.line, n: Date.now() }), setSub('files'))} />}
      </div>
    </div>
  );
}

function Overview({ pr, d, task, base, behind, uncommitted, onUpdate, onLink }: { pr: PullRequest; d?: PrDetails; task?: Task; base: string; behind?: number; uncommitted?: number; onUpdate: () => void; onLink: (u: string, w: 'here' | 'external') => void }) {
  const list = task?.checklist || [];
  return (
    <div className="prw-ov">
      {pr.state === 'open' && (pr.mergeable === 'conflicts' || behind || uncommitted) ? (
        <div className={'prw-banner' + (pr.mergeable === 'conflicts' ? ' bad' : '')}>
          <span>
            {pr.mergeable === 'conflicts' ? `Has conflicts with ${base}.` : behind ? `${behind} commit${behind === 1 ? '' : 's'} behind ${base}, no conflicts.` : ''}
            {uncommitted ? ` ${uncommitted} file${uncommitted === 1 ? '' : 's'} changed in the copy and not pushed yet.` : ''}
          </span>
          {(pr.mergeable === 'conflicts' || !!behind) && <button type="button" className="prw-mini crew" onClick={onUpdate}>Ask crew: update from {base}</button>}
        </div>
      ) : null}
      <section>
        <h4>Description</h4>
        {d?.body ? <div className="prw-md"><Text text={d.body} onLink={onLink} /></div> : <p className="faint">{d ? 'No description.' : pr.number ? 'Asking…' : 'Not opened yet.'}</p>}
      </section>
      {list.length > 0 && (
        <section>
          <h4>Fixed and left <span className="faint">{list.filter((c) => c.done).length} of {list.length} done</span></h4>
          <ul className="prw-list">
            {list.map((c, i) => (
              <li key={i} className={c.done ? 'done' : ''}><Icon name={c.done ? 'check' : 'minus'} size={13} />{c.text}</li>
            ))}
          </ul>
        </section>
      )}
      {d && (d.additions !== undefined || d.changedFiles !== undefined) && (
        <p className="faint prw-small">
          On {pr.host === 'bitbucket' ? 'Bitbucket' : 'GitHub'}: {d.changedFiles ?? '?'} files, <span className="df-add">+{d.additions ?? 0}</span> <span className="df-del">−{d.deletions ?? 0}</span>
        </p>
      )}
    </div>
  );
}

function Checks({ pr, checks, loading, onFix, onLink, onRerun }: { pr: PullRequest; checks: PrCheck[]; loading: boolean; onFix: (c: PrCheck) => void; onLink: (u: string) => void; onRerun: () => void }) {
  const order: PrCheck['state'][] = ['fail', 'running', 'queued', 'pass', 'neutral', 'skipped'];
  const sorted = [...checks].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.name.localeCompare(b.name));
  const now = useNow(checks.some((c) => c.state === 'running'));
  if (loading) return <div className="df-empty">Asking the host…</div>;
  if (!checks.length) return <div className="df-empty">{pr.number ? 'No checks ran on the latest commit.' : 'Checks run once the pull request is opened.'}</div>;
  return (
    <div className="prw-checks">
      {sorted.map((c) => <CheckRow key={c.id} pr={pr} c={c} now={now} onFix={onFix} onLink={onLink} onRerun={onRerun} />)}
    </div>
  );
}

function CheckRow({ pr, c, now, onFix, onLink, onRerun }: { pr: PullRequest; c: PrCheck; now: number; onFix: (c: PrCheck) => void; onLink: (u: string) => void; onRerun: () => void }) {
  const [open, setOpen] = useState(c.state === 'fail');
  const [busy, setBusy] = useState(false);
  const log = useLoad<{ text: string }>(open && c.job && c.state === 'fail' ? `log:${c.id}` : null, () => api('GET', `/api/prs/${pr.id}/checks/${c.job}/log`));
  const rerun = async () => {
    setBusy(true);
    try {
      await api('POST', `/api/prs/${pr.id}/checks/${c.job}/rerun`);
      toast(`Running "${c.name}" again`);
      onRerun();
    } catch (e) {
      toastError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={'prw-check ' + c.state}>
      <div className="prw-check-row">
        <CheckIcon state={c.state} />
        <button type="button" className="prw-check-name" onClick={() => setOpen(!open)} aria-expanded={open}>
          <b>{c.name}</b>
          {c.app && <span className="faint"> · {c.app}</span>}
          {c.summary && <span className="faint prw-check-sum"> · {c.summary}</span>}
        </button>
        <span className="prw-took">{took(c, now)}</span>
        {c.job && c.state !== 'running' && c.state !== 'queued' && (
          <button type="button" className="prw-mini" disabled={busy} onClick={() => void rerun()}>{busy ? 'Starting…' : 'Re-run'}</button>
        )}
      </div>
      {open && c.state === 'fail' && (
        <div className="prw-check-more">
          {c.job ? <pre className="prw-log">{log.error ? log.error : log.data ? log.data.text || 'The log is empty.' : 'Reading the log…'}</pre> : c.summary && <p className="faint">{c.summary}</p>}
          <div className="prw-row">
            {c.url && <button type="button" className="prw-mini" onClick={() => onLink(c.url!)}>Full log</button>}
            {pr.state === 'open' && <button type="button" className="prw-mini crew" onClick={() => onFix(c)}>Ask crew: fix it</button>}
          </div>
        </div>
      )}
    </div>
  );
}

function Reviews({ d, loading, onAsk, onShow }: { d?: PrDetails; loading: boolean; onAsk: (c: { user: string; body?: string; path?: string; line?: number }) => void; onShow: (c: PrComment) => void }) {
  if (loading) return <div className="df-empty">Asking the host…</div>;
  if (!d || (!d.reviews.length && !d.comments.length)) return <div className="df-empty">No reviews or comments yet.</div>;
  const items: ({ k: 'r'; r: PrReview } | { k: 'c'; c: PrComment })[] = [...d.reviews.map((r) => ({ k: 'r' as const, r })), ...d.comments.map((c) => ({ k: 'c' as const, c }))].sort((a, b) => (a.k === 'r' ? a.r.at : a.c.at) - (b.k === 'r' ? b.r.at : b.c.at));
  const WORD: Record<PrReview['state'], string> = { approved: 'approved', changes: 'asked for changes', commented: 'commented', dismissed: 'review dismissed' };
  return (
    <div className="prw-reviews">
      {items.map((x) =>
        x.k === 'r' ? (
          <div key={'r' + x.r.id} className="prw-review">
            <div className="prw-review-h">
              <b>{x.r.user}</b> <span className={'prw-rv ' + x.r.state}>{WORD[x.r.state]}</span> <span className="faint">· {ago(x.r.at)}</span>
            </div>
            {x.r.body && <div className="prw-review-b">{x.r.body}</div>}
            {x.r.state === 'changes' && <button type="button" className="prw-mini crew" onClick={() => onAsk(x.r)}>Ask crew: answer</button>}
          </div>
        ) : (
          <div key={'c' + x.c.id} className="prw-review">
            <div className="prw-review-h">
              <b>{x.c.user}</b> <span className="faint">{x.c.path ? 'on ' : 'commented'}</span>
              {x.c.path && <span className="mono prw-path">{x.c.path}{x.c.line ? ':' + x.c.line : ''}</span>}
              <span className="faint"> · {ago(x.c.at)}</span>
            </div>
            <div className="prw-review-b">{x.c.body}</div>
            <div className="prw-row">
              <button type="button" className="prw-mini crew" onClick={() => onAsk(x.c)}>Ask crew: answer</button>
              {x.c.path && <button type="button" className="prw-mini" onClick={() => onShow(x.c)}>Show on diff</button>}
            </div>
          </div>
        ),
      )}
    </div>
  );
}

// ---------- files ----------

function Files({ files, loading, error, empty, diffOf, sig, comments, onAsk, show, note, noteTask }: {
  files: ChangeFile[];
  loading: boolean;
  error?: string;
  empty: string;
  diffOf: (f: ChangeFile) => Promise<DiffText>;
  sig: string;
  comments: PrComment[];
  onAsk?: (c: PrComment) => void;
  show?: { path: string; line?: number; n: number } | null;
  note?: string;
  /** The task notes on lines go to; without one, lines can't take notes. */
  noteTask?: string;
}) {
  const [pick, setPick] = useState<string>(show?.path || '');
  const [wrap, setWrap] = useState<boolean>(() => localStorage.getItem(DIFF_WRAP_KEY) !== '0');
  const [ov, setOv] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (show) setPick(show.path);
  }, [show?.n]);
  const file = files.find((f) => f.path === pick) || files[0];
  const diff = useLoad<DiffText>(file ? `f:${file.path}|${sig}` : null, () => diffOf(file!));
  const tree = useMemo(() => fileTree(files), [files]);
  const notes = (path: string) => comments.filter((c) => c.path === path).length;

  const toggleWrap = () => {
    setWrap((w) => {
      const next = !w;
      localStorage.setItem(DIFF_WRAP_KEY, next ? '1' : '0');
      return next;
    });
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || wrap) {
      setOv({ left: false, right: false });
      return;
    }
    const measure = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
      setOv((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    measure();
    const raf = requestAnimationFrame(measure);
    el.addEventListener('scroll', measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('scroll', measure);
      ro.disconnect();
    };
  }, [wrap, file?.path, diff.data]);

  if (loading) return <div className="df-empty">Reading the changes…</div>;
  if (error) return <div className="df-empty">{error}</div>;
  if (!files.length) return <div className="df-empty">{empty}</div>;
  return (
    <div className="prw-files">
      <div className="prw-tree" role="listbox" aria-label="Changed files">
        {note && <div className="prw-tree-note">{note}</div>}
        {tree.map((g) => (
          <div key={g.dir}>
            {g.dir && <div className="prw-dir" title={g.dir}>{g.dir}</div>}
            {g.files.map((f) => {
              const n = notes(f.path);
              return (
                <button key={f.path} type="button" role="option" aria-selected={f === file} className={'prw-file' + (f === file ? ' on' : '')} title={f.path} onClick={() => setPick(f.path)}>
                  <span className={'prw-st ' + (f.status || 'M')} title={STATUS_LETTER[f.status || 'M']}>{f.status || 'M'}</span>
                  <span className="prw-fname">{f.path.split('/').pop()}</span>
                  {n > 0 && <span className="prw-fnotes" aria-label={`${n} comments`}><Icon name="chat" size={11} />{n}</span>}
                  <span className="prw-fstat mono">
                    {f.added > 0 && <span className="df-add">+{f.added}</span>}
                    {f.removed > 0 && <span className="df-del">−{f.removed}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="prw-diff">
        {file && (
          <>
            <div className="prw-fh">
              <b className="mono" title={file.path}>{file.path}</b>
              {file.from && <span className="faint mono">from {file.from}</span>}
              <span className="df-add mono">+{file.added}</span>
              <span className="df-del mono">−{file.removed}</span>
              <button
                type="button"
                className={'prw-wrap-btn' + (wrap ? ' on' : '')}
                aria-pressed={wrap}
                data-tip={wrap ? 'Switch to horizontal scroll' : 'Wrap long lines'}
                onClick={toggleWrap}
              >
                <Icon name="wrap" size={13} /> {wrap ? 'Wrap' : 'Scroll'}
              </button>
            </div>
            <div className={'prw-diff-body' + (ov.left ? ' ov-l' : '') + (ov.right ? ' ov-r' : '')}>
              <div className="prw-diff-scroll" ref={scrollRef}>
                {diff.error ? (
                  <div className="df-empty">{diff.error}</div>
                ) : diff.data && diff.key?.startsWith(`f:${file.path}|`) ? (
                  <DiffCode path={file.path} diff={diff.data} comments={comments.filter((c) => c.path === file.path)} onAsk={onAsk} flash={show?.path === file.path ? show.line : undefined} wrap={wrap} noteTask={noteTask} />
                ) : (
                  <div className="df-empty">Loading…</div>
                )}
              </div>
              {!wrap && ov.right && (
                <button
                  type="button"
                  className="prw-overflow-cue"
                  onClick={() => scrollRef.current?.scrollBy({ left: 260, behavior: 'smooth' })}
                >
                  Scroll right →
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------- work in no pull request ----------

function LocalPane({ ctx, task, repo, ask }: { ctx: Ctx; task: Task; repo: RepoChanges; ask: AskCrew }) {
  const w = task.worktrees.find((x) => x.folderName === repo.folderName && !x.merged);
  const { asked, send } = useAsk(ask, task.id, !!task.busy || task.status === 'working');
  const added = repo.files.reduce((n, f) => n + f.added, 0);
  const removed = repo.files.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="prw-pane">
      <div className="prw-head">
        <div className="prw-title">
          <b>{repo.folderName}: not in a pull request yet</b>
          <div className="prw-acts">
            {!repo.inPlace && (
              <button type="button" className="btn small prw-crew" data-tip="Asks the crew to open a pull request" disabled={asked !== null} onClick={() => send(`Open a pull request for your changes in ${repo.folderName}.`, 'open')}>
                <Icon name="pr" size={13} /> {asked === 'open' ? ASKED : 'Open PR'}
              </button>
            )}
            {w && !w.removed && (
              <button type="button" className="iconbtn" aria-label="Open in VS Code" data-tip="Open in VS Code" onClick={() => void ctx.run(() => openCopyInEditor(task.id, w))}>
                <Icon name="code" size={16} />
              </button>
            )}
          </div>
        </div>
        <div className="prw-meta">
          <span className="prw-chip draft">{repo.inPlace ? 'In your folder' : repo.removed ? 'Copy removed' : `On this ${MAC}`}</span>
          {repo.branch && <BranchPill branch={repo.branch} base={repo.baseBranch} />}
          <span>{repo.files.length} file{repo.files.length === 1 ? '' : 's'}, <span className="df-add">+{added}</span> <span className="df-del">−{removed}</span></span>
          {repo.uncommitted ? <span>· {repo.uncommitted} not committed</span> : null}
          {repo.behind ? <span>· {repo.behind} behind {repo.baseBranch}{repo.behindOverlap?.length ? `, ${repo.behindOverlap.length} of the same files` : ''}</span> : null}
          <span className="faint">· {task.title}</span>
        </div>
      </div>
      <div className="prw-body">
        <Files
          files={repo.files}
          loading={false}
          empty="No file changes yet."
          diffOf={(f) => api<DiffText>('GET', `/api/tasks/${task.id}/changes/file?folder=${encodeURIComponent(repo.folderName)}&path=${encodeURIComponent(f.path)}`)}
          sig={repo.files.map((f) => f.path + f.added + f.removed).join(',')}
          comments={[]}
          noteTask={task.id}
        />
      </div>
    </div>
  );
}
