import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { PrCheck, PrComment, PrDetails, PrReview, PullRequest, RepoChanges, Task, TaskChanges } from '../shared/types';
import { prCopy, prOfTask, prStage, prStatus } from '../shared/pr-status';
import { autofixLabel, autoMergeLabel, checkCounts, reviewVerdict, took } from '../shared/pr-view';
import { api, apiFor } from './api';
import { forgetIn, getActiveRemote, onForgetProfile, scoped } from './active-remote';
import type { Ctx } from './App';
import { PR_VIEW, closeArtifact, openNow, openPrView, setArtifactMode, useOpenArtifact } from './artifact-window';
import { fitSplitWidth } from './artifact-place';
import { useEscape } from './escape';
import { copyToast, openMenuUnder, toast, toastError, type MenuItem } from './menu';
import { Icon, Text } from './ui';
import { openCopyInEditor, prLabel } from './task-prs';
import { SHOW_IN_FINDER, MAC, drag } from './platform';
import { askedOf } from './offers';
import { taskMessages, threadMsgs } from './msg-index';
import { usePendingList } from './pending-send';
import { snapNow } from './snap-now';
import { TapButton, pressTap, type Tap } from './tap';
import { ago } from './diff-view';
import { Files, Stat } from './pr-file-view';
import { spotOf, useFilesKept, usePrFiles, type FileList } from './pr-files';
import { PrTabs, PrTabsPop, type Entry, type TabsPop } from './pr-tabs';

/*
 * The PR viewer: every pull request of a task (or a bot's chat, or a group thread) beside the chat, in the artifact's
 * split, where the Work column was. Three parts, top to bottom (owner's pick, 2026-12-28, "B"):
 *   the top       ‹ Work, which brings the column back, and on the right the one button for what it needs next with a
 *                 menu for the rest. With more than one pull request, a tab each between them (pr-tabs.tsx);
 *   the words     Files, Checks, Reviews and About;
 *   the page      the open one of those four. Files comes ready from pr-files.ts, so switching files never waits.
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

/** A request to the crew member that works on it, as a tap (tap.tsx): in a task's chat, or as a thread reply to its bot. */
export type AskCrew = (taskId: string, prId: string, what: string, text: string) => Tap;

/**
 * Asking the crew from a button: a request waits two seconds with Undo, goes once, and every ask is held while one is
 * on its way. asked: what the crew was last asked and is on, so its button says so until it is done.
 */
function useAsk(ctx: Ctx, ask: AskCrew, taskId: string, id: string, working: boolean): { asked: string | null; holding: boolean; tap: (text: string, what: string) => Tap; send: (text: string, what?: string) => void } {
  const tap = (text: string, what: string) => ask(taskId, id, what, text);
  const at = tap('', '');
  const going = usePendingList().find((p) => p.chat === at.chat && !!p.key && !p.failed);
  const msgs = at.chat.startsWith('thread:') ? threadMsgs(ctx.snap.messages, at.chat.slice(7)) : taskMessages(ctx.snap.messages, taskId);
  const on = going?.key?.startsWith(`pr:${id}:`) ? going.label! : working ? askedOf(msgs, id) : undefined;
  return { asked: on || null, holding: !!going || !!on, tap, send: (text, what = 'ask') => pressTap(tap(text, what), true) };
}

const ASKED = 'Asked the crew…';

// ---------- small helpers ----------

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
  return <span className={'prw-ck ' + k.cls} role="img" aria-label={state === 'running' ? 'Running' : state}>{state === 'running' ? <i className="prw-spin" /> : <Icon name={k.icon} size={14} sw={1.9} />}</span>;
}

const hostName = (host: PullRequest['host']) => (host === 'bitbucket' ? 'Bitbucket' : 'GitHub');
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const DIFF_WRAP_KEY = 'surfers.prDiffWrap';

function useNow(on: boolean, every = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [on, every]);
  return now;
}

/**
 * Loads something when its key changes, keeping the last answer while the next one comes. kept: where answers are
 * remembered while the viewer is open, so going back to a tab shows the last one at once.
 */
function useLoad<T>(key: string | null, load: () => Promise<T>, kept?: Map<string, unknown>): { key: string | null; data?: T; error?: string; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ key: string | null; data?: T; error?: string; loading: boolean }>(() => (key && kept?.has(key) ? { key, data: kept.get(key) as T, loading: false } : { key: null, loading: false }));
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!key) return;
    let alive = true;
    setState((s) => ({ ...s, key, loading: true, ...(s.key?.split('|')[0] !== key.split('|')[0] ? { data: undefined, error: undefined } : {}) }));
    load().then(
      (data) => alive && (kept?.set(key, data), setState({ key, data, loading: false })),
      (e: Error) => alive && setState((s) => ({ ...s, key, error: e.message, loading: false })),
    );
    return () => void (alive = false);
  }, [key, n]);
  return { key: state.key, data: state.data, error: state.error, loading: state.loading, reload: () => setN((x) => x + 1) };
}

// ---------- the host ----------

/**
 * The viewer for one chat. Put it next to that chat's ArtifactWindow; it shows only while open beside this chat.
 * prs: this thread or task's pull requests (closed ones are left out here). allPrs: the project's or group's other open
 * ones, which + adds as tabs. tasks: whose work not in a pull request shows too.
 */
export function PrWorkspaceHost(props: { ctx: Ctx; chat: string; prs: PullRequest[]; allPrs?: PullRequest[]; group?: string; tasks: Task[]; ask: AskCrew }) {
  const o = useOpenArtifact();
  if (!o || o.id !== PR_VIEW || o.chat !== props.chat) return null;
  return <Workspace key={props.chat} {...props} mode={o.mode === 'full' ? 'full' : 'split'} />;
}

const SPLIT_KEY = 'surfers.prSplitW';

/** Per profile and chat, until the window closes: the tabs added with +, and the tab open last. */
const addedOf = new Map<string, string[]>();
const lastOf = new Map<string, string>();
onForgetProfile((id) => (forgetIn(addedOf, id), forgetIn(lastOf, id)));

/** How much of a pull request is read in one go from another computer, over the internet. This one's own limit is the server's. */
const FAR_MAX = 2_000_000;
/** Reads of the profile on screen now, also when they go later, and what to add to a read of every file. */
const reader = (join: '?' | '&') => {
  const profile = getActiveRemote();
  return { get: apiFor(profile), max: profile ? `${join}max=${FAR_MAX}` : '' };
};

function Workspace({ ctx, chat, prs, allPrs, group = 'this project', tasks, ask, mode }: { ctx: Ctx; chat: string; prs: PullRequest[]; allPrs?: PullRequest[]; group?: string; tasks: Task[]; ask: AskCrew; mode: 'split' | 'full' }) {
  const win = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const [wsW, setWsW] = useState(0);
  const [splitW, setSplitW] = useState<number | null>(() => {
    const n = Number(localStorage.getItem(SPLIT_KEY));
    return Number.isFinite(n) && n >= 320 ? n : null;
  });
  const [pop, setPop] = useState<TabsPop>(null);
  // Where the open pane puts its button and menu: at the end of the top row.
  const [acts, setActs] = useState<HTMLElement | null>(null);
  const [wrap, setWrap] = useState(() => localStorage.getItem(DIFF_WRAP_KEY) !== '0');
  const kept = useRef(new Map<string, unknown>()).current;
  useFilesKept();
  const toggleWrap = () => {
    localStorage.setItem(DIFF_WRAP_KEY, wrap ? '0' : '1');
    setWrap(!wrap);
  };

  useLayoutEffect(() => {
    const app = document.querySelector('.app');
    if (!app) return;
    const side = app.querySelector('.side');
    const measure = () => setWsW(Math.max(0, app.clientWidth - (side ? side.getBoundingClientRect().width : 0)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(app);
    // Closing or opening the sidebar changes the room without the window changing size.
    if (side) ro.observe(side);
    return () => ro.disconnect();
  }, []);
  // Half the room, and 600px at least: code needs it.
  const width = wsW ? fitSplitWidth(splitW ?? Math.max(600, Math.round(wsW * 0.5)), wsW) : splitW ?? 600;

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
    if (pop) return setPop(null), true;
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

  const [added, setAdded] = useState<string[]>(() => addedOf.get(scoped(chat)) || []);
  const keepAdded = (ids: string[]) => (addedOf.set(scoped(chat), ids), setAdded(ids));
  const addedPrs = added.flatMap((id) => ctx.snap.prs.find((r) => r.id === id && !prs.some((x) => x.id === id)) || []);

  const isLive = (r: PullRequest) => r.state === 'open' || r.state === 'untracked';
  const tab = (pr: PullRequest): Entry => ({ key: 'pr:' + pr.id, kind: 'pr', pr });
  const entries: Entry[] = [
    ...prs.filter(isLive).map(tab),
    ...(local.data || []).flatMap((c) => {
      const task = liveTasks.find((t) => t.id === c.taskId);
      if (!task) return [];
      return c.repos
        .filter((r) => r.files.length && !r.merged && !prs.some((p) => prOfTask(p, c.taskId) && p.folderName === r.folderName && isLive(p) && (!p.branch || !r.branch || p.branch === r.branch)))
        .map((repo): Entry => ({ key: `local:${c.taskId}:${repo.folderName}`, kind: 'local', task, repo }));
    }),
    ...addedPrs.map((pr): Entry => ({ key: 'pr:' + pr.id, kind: 'pr', pr, added: true })),
    ...prs.filter((r) => r.state === 'merged').map(tab),
  ];
  const others = (allPrs || []).filter((r) => !entries.some((x) => x.kind === 'pr' && x.pr.id === r.id));

  const wanted = useSyncExternalStore(subscribeWant, () => (want?.chat === chat ? want : null));
  // The tab you were on, unless that one is merged by now and others still need you.
  const [key, setKey] = useState<string>(() => {
    const last = entries.find((x) => x.key === lastOf.get(scoped(chat)));
    return wanted?.key || (last && !(last.kind === 'pr' && last.pr.state === 'merged' && prs.some(isLive)) ? last.key : '');
  });
  useEffect(() => {
    if (!wanted) return;
    pick(wanted.key);
    const id = wanted.key.slice(3);
    // One from outside this chat gets a tab of its own.
    if (!prs.some((r) => r.id === id) && !added.includes(id) && ctx.snap.prs.some((r) => r.id === id)) keepAdded([...added, id]);
  }, [wanted?.n]);
  const entry = entries.find((x) => x.key === key) || entries[0];

  const pick = (k: string) => {
    lastOf.set(scoped(chat), k);
    setKey(k);
  };
  const add = (id: string) => {
    if (!added.includes(id)) keepAdded([...added, id]);
    pick('pr:' + id);
  };
  const shut = (k: string) => {
    // Closing the open tab opens the one beside it.
    const at = entries.findIndex((x) => x.key === k);
    if (entry?.key === k) pick((entries[at + 1] || entries[at - 1])?.key || '');
    keepAdded(added.filter((id) => 'pr:' + id !== k));
  };

  // ⌃Tab and ⌃⇧Tab go through the tabs, like in a browser.
  const next = useRef<(back: boolean) => boolean>(() => false);
  next.current = (back) => {
    if (entries.length < 2 || !entry) return false;
    pick(entries[(entries.indexOf(entry) + (back ? entries.length - 1 : 1)) % entries.length].key);
    return true;
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && e.ctrlKey && !e.metaKey && !e.altKey && next.current(e.shiftKey)) e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const looking = local.loading && !local.data;
  const tabs = entries.length > 1;
  // A group thread has no Work column to go back to.
  const inThread = chat.startsWith('thread');
  // Both panes' menus end with what is about the viewer itself.
  const viewMenu: MenuItem[] = [
    { label: wrap ? 'Wrap long lines ✓' : 'Wrap long lines', run: toggleWrap },
    { label: mode === 'full' ? 'Exit full screen' : 'Full screen', run: () => setArtifactMode(mode === 'full' ? 'split' : 'full') },
    ...(!tabs && others.length ? [{ label: 'Open another pull request…', run: () => setPop('add') }] : []),
  ];
  const several = new Set(entries.map((x) => (x.kind === 'pr' ? x.pr.taskId : x.task.id))).size > 1;
  const panel = (
    <div ref={win} className={'aw prw ' + (mode === 'split' ? 'aw-split' : 'aw-full')} role="region" aria-label="Pull requests" tabIndex={-1} data-pane="" style={mode === 'split' ? { width } : undefined}>
      <div className={'prw-top' + (tabs ? '' : ' one')} data-tauri-drag-region={drag('deep')} ref={top}>
        {mode === 'full' ? (
          <button className="iconbtn" aria-label="Exit full screen" data-tip="Exit full screen  Esc" onClick={() => setArtifactMode('split')}>
            <Icon name="collapse" size={15} />
          </button>
        ) : (
          <button type="button" className="prw-out" aria-label={inThread ? 'Close the changes' : 'Back to Work'} data-tip="Close  Esc" onClick={() => (inThread ? closeArtifact() : ctx.openWork())}>
            <Icon name="back" size={16} />{inThread ? 'Back' : 'Work'}
          </button>
        )}
        {tabs || !entry ? <PrTabs entries={entries} entry={entry} onPick={pick} onShut={shut} others={others} onAdd={add} pop={pop} setPop={setPop} looking={looking} /> : <span className="prw-grow" />}
        <div className="prw-acts" ref={setActs} />
        {pop && <PrTabsPop key={pop} pop={pop} box={top} entries={entries} entry={entry} others={others} group={group} onPick={pick} onAdd={add} close={() => setPop(null)} />}
      </div>
      {entry ? (
        entry.kind === 'pr' ? (
          <PrPane key={entry.key} ctx={ctx} pr={entry.pr} ask={ask} task={ctx.snap.tasks.find((t) => t.id === entry.pr.taskId)} showTask={several} kept={kept} wrap={wrap} acts={acts} viewMenu={viewMenu} />
        ) : (
          <LocalPane key={entry.key} ctx={ctx} task={entry.task} repo={entry.repo} ask={ask} wrap={wrap} acts={acts} viewMenu={viewMenu} />
        )
      ) : (
        <div className="df-empty">{looking ? 'Looking at the changes…' : 'Nothing here yet. Pull requests and changes show here once the crew makes them.'}</div>
      )}
    </div>
  );

  const slot = mode === 'split' ? document.getElementById('artifact-split-slot') : null;
  return mode === 'split' && slot
    ? createPortal(
        <>
          <div className="aw-gutter" role="separator" aria-orientation="vertical" aria-label="Resize pull requests panel" onPointerDown={dragSplit} onDoubleClick={() => wsW && (setSplitW(null), localStorage.removeItem(SPLIT_KEY))} />
          {panel}
        </>,
        slot,
      )
    : createPortal(panel, document.body);
}

// ---------- one pull request ----------

type Sub = 'files' | 'checks' | 'reviews' | 'about';

/** Files, Checks, Reviews and About, with what each has to say. */
function Subs({ tab, tabs, onPick }: { tab: Sub; tabs: { id: Sub; name: string; note?: React.ReactNode; tip?: string }[]; onPick: (s: Sub) => void }) {
  return (
    <div className="prw-subs" role="tablist" aria-label="Parts of this pull request">
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} data-sub={t.id} data-tip={t.tip} className={'prw-sub' + (tab === t.id ? ' on' : '')} onClick={() => onPick(t.id)}>
          {t.name}{t.note}
        </button>
      ))}
    </div>
  );
}

const count = (n: number) => (n ? <span className="prw-sub-n">{n}</span> : null);

function PrPane({ ctx, pr, task, ask, showTask, kept, wrap, acts, viewMenu }: { ctx: Ctx; pr: PullRequest; task?: Task; ask: AskCrew; showTask: boolean; kept: Map<string, unknown>; wrap: boolean; acts: HTMLElement | null; viewMenu: MenuItem[] }) {
  const opened = pr.state === 'open';
  const details = useLoad<PrDetails>(pr.number ? `d:${pr.id}|${pr.headSha || ''}:${pr.checks}:${pr.mergeable || ''}:${pr.state}` : null, () => api<PrDetails>('GET', `/api/prs/${pr.id}/details`), kept);
  const d = details.data;
  const [liveChecks, setLiveChecks] = useState<{ prId: string; checks: PrCheck[] } | null>(null);
  const [amBusy, setAmBusy] = useState(false);
  // When the running checks were last read, and whether the latest look failed.
  const [checked, setChecked] = useState<{ at: number; failed: boolean }>({ at: 0, failed: false });
  const [pollN, setPollN] = useState(0);
  useEffect(() => {
    setLiveChecks(null);
  }, [pr.id, d?.at]);

  const owner = ctx.snap.tasks.find((t) => t.id === pr.taskId);
  const working = !!owner && (owner.busy || owner.status === 'working');
  const changedSig = (task?.worktrees || []).map((w) => (w.changed?.length || 0) + (w.branch || '')).join(',');
  const files = usePrFiles('pr:' + pr.id, `${pr.headSha || ''}:${pr.state}:${changedSig}`, working && pr.state !== 'merged', () => {
    const { get, max } = reader('?');
    return {
      list: () => get<FileList>('GET', `/api/prs/${pr.id}/changes`),
      file: (path) => get('GET', `/api/prs/${pr.id}/file?path=${encodeURIComponent(path)}`),
      all: () => get('GET', `/api/prs/${pr.id}/diffs${max}`),
    };
  });
  const list = files.list;
  const spot = spotOf('pr:' + pr.id);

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
  const [sub, setSubNow] = useState<Sub | undefined>(spot.sub as Sub | undefined);
  const setSub = (s: Sub) => ((spot.sub = s), setSubNow(s));
  const [jump, setJump] = useState<{ path: string; line?: number; n: number } | null>(null);
  const failing = d ? fails.length > 0 : pr.checks === 'fail';
  const tab: Sub = sub || (opened && failing ? 'checks' : 'files');
  const comments = d?.comments || NONE;
  const base = pr.base || list?.baseBranch || 'main';
  const behind = opened ? d?.behindBy ?? list?.behind : undefined;
  const stage = prStage(pr);
  const label = prLabel(pr);
  const { asked, holding, tap, send } = useAsk(ctx, ask, pr.taskId, pr.id, working);
  const local = opened || pr.state === 'untracked' ? prCopy(ctx.snap, pr) : undefined;
  const am = opened ? pr.autoMerge : undefined;
  const amArmed = !!am && !am.paused;
  const af = opened ? pr.autofix : undefined;
  const fixing = af?.state === 'fixing';
  const autofixOff = ctx.snap.settings?.prAutofix === false || !!pr.autofixOff;
  const hName = hostName(pr.host);
  const openHost = pr.url ? () => void ctx.openLink(pr.projectId, pr.url, 'external', true) : undefined;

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
  const setAutofix = (off: boolean) => void ctx.run(() => api<{ note: string }>('POST', `/api/prs/${pr.id}/autofix`, { off }).then((r) => toast(r.note)));

  const more = (e: React.MouseEvent<HTMLButtonElement>) => {
    const groups: MenuItem[][] = [
      pr.url
        ? [
            { label: pr.state === 'untracked' ? `Create it on ${hName}` : `Open on ${hName}`, run: openHost },
            { label: 'Open in the sandbox', run: () => ctx.openLink(pr.projectId, pr.url, 'here', true) },
            { label: 'Copy link', run: () => void copyToast(pr.url, 'Copied link') },
          ]
        : [],
      pr.branch ? [{ label: 'Copy branch name', run: () => void copyToast(pr.branch!, 'Copied branch name') }] : [],
      viewMenu,
      [{ label: 'Check now', run: () => void ctx.run(() => api('POST', '/api/prs/refresh')) }],
      opened && pr.number
        ? [
            ...(pr.draft ? [] : [amArmed ? { label: 'Cancel auto-merge', run: () => void cancelAutoMerge() } : { label: 'Merge when CI passes', run: () => void armAutoMerge() }]),
            ...(!pr.draft && (stage === 'run' || stage === 'blocked') ? [{ label: 'Ask crew: merge now', disabled: holding, run: () => send(`Merge ${label} (${pr.url}).`, 'merge') }] : []),
            pr.autofixOff ? { label: 'Turn on autofix for this PR', run: () => setAutofix(false) } : { label: 'Turn off autofix for this PR', run: () => setAutofix(true) },
          ]
        : [],
      local
        ? [{ label: 'Open in VS Code', run: () => void ctx.run(() => openCopyInEditor(local.taskId, local.copy)) }, { label: SHOW_IN_FINDER, run: () => void ctx.run(() => api('POST', `/api/tasks/${local.taskId}/copy/show`, { folder: local.copy.folderName })) }]
        : [],
      [
        { label: 'Untrack', run: () => void ctx.run(() => api('POST', `/api/prs/${pr.id}/untrack`).then(() => toast(`Stopped following ${label}`))) },
        ...(opened ? [{ label: 'Ask crew to close it', disabled: holding, run: () => send(`Close ${label} without merging (${pr.url}).`, 'close') }] : []),
      ],
    ];
    // The link and the branch name are one group; the rest are divided.
    const [links, branch, ...rest] = groups;
    openMenuUnder(e.currentTarget, [[...links, ...branch], ...rest].filter((g) => g.length).flatMap((g, i) => (i ? ['-' as const, ...g] : g)));
  };

  const askFix = (c?: PrCheck) =>
    send(c ? `The check "${c.name}" failed on ${label}. Read its log, fix it and push.` : `Checks are failing on ${label}${fails.length ? `: ${fails.map((x) => x.name).join(', ')}` : ''}. Fix them and push.`, 'fix');
  // Fix checks: a try now with the failing logs (autofix's count starts over). No copy left on this Mac: ask in words.
  const fixAsk = tap(`Checks are failing on ${label}${fails.length ? `: ${fails.map((x) => x.name).join(', ')}` : ''}. Fix them and push.`, 'fix');
  const fixTap: Tap = { ...fixAsk, chat: 'away:' + pr.taskId, away: `Fixing checks on ${label}`, run: async () => { if (!(await api<{ started: boolean }>('POST', `/api/prs/${pr.id}/fix`)).started) await fixAsk.run(); } };
  const askAnswer = (c: { user: string; body?: string; path?: string; line?: number }) =>
    send(`Answer ${c.user}'s review on ${label}${c.path ? ` (${c.path}${c.line ? ':' + c.line : ''})` : ''}: "${(c.body || '').replace(/\s+/g, ' ').slice(0, 400)}". Make the change if it's right, and reply on the pull request either way.`);

  // The one thing this pull request needs next. Everything else is in the menu.
  const main = !opened ? (
    pr.state === 'untracked' ? (
      <TapButton tap={tap(`Open the pull request for ${pr.branch || label}.`, 'open')} className="btn small prw-main" tip="Asks the crew to open this pull request" disabled={holding}>
        {asked === 'open' ? ASKED : 'Open PR'}
      </TapButton>
    ) : null
  ) : fixing ? (
    <button type="button" className="btn small quiet prw-main prw-fixing" disabled data-tip="Autofix is on it: the crew has the failing logs">
      <span className="prw-af-spin" aria-hidden /> Fixing checks…
    </button>
  ) : stage === 'fail' ? (
    <TapButton tap={fixTap} className="btn small prw-main" tip={autofixOff ? 'Sends the crew the failing logs to fix and push' : 'Sends the crew the failing logs again, and starts autofix’s count over'} disabled={holding}>
      {asked === 'fix' ? ASKED : 'Fix checks'}
    </TapButton>
  ) : stage === 'conflicts' ? (
    <TapButton tap={tap(`${label} has conflicts with ${base}. Update it from ${base}, sort out the conflicts and push.`, 'conflicts')} className="btn small prw-main" tip={`Asks the crew to fix conflicts with ${base}`} disabled={holding}>
      {asked === 'conflicts' ? ASKED : 'Fix conflicts'}
    </TapButton>
  ) : stage === 'draft' ? null : amArmed ? (
    <button type="button" className="btn small quiet prw-main prw-auto armed" disabled={amBusy} data-tip={autoMergeLabel(am!)} onClick={() => void cancelAutoMerge()}>
      {amBusy ? 'Cancelling…' : 'Cancel auto-merge'}
    </button>
  ) : pr.number && (stage === 'run' || stage === 'blocked') ? (
    <button type="button" className="btn small quiet prw-main prw-auto" disabled={amBusy} data-tip={`Enables ${hName} auto-merge, or merges from Surfers once CI passes`} onClick={() => void armAutoMerge()}>
      {amBusy ? 'Arming…' : 'Auto-merge'}
    </button>
  ) : (
    <TapButton tap={{ ...tap(`Merge ${label} (${pr.url}).`, 'merge'), stale: () => snapNow()?.prs.find((x) => x.id === pr.id)?.state !== 'open' }} className="btn small prw-main" tip="Asks the crew to merge it" disabled={holding}>
      {asked === 'merge' ? ASKED : 'Merge'}
    </TapButton>
  );

  const said = (d?.reviews.length || 0) + comments.length;
  // Who approved, or asked for changes (its count is red then).
  const verdict = reviewVerdict(d?.reviews || []);
  const checksNote = failing ? <span className="prw-sub-bad">{fails.length ? `${fails.length} failed` : 'Failed'}</span> : running || (!d && pr.checks === 'pending') ? <CheckIcon state="running" /> : checks.length || pr.checks === 'pass' ? <CheckIcon state="pass" /> : null;
  return (
    <div className="prw-pane">
      <div className="prw-bar">
        <Subs tab={tab} onPick={setSub} tabs={[
          { id: 'files', name: 'Files', note: count(list?.files.length || 0) },
          { id: 'checks', name: 'Checks', note: checksNote, tip: checks.length ? checkCounts(checks) : undefined },
          { id: 'reviews', name: 'Reviews', note: verdict.tone === 'fail' ? <span className="prw-sub-bad">{said}</span> : count(said), tip: said ? verdict.text : undefined },
          { id: 'about', name: 'About' },
        ]} />
      </div>
      {acts && createPortal(
        <>
          <button type="button" className="iconbtn" aria-label="More" aria-haspopup="menu" data-tip="More" onClick={more}><Icon name="more" size={16} /></button>
          {main}
        </>,
        acts,
      )}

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
        {tab === 'about' && (
          <About pr={pr} d={d} task={showTask ? task : undefined} checklist={task?.checklist} base={base} list={list} onLink={(u, w) => ctx.openLink(pr.projectId, u, w, true)} />
        )}
        {tab === 'checks' && (
          <Checks pr={pr} checks={checks} loading={!d && !details.error && !!pr.number} onFix={askFix} onLink={(u) => ctx.openLink(pr.projectId, u, 'external', true)} onRerun={() => details.reload()}>
            {opened && (pr.mergeable === 'conflicts' || !!behind) && (
              <Line icon="git" tone={pr.mergeable === 'conflicts' ? 'bad' : ''} text={pr.mergeable === 'conflicts' ? `Has conflicts with ${base}` : `${plural(behind!, 'commit')} behind ${base}, no conflicts`}>
                {pr.mergeable !== 'conflicts' && <button type="button" className="btn small quiet" disabled={holding} onClick={() => send(`Update ${label} from ${base} and push.`, 'update')}>{asked === 'update' ? ASKED : 'Ask crew to update'}</button>}
              </Line>
            )}
            {opened && pr.mergeable === 'blocked' && <Line icon="clock" text="Waiting for an approval" />}
            {am && <Line icon="clock" tone={am.paused ? 'bad' : ''} text={autoMergeLabel(am)}><button type="button" className="btn small quiet" disabled={amBusy} onClick={() => void cancelAutoMerge()}>Cancel</button></Line>}
            {af && <Line icon="reload" tone={af.state === 'stopped' ? 'bad' : ''} text={autofixLabel(af).text} more={autofixLabel(af).tip} />}
          </Checks>
        )}
        {tab === 'files' && (
          <Files
            files={files}
            spot={spot}
            comments={comments}
            onAsk={askAnswer}
            jump={jump}
            empty={pr.state === 'merged' ? `Merged. ${hName} has no files to show.` : 'No file changes yet.'}
            hostName={hName}
            onHost={openHost}
            noteTask={pr.state !== 'merged' && task ? task.id : undefined}
            wrap={wrap}
          />
        )}
        {tab === 'reviews' && <Reviews d={d} loading={!d && !details.error && !!pr.number} onAsk={askAnswer} onShow={(c) => (setJump({ path: c.path!, line: c.line, n: Date.now() }), setSub('files'))} />}
      </div>
    </div>
  );
}

const NONE: PrComment[] = [];

/** One quiet line with an icon in front, and a button at its end when there's something to do about it. */
function Line({ icon, tone = '', text, more, children }: { icon: string; tone?: string; text: string; more?: string; children?: React.ReactNode }) {
  return (
    <div className="prw-check-row">
      <span className={'prw-ck ' + (tone || 'quiet')}><Icon name={icon} size={14} /></span>
      <span className="prw-line">{text}{more && <span className="faint"> · {more}</span>}</span>
      {children}
    </div>
  );
}

function About({ pr, d, task, checklist = [], base, list, onLink }: { pr: PullRequest; d?: PrDetails; task?: Task; checklist?: Task['checklist']; base: string; list?: FileList; onLink: (u: string, w: 'here' | 'external') => void }) {
  const files = list?.files || [];
  return (
    <div className="prw-page prw-ov">
      <h3>{pr.title || prLabel(pr)}</h3>
      {d?.body ? <div className="prw-md"><Text text={d.body} onLink={onLink} /></div> : <p className="faint">{d ? 'No description.' : pr.number ? 'Asking…' : 'Not opened yet.'}</p>}
      <dl>
        <dt>Status</dt>
        <dd>{prStatus(pr)}{pr.number ? ` · ${prLabel(pr)}` : ''}</dd>
        {pr.branch && <BranchRow branch={pr.branch} base={base} />}
        {d?.commits !== undefined && (
          <>
            <dt>Commits</dt>
            <dd>{d.commits}{d.createdAt ? `, opened ${ago(d.createdAt)}` : ''}{d.author ? ` by ${d.author}` : ''}</dd>
          </>
        )}
        {list && <ChangesRow files={files} uncommitted={list.uncommitted} host={d?.changedFiles !== undefined && d.changedFiles !== files.length ? `${d.changedFiles} on ${hostName(pr.host)}` : undefined} />}
        {task && task.title.trim() !== (pr.title || '').trim() && (
          <>
            <dt>Task</dt>
            <dd>{task.title}</dd>
          </>
        )}
      </dl>
      {!!checklist?.length && (
        <section>
          <h4>Fixed and left <span className="faint">{checklist.filter((c) => c.done).length} of {checklist.length} done</span></h4>
          <ul className="prw-list">
            {checklist.map((c, i) => (
              <li key={i} className={c.done ? 'done' : ''}><span className="prw-ck"><Icon name={c.done ? 'check' : 'minus'} size={14} /></span>{c.text}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function BranchRow({ branch, base }: { branch: string; base: string }) {
  return (
    <>
      <dt>Branch</dt>
      <dd>
        <button type="button" className="prw-branch mono" data-tip="Copy branch name" aria-label={`Branch ${branch} into ${base}`} onClick={() => void copyToast(branch, 'Copied branch name')}>
          {branch} <span className="faint">→ {base}</span>
        </button>
      </dd>
    </>
  );
}

function ChangesRow({ files, uncommitted, host }: { files: { added: number; removed: number }[]; uncommitted?: number; host?: string }) {
  return (
    <>
      <dt>Changes</dt>
      <dd>
        {plural(files.length, 'file')} <Stat added={files.reduce((n, f) => n + f.added, 0)} removed={files.reduce((n, f) => n + f.removed, 0)} />
        {uncommitted ? <span className="faint"> · {uncommitted} not committed yet</span> : null}
        {host && <span className="faint"> · {host}</span>}
      </dd>
    </>
  );
}

function Checks({ pr, checks, loading, onFix, onLink, onRerun, children }: { pr: PullRequest; checks: PrCheck[]; loading: boolean; onFix: (c: PrCheck) => void; onLink: (u: string) => void; onRerun: () => void; children?: React.ReactNode }) {
  const order: PrCheck['state'][] = ['fail', 'running', 'queued', 'pass', 'neutral', 'skipped'];
  const sorted = [...checks].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.name.localeCompare(b.name));
  const now = useNow(checks.some((c) => c.state === 'running'));
  const [all, setAll] = useState(false);
  if (loading) return <div className="df-empty prw-late">Asking {hostName(pr.host)}…</div>;
  const live = sorted.filter((c) => c.state === 'fail' || c.state === 'running' || c.state === 'queued');
  const rest = sorted.filter((c) => !live.includes(c));
  // Something needs a look: the ones that are fine step back to one line.
  const fold = live.length > 0 && rest.length > 1;
  const apps = new Set(checks.map((c) => c.app)).size > 1;
  const row = (c: PrCheck) => <CheckRow key={c.id} pr={pr} c={c} now={now} app={apps} onFix={onFix} onLink={onLink} onRerun={onRerun} />;
  return (
    <div className="prw-page prw-checks">
      {!checks.length && <div className="prw-check-row"><span className="prw-ck quiet"><Icon name="minus" size={14} /></span><span className="prw-line">{pr.number ? 'No checks ran on the latest commit' : 'Checks run once the pull request is opened'}</span></div>}
      {live.map(row)}
      {fold && (
        <button type="button" className="prw-check-row prw-fold" aria-expanded={all} onClick={() => setAll(!all)}>
          <span className={'prw-ck ' + (rest.some((c) => c.state === 'pass') ? 'ok' : 'quiet')}><Icon name={rest.some((c) => c.state === 'pass') ? 'check' : 'minus'} size={14} sw={1.9} /></span>
          <span className="prw-line">{checkCounts(rest).replace(' · ', ', ')}</span>
          <span className={'prw-chev' + (all ? ' open' : '')}><Icon name="chev" size={14} /></span>
        </button>
      )}
      {(!fold || all) && rest.map(row)}
      {children}
    </div>
  );
}

function CheckRow({ pr, c, now, app, onFix, onLink, onRerun }: { pr: PullRequest; c: PrCheck; now: number; app: boolean; onFix: (c: PrCheck) => void; onLink: (u: string) => void; onRerun: () => void }) {
  const failed = c.state === 'fail';
  const [open, setOpen] = useState(failed);
  const [busy, setBusy] = useState(false);
  const log = useLoad<{ text: string }>(open && c.job && failed ? `log:${c.id}` : null, () => api('GET', `/api/prs/${pr.id}/checks/${c.job}/log`));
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
  const name = (
    <>
      <b>{c.name}</b>
      {app && c.app && <span className="faint"> · {c.app}</span>}
      {c.summary && <span className="faint"> · {c.summary}</span>}
    </>
  );
  return (
    <div className={'prw-check ' + c.state}>
      <div className="prw-check-row">
        <CheckIcon state={c.state} />
        {failed || c.url ? (
          <button type="button" className="prw-line" {...(failed ? { 'aria-expanded': open } : { 'data-tip': `Open on ${hostName(pr.host)}` })} onClick={() => (failed ? setOpen(!open) : onLink(c.url!))}>{name}</button>
        ) : (
          <span className="prw-line">{name}</span>
        )}
        <span className="prw-took">{c.state === 'skipped' ? 'Skipped' : took(c, now)}</span>
        {c.job && c.state !== 'running' && c.state !== 'queued' && (
          <button type="button" className={'btn small quiet' + (failed ? '' : ' prw-hv')} disabled={busy} onClick={() => void rerun()}>{busy ? 'Starting…' : 'Re-run'}</button>
        )}
      </div>
      {open && failed && (
        <div className="prw-check-more">
          {c.job && <pre className="prw-log">{log.error ? log.error : log.data ? log.data.text || 'The log is empty.' : 'Reading the log…'}</pre>}
          <div className="prw-row">
            {c.url && <button type="button" className="btn small quiet" onClick={() => onLink(c.url!)}>Full log</button>}
            {pr.state === 'open' && <button type="button" className="btn small quiet" onClick={() => onFix(c)}>Ask crew to fix it</button>}
          </div>
        </div>
      )}
    </div>
  );
}

const SAID: Record<PrReview['state'], string> = { approved: 'approved', changes: 'asked for changes', commented: 'commented', dismissed: 'review dismissed' };

function Reviews({ d, loading, onAsk, onShow }: { d?: PrDetails; loading: boolean; onAsk: (c: { user: string; body?: string; path?: string; line?: number }) => void; onShow: (c: PrComment) => void }) {
  if (loading) return <div className="df-empty prw-late">Asking for the reviews…</div>;
  if (!d || (!d.reviews.length && !d.comments.length)) return <div className="df-empty">No reviews or comments yet.</div>;
  const items: ({ k: 'r'; r: PrReview } | { k: 'c'; c: PrComment })[] = [...d.reviews.map((r) => ({ k: 'r' as const, r })), ...d.comments.map((c) => ({ k: 'c' as const, c }))].sort((a, b) => (a.k === 'r' ? a.r.at : a.c.at) - (b.k === 'r' ? b.r.at : b.c.at));
  return (
    <div className="prw-page prw-reviews">
      {items.map((x) =>
        x.k === 'r' ? (
          <div key={'r' + x.r.id} className="prw-review">
            <div className="prw-review-h"><b>{x.r.user}</b> <span className={'prw-rv ' + x.r.state}>{SAID[x.r.state]}</span> <span className="faint">· {ago(x.r.at)}</span></div>
            {x.r.body && <div className="prw-review-b">{x.r.body}</div>}
            {x.r.state === 'changes' && <div className="prw-row"><button type="button" className="btn small quiet" onClick={() => onAsk(x.r)}>Ask crew to answer</button></div>}
          </div>
        ) : (
          <div key={'c' + x.c.id} className="prw-review">
            <div className="prw-review-h">
              <b>{x.c.user}</b>{' '}
              <span className="faint" title={x.c.path}>{x.c.path ? `on ${x.c.path.split('/').pop()}${x.c.line ? `, line ${x.c.line}` : ''}` : 'commented'} · {ago(x.c.at)}</span>
            </div>
            <div className="prw-review-b">{x.c.body}</div>
            <div className="prw-row">
              <button type="button" className="btn small quiet" onClick={() => onAsk(x.c)}>Ask crew to answer</button>
              {x.c.path && <button type="button" className="btn small quiet" onClick={() => onShow(x.c)}>Show in file</button>}
            </div>
          </div>
        ),
      )}
    </div>
  );
}

// ---------- work in no pull request ----------

function LocalPane({ ctx, task, repo, ask, wrap, acts, viewMenu }: { ctx: Ctx; task: Task; repo: RepoChanges; ask: AskCrew; wrap: boolean; acts: HTMLElement | null; viewMenu: MenuItem[] }) {
  const w = task.worktrees.find((x) => x.folderName === repo.folderName && !x.merged);
  const working = !!task.busy || task.status === 'working';
  const { asked, holding, tap } = useAsk(ctx, ask, task.id, 'new-' + task.id, working);
  const key = `task:${task.id}:${encodeURIComponent(repo.folderName)}`;
  const at = `/api/tasks/${task.id}/changes`;
  const files = usePrFiles(key, `${w?.branch || ''}:${w?.changed?.length || 0}:${w?.removed ? 1 : 0}`, working, () => {
    const { get, max } = reader('&');
    return {
      list: async () => (await get<TaskChanges>('GET', at)).repos.find((r) => r.folderName === repo.folderName) || { ...repo, files: [] },
      file: (path) => get('GET', `${at}/file?folder=${encodeURIComponent(repo.folderName)}&path=${encodeURIComponent(path)}`),
      all: () => get('GET', `${at}/diffs?folder=${encodeURIComponent(repo.folderName)}${max}`),
    };
  });
  const spot = spotOf(key);
  const [tab, setTabNow] = useState<Sub>((spot.sub as Sub) || 'files');
  const setTab = (s: Sub) => ((spot.sub = s), setTabNow(s));
  const list = files.list;
  const more = (e: React.MouseEvent<HTMLButtonElement>) =>
    openMenuUnder(e.currentTarget, [
      ...(repo.branch ? [{ label: 'Copy branch name', run: () => void copyToast(repo.branch!, 'Copied branch name') }] : []),
      ...viewMenu,
      ...(w && !w.removed ? ['-' as const, { label: 'Open in VS Code', run: () => void ctx.run(() => openCopyInEditor(task.id, w)) }, { label: SHOW_IN_FINDER, run: () => void ctx.run(() => api('POST', `/api/tasks/${task.id}/copy/show`, { folder: w.folderName })) }] : []),
    ]);
  const now = list || repo;
  return (
    <div className="prw-pane">
      <div className="prw-bar">
        <Subs tab={tab} onPick={setTab} tabs={[{ id: 'files', name: 'Files', note: count(now.files.length) }, { id: 'about', name: 'About' }]} />
      </div>
      {acts && createPortal(
        <>
          <button type="button" className="iconbtn" aria-label="More" aria-haspopup="menu" data-tip="More" onClick={more}><Icon name="more" size={16} /></button>
          {!repo.inPlace && (
            <TapButton tap={tap(`Open a pull request for your changes in ${repo.folderName}.`, 'open')} className="btn small prw-main" tip="Asks the crew to open a pull request" disabled={holding}>
              {asked === 'open' ? ASKED : 'Open PR'}
            </TapButton>
          )}
        </>,
        acts,
      )}
      <div className="prw-body">
        {tab === 'files' ? (
          <Files files={files} spot={spot} comments={NONE} empty="No file changes yet." noteTask={task.id} wrap={wrap} />
        ) : (
          <div className="prw-page prw-ov">
            <h3>{task.title}</h3>
            <p className="faint">{repo.inPlace ? 'In your folder, not in a pull request.' : repo.removed ? 'Not in a pull request. Its copy is removed; the branch is still here.' : `In its copy on this ${MAC}, not in a pull request yet.`}</p>
            <dl>
              {repo.branch && <BranchRow branch={repo.branch} base={repo.baseBranch} />}
              <ChangesRow files={now.files} uncommitted={now.uncommitted} />
              {!!now.behind && (
                <>
                  <dt>Behind</dt>
                  <dd>{plural(now.behind, 'commit')} behind {repo.baseBranch}{now.behindOverlap?.length ? `, ${now.behindOverlap.length} of the same files` : ''}</dd>
                </>
              )}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
