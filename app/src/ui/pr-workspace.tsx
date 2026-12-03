import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ChangeFile, DiffText, HostFile, PrCheck, PrComment, PrDetails, PrReview, PullRequest, RepoChanges, Task, TaskChanges } from '../shared/types';
import { prCopy, prOfTask, prStage } from '../shared/pr-status';
import { checkCounts, commentsAt, fileTree, parseUnifiedDiff, reviewVerdict, took } from '../shared/pr-view';
import { api } from './api';
import type { Ctx } from './App';
import { PR_VIEW, closeArtifact, openNow, openPrView, setArtifactMode, useOpenArtifact } from './artifact-window';
import { fitSplitWidth } from './artifact-place';
import { useEscape } from './escape';
import { colourFile } from './review-colour';
import { copyText, openMenu, toast, type MenuItem } from './menu';
import { Icon, PrDot, PrWords, Text } from './ui';
import { openCopyInEditor, prLabel } from './task-prs';
import { FINDER, SHOW_IN_FINDER, MAC } from './platform';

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

// ---------- diff ----------

function DiffCode({ path, diff, comments, onAsk, flash }: { path: string; diff: DiffText; comments: PrComment[]; onAsk?: (c: PrComment) => void; flash?: number }) {
  const lines = useMemo(() => parseUnifiedDiff(diff.diff), [diff.diff]);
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
    <div className="df-code mono" role="region" aria-label={`Diff of ${path}`} ref={box}>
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
        return (
          <div key={i}>
            <div className={'df-line ' + l.kind + (flash !== undefined && l.newNo === flash ? ' flash' : '')} data-new={l.newNo}>
              <span className="df-ln">{l.oldNo ?? ''}</span>
              <span className="df-ln">{l.newNo ?? ''}</span>
              <span className="df-sg">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
              {coloured && coloured[i] != null ? <span className="df-tx" dangerouslySetInnerHTML={{ __html: coloured[i] || '&nbsp;' }} /> : <span className="df-tx">{l.text || ' '}</span>}
            </div>
            {notes.map((c) => <LineComment key={c.id} c={c} onAsk={onAsk} />)}
          </div>
        );
      })}
      {comments.filter((c) => !placed.has(c.id)).map((c) => <LineComment key={c.id} c={c} onAsk={onAsk} lost />)}
      {diff.truncated && <div className="df-empty">Cut at 160 KB. Open it in VS Code to see all of it.</div>}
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
 * prs: the chat's pull requests (closed ones are left out here). tasks: whose work not in a pull request shows too.
 */
export function PrWorkspaceHost(props: { ctx: Ctx; chat: string; prs: PullRequest[]; tasks: Task[]; ask: AskCrew }) {
  const o = useOpenArtifact();
  if (!o || o.id !== PR_VIEW || o.chat !== props.chat) return null;
  return <Workspace {...props} mode={o.mode === 'full' ? 'full' : 'split'} />;
}

const SPLIT_KEY = 'surfers.prSplitW';

function Workspace({ ctx, chat, prs, tasks, ask, mode }: { ctx: Ctx; chat: string; prs: PullRequest[]; tasks: Task[]; ask: AskCrew; mode: 'split' | 'full' }) {
  const win = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const [wsW, setWsW] = useState(0);
  const [splitW, setSplitW] = useState<number | null>(() => {
    const n = Number(localStorage.getItem(SPLIT_KEY));
    return Number.isFinite(n) && n >= 320 ? n : null;
  });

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

  const live = prs.filter((r) => r.state === 'open' || r.state === 'untracked');
  const merged = prs.filter((r) => r.state === 'merged');
  const entries: Entry[] = [
    ...live.map((pr) => ({ key: 'pr:' + pr.id, kind: 'pr' as const, pr })),
    ...(local.data || []).flatMap((c) => {
      const task = liveTasks.find((t) => t.id === c.taskId);
      if (!task) return [];
      return c.repos
        .filter((r) => r.files.length && !r.merged && !prs.some((p) => prOfTask(p, c.taskId) && p.folderName === r.folderName && (p.state === 'open' || p.state === 'untracked') && (!p.branch || !r.branch || p.branch === r.branch)))
        .map((repo) => ({ key: `local:${c.taskId}:${repo.folderName}`, kind: 'local' as const, task, repo }));
    }),
    ...merged.map((pr) => ({ key: 'pr:' + pr.id, kind: 'pr' as const, pr })),
  ];

  const wanted = useSyncExternalStore(subscribeWant, () => (want?.chat === chat ? want : null));
  const [key, setKey] = useState<string>(() => wanted?.key || '');
  useEffect(() => {
    if (wanted) setKey(wanted.key);
  }, [wanted?.n]);
  const entry = entries.find((x) => x.key === key) || entries[0];
  const multiTask = new Set(prs.map((r) => r.taskId)).size > 1;

  const panel = (
    <div ref={win} className={'aw prw ' + (mode === 'split' ? 'aw-split' : 'aw-full')} role="region" aria-label="Pull requests" tabIndex={-1} style={mode === 'split' ? { width } : undefined}>
      <div className="prw-top" data-tauri-drag-region={mode === 'full' ? 'deep' : undefined}>
        <div className="prw-tabs" role="tablist" aria-label="Pull requests">
          {entries.map((x) => (
            <button key={x.key} type="button" role="tab" aria-selected={x === entry} className={'prw-tab' + (x === entry ? ' on' : '') + (x.kind === 'pr' && x.pr.state === 'merged' ? ' merged' : '')} onClick={() => setKey(x.key)} title={x.kind === 'pr' ? x.pr.title : `${x.repo.folderName}: not in a pull request yet`}>
              {x.kind === 'pr' ? <PrDot pr={x.pr} /> : <i className="pr-dot quiet" aria-hidden="true" />}
              <span>{x.kind === 'pr' ? prLabel(x.pr) : `${x.repo.folderName} · not in a PR`}</span>
            </button>
          ))}
          {!entries.length && <span className="faint prw-none">{local.loading ? 'Looking…' : 'No pull requests or changes yet'}</span>}
        </div>
        <button className="iconbtn" aria-label="Check now" data-tip="Check pull requests now" onClick={() => void ctx.run(() => api('POST', '/api/prs/refresh'))}>
          <Icon name="reload" size={15} />
        </button>
        <button className="iconbtn" aria-label={mode === 'full' ? 'Exit full screen' : 'Full screen'} data-tip={mode === 'full' ? 'Exit full screen  Esc' : 'Full screen'} onClick={() => setArtifactMode(mode === 'full' ? 'split' : 'full')}>
          <Icon name={mode === 'full' ? 'collapse' : 'expand'} size={15} />
        </button>
        <button className="iconbtn" aria-label="Close" data-tip="Close  Esc" onClick={closeArtifact}>
          <Icon name="close" size={16} />
        </button>
      </div>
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
  const changedSig = (task?.worktrees || []).map((w) => (w.changed?.length || 0) + (w.branch || '')).join(',');
  const changes = useLoad<RepoChanges & { source: 'copy' | 'host'; files: HostFile[] }>(`c:${pr.id}|${pr.headSha || ''}:${pr.state}:${changedSig}`, () => api('GET', `/api/prs/${pr.id}/changes`));
  const checks = d?.checks || [];
  const running = checks.some((c) => c.state === 'running' || c.state === 'queued');
  // While checks run, ask again every 20 seconds (the host's answers are cached with ETags).
  useEffect(() => {
    if (!running || !opened) return;
    const t = setInterval(() => details.reload(), 20_000);
    return () => clearInterval(t);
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
  const send = (text: string) => void Promise.resolve(ask(pr.taskId, text)).then(() => toast('Sent to the crew'));
  const local = opened || pr.state === 'untracked' ? prCopy(ctx.snap, pr) : undefined;

  const more = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = [
      ...(pr.url ? [{ label: pr.state === 'untracked' ? 'Create it in your browser' : 'Open in your browser', run: () => ctx.openLink(pr.projectId, pr.url, 'external', true) }, { label: 'Open in the sandbox', run: () => ctx.openLink(pr.projectId, pr.url, 'here', true) }, { label: 'Copy link', run: () => void copyText(pr.url) }] : []),
      ...(pr.branch ? [{ label: 'Copy branch name', run: () => void copyText(pr.branch!) }] : []),
      ...(local
        ? ['-' as const, { label: 'Open in VS Code', run: () => void ctx.run(() => openCopyInEditor(local.taskId, local.copy)) }, { label: SHOW_IN_FINDER, run: () => void ctx.run(() => api('POST', `/api/tasks/${local.taskId}/copy/show`, { folder: local.copy.folderName })) }]
        : []),
      '-',
      { label: 'Untrack', run: () => void ctx.run(() => api('POST', `/api/prs/${pr.id}/untrack`).then(() => toast(`Stopped following ${label}`))) },
      ...(opened ? [{ label: 'Ask crew to close it', run: () => send(`Close ${label} without merging (${pr.url}).`) }] : []),
    ];
    openMenu(r.right - 230, r.bottom + 6, items, e.currentTarget);
  };

  const askFix = (c?: PrCheck) =>
    send(c ? `The check "${c.name}" failed on ${label}. Read its log, fix it and push.` : `Checks are failing on ${label}${fails.length ? `: ${fails.map((x) => x.name).join(', ')}` : ''}. Fix them and push.`);
  const askAnswer = (c: { user: string; body?: string; path?: string; line?: number }) =>
    send(`Answer ${c.user}'s review on ${label}${c.path ? ` (${c.path}${c.line ? ':' + c.line : ''})` : ''}: "${(c.body || '').replace(/\s+/g, ' ').slice(0, 400)}". Make the change if it's right, and reply on the pull request either way.`);

  return (
    <div className="prw-pane">
      <div className="prw-head">
        <div className="prw-title">
          <b>{pr.title || label}</b>
          <div className="prw-acts">
            {opened && (
              <button type="button" className="btn small prw-merge" disabled={stage === 'fail' || stage === 'conflicts' || stage === 'draft'} data-tip="Asks the crew to merge it" onClick={() => send(`Merge ${label} (${pr.url}).`)}>
                <Icon name="merged" size={14} /> Merge
              </button>
            )}
            {opened && stage === 'fail' && <button type="button" className="btn small prw-crew" onClick={() => askFix()}>Ask crew: fix checks</button>}
            {opened && stage === 'conflicts' && <button type="button" className="btn small prw-crew" onClick={() => send(`${label} has conflicts with ${base}. Update it from ${base}, sort out the conflicts and push.`)}>Ask crew: fix conflicts</button>}
            {pr.state === 'untracked' && <button type="button" className="btn small prw-crew" onClick={() => send(`Open the pull request for ${pr.branch || label}.`)}>Ask crew: open it</button>}
            <button type="button" className="iconbtn" aria-label="More" data-tip="More" onClick={more}><Icon name="more" size={16} /></button>
          </div>
        </div>
        <div className="prw-meta">
          <span className={'prw-chip ' + stage}><PrWords pr={pr} /></span>
          {pr.branch && <span className="mono">{pr.branch} → {base}</span>}
          {d?.commits !== undefined && <span>· {d.commits} commit{d.commits === 1 ? '' : 's'}</span>}
          {d?.createdAt && <span>· opened {ago(d.createdAt)}{d.author ? ` by ${d.author}` : ''}</span>}
          {showTask && task && <span>· {task.title}</span>}
          {pr.url && (
            <button type="button" className="linkbtn inline prw-gh" onClick={() => ctx.openLink(pr.projectId, pr.url, 'external', true)}>
              {pr.host === 'bitbucket' ? 'Bitbucket' : 'GitHub'} <Icon name="link" size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="prw-strip">
        <button type="button" className="prw-s" onClick={() => setSub('checks')}>
          <b>{fails.length ? <CheckIcon state="fail" /> : running ? <CheckIcon state="running" /> : checks.length ? <CheckIcon state="pass" /> : null}Checks</b>
          <span>{d ? checkCounts(checks) : pr.number ? 'Asking…' : 'Not opened yet'}</span>
        </button>
        <button type="button" className="prw-s" onClick={() => setSub('reviews')}>
          <b><i className={'pr-dot ' + verdict.tone} aria-hidden="true" />Review</b>
          <span>{d ? verdict.text : pr.number ? 'Asking…' : '—'}</span>
        </button>
        <div className="prw-s">
          <b><i className={'pr-dot ' + (pr.mergeable === 'conflicts' ? 'fail' : behind ? 'wait' : pr.state === 'merged' ? 'merged' : 'ready')} aria-hidden="true" />Merge</b>
          <span>{pr.state === 'merged' ? 'Merged' : pr.mergeable === 'conflicts' ? 'Has conflicts' : behind ? `${behind} behind ${base}` : pr.mergeable === 'blocked' ? 'Blocked by rules' : 'Up to date'}</span>
        </div>
        <button type="button" className="prw-s" onClick={() => setSub('files')}>
          <b>{changes.data ? `${files.length} file${files.length === 1 ? '' : 's'}` : 'Files'}</b>
          <span>{changes.data ? <><span className="df-add">+{added}</span> <span className="df-del">−{removed}</span></> : 'Looking…'}</span>
        </button>
      </div>

      <div className="prw-subs" role="tablist">
        {(['overview', 'checks', 'files', 'reviews'] as Sub[]).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={tab === s} className={'prw-sub' + (tab === s ? ' on' : '')} onClick={() => setSub(s)}>
            {s[0].toUpperCase() + s.slice(1)}
            {s === 'checks' && checks.length > 0 && <span>{checks.length}</span>}
            {s === 'files' && changes.data && <span>{files.length}</span>}
            {s === 'reviews' && d && (d.reviews.length + comments.length > 0) && <span>{d.reviews.length + comments.length}</span>}
          </button>
        ))}
      </div>

      <div className="prw-body">
        {details.error && tab !== 'files' && <div className="prw-note">{details.error}</div>}
        {d?.error && tab !== 'files' && <div className="prw-note">{d.error}</div>}
        {tab === 'overview' && (
          <Overview
            pr={pr}
            d={d}
            task={task}
            base={base}
            behind={behind}
            uncommitted={changes.data?.uncommitted}
            onUpdate={() => send(`Update ${label} from ${base} and push.`)}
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
      toast((e as Error).message);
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

function Files({ files, loading, error, empty, diffOf, sig, comments, onAsk, show, note }: {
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
}) {
  const [pick, setPick] = useState<string>(show?.path || '');
  useEffect(() => {
    if (show) setPick(show.path);
  }, [show?.n]);
  const file = files.find((f) => f.path === pick) || files[0];
  const diff = useLoad<DiffText>(file ? `f:${file.path}|${sig}` : null, () => diffOf(file!));
  const tree = useMemo(() => fileTree(files), [files]);
  const notes = (path: string) => comments.filter((c) => c.path === path).length;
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
            </div>
            {diff.error ? (
              <div className="df-empty">{diff.error}</div>
            ) : diff.data && diff.key?.startsWith(`f:${file.path}|`) ? (
              <DiffCode path={file.path} diff={diff.data} comments={comments.filter((c) => c.path === file.path)} onAsk={onAsk} flash={show?.path === file.path ? show.line : undefined} />
            ) : (
              <div className="df-empty">Loading…</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ---------- work in no pull request ----------

function LocalPane({ ctx, task, repo, ask }: { ctx: Ctx; task: Task; repo: RepoChanges; ask: AskCrew }) {
  const w = task.worktrees.find((x) => x.folderName === repo.folderName && !x.merged);
  const send = (text: string) => void Promise.resolve(ask(task.id, text)).then(() => toast('Sent to the crew'));
  const added = repo.files.reduce((n, f) => n + f.added, 0);
  const removed = repo.files.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="prw-pane">
      <div className="prw-head">
        <div className="prw-title">
          <b>{repo.folderName}: not in a pull request yet</b>
          <div className="prw-acts">
            {!repo.inPlace && <button type="button" className="btn small prw-crew" onClick={() => send(`Open a pull request for your changes in ${repo.folderName}.`)}>Ask crew: open a PR</button>}
            {w && !w.removed && (
              <button type="button" className="iconbtn" aria-label="Open in VS Code" data-tip="Open in VS Code" onClick={() => void ctx.run(() => openCopyInEditor(task.id, w))}>
                <Icon name="code" size={16} />
              </button>
            )}
          </div>
        </div>
        <div className="prw-meta">
          <span className="prw-chip draft">{repo.inPlace ? 'In your folder' : repo.removed ? 'Copy removed' : `On this ${MAC}`}</span>
          {repo.branch && <span className="mono">{repo.branch} → {repo.baseBranch}</span>}
          <span>· {repo.files.length} file{repo.files.length === 1 ? '' : 's'}, <span className="df-add">+{added}</span> <span className="df-del">−{removed}</span></span>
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
        />
      </div>
    </div>
  );
}
