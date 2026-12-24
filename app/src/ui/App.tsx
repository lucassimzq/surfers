import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { knowPrs } from './pr-link';
import { createPortal } from 'react-dom';
import type { AccountsView, Group, Project, RemoteAccountView, Snapshot, Task } from '../shared/types';
import { agentLabel } from '../shared/types';
import { replyText } from '../shared/reply-text';
import { projectRunning } from '../shared/task-meta';
import { showInSidebar } from '../shared/active-chats';
import { api, followState, getActiveRemote, isAborted, localApi, setActiveRemote, subscribe, subscribeRemote, token, type ApiError } from './api';
import { openQuestionKeys, settleAnswers } from './pending-answer';
import { escapeTaken } from './escape';
import { Badge, Icon, JobMark, RowPin, when } from './ui';
import { AppAvatar, ProjectAvatar } from './avatar';
import { Chat, TaskPanel, deleteTask, editNext, taskMenu, useMinute } from './views';
import { MenuHost, confirmFirst, onMenu, openMenu, setToaster, withUndo, type MenuItem, type ToastOpts } from './menu';
import { DeleteGroupDialog, NewBot, NewGroup } from './dialogs';
import { GroupMain, GroupRow, unreadIn } from './groups';
import { ConnectHost, resetAgentsForAccount } from './agents';
import { ConnLost, SideDock } from './side-dock';
import { UpdateButton } from './update-card';
import { Palette, flashMessage } from './palette';
import { FindBar } from './find';
import type { SettingsSection } from './settings';
import { ComputerPane } from './pane';
import { Head, SidePanel, panelPlace, panelTabs, type PanelTab } from './frame';
import { closeArtifact, useOpenArtifact } from './artifact-window';
import { useLiquid } from './liquid';
import { D, EASE, reduced, useExiting, usePresence } from './motion';
import { LatestList } from './latest-list';
import { heldOrder, latestFirst } from '../shared/order';
import { RESOLVED_SHOWN, SPACES, SPACE_LABEL, projectJobs, resolvedJobs, spaceOf, type Space } from '../shared/spaces';
import { recall, remember } from './storage';
import { Foam, PaddleOut } from './surf';
import { ApproveHost, Motto, SignInScreen, SignInSheet, gated, useRelay } from './sign-in';
import { AccountSwitcher, AddRemoteAccountDialog, RemoteOfflineScreen, localAccountLabel, resolveRemoteStatus, useRemoteAccounts, type RemoteLoadError } from './remote-accounts';
import { SetupRing, SetupScreen } from './setup';
import { showSetupScreen } from '../shared/setup';
import { chatSeesTasks, leadUnread, rowTasksUnread, taskNew } from '../shared/unread';
import { chatShape, plainTask } from '../shared/crew-chat';
import { threadStatus, usingComputer } from '../shared/groups';
import { useComputerExpiry } from './threads';
import { leadMessages, taskMessages } from './msg-index';
import { perList } from './per-list';
import { keepSnap } from './snap-now';
import { settleSends } from './pending-send';
import { flushTaps } from './tap';
import { focusOpenBox } from './box-focus';
import { lazyScreen, preloadScreens } from './lazy-screen';
import { leadScope, taskScope, useScopedCtx } from './scoped-ctx';
import { MAC, cmd, keys as shortcut, SHOW_IN_FINDER, drag, altGr } from './platform';
import { FileViewer, chatFileSource, viewsInApp, type FileSource, type ViewFile } from './file-viewer';
import { isOwnServerUrl } from '../shared/links';

// Rare screens in their own files, fetched just after the first paint (lazy-screen.tsx, M16).
const Memory = lazyScreen(() => import('./memory').then((m) => m.Memory));
const Settings = lazyScreen(() => import('./settings').then((m) => m.Settings));
const Inspector = lazyScreen(() => import('./inspector').then((m) => m.Inspector));
const SkillsView = lazyScreen(() => import('./skills').then((m) => m.SkillsView));

export type View = 'chat' | 'memory' | 'skills' | 'settings';

export interface Ctx {
  snap: Snapshot;
  acc: AccountsView;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
  refreshAcc: () => Promise<void>;
  /** steps: open a plain chat's task anyway (its right-click 'Show the steps'); otherwise its crew's chat opens. */
  openTask: (id: string | null, opts?: { computer?: boolean; steps?: boolean }) => void;
  /** Show the project's sandbox in the side panel's Computer tab. An open task stays open. */
  openBrowser: () => void;
  /** Opens a link from a reply in the project's sandbox, or in your own browser. From a task's reply, the task stays open. */
  openLink: (projectId: string, url: string, where?: 'here' | 'external', fromTask?: boolean) => void;
  /** Opens a local file/path link from a reply (in the file viewer, in another app, or in Finder). */
  openFile: (opts: { projectId?: string; taskId?: string; groupId?: string; href: string; action?: 'view' | 'open' | 'reveal' }) => void;
  /** Opens Settings, at a section if given. */
  openSettings: (section?: SettingsSection) => void;
  /** Shows the project's Memory, with one note open to edit when given. */
  openMemory: (editNoteId?: string) => void;
  /** The open project's settings (its AI, model and effort, folders…), in the side panel's Details. */
  openProjectSettings: () => void;
  /** Back to the chat, for example after "Ask about this" filled in the message box. */
  openChat: () => void;
  /** Developer mode: the raw requests of one recorded turn. */
  openInspector: (projectId: string, rec: string) => void;
  /** The active remote account when viewing another computer's Surfers, or null when on this computer. */
  remoteAccount?: RemoteAccountView | null;
  /** Switches between this computer (null) and a remote account by id. */
  switchAccount?: (id: string | null) => void;
  taskId: string | null;
}

/** Every function on Ctx, for the window's stable copy of it. */
const CTX_ACTIONS = ['run', 'refreshAcc', 'openTask', 'openBrowser', 'openLink', 'openFile', 'openSettings', 'openMemory', 'openProjectSettings', 'openChat', 'openInspector', 'switchAccount'] as const satisfies readonly (keyof Ctx)[];

/**
 * Accounts until /api/accounts answers (it waits on the Keychain and a GitHub call). The window draws as soon as the
 * state is there; what reads these shows nothing extra meanwhile (no Images row, no developer tools). Dialogs open at
 * once with these and fill in when the answer comes; one that fails is asked again (see the effect before accNow).
 */
const ACC_PENDING: AccountsView = {
  github: { set: false, gh: false },
  openai: { via: 'none', chatgpt: false, key: false, codex: { state: 'missing' } },
  imageMakers: { makers: [] },
  bitbucket: { set: false },
  claude: { set: false, via: 'claude-code' },
  canPickFolder: false,
  engine: 'sdk',
  inApp: false,
  devTools: false,
  images: false,
};

const EMPTY_SNAP: Snapshot = {
  projects: [],
  tasks: [],
  messages: [],
  notes: [],
  memoryFiles: [],
  groups: [],
  threads: [],
  prs: [],
  workflows: [],
  routines: [],
  mcpServers: [],
  jobs: [],
  usage: {},
  settings: {},
};

const OPENED_KEY = 'surfers-opened';
const SIDE_W_KEY = 'surfers-side-w';
const SIDE_FOLD_KEY = 'surfers-side-collapsed';
// The sidebar is one column (owner's pick, 2026-12-22): its top row holds the traffic lights, the button that closes it,
// the Crews and Projects switch, Search and New, 8px apart and 8px from the edge, which is exactly SIDE_MIN_W. Closed, it
// is gone and only that button stays, beside the lights (owner, 2026-12-22: the folded rail was an almost empty strip).
const SIDE_MIN_W = 302;
const SIDE_DEFAULT_W = SIDE_MIN_W;
const SIDE_MAX_W = 404;
// Dragging the sidebar narrower than this closes it.
const SIDE_SNAP_CLOSE = 190;
const SPACE_KEY = 'surfers-space';
const SPACE_LAST_KEY = 'surfers-space-last';
const FOLDED_KEY = 'surfers-projects-folded';

/** What was open last in Crews and in Projects, so the rail brings you back to it. */
type SpaceLast = Partial<Record<Space, { gid?: string; pid?: string; open?: string | null }>>;
function readJson<T>(key: string, empty: T): T {
  try {
    const v = JSON.parse(recall(key) || 'null');
    return v && typeof v === 'object' ? (v as T) : empty;
  } catch {
    return empty;
  }
}

function clampSideW(w: number): number {
  return Math.max(SIDE_MIN_W, Math.min(SIDE_MAX_W, Math.round(w)));
}

function openedOnMac(): Record<string, string> {
  try {
    const v = JSON.parse(recall(OPENED_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [acc, setAcc] = useState<AccountsView | null>(null);
  // Links to pull requests anywhere in the window take their colour from here.
  useLayoutEffect(() => knowPrs(snap), [snap?.prs, snap?.settings?.mergedPrs]);
  const [pid, setPid] = useState<string | null>(recall('surfers-project'));
  // A group open in the sheet instead of a bot, and the thread open in it (null: its list of threads).
  const [gid, setGid] = useState<string | null>(recall('surfers-group'));
  // The thread open in each group and the task open in each bot, so coming back to one opens it as you left it.
  const opened = useRef<Record<string, string>>(openedOnMac());
  const [threadId, setThreadId] = useState<string | null>(() => (gid && opened.current[gid]) || null);
  // What fills the sheet besides the chat: Memory or Skills, opened from the side panel.
  const [view, setView] = useState<Exclude<View, 'settings'>>('chat');
  const [taskId, setTaskId] = useState<string | null>(() => (!gid && pid && opened.current[pid]) || null);
  // Task panel showing its crew's computer screen (holds the taskId it was opened for, mirroring GroupMain).
  const [taskComputerFor, setTaskComputerFor] = useState<string | null>(null);
  // The sandbox lives in the side panel's Computer tab; Open large shows it in the chat's place.
  const [browser, setBrowser] = useState(false);
  // The side panel: open or closed and its tab, kept for the window rather than per chat.
  const [panel, setPanel] = useState<{ open: boolean; tab: PanelTab }>(() => ({ open: recall('surfers-panel') === 'open', tab: panelPlace(recall('surfers-panel-tab')) }));
  // Group Details side panel on the right (Model 1): mutually exclusive with an open thread or split artifact.
  const [groupPanelOpen, setGroupPanelOpen] = useState(false);
  // The sidebar: drag its edge to resize it (302–404px); drag it under 190px, press its button or ⌘\ to close it.
  const appRef = useRef<HTMLDivElement>(null);
  // The sidebar list's scroll bar width, as --sbw on the list's column: its two blocks (Pinned and the list) give that room
  // up from the column's right padding (styles.css), so their rows line up whether or not either one scrolls.
  const sideSbw = useCallback((el: HTMLDivElement | null) => {
    if (el?.parentElement) el.parentElement.style.setProperty('--sbw', `${el.offsetWidth - el.clientWidth}px`);
  }, []);
  const [sideW, setSideW] = useState<number>(() => {
    const saved = Number(recall(SIDE_W_KEY));
    return saved > 0 ? clampSideW(saved) : SIDE_DEFAULT_W;
  });
  const [sideCollapsed, setSideCollapsed] = useState<boolean>(() => recall(SIDE_FOLD_KEY) === '1');
  const [sideDragging, setSideDragging] = useState(false);
  // Crews or Projects, picked on the rail. It follows whatever opens, so a search hit or a notification lands in the
  // right list; what was open last in each is kept, so the rail brings you back to it. That memory is per account
  // (this computer's is kept for the next launch; another computer's lasts while the window is open).
  const [space, setSpace] = useState<Space>(() => (recall(SPACE_KEY) === 'projects' ? 'projects' : 'crews'));
  const spaceLast = useRef<Record<string, SpaceLast>>({ local: readJson<SpaceLast>(SPACE_LAST_KEY, {}) });
  // Projects whose jobs you folded away, and the ones whose resolved jobs you opened ('all' once you asked for every one).
  const [folded, setFolded] = useState<string[]>(() => {
    const v = readJson<string[]>(FOLDED_KEY, []);
    return Array.isArray(v) ? v : [];
  });
  const [resolvedOpen, setResolvedOpen] = useState<Record<string, 'some' | 'all'>>({});
  useEffect(() => {
    remember(SPACE_KEY, space === 'crews' ? null : space);
  }, [space]);
  useEffect(() => {
    remember(FOLDED_KEY, folded.length ? JSON.stringify(folded) : null);
  }, [folded]);
  const [sideSnapZone, setSideSnapZone] = useState(false);
  useEffect(() => {
    remember(SIDE_W_KEY, sideW === SIDE_DEFAULT_W ? null : String(sideW));
  }, [sideW]);
  // Closed for good, or for now while a drag is past the point where letting go closes it.
  const sideClosed = sideDragging ? sideSnapZone : sideCollapsed;
  // A full screen artifact or PR fills the chat area only, so it starts where the sidebar ends. The class makes room for
  // the sidebar's button in the leftmost header (styles.css).
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--side-x', (sideCollapsed ? 0 : sideW) + 'px');
  }, [sideCollapsed, sideW]);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('side-closed', sideClosed);
    return () => document.documentElement.classList.remove('side-closed');
  }, [sideClosed]);
  useEffect(() => {
    remember(SIDE_FOLD_KEY, sideCollapsed ? '1' : null);
  }, [sideCollapsed]);
  useEffect(() => {
    document.body.classList.toggle('col-resizing', sideDragging);
    return () => document.body.classList.remove('col-resizing');
  }, [sideDragging]);
  const startSideResize = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const appEl = appRef.current;
      if (!appEl) return;
      e.preventDefault();
      const startX = e.clientX;
      let shut = false;
      let nextW = sideW;
      setSideDragging(true);
      // The width goes on the sidebar itself and the side panels (the only things that read it) while you drag, not
      // on the whole window: every element in the window would be restyled on each move (5 ms a step, against 0.8).
      const sized = [...appEl.querySelectorAll<HTMLElement>('.side, .panel')];
      const onMove = (ev: PointerEvent) => {
        const raw = sideW + (ev.clientX - startX);
        shut = raw < SIDE_SNAP_CLOSE;
        setSideSnapZone(shut);
        if (!shut) nextW = clampSideW(raw);
        sized.forEach((el) => el.style.setProperty('--side-w', (shut ? 0 : nextW) + 'px'));
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        // The window's own width takes over again, set from the state below before the next paint.
        sized.forEach((el) => el.style.removeProperty('--side-w'));
        setSideDragging(false);
        setSideSnapZone(false);
        // Closed by the drag, it opens again at the width it had before.
        if (shut) setSideCollapsed(true);
        else setSideW(nextW);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [sideW],
  );
  const openArt = useOpenArtifact();
  const artMode = openArt?.mode ?? null;
  useEffect(() => {
    if (artMode === 'split') {
      setPanel((p) => (p.open ? { ...p, open: false } : p));
      setGroupPanelOpen(false);
    }
  }, [artMode]);
  useEffect(() => {
    remember('surfers-panel', panel.open ? 'open' : 'closed');
    remember('surfers-panel-tab', panel.tab);
  }, [panel]);
  // A memory file picked in the panel, for Memory to open; and the one it has open, for the panel to mark.
  const [memWant, setMemWant] = useState<{ id: string; n: number } | undefined>(undefined);
  const [memOpen, setMemOpen] = useState('');
  // A skill picked in the panel, for SkillsView to open.
  const [skillWant, setSkillWant] = useState<{ id: string; n: number } | undefined>(undefined);
  const [skillOpen, setSkillOpen] = useState('');
  const [modal, setModal] = useState<null | 'newbot' | 'newgroup' | 'groupsettings' | 'deletegroup' | 'settings' | 'inspect'>(null);
  const [deleteTarget, setDeleteTarget] = useState<Group | null>(null);
  const [inspecting, setInspecting] = useState<{ projectId: string; rec: string } | null>(null);
  const [setSec, setSetSec] = useState<SettingsSection>('models');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [down, setDown] = useState(false);
  // Why the first state never came, for the start screen: toasts aren't drawn there.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  // Your Surfers account: the welcome covers the window until this Mac is signed in (sign-in.tsx).
  const [relayView, setRelayView, relayError] = useRelay();
  const [remoteAccounts, refreshRemoteAccounts, upsertRemoteAccount] = useRemoteAccounts();
  const [activeRemoteId, setActiveRemoteId] = useState<string | null>(null);
  const [remoteOffline, setRemoteOffline] = useState(false);
  const [remoteErr, setRemoteErr] = useState<RemoteLoadError | null>(null);
  const [addRemoteOpen, setAddRemoteOpen] = useState(false);
  const localStats = useRef({ needs: 0, working: 0 });
  const localCache = useRef<{ snap: Snapshot | null; acc: AccountsView | null }>({ snap: null, acc: null });
  const activeRemote = activeRemoteId ? remoteAccounts.find((a) => a.id === activeRemoteId) || null : null;
  const [signSheet, setSignSheet] = useState(false);
  const closeSignSheet = useCallback(() => setSignSheet(false), []);
  useEffect(() => {
    // Over Settings when opened from Accounts, so you land back where you were once you're in.
    const open = () => setSignSheet(true);
    const openAddRemote = () => setAddRemoteOpen(true);
    window.addEventListener('surfers-sign-in', open);
    window.addEventListener('surfers-add-remote', openAddRemote);
    return () => {
      window.removeEventListener('surfers-sign-in', open);
      window.removeEventListener('surfers-add-remote', openAddRemote);
    };
  }, []);
  const toastId = useRef(0);

  // Toasts stack (at most three), leave on their own after a while, and fade out before they go.
  // They live in a ref too, so leaving can run a toast's `gone` exactly once (an Undo toast commits then).
  const list = useRef<Toast[]>([]);
  const timers = useRef(new Map<number, number>());
  const sync = () => setToasts([...list.current]);
  const dismiss = useCallback((id?: number, only?: (t: Toast) => boolean) => {
    const hit = list.current.filter((t) => !t.leaving && (id === undefined || t.id === id) && (!only || only(t)));
    if (!hit.length) return;
    const ids = new Set(hit.map((t) => t.id));
    list.current = list.current.map((t) => (ids.has(t.id) ? { ...t, leaving: true } : t));
    sync();
    for (const t of hit) {
      window.clearTimeout(timers.current.get(t.id));
      timers.current.delete(t.id);
      t.gone?.();
    }
    window.setTimeout(() => {
      list.current = list.current.filter((t) => !ids.has(t.id));
      sync();
    }, 140);
  }, []);
  const arm = useCallback((id: number, ms: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.set(id, window.setTimeout(() => dismiss(id), ms));
  }, [dismiss]);
  const pause = useCallback((id: number) => window.clearTimeout(timers.current.get(id)), []);
  const showToast = useCallback((text: string, o: ToastOpts = {}) => {
    const id = ++toastId.current;
    // The same message again replaces the old one, unless either can be undone.
    for (const t of list.current) if (!t.leaving && t.text === text && !t.undo && !o.undo) dismiss(t.id);
    list.current = [...list.current, { id, text, ...o }];
    const live = list.current.filter((t) => !t.leaving);
    for (const t of live.slice(0, Math.max(0, live.length - 3))) dismiss(t.id);
    sync();
    // A failure stays until it is closed: six seconds is too short to read what went wrong.
    if (!o.error) arm(id, 6000);
    return id;
  }, [dismiss, arm]);
  useEffect(() => setToaster({ show: showToast, close: (id) => dismiss(id) }), [showToast, dismiss]);
  // Leaving the app settles every Undo toast still showing.
  useEffect(() => {
    const away = () => dismiss();
    window.addEventListener('pagehide', away);
    return () => window.removeEventListener('pagehide', away);
  }, [dismiss]);

  // Only what changed comes from the server, and whatever didn't change keeps its object (api.ts followState, M01).
  const toastRef = useRef(showToast);
  toastRef.current = showToast;
  const refreshRemoteRef = useRef(refreshRemoteAccounts);
  refreshRemoteRef.current = refreshRemoteAccounts;
  const feed = useMemo(() => {
    let first = true;
    return followState(
      (next) => {
        if (first) (first = false), preloadScreens();
        if (!getActiveRemote()) localCache.current.snap = next;
        settleAnswers(openQuestionKeys(next));
        keepSnap(next);
        setSnap(next);
        setLoadErr(null);
        setRemoteOffline(false);
        setRemoteErr(null);
      },
      (e) => {
        if (isAborted(e)) return;
        if (getActiveRemote()) {
          const b = (e as ApiError)?.body;
          if (b?.waiting) {
            void refreshRemoteRef.current();
            return;
          }
          if (b?.tooOld) {
            setRemoteErr({ message: e.message, tooOld: true });
            return;
          }
          if (b?.offline) {
            setRemoteOffline(true);
            return;
          }
          setRemoteErr({ message: e.message, timeout: !!b?.timeout, maybeOldVersion: !!b?.maybeOldVersion });
          return;
        }
        setLoadErr(e.message);
        toastRef.current(e.message, { error: true });
      },
    );
  }, []);
  // Started here and stopped in the cleanup, so it starts again when React runs the effect again (StrictMode in dev).
  useEffect(() => {
    feed.start();
    return () => feed.stop();
  }, [feed]);
  const refresh = feed.now;
  const refreshAcc = useCallback(async () => {
    if (getActiveRemote()) return;
    const next = await localApi<AccountsView>('GET', '/api/accounts');
    localCache.current.acc = next;
    if (!getActiveRemote()) setAcc(next);
  }, []);

  const switchAccount = useCallback(
    (nextId: string | null) => {
      if (nextId === activeRemoteId) return;
      // What you tapped here goes to the computer you tapped it on.
      flushTaps();
      // Abort any hung remote proxy calls synchronously before touching React state, freeing browser connections at once.
      setActiveRemote(nextId);
      setActiveRemoteId(nextId);
      setRemoteOffline(false);
      setRemoteErr(null);
      setLoadErr(null);
      if (!nextId) {
        // Restore this computer's last snapshot synchronously so switching back to local never shows a loading screen.
        if (localCache.current.snap) {
          keepSnap(localCache.current.snap);
          setSnap(localCache.current.snap);
        }
        if (localCache.current.acc) setAcc(localCache.current.acc);
      } else {
        setSnap(null);
        setAcc(localCache.current.acc ? { ...ACC_PENDING, inApp: localCache.current.acc.inApp } : null);
      }
      setPid(nextId ? null : recall('surfers-project'));
      setGid(nextId ? null : recall('surfers-group'));
      setTaskId(null);
      setThreadId(null);
      setView('chat');
      setBrowser(false);
      setModal(null);
      setPanel((p) => (p.open ? { ...p, open: false } : p));
      setGroupPanelOpen(false);
      closeArtifact();
      feed.reset();
      resetAgentsForAccount(!nextId);
      if (!nextId) {
        feed.poke();
        refreshAcc().catch(() => {});
      }
    },
    [activeRemoteId, feed, refreshAcc],
  );

  // If the active remote account was removed or revoked from the home computer, switch cleanly back to local.
  useEffect(() => {
    if (activeRemoteId && !remoteAccounts.some((a) => a.id === activeRemoteId)) {
      switchAccount(null);
      showToast('Disconnected from remote account');
    }
  }, [activeRemoteId, remoteAccounts, switchAccount, showToast]);

  const remoteStatus = activeRemote ? resolveRemoteStatus(activeRemote, { hasSnap: !!snap, offline: remoteOffline, err: remoteErr }) : null;
  const remoteReadyKey =
    activeRemote && !activeRemote.waiting && !activeRemote.refused && activeRemote.host?.online && !activeRemote.host?.tooOld
      ? `${activeRemote.id}:${activeRemote.host.id}`
      : '';

  // Subscribe to the active remote account's E2E event stream while viewing it.
  useEffect(() => {
    if (!token || !activeRemoteId) return;
    setActiveRemote(activeRemoteId);
    const stop = subscribeRemote(
      activeRemoteId,
      () => {
        setRemoteOffline(false);
        setRemoteErr(null);
        feed.poke();
      },
      (off) => setRemoteOffline(off),
    );
    return () => {
      stop();
    };
  }, [activeRemoteId, feed]);

  // Fetch remote state & agents once the selected remote account is allowed and its host is online (and not too old).
  useEffect(() => {
    if (!token || !remoteReadyKey) return;
    setRemoteOffline(false);
    setRemoteErr(null);
    feed.poke();
    resetAgentsForAccount(true);
  }, [remoteReadyKey, feed]);

  // Safety guard so remote loading can never spin forever even if a transport request fails to settle.
  useEffect(() => {
    if (remoteStatus !== 'loading' || !activeRemote) return;
    const hostName = activeRemote.host?.name || activeRemote.label;
    const maybeOld = !activeRemote.host?.appVersion;
    const t = window.setTimeout(() => {
      setRemoteErr((prev) => prev || { message: `${hostName} did not answer in time.`, timeout: true, maybeOldVersion: maybeOld });
    }, 18_000);
    return () => clearTimeout(t);
  }, [remoteStatus, activeRemote?.id, activeRemote?.host?.id, activeRemote?.host?.name, activeRemote?.host?.appVersion, activeRemote?.label]);

  // Track local needs/working counts while on local so the switcher shows them when viewing a remote account.
  useEffect(() => {
    if (activeRemoteId || !snap) return;
    let working = 0;
    let needs = 0;
    for (const t of snap.tasks) {
      if (t.status === 'working') working++;
      else if (t.status === 'needs') needs++;
    }
    for (const p of snap.projects) if (p.leadBusy) working++;
    for (const m of snap.messages) if ((m.role === 'form' && m.form?.status === 'open') || m.blocked) needs++;
    localStats.current = { needs, working };
  }, [activeRemoteId, snap]);

  useEffect(() => {
    if (!token) return;
    // A slow or failed answer is asked again later (the effect below), not a page error.
    refreshAcc().catch(() => {});
    // Every "changed" (and the stream's first message, when it opens or opens again) asks for what changed since
    // the window's cursor; a burst while a request is out is one more request. Coming back to the window checks too,
    // in case a message was missed while it slept. The window doesn't wait for accounts.
    const look = () => document.visibilityState === 'visible' && feed.poke();
    document.addEventListener('visibilitychange', look);
    const stop = subscribe(feed.poke, setDown);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', look);
    };
  }, [feed, refreshAcc]);

  const [viewingFile, setViewingFile] = useState<{ source: FileSource; file: ViewFile; projectId?: string } | null>(null);
  // In the Mac window, links meant for a new tab open in the default browser instead.
  const inApp = !!acc?.inApp;
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[target="_blank"]') as HTMLAnchorElement | null;
      if (!a) return;
      const raw = a.getAttribute('href')?.trim() || '';
      // Never open empty, relative, non-web, or Surfers-origin links in an external browser (they would hit the auth gate).
      if (!raw || !/^https?:\/\//i.test(raw) || isOwnServerUrl(a.href, window.location.origin)) {
        e.preventDefault();
        return;
      }
      if (!inApp) return;
      e.preventDefault();
      localApi('POST', '/api/open', { url: a.href }).catch(() => {});
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [inApp]);

  const run = useCallback(async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      dismiss(undefined, (t) => !!t.error);
      return true;
    } catch (e) {
      showToast((e as Error).message, { error: true });
      return false;
    }
  }, [dismiss, showToast]);

  const projects = snap?.projects || [];
  const groups = snap?.groups || [];
  // Whether a crew member has a row: its own chat read from the message index, not the whole list per crew member.
  const inSidebar = (p: Project, open: string | null | undefined) => !!snap && showInSidebar(p, { groups: snap.groups, tasks: snap.tasks, messages: leadMessages(snap.messages, p.id) }, open);
  const visibleDefault = snap ? projects.filter((p) => inSidebar(p, null)) : projects;
  const group = gid ? groups.find((g) => g.id === gid) || null : null;
  // With nothing picked (first launch, or the open one was deleted), the first one in the list you are looking at.
  const project = projects.find((p) => p.id === pid) || visibleDefault.find((p) => spaceOf(p) === space) || visibleDefault[0] || (!groups.length ? projects[0] : null) || null;
  useEffect(() => {
    if (!snap) return;
    // If no group is open and no direct chat is visible/selected, land on the first group rather than a hidden group-only crew member.
    if (!group && !project && groups.length > 0) {
      setGid(groups[0].id);
      remember('surfers-group', groups[0].id);
      return;
    }
    if (project && project.id !== pid) setPid(project.id);
  }, [snap, group, project, pid, groups]);

  // Without a thread, a group opens the thread you had open in it last.
  const pickGroup = (g: Group, th?: string | null) => {
    setGid(g.id);
    remember('surfers-group', g.id);
    setThreadId(th === undefined ? opened.current[g.id] || null : th);
    setGroupPanelOpen(false);
    setTaskId(null);
    setTaskComputerFor(null);
    setView('chat');
    setBrowser(false);
  };
  const pick = (p: Project, atTaskId?: string | null) => {
    if (p.id !== pid) setNewSince(null);
    setGid(null);
    remember('surfers-group', '');
    setGroupPanelOpen(false);
    setPid(p.id);
    remember('surfers-project', p.id);
    // A crew's name means its chat: coming from elsewhere lands there, not in the task you last had open (its row in
    // the sidebar is one click away). Staying in the same crew keeps the open task unless one (or null) was asked for.
    // A plain chat (a crew with no repo) has no task to open.
    const here = !gid && pid === p.id ? taskId : null;
    setTaskId(chatShape(p) === 'plain' ? null : atTaskId === undefined ? here : atTaskId);
    setTaskComputerFor(null);
    setView('chat');
    setBrowser(false);
    setMemWant(undefined);
  };
  const toggleGroupPanel = () => {
    setGroupPanelOpen((open) => {
      if (!open) {
        setThreadId(null);
        if (artMode === 'split') closeArtifact();
      }
      return !open;
    });
  };
  const closeGroupPanel = () => {
    setGroupPanelOpen(false);
    document.querySelector<HTMLElement>('.task-pill, .head-pill')?.focus({ preventScroll: true });
  };
  // What's open where, kept as you go (and on this Mac, for the next launch).
  useEffect(() => {
    const at = gid || pid;
    if (!at) return;
    const open = gid ? threadId : taskId;
    if ((opened.current[at] || null) === open) return;
    if (open) opened.current[at] = open;
    else delete opened.current[at];
    remember(OPENED_KEY, JSON.stringify(opened.current));
  }, [gid, pid, threadId, taskId]);
  // The switch follows what opens: a different chat, or the same crew moving between spaces (it got or lost its repo).
  // Not every change inside the open chat, so a space you went to look at stays on screen while it is empty.
  const openSpace: Space | null = !snap ? null : group ? 'crews' : project ? spaceOf(project) : null;
  const openAt = group ? group.id : project?.id;
  // Before paint, so the window never shows one space's list beside the other space's chat, not even for a frame.
  useLayoutEffect(() => {
    if (openSpace && openAt) setSpace(openSpace);
  }, [openSpace, openAt]);
  const railRef = useRef<HTMLDivElement>(null);
  useLiquid(railRef, SPACES.indexOf(space), !!snap);
  // And it remembers what was open in each space, for this account.
  const lastKey = activeRemoteId || 'local';
  useEffect(() => {
    if (!openSpace || !openAt) return;
    spaceLast.current[lastKey] = { ...spaceLast.current[lastKey], [openSpace]: group ? { gid: openAt, open: threadId } : { pid: openAt, open: taskId } };
    if (lastKey === 'local') remember(SPACE_LAST_KEY, JSON.stringify(spaceLast.current.local));
  }, [lastKey, openSpace, openAt, !!group, threadId, taskId]);
  // The panel opens at a tab; the same tab again closes it. The sandbox can't show twice, so its tab takes it back from large.
  const showPanel = (tab: PanelTab) => {
    if (tab === 'computer') setBrowser(false);
    // The side panel sits beside an open task as it does beside the chat: the task has the chat's place now.
    setTaskComputerFor(null);
    if (artMode === 'split') closeArtifact();
    setPanel({ open: true, tab });
  };
  const togglePanel = (tab: PanelTab) => (panel.open && panel.tab === tab ? setPanel({ open: false, tab }) : showPanel(tab));
  const closePanel = () => {
    setPanel((p) => ({ ...p, open: false }));
    // Focus goes back to the pill that opens it.
    document.querySelector<HTMLElement>('.task-pill, .head-pill')?.focus({ preventScroll: true });
  };

  const [palette, setPalette] = useState(false);
  // Closing a dialog, Settings or search puts focus back where it was (normally the message box), not on the page.
  // The last place focused outside any dialog, kept as you go: by the time an overlay's effect runs, its own field has focus.
  const overlay = !!modal || palette;
  const lastFocus = useRef<HTMLElement | null>(null);
  const focusBefore = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const on = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && !t.closest('[role=dialog], .backdrop')) lastFocus.current = t;
    };
    document.addEventListener('focusin', on);
    return () => document.removeEventListener('focusin', on);
  }, []);
  useEffect(() => {
    if (overlay) {
      focusBefore.current = lastFocus.current;
      return;
    }
    const el = focusBefore.current;
    focusBefore.current = null;
    if (!el) return;
    // After the overlay's leave animation lets go of focus.
    const t = window.setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      // Back to the message box when you came from the sidebar (New crew member, Settings) or the place is gone
      // (a jump with ⌘K opened another chat); anywhere else, back where you were.
      if (el.isConnected && !el.closest('.side')) el.focus({ preventScroll: true });
      else if (!focusOpenBox() && el.isConnected) el.focus({ preventScroll: true });
    }, 250);
    return () => clearTimeout(t);
  }, [overlay]);
  // ⌘F find on the page is FindBar's own (find.tsx). ⌘K search, ⌘N new project, ⌘, settings, ⌘I details, ⌘1-⌘9 the pinned chats in their order (as in Messages), ⌥⌘1-⌥⌘5 panel tabs in visual order, ⌘[ back to the lead or the chat.
  // Esc closes the task, the large sandbox or a view in the chat's place (topmost overlays handle Esc first via useEscape).
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  // ⌥⌘↑ / ⌥⌘↓ the chat above or below in the sidebar, ⌥⌘N the next thing that needs you (set once the sidebar is drawn).
  const nav = useRef<{ step: (by: number) => void; needs: () => void; pin: (at: number) => void } | null>(null);
  keys.current = (e: KeyboardEvent) => {
    const typing = !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]');
    if (cmd(e) && e.altKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !modal && !palette) {
      e.preventDefault();
      nav.current?.step(e.key === 'ArrowUp' ? -1 : 1);
    } else if (cmd(e) && e.altKey && !altGr(e) && !e.shiftKey && e.code === 'KeyN' && !modal && !palette) {
      e.preventDefault();
      nav.current?.needs();
    } else if (cmd(e) && e.key.toLowerCase() === 'i') {
      if (!modal && group) toggleGroupPanel();
      else if (!modal && project) togglePanel('details');
    } else if (cmd(e) && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key) && !modal && !palette) {
      e.preventDefault();
      nav.current?.pin(Number(e.key) - 1);
    } else if (cmd(e) && e.altKey && !altGr(e) && !e.shiftKey && /^Digit[1-5]$/.test(e.code) && !modal && snap && project && !group) {
      // The side panel's tabs had ⌘1-⌘5 until the pins took them (2026-12-15). The code, not the key: ⌥ changes what a digit types.
      const tab = panelTabs(project)[Number(e.code.slice(5)) - 1];
      if (!tab) return;
      e.preventDefault();
      togglePanel(tab);
    } else if (cmd(e) && e.key === '[' && !modal && gid && threadId) {
      e.preventDefault();
      closeArtifact();
      setThreadId(null);
    } else if (cmd(e) && e.key === '[' && !modal && (taskId || browser || view !== 'chat')) {
      e.preventDefault();
      if (taskId) (closeArtifact(), setTaskId(null));
      else ctxRef.current?.openChat();
    } else if (e.key === 'Escape' && !escapeTaken(e) && !modal && typing && !palette && (taskId || (gid && threadId))) {
      // In the task's or thread's message box the first Esc leaves the box; the next one closes the panel. An empty
      // message box (it takes the keyboard by itself when the panel opens) closes the panel at once.
      const field = (e.target as HTMLElement).closest<HTMLElement>('input, textarea, select, [contenteditable="true"]');
      if (!field?.closest('.g-panel') || field.closest('[data-floating], [role=dialog]')) return;
      if (field.closest('.composer') && !field.textContent?.trim()) {
        field.blur();
        if (gid && threadId) setThreadId(null);
        else if (taskId) setTaskId(null);
      } else field.blur();
    } else if (e.key === 'Escape' && !escapeTaken(e) && !modal && !typing && !palette) {
      if (gid && threadId) setThreadId(null);
      else if (taskId) setTaskId(null);
      else if (browser) setBrowser(false);
      else if (view !== 'chat') setView('chat');
    }
  };
  const ctxRef = useRef<Ctx | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (cmd(e) && e.key === 'k') {
        e.preventDefault();
        setPalette((o) => !o);
      } else if (cmd(e) && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setModal('newgroup');
      } else if (cmd(e) && !e.altKey && e.key === 'n') {
        e.preventDefault();
        setModal('newbot');
      } else if (cmd(e) && e.key === ',') {
        e.preventDefault();
        setModal('settings');
      } else if (cmd(e) && !e.altKey && !e.shiftKey && e.key === '\\') {
        e.preventDefault();
        setSideCollapsed((c) => !c);
      } else keys.current(e);
    };
    // ⌘I toggles Details from anywhere, the message box too: caught before the box's own ⌘I (italic) sees it.
    const details = (e: KeyboardEvent) => {
      if (!(cmd(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'i')) return;
      e.preventDefault();
      e.stopPropagation();
      keys.current(e);
    };
    window.addEventListener('keydown', key);
    window.addEventListener('keydown', details, true);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keydown', details, true);
    };
  }, []);

  // Live computer use in the open individual crew: powers the header chip (same as GroupHead).
  const projectTasks = useMemo(() => (project && snap ? snap.tasks.filter((t) => t.projectId === project.id && !t.threadId && t.status !== 'done') : []), [project, snap]);
  const pcTick = useComputerExpiry(projectTasks);
  const livePcTask = useMemo(() => (project?.computer ? projectTasks.find((t) => usingComputer(t)) : undefined), [project, projectTasks, pcTick]);

  // Gently focus the active composer when switching chats or opening a thread/task (never stealing from modals, panels, or rename).
  const focusKey = group ? `g:${group.id}:${threadId || ''}` : project ? `p:${project.id}:${taskId || ''}` : '';
  const lastFocusKey = useRef<string | null>(null);
  useEffect(() => {
    if (lastFocusKey.current === null) {
      lastFocusKey.current = focusKey;
      return;
    }
    if (lastFocusKey.current === focusKey) return;
    lastFocusKey.current = focusKey;
    if (!focusKey || modal || palette || panel.open || groupPanelOpen || renaming || browser || view !== 'chat') return;
    const frame = requestAnimationFrame(() => {
      const target =
        (threadId || taskId ? document.querySelector<HTMLElement>('.g-panel .composer .rich') : null) ||
        document.querySelector<HTMLElement>('.main .composer .rich');
      if (target && !document.activeElement?.closest('[role=dialog], .backdrop, input, textarea')) {
        target.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusKey, modal, palette, panel.open, groupPanelOpen, renaming, browser, view, threadId, taskId]);

  // Unread badges. You are "looking" at the open chat while the window is in front and the chat is on screen.
  const looking = useLooking();
  // An open task takes the chat's place (owner's pick 2026-12-07, after Qoder's task list on the left): one chat,
  // one header and one message box on screen, never a task in half the window beside its crew's chat. The crew's
  // name in the sidebar, Back or Esc go back to its chat. An artifact the crew's own chat opened keeps the chat.
  const leadArtOpen = !!project && !group && artMode === 'split' && openArt?.chat === 'lead:' + project.id;
  const focusTask = !browser && !leadArtOpen && taskId && view === 'chat' && snap?.tasks.some((t) => t.id === taskId) ? taskId : null;
  // What the task made sits beside it, where the task's own computer view would be.
  const taskArtOpen = !!focusTask && artMode === 'split' && openArt?.chat === 'task:' + focusTask;
  useEffect(() => {
    if (taskArtOpen) setTaskComputerFor(null);
  }, [taskArtOpen]);
  const chatShown = view === 'chat' && !browser && !focusTask;
  // The same list seen at the same time gives the same count: worked out once per list, not on every redraw.
  const unreadOf = (p: Project) => perList(leadMessages(snap!.messages, p.id), `unread:${p.seenAt}:${!!p.leadBusy}`, () => leadUnread(p, leadMessages(snap!.messages, p.id)));
  const leadNew = project && snap ? unreadOf(project) : 0;
  // What is new in a job since you last opened it (shared/unread.ts taskNew).
  const jobNew = (t: Task) => {
    const mine = taskMessages(snap!.messages, t.id);
    return perList(mine, `new:${t.id}:${t.seenAt}:${t.status}:${t.readyAt}:${t.busy}:${t.updatedAt}`, () => taskNew(t, mine));
  };
  // A plain chat's finished tasks: looking at the chat sees them (it is where their work shows).
  const chatTasksNew = project && snap ? chatSeesTasks(project, snap.tasks).length : 0;
  // The "N new" line marks where unread replies start. It is set when you arrive at a chat, not for replies that come in while you watch.
  const [newSince, setNewSince] = useState<{ pid: string; at: number } | null>(null);
  const arrived = useRef('');
  useEffect(() => {
    if (!project || !looking || !chatShown) {
      arrived.current = '';
      return;
    }
    if (arrived.current !== project.id) {
      arrived.current = project.id;
      setNewSince(leadNew ? { pid: project.id, at: project.seenAt ?? 0 } : (n) => (n?.pid === project.id ? n : null));
      // Opening it again clears your own "Mark as unread" (marking the open one keeps its dot until you come back).
      if (project.unread && !leadNew) void api('POST', `/api/projects/${project.id}/seen`).catch(() => {});
    }
    if (leadNew || chatTasksNew) void api('POST', `/api/projects/${project.id}/seen`).catch(() => {});
  }, [project, looking, chatShown, leadNew, chatTasksNew]);
  // An open task counts as seen.
  useEffect(() => {
    if (!snap || !looking || !taskId) return;
    const t = snap.tasks.find((x) => x.id === taskId);
    if (t && jobNew(t)) void api('POST', `/api/tasks/${t.id}/seen`).catch(() => {});
  }, [snap, looking, taskId]);
  // Coming back to the window checks open pull requests now (one may have merged meanwhile), at most every 15 seconds.
  const prsChecked = useRef(0);
  useEffect(() => {
    if (!looking || Date.now() - prsChecked.current < 15_000) return;
    prsChecked.current = Date.now();
    void api('POST', '/api/prs/refresh').catch(() => {});
  }, [looking]);

  // Dialogs, Settings and the side panel stay a moment after closing so they can animate out.
  const [shownModal, modalClosing] = usePresence(modal, D.d1);
  const [panelShown] = usePresence(panel.open, D.d3);
  // Notifications skip the chat you're looking at, so the server hears which one that is.
  const viewingChat = looking && !modal && (focusTask || (chatShown && pid)) ? `${pid}:${focusTask || ''}` : '';
  useEffect(() => {
    const [projectId, task] = viewingChat.split(':');
    void api('POST', '/api/viewing', { looking: !!viewingChat, projectId: projectId || null, taskId: task || null }).catch(() => {});
    // Told again after a reconnect: a restarted server starts out knowing nothing.
  }, [viewingChat, down]);
  // A click on a notification (or its Open or Review button): the app's shell brings the window up, the server says which chat.
  useEffect(() => {
    const open = (e: Event) => {
      const { projectId, taskId: task } = (e as CustomEvent<{ projectId: string; taskId?: string }>).detail;
      // A notification about a bot's work for a group thread opens that thread.
      const th = task ? snap?.threads?.find((x) => x.id === snap.tasks.find((t) => t.id === task)?.threadId) : undefined;
      const g = th ? snap?.groups?.find((x) => x.id === th.groupId) : undefined;
      if (th && g) {
        setModal(null);
        pickGroup(g, th.id);
        return;
      }
      if (!snap?.projects.some((p) => p.id === projectId)) return;
      if (projectId !== pid) setNewSince(null);
      setPid(projectId);
      remember('surfers-project', projectId);
      setModal(null);
      setView('chat');
      setBrowser(false);
      setTaskId(task && snap.tasks.some((t) => t.id === task) && chatShape(snap.projects.find((p) => p.id === projectId)) !== 'plain' ? task : null);
    };
    window.addEventListener('surfers-open', open);
    return () => window.removeEventListener('surfers-open', open);
  }, [snap, pid]);
  // What the window hands down keeps one identity while only the window's own state changes (the side panel opening,
  // a dialog), so the chats, which are memoised, don't render all their messages again. Its actions call the newest ones.
  // Messages you sent that this snapshot has now leave the store, after the chat drew the saved copies in their place.
  useEffect(() => {
    if (snap) settleSends(snap);
  }, [snap]);
  // Accounts that haven't answered are asked again, a little later each time; and again when the server says they
  // changed (a GitHub sign-in finished elsewhere).
  useEffect(() => {
    if (!token || acc) return;
    let wait = 6000;
    let t = 0;
    const again = () => {
      t = window.setTimeout(() => void refreshAcc().catch(() => ((wait = Math.min(wait * 2, 60_000)), again())), wait);
    };
    again();
    return () => clearTimeout(t);
  }, [acc, refreshAcc]);
  useEffect(() => {
    const on = () => void refreshAcc().catch(() => {});
    window.addEventListener('surfers-accounts', on);
    return () => window.removeEventListener('surfers-accounts', on);
  }, [refreshAcc]);
  const accNow = acc || ACC_PENDING;
  const stableCtx = useMemo(() => {
    if (!snap) return null;
    const call = (k: keyof Ctx) => (...a: unknown[]) => (ctxRef.current![k] as (...x: unknown[]) => unknown)(...a);
    const actions = Object.fromEntries(CTX_ACTIONS.map((k) => [k, call(k)])) as Pick<Ctx, (typeof CTX_ACTIONS)[number]>;
    return { ...actions, snap, acc: accNow, taskId } satisfies Ctx;
  }, [snap, accNow, taskId]);
  // The open chat and task each keep their Ctx while nothing they show changed (scoped-ctx.ts): a crew member working
  // elsewhere doesn't draw them again.
  const scopePid = gid ? '' : project?.id || '';
  const chatCtx = useScopedCtx(stableCtx, useCallback((s: Snapshot) => leadScope(s, scopePid), [scopePid]));
  const scopeTask = taskId || '';
  const taskCtx = useScopedCtx(stableCtx, useCallback((s: Snapshot) => taskScope(s, scopeTask), [scopeTask]));
  // Redraws the sidebar each minute, so the times on its rows ("12m") keep up.
  useMinute();

  if (!token) {
    return (
      <div className="welcome" style={{ height: '100%' }}>
        <h1>Open the link from the app</h1>
        <p className="muted">For safety this page needs the link Surfers printed when it started. It ends with ?t= and a code.</p>
      </div>
    );
  }
  // Waits for the state and this Mac's account status (local and quick, and it decides whether the welcome covers the
  // window), not for accounts. While viewing a remote account, keep the sidebar alive even when the host is offline.
  if (!activeRemote && !snap && loadErr) {
    return (
      <div className="welcome start-fail" style={{ height: '100%', maxWidth: 'none' }} role="alert" data-start-fail>
        <AppAvatar size={64} />
        <h1>Surfers couldn’t start</h1>
        <p className="muted">{loadErr}</p>
        <button type="button" className="btn primary" onClick={() => { setLoadErr(null); void refresh(); }}>Try again</button>
      </div>
    );
  }
  if ((!activeRemote && !snap) || (!relayView && !relayError)) return <div className="welcome" style={{ height: '100%', maxWidth: 'none' }}><PaddleOut /></div>;
  if (relayView && gated(relayView)) return <SignInScreen v={relayView} setV={setRelayView} />;

  const snapNow = snap || EMPTY_SNAP;
  const remoteNotLive = !!activeRemote && remoteStatus !== 'live';
  const localLabel = localAccountLabel(relayView);

  const ctx: Ctx = {
    snap: snapNow,
    acc: accNow,
    run,
    refreshAcc,
    remoteAccount: activeRemote,
    switchAccount,
    openTask: (id, opts) => {
      setView('chat');
      setBrowser(false);
      // A bot's work for a group thread stays hidden: opening it opens its thread instead.
      const t = id ? snapNow.tasks.find((x) => x.id === id) : undefined;
      const th = t?.threadId ? snapNow.threads?.find((x) => x.id === t.threadId) : undefined;
      const g = th ? groups.find((x) => x.id === th.groupId) : undefined;
      if (th && g) return pickGroup(g, th.id);
      if (t && (gid || t.projectId !== pid)) {
        setGid(null);
        remember('surfers-group', '');
        setPid(t.projectId);
        remember('surfers-project', t.projectId);
      }
      // A plain chat (a crew with no repo) has no task to open: its work shows in the chat, so the chat opens.
      if (t && !opts?.steps && !opts?.computer && plainTask(t, snapNow.projects.find((x) => x.id === t.projectId))) {
        setTaskId(null);
        return;
      }
      // The task takes the chat's place. An artifact the crew's own chat had open beside it goes with the chat.
      if (id && artMode === 'split' && openArt?.chat.startsWith('lead:')) closeArtifact();
      setTaskId(id);
      setTaskComputerFor(id && opts?.computer ? id : null);
    },
    openBrowser: () => {
      if (!browser) showPanel('computer');
    },
    openLink: (projectId, url, where = 'here', fromTask = false) =>
      void run(async () => {
        if (where === 'external') {
          await localApi('POST', '/api/open-external', { url });
          return;
        }
        if (!fromTask) setTaskId(null);
        ctx.openBrowser();
        await api('POST', `/api/projects/${projectId}/computer/open`, { url });
      }),
    openFile: ({ projectId, taskId: tid, groupId, href, action = 'view' }) =>
      void run(async () => {
        const scope = { projectId, taskId: tid, groupId };
        if (action === 'open') {
          await api('POST', '/api/chat-file/open', { ...scope, href });
          return;
        }
        if (action === 'reveal') {
          await api('POST', '/api/chat-file/reveal', { ...scope, href });
          return;
        }
        const q = new URLSearchParams({ href });
        if (projectId) q.set('projectId', projectId);
        if (tid) q.set('taskId', tid);
        if (groupId) q.set('groupId', groupId);
        const info = await api<{ path: string; size: number }>('GET', `/api/chat-file/info?${q.toString()}`);
        if (viewsInApp(info.path)) {
          setViewingFile({ source: chatFileSource(scope), file: { path: info.path, size: info.size }, projectId });
        } else {
          await api('POST', '/api/chat-file/open', { ...scope, href: info.path });
        }
      }),
    openSettings: (s) => {
      if (s) setSetSec(s);
      setModal('settings');
    },
    openMemory: (editNoteId) => {
      setTaskId(null);
      setBrowser(false);
      setView('memory');
      if (typeof editNoteId === 'string') editNext.id = editNoteId;
    },
    openChat: () => {
      setView('chat');
      setBrowser(false);
    },
    openProjectSettings: () => showPanel('details'),
    openInspector: (projectId, rec) => {
      setInspecting({ projectId, rec });
      setModal('inspect');
    },
    taskId,
  };
  ctxRef.current = ctx;
  // A task waiting on you, or a form the lead or bot asked that you haven't sent.
  const leadNeeds = (p: Project) =>
    perList(leadMessages(snapNow.messages, p.id), 'needs', () => leadMessages(snapNow.messages, p.id).some((m) => ((m.role === 'form' && m.form?.status === 'open') || !!m.blocked)));
  const needs = (p: Project) => snapNow.tasks.some((t) => t.projectId === p.id && t.status === 'needs' && !t.threadId) || leadNeeds(p);
  // A message waiting for an AI says so in the sidebar, in place of the last line.
  const blockedLine = (p: Project) => {
    const b = perList(leadMessages(snapNow.messages, p.id), 'blocked', () => leadMessages(snapNow.messages, p.id).find((m) => m.blocked))?.blocked;
    return b ? (b.why === 'off' ? 'Connect an AI' : b.why === 'signin' ? `${agentLabel(b.agent)} sign-in expired` : b.why === 'error' ? `${agentLabel(b.agent)} stopped` : `${agentLabel(b.agent)} hit its usage limit`) : '';
  };
  // A project's jobs, listed under it in Projects: what needs you, then working, then ready (projectJobs), with the
  // resolved ones folded into one line. A bot's work for a group thread stays hidden: it shows in the thread. A crew
  // with no repo has no jobs to list: its work lives in its chat.
  const tasksOf = (p: Project) => (chatShape(p) === 'plain' ? [] : snapNow.tasks.filter((t) => t.projectId === p.id && !t.threadId));
  const subs = (p: Project) => projectJobs(tasksOf(p));

  // Right-click menus for the sidebar, and ⌘⌫ on a focused row.
  const busy = (p: Project) => projectRunning(p, snapNow.tasks);
  const del = (p: Project) =>
    confirmFirst({
      title: `Delete “${p.name}”?`,
      body: p.folders.some((f) => f.isGit) ? (
        <>Its chats, tasks and memory are deleted, with the working folders its tasks made. <b>Your folders and git branches stay.</b></>
      ) : (
        <>Its chat, tasks, Apps and memory are deleted. <b>Your folders stay.</b></>
      ),
      action: 'Delete',
      done: `Deleted ${p.name}`,
      run: async () => {
        await api('DELETE', `/api/projects/${p.id}`);
        if (pid === p.id) {
          setTaskId(null);
          setBrowser(false);
        }
        await refresh();
      },
    });
  const hideProject = (p: Project) => {
    const wasOpen = !group && project?.id === p.id;
    void run(() => api('PATCH', `/api/projects/${p.id}`, { hiddenFromSidebar: true }));
    if (wasOpen) {
      // Stay in the list you were in: the next project after hiding a project, a group or crew after hiding a crew.
      const others = projects.filter((x) => x.id !== p.id && inSidebar(x, null));
      const nextGroup = spaceOf(p) === 'crews' ? groups[0] : undefined;
      const nextProj = others.find((x) => spaceOf(x) === spaceOf(p)) || (groups.length ? undefined : others[0]);
      if (nextGroup) pickGroup(nextGroup);
      else if (nextProj) pick(nextProj);
      else if (groups[0]) pickGroup(groups[0]);
      else {
        setPid(null);
        remember('surfers-project', '');
      }
    }
    withUndo(`Hid ${p.name} from sidebar`, {
      undo: () => {
        void run(() => api('PATCH', `/api/projects/${p.id}`, { hiddenFromSidebar: false }));
        if (wasOpen) pick(p);
      },
    });
  };

  const projectMenu = (p: Project, isOpen: boolean): MenuItem[] => {
    const show: MenuItem[] = activeRemote
      ? []
      : p.folders.length === 1
        ? [{ label: SHOW_IN_FINDER, run: () => void run(() => api('POST', `/api/projects/${p.id}/show`, {})) }]
        : p.folders.length > 1
          ? [{ head: SHOW_IN_FINDER }, ...p.folders.map((f) => ({ label: f.name, run: () => void run(() => api('POST', `/api/projects/${p.id}/show`, { folder: f.path })) }))]
          : [];
    return [
      ...(!isOpen ? [{ label: 'Open', run: () => pick(p) }, '-' as const] : []),
      { label: 'Rename…', run: () => setRenaming(p.id) },
      { label: spaceOf(p) === 'projects' ? 'Project settings…' : 'Crew member settings…', key: shortcut('⌘I'), run: () => (pick(p), showPanel('details')) },
      ...(show.length ? ['-' as const, ...show] : []),
      '-',
      { label: p.pinnedAt ? 'Unpin' : 'Pin to top', run: () => void run(() => api('PATCH', `/api/projects/${p.id}`, { pinned: !p.pinnedAt })) },
      ...(p.unread ? [] : [{ label: 'Mark as unread', run: () => void run(() => api('POST', `/api/projects/${p.id}/unread`)) }]),
      { label: p.muted ? 'Turn notifications on' : 'Mute notifications', run: () => void run(() => api('PATCH', `/api/projects/${p.id}`, { muted: !p.muted })) },
      '-',
      { label: 'Stop all work', disabled: !busy(p), run: () => void run(() => api('POST', `/api/projects/${p.id}/stop`)).then((ok) => ok && showToast(`Stopped ${p.name}’s work`)) },
      { label: 'Hide from sidebar', run: () => hideProject(p) },
      '-',
      { label: spaceOf(p) === 'projects' ? 'Delete project…' : 'Delete crew member…', key: shortcut('⌘⌫'), danger: true, run: () => del(p) },
    ];
  };
  const delKey = (fn: () => void) => (e: React.KeyboardEvent) => {
    if (cmd(e) && e.key === 'Backspace') {
      e.preventDefault();
      fn();
    }
  };

  // A job under its project: one line, its status and its title (owner's pick 2026-12-20). What it is doing, what it
  // asks and its pull request show once it is open; the tip carries the status word for when the dot isn't enough.
  const jobRow = (t: Task, leaving = false) => (
    <button
      key={t.id}
      className={'srow job' + (leaving ? ' leaving' : '')}
      aria-current={taskId === t.id ? 'page' : undefined}
      data-job={t.id}
      data-tip={t.title}
      data-tip-cut=""
      data-tip-pos="right"
      onClick={() => ctx.openTask(t.id)}
      onContextMenu={onMenu(() => taskMenu(ctx, t))}
      onKeyDown={delKey(() => deleteTask(ctx, t))}
      tabIndex={leaving ? -1 : undefined}
    >
      <JobMark t={t} usage={snapNow.usage} />
      <span className="srow-name" data-cut="">{t.title}</span>
      {jobNew(t) > 0 && !(taskId === t.id && looking) && <Badge n={jobNew(t)} />}
    </button>
  );

  const openDeleteGroup = (g: Group) => {
    setDeleteTarget(g);
    setModal('deletegroup');
  };

  const groupMenu = (g: Group, isOpen: boolean): MenuItem[] => [
    ...(!isOpen ? [{ label: 'Open', run: () => pickGroup(g) }] : []),
    {
      label: 'Group details…',
      key: shortcut('⌘I'),
      run: () => {
        if (gid !== g.id) pickGroup(g, null);
        else setThreadId(null);
        setGroupPanelOpen(true);
      },
    },
    '-',
    { label: g.pinnedAt ? 'Unpin' : 'Pin to top', run: () => void run(() => api('PATCH', `/api/groups/${g.id}`, { pinned: !g.pinnedAt })) },
    ...(g.unread ? [] : [{ label: 'Mark as unread', run: () => void run(() => api('POST', `/api/groups/${g.id}/unread`)) }]),
    '-',
    {
      label: 'Delete group…',
      danger: true,
      run: () => openDeleteGroup(g),
    },
  ];

  const row = (p: Project) => {
    const open = !group && project?.id === p.id;
    return (
      // Crews lists who you talk to, never their tasks or Apps (owner, 2026-12-19): work shows as cards in the chat.
      <div key={p.id} className="pgroup">
        {head(p, open)}
      </div>
    );
  };
  // A crew's row in Crews, and what the rail counts as new: the open chat counts its own new replies only.
  // A plain chat (no repo) has no task to open, so its tasks never count here (rowTasksUnread).
  const rowNew = (p: Project, open: boolean) => (open ? (looking && chatShown ? 0 : leadNew) : unreadOf(p) + rowTasksUnread(p, snapNow.tasks, jobNew));
  // Marked unread by you: shows until you open it again. On the open row it shows too, so the mark is seen to land.
  const marked = (x: { unread?: boolean }, _open: boolean) => !!x.unread;
  const head = (p: Project, open: boolean) => {
    const fresh = rowNew(p, open);
    // While you rename it, the row is not a button, so typing a space doesn't open it.
    const RowTag = (renaming === p.id ? 'div' : 'button') as 'button';
    const subLine = blockedLine(p) || replyText(p.lastLine);
    const needNow = needs(p);
    return (
      <>
        <RowTag
          className={'prow' + (fresh || marked(p, open) ? ' has-new' : '')}
          aria-current={open ? 'page' : undefined}
          {...(renaming === p.id ? {} : { onClick: () => pick(p, null), onContextMenu: onMenu(() => projectMenu(p, open)), onKeyDown: delKey(() => del(p)) })}
        >
          <span className="prow-av">
            <ProjectAvatar project={p} size={40} running={busy(p)} />
          </span>
          <span className="prow-main">
            <span className="prow-top">
              {renaming === p.id ? (
                <RenameField
                  name={p.name}
                  onDone={(name) => {
                    setRenaming(null);
                    if (name && name !== p.name) void run(() => api('PATCH', `/api/projects/${p.id}`, { name }));
                  }}
                />
              ) : (
                <span className="prow-name">{p.name}</span>
              )}
              {p.muted && <Icon name="bell-off" size={11} className="prow-pin" label="Notifications muted" />}
              <span className="prow-when">{when(p.lastActivity)}</span>
            </span>
            <span className="prow-line">
              <span>{subLine}</span>
              {fresh > 0 ? <Badge n={fresh} /> : marked(p, open) && <span className="nb nb-dot" aria-label="Marked unread" />}
              {needNow && <span className="dot" aria-label="Needs you" />}
            </span>
          </span>
          {renaming !== p.id && <RowPin pinned={!!p.pinnedAt} onToggle={() => void run(() => api('PATCH', `/api/projects/${p.id}`, { pinned: !p.pinnedAt }))} />}
        </RowTag>
      </>
    );
  };

  // Everything you can open, latest worked first (pinned ones first): all groups and the crew with a chat of their
  // own (Model 1 hides 0-DM group-only crew and tucked-away DMs). Then split by where it lives: Crews is groups and
  // crew with no repo, Projects is crew with a repo (shared/spaces.ts).
  const openDirectId = !group ? project?.id : null;
  const visibleProjects = projects.filter((p) => inSidebar(p, openDirectId));
  const hiddenHere = projects.filter((p) => !visibleProjects.includes(p) && spaceOf(p) === space);
  const sideItems = latestFirst<Project | Group>(groups, visibleProjects).map((x) => ({
    id: x.id,
    p: visibleProjects.find((y) => y.id === x.id),
    g: groups.find((y) => y.id === x.id),
  }));
  type SideItem = (typeof sideItems)[number];
  const inSpace = (x: SideItem, s: Space) => (x.p ? spaceOf(x.p) === s : s === 'crews');
  const crewItems = sideItems.filter((x) => inSpace(x, 'crews'));
  const projectItems = sideItems.filter((x) => inSpace(x, 'projects'));
  const listItems = space === 'crews' ? crewItems : projectItems;
  const openItem = (x: SideItem) => (x.g ? pickGroup(x.g) : x.p ? pick(x.p) : undefined);
  const isPinned = (x: SideItem) => !!(x.g || x.p)?.pinnedAt;
  // Pinned chats have their own block above the Crews list (owner's pick 2026-12-15); latestFirst already put them
  // first, in pin order. In Projects a pinned project simply stays on top.
  const pinnedItems = crewItems.filter(isPinned);
  const restItems = crewItems.filter((x) => !isPinned(x));
  const groupNeeds = (g: Group) => (snapNow.threads || []).some((th) => th.groupId === g.id && threadStatus(th, snapNow.tasks) === 'needs');
  // What the rail says about the space you aren't in: how many of its chats wait on you, and how much is new there.
  const spaceMark = (s: Space) => {
    const items = s === 'crews' ? crewItems : projectItems;
    const waiting = items.filter((x) => (x.p ? needs(x.p) : !!x.g && groupNeeds(x.g))).length;
    const fresh = items.reduce(
      (n, x) => n + (x.p ? rowNew(x.p, !group && project?.id === x.p.id) : x.g && group?.id !== x.g.id ? unreadIn(x.g, (snapNow.threads || []).filter((th) => th.groupId === x.g!.id), snapNow.messages) : 0),
      0,
    );
    return { waiting, fresh };
  };
  // What the closed sidebar's button says: what waits on you anywhere, here or on another account, and how much is new.
  const sideSays = () => {
    const [c, p] = SPACES.map(spaceMark);
    const elsewhere = (activeRemoteId ? localStats.current.needs : 0) + remoteAccounts.reduce((n, a) => n + (a.id === activeRemoteId ? 0 : a.summary?.needs || 0), 0);
    return { waiting: c.waiting + p.waiting + elsewhere, fresh: c.fresh + p.fresh };
  };
  // The switch: show that space's list and go back to what you had open there (or its first chat).
  const goSpace = (s: Space) => {
    setSpace(s);
    if (openSpace === s) return;
    const last = spaceLast.current[lastKey]?.[s];
    const g = s === 'crews' && last?.gid ? groups.find((x) => x.id === last.gid) : undefined;
    if (g) return pickGroup(g, last?.open && (snapNow.threads || []).some((th) => th.id === last.open) ? last.open : null);
    const p = last?.pid ? visibleProjects.find((x) => x.id === last.pid && spaceOf(x) === s) : undefined;
    if (p) return pick(p, last?.open && snapNow.tasks.some((t) => t.id === last.open && t.projectId === p.id) ? last.open : null);
    const first = (s === 'crews' ? crewItems : projectItems)[0];
    if (first) openItem(first);
  };
  nav.current = {
    // ⌘1 to ⌘9 open the Pinned block's chats from either space; the numbers are the ones that block shows.
    pin: (at) => {
      const x = pinnedItems[at];
      if (x) openItem(x);
      else if (!pinnedItems.length) showToast(`Nothing pinned yet. Pin a chat to open it with ${shortcut('⌘1')}`);
    },
    step: (by) => {
      if (!listItems.length) return;
      const at = listItems.findIndex((x) => x.id === (group ? group.id : project?.id));
      const next = listItems[at < 0 ? 0 : (at + by + listItems.length) % listItems.length];
      if (next) openItem(next);
    },
    needs: () => {
      // Everything waiting on you, in sidebar order: a crew member's question or form in its chat, its tasks that ask,
      // and group threads that ask. Goes to the one after where you are, round to the first.
      const spots: { key: string; go: () => void }[] = [];
      for (const x of sideItems) {
        if (x.p) {
          const p = x.p;
          if (leadNeeds(p)) spots.push({ key: p.id, go: () => pick(p, null) });
          for (const t of snapNow.tasks) if (t.projectId === p.id && t.status === 'needs' && !t.threadId) spots.push({ key: p.id + ':' + t.id, go: () => ctx.openTask(t.id) });
        } else if (x.g) {
          const g = x.g;
          for (const th of snapNow.threads || []) if (th.groupId === g.id && threadStatus(th, snapNow.tasks) === 'needs') spots.push({ key: g.id + ':' + th.id, go: () => pickGroup(g, th.id) });
        }
      }
      if (!spots.length) return void showToast('Nothing needs you');
      const here = group ? group.id + ':' + (threadId || '') : (project?.id || '') + (taskId ? ':' + taskId : '');
      const at = spots.findIndex((s) => s.key === here);
      spots[(at + 1) % spots.length].go();
    },
  };
  const sideRow = (x: SideItem) =>
    x.g ? (
      <GroupRow
        key={x.id}
        ctx={ctx}
        group={x.g}
        open={group?.id === x.g.id}
        onOpen={() => pickGroup(x.g!)}
        onMenu={() => groupMenu(x.g!, group?.id === x.g!.id)}
        onPin={() => void run(() => api('PATCH', `/api/groups/${x.g!.id}`, { pinned: !x.g!.pinnedAt }))}
      />
    ) : x.p ? (
      row(x.p)
    ) : null;
  const pins = pinnedItems.length > 0 && (
    <div className="side-pins" aria-label="Pinned">
      <div className="side-h">
        <span>Pinned</span>
        <span className="side-h-keys" aria-hidden="true">
          {pinnedItems.length > 1 ? `${shortcut('⌘1')} – ${shortcut('⌘' + Math.min(9, pinnedItems.length))}` : shortcut('⌘1')}
        </span>
      </div>
      <LatestList items={pinnedItems} row={sideRow} />
    </div>
  );
  const crewList = (
    <div className="psec">
      {restItems.length > 0 ? (
        <LatestList items={restItems} row={sideRow} />
      ) : crewItems.length > 0 ? null : hiddenHere.length > 0 ? (
        <p className="side-empty">No active chats here. Click + or press {shortcut('⌘K')} to start a group or message any crew member.</p>
      ) : (
        <p className="side-empty">Add a crew member or create a group to get started.</p>
      )}
    </div>
  );

  // A project in the Projects list (owner's pick 2026-12-20): its name is a heading you can fold, and its jobs sit
  // under it, one line each, with how much is new in each (2026-12-22). The name opens the project's own chat, where new
  // jobs start. The fold shows at the row's end when you point at it (or ← and →); folded, the row counts for its jobs.
  const toggleFold = (id: string) => setFolded((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));
  const projectBlock = (p: Project) => {
    const open = !group && project?.id === p.id;
    const isFolded = folded.includes(p.id);
    const jobs = subs(p);
    const resolved = resolvedJobs(tasksOf(p));
    const showing = resolvedOpen[p.id];
    const shownResolved = !showing ? [] : showing === 'all' ? resolved : resolved.slice(0, RESOLVED_SHOWN);
    // Its jobs carry their own badges and dots, so the heading counts its chat's replies only. Folded, the jobs are
    // out of sight, so the heading speaks for them too.
    const fresh = (open ? (looking && chatShown ? 0 : leadNew) : unreadOf(p)) + (isFolded ? rowTasksUnread(p, snapNow.tasks, jobNew) : 0);
    const needNow = isFolded ? needs(p) : leadNeeds(p);
    const RowTag = (renaming === p.id ? 'div' : 'button') as 'button';
    const foldKey = (e: React.KeyboardEvent) => {
      if ((e.key === 'ArrowLeft' && !isFolded) || (e.key === 'ArrowRight' && isFolded)) {
        e.preventDefault();
        toggleFold(p.id);
      } else delKey(() => del(p))(e);
    };
    return (
      <div className="pgroup proj" data-project={p.name}>
        <RowTag
          className={'prow proj-head' + (fresh || marked(p, open) ? ' has-new' : '')}
          aria-current={open && (!focusTask || isFolded) ? 'page' : undefined}
          {...(renaming === p.id ? {} : { onClick: () => pick(p, null), onContextMenu: onMenu(() => projectMenu(p, open)), onKeyDown: foldKey })}
        >
          <ProjectAvatar project={p} size={24} running={isFolded && busy(p)} />
          <span className="proj-name">
            {renaming === p.id ? (
              <RenameField
                name={p.name}
                onDone={(name) => {
                  setRenaming(null);
                  if (name && name !== p.name) void run(() => api('PATCH', `/api/projects/${p.id}`, { name }));
                }}
              />
            ) : (
              <span className="prow-name">{p.name}</span>
            )}
            {p.muted && <Icon name="bell-off" size={11} className="prow-pin" label="Notifications muted" />}
          </span>
          {isFolded && jobs.length > 0 && <span className="proj-count">{jobs.length === 1 ? '1 job' : `${jobs.length} jobs`}</span>}
          {needNow && <span className="dot" aria-label="Needs you" />}
          {fresh > 0 ? <Badge n={fresh} /> : marked(p, open) && <span className="nb nb-dot" aria-label="Marked unread" />}
          <span
            className="proj-fold"
            aria-hidden="true"
            data-tip={isFolded ? 'Show jobs' : 'Hide jobs'}
            onClick={(e) => {
              // The heading under it must not open.
              e.preventDefault();
              e.stopPropagation();
              toggleFold(p.id);
            }}
          >
            <Icon name={isFolded ? 'fwd' : 'chev'} size={16} />
          </span>
        </RowTag>
        {!isFolded && <JobRows label={'Jobs of ' + p.name} kids={jobs} row={jobRow} />}
        {/* Resolved jobs only under the project you are in: a line per project said nothing you act on. */}
        {!isFolded && open && resolved.length > 0 && (
          <div className="subs" aria-label={'Resolved jobs of ' + p.name}>
            <button
              type="button"
              className="srow job fold"
              aria-expanded={!!showing}
              aria-label={`Resolved jobs, ${resolved.length}`}
              onClick={() =>
                setResolvedOpen((o) => {
                  const { [p.id]: was, ...rest } = o;
                  return was ? rest : { ...rest, [p.id]: 'some' };
                })
              }
            >
              <span className="srow-name">{resolved.length} resolved</span>
              <Icon name={showing ? 'chev' : 'fwd'} size={16} />
            </button>
            {shownResolved.map((t) => jobRow(t))}
            {showing === 'some' && resolved.length > RESOLVED_SHOWN && (
              <button type="button" className="srow job more" onClick={() => setResolvedOpen((o) => ({ ...o, [p.id]: 'all' }))}>
                <span className="srow-name">Show all {resolved.length}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };
  const projectList = (
    <div className="psec">
      {projectItems.length > 0 ? (
        <LatestList items={projectItems} row={(x) => projectBlock(x.p!)} />
      ) : hiddenHere.length > 0 ? (
        <p className="side-empty">No projects in your sidebar. Click + or press {shortcut('⌘K')} to open one.</p>
      ) : (
        <p className="side-empty">No projects yet. Click + to add one: give it a code folder and its jobs show here.</p>
      )}
    </div>
  );
  const dock = (
    <div className="side-foot">
      <SideDock
        ctx={ctx}
        top={activeRemote ? null : <SetupRing ctx={ctx} relay={relayView} />}
        account={
          remoteAccounts.length > 0 && (
            <AccountSwitcher
              accounts={remoteAccounts}
              activeId={activeRemoteId}
              activeStatus={remoteStatus}
              localLabel={localLabel}
              localNeeds={localStats.current.needs}
              localWorking={localStats.current.working}
              onPick={switchAccount}
              onPickHost={(id, hostId) =>
                void localApi('PATCH', `/api/remote-accounts/${id}`, { pickedHostId: hostId })
                  .then(() => {
                    setRemoteErr(null);
                    setRemoteOffline(false);
                    setSnap(null);
                    void refreshRemoteAccounts();
                    feed.reset();
                    feed.poke();
                  })
                  .catch((e) => showToast((e as Error).message, { error: true }))
              }
            />
          )
        }
        down={down}
        onSettings={() => setModal('settings')}
      />
    </div>
  );
  const newMenu = (): MenuItem[] => {
    const more: MenuItem[] = hiddenHere.length
      ? ['-', { head: space === 'projects' ? 'Open project' : 'Message crew' }, ...hiddenHere.slice(0, 8).map((p) => ({ label: p.name, run: () => pick(p) }))]
      : [];
    return space === 'projects'
      ? [{ label: 'New project', key: shortcut('⌘N'), run: () => setModal('newbot') }, ...more]
      : [{ label: 'New group', key: shortcut('⇧⌘N'), run: () => setModal('newgroup') }, { label: 'New crew member', key: shortcut('⌘N'), run: () => setModal('newbot') }, ...more];
  };

  const says = sideClosed ? sideSays() : { waiting: 0, fresh: 0 };
  const sideLabel = [
    sideClosed ? 'Open sidebar' : 'Close sidebar',
    says.waiting ? (says.waiting === 1 ? '1 needs you' : `${says.waiting} need you`) : '',
    says.fresh ? `${says.fresh} new` : '',
  ].filter(Boolean).join(' · ');
  // One button at one place, open or closed: right after the traffic lights. With the sidebar closed, a full screen
  // artifact or PR (drawn on the page itself, over the whole app) covers that place, so the button goes on top of it.
  const toggleOver = sideClosed && artMode === 'full';
  const sideToggle = (
    <button
      type="button"
      className={'iconbtn side-toggle' + (toggleOver ? ' over' : '')}
      aria-label={sideLabel}
      data-tip={`${sideLabel}  ${shortcut('⌘\\')}`}
      data-side-toggle={sideClosed ? 'closed' : 'open'}
      onClick={() => setSideCollapsed((c) => !c)}
    >
      <Icon name="panel-left" size={16} />
      {says.waiting > 0 ? <span className="side-dot need" aria-hidden="true" /> : says.fresh > 0 ? <span className="side-dot" aria-hidden="true" /> : null}
    </button>
  );

  return (
    <div
      ref={appRef}
      className={'app' + (sideDragging ? ' side-dragging' : '') + (sideSnapZone ? ' side-snap' : '')}
      style={{ '--side-w': (sideCollapsed ? 0 : sideW) + 'px' } as React.CSSProperties}
    >
      {toggleOver ? createPortal(sideToggle, document.body) : sideToggle}
      {sideClosed && <div className="side-strip" data-tauri-drag-region={drag('deep')} />}
      {sideClosed && <ConnLost down={down} alone />}
      {sideClosed && <UpdateButton ctx={ctx} />}
      <nav className="side" aria-label={space === 'crews' ? 'Crews' : 'Projects'}>
        {/* Crews and Projects, in the top row right after the button. */}
        <div className="rail-tabs" ref={railRef} data-space={space} role="group" aria-label="Crews and Projects">
          <span className={'rail-drop' + (remoteNotLive ? ' off' : '')} aria-hidden="true">
            <span className="rail-glint" />
          </span>
          {SPACES.map((s) => {
            const on = space === s;
            const mark = on ? null : spaceMark(s);
            const says = !mark ? '' : (mark.fresh ? ` · ${mark.fresh} new` : '') + (mark.waiting ? ` · ${mark.waiting === 1 ? '1 needs you' : mark.waiting + ' need you'}` : '');
            return (
              <button
                key={s}
                type="button"
                className="rail-btn"
                aria-pressed={on}
                aria-label={SPACE_LABEL[s] + says}
                data-tip={SPACE_LABEL[s] + says}
                data-space={s}
                data-mark={mark?.fresh ? 'fresh' : mark?.waiting ? 'waiting' : undefined}
                disabled={remoteNotLive}
                onClick={() => goSpace(s)}
              >
                <Icon name={s === 'crews' ? 'message-square' : 'git-branch'} size={16} />
                {mark?.fresh ? <span className="rail-nb" aria-hidden="true">{mark.fresh > 99 ? '99+' : mark.fresh}</span> : mark?.waiting ? <span className="rail-dot" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
        {/* The list. */}
        <div className="side-col">
          <div className="side-bar" data-tauri-drag-region={drag('deep')}>
            <button className="iconbtn" aria-label="Search" data-tip={`Search  ${shortcut('⌘K')}`} disabled={remoteNotLive} onClick={() => setPalette(true)}>
              <Icon name="search" />
            </button>
            <button
              className="iconbtn"
              aria-label="New"
              aria-haspopup="menu"
              data-tip={space === 'projects' ? 'New project' : 'New group, crew member, or direct chat'}
              disabled={remoteNotLive}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                openMenu(r.left, r.bottom + 6, newMenu(), e.currentTarget);
              }}
            >
              <Icon name="plus" />
            </button>
          </div>
          {remoteNotLive && activeRemote ? (
            <div className="side-scroll" ref={sideSbw}>
              {remoteStatus === 'loading' ? (
                <div className="ra-side-load">
                  <Foam rows={4} label={`Loading ${activeRemote.label}`} />
                </div>
              ) : (
                <p className="side-empty">
                  {remoteStatus === 'waiting'
                    ? `Allow this ${MAC} on ${activeRemote.label} to view its crew.`
                    : remoteStatus === 'refused'
                      ? `This ${MAC} wasn’t allowed on ${activeRemote.label}.`
                      : remoteStatus === 'too_old'
                        ? `Update Surfers on ${activeRemote.host?.name || activeRemote.label} to connect.`
                        : remoteStatus === 'error'
                          ? `${activeRemote.host?.name || activeRemote.label} didn’t answer.`
                          : `Waiting for ${activeRemote.host?.name || activeRemote.label} to come online. Nothing personal is cached on this ${MAC}.`}
                </p>
              )}
            </div>
          ) : space === 'projects' ? (
            <div className="side-scroll" ref={sideSbw}>
              {projectList}
            </div>
          ) : (
            <>
              {pins}
              <div className="side-scroll" ref={sideSbw}>
                {crewList}
              </div>
            </>
          )}
        </div>
        {dock}
      </nav>
      {!sideCollapsed && <div
        className={'side-gutter' + (sideDragging ? ' dragging' : '') + (sideSnapZone ? ' snap' : '')}
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize sidebar. Drag to resize, drag left to close it, double-click to reset, or press ${shortcut('⌘\\')} to close it`}
        aria-valuenow={sideW}
        aria-valuemin={SIDE_MIN_W}
        aria-valuemax={SIDE_MAX_W}
        tabIndex={0}
        onPointerDown={startSideResize}
        onDoubleClick={() => setSideW(SIDE_DEFAULT_W)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            if (sideW - 24 < SIDE_MIN_W) setSideCollapsed(true);
            else setSideW(clampSideW(sideW - 24));
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            setSideW(clampSideW(sideW + 24));
          }
        }}
      />}

      {remoteNotLive && activeRemote && remoteStatus === 'loading' ? (
        <main className="main ra-loading" data-remote-state="loading">
          <div className="welcome ra-loading-box" style={{ height: '100%', maxWidth: 'none' }}>
            <PaddleOut line={`Connecting to ${activeRemote.host?.name || activeRemote.label}`} />
            <button type="button" className="btn small quiet" onClick={() => switchAccount(null)}>Back to {localLabel}</button>
          </div>
        </main>
      ) : remoteNotLive && activeRemote && remoteStatus ? (
        <RemoteOfflineScreen
          account={activeRemote}
          status={remoteStatus}
          error={remoteErr}
          localLabel={localLabel}
          onRetry={() => {
            setRemoteErr(null);
            setRemoteOffline(false);
            void localApi('POST', `/api/remote-accounts/${activeRemote.id}/reconnect`)
              .then(() => {
                void refreshRemoteAccounts();
                feed.reset();
                feed.poke();
              })
              .catch(() => {
                void refreshRemoteAccounts();
                feed.reset();
                feed.poke();
              });
          }}
          onBackLocal={() => switchAccount(null)}
        />
      ) : group ? (
        <GroupMain
          ctx={ctx}
          group={group}
          threadId={threadId}
          panelOpen={groupPanelOpen}
          onTogglePanel={toggleGroupPanel}
          onClosePanel={closeGroupPanel}
          onThread={(id) => (id && setGroupPanelOpen(false), setThreadId(id))}
          onDirectMessage={(p) => pick(p)}
          onDeleteGroup={() => openDeleteGroup(group)}
          onDeleteCrew={(p) => del(p)}
          onMemoryFile={(p, id) => {
            pick(p);
            setMemWant((w) => ({ id, n: (w?.n || 0) + 1 }));
            setView('memory');
          }}
          menu={() => groupMenu(group, true)}
        />
      ) : !project ? (
        <main className="main">
          <div className="welcome">
            <Motto />
            <p className="muted">You're the captain. Start a group or add a crew member and tell them what you need: write code, keep the books, find a job, post on social media.</p>
            <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
              {projects.length >= 2 && <button className="btn quiet" onClick={() => setModal('newgroup')}>New group</button>}
              <button className="btn" onClick={() => setModal('newbot')}>{projects.length ? 'New crew member' : 'Add your first crew member'}</button>
            </div>
          </div>
        </main>
      ) : (
        <>
          <main className={'main' + (focusTask ? ' g-main-away' : '')} aria-hidden={!!focusTask || undefined}>
            <Head
              ctx={ctx}
              project={project}
              task={null}
              where={browser ? 'Computer' : view === 'chat' ? undefined : view.charAt(0).toUpperCase() + view.slice(1)}
              leadNew={leadNew}
              panelOpen={panel.open}
              onPill={() => (panel.open ? closePanel() : showPanel(panel.tab))}
              onBack={browser || view !== 'chat' ? ctx.openChat : undefined}
              menu={() => projectMenu(project, true)}
              live={!browser && livePcTask ? { bot: project, onOpen: () => ctx.openTask(livePcTask.id, { computer: true }) } : undefined}
            />
            {browser ? (
              <section className="col" aria-label="Sandbox">
                <ComputerPane ctx={ctx} project={project} large onLarge={() => showPanel('computer')} onClose={() => setBrowser(false)} />
              </section>
            ) : (
              <section className="col" aria-label={view === 'chat' ? 'Chat' : view}>
                {view === 'chat' && <Chat ctx={chatCtx!} project={project} newSince={newSince?.pid === project.id ? newSince.at : undefined} />}
                {view === 'memory' && <Memory ctx={ctx} project={project} want={memWant} onCurrent={setMemOpen} />}
                {view === 'skills' && <SkillsView ctx={ctx} project={project} want={skillWant} onCurrent={setSkillOpen} />}
              </section>
            )}
          </main>
          {focusTask && (
            <TaskPanel
              key={focusTask}
              ctx={ctx}
              stable={taskCtx!}
              taskId={focusTask}
              computer={taskComputerFor === focusTask}
              panelOpen={panel.open}
              onPill={() => (panel.open ? closePanel() : showPanel(panel.tab))}
              onComputer={(on) => (on && closeArtifact(), setTaskComputerFor(on ? focusTask : null))}
              onLargeComputer={() => (setTaskComputerFor(null), setBrowser(true))}
              onClose={() => (closeArtifact(), setTaskComputerFor(null), setTaskId(null))}
            />
          )}
          <div id="artifact-split-slot" className="aw-split-slot" />
          <SidePanel
            ctx={ctx}
            project={project}
            open={panel.open}
            shown={panel.open || panelShown}
            tab={panel.tab}
            onTab={(tab) => showPanel(tab)}
            onClose={closePanel}
            onMemoryFile={(id) => {
              setMemWant((w) => ({ id, n: (w?.n || 0) + 1 }));
              ctx.openMemory();
            }}
            memoryCurrent={view === 'memory' && !browser ? memOpen : undefined}
            onSkill={(id) => {
              setSkillWant((w) => ({ id, n: (w?.n || 0) + 1 }));
              setTaskId(null);
              setBrowser(false);
              setView('skills');
            }}
            skillCurrent={view === 'skills' && !browser ? skillOpen : undefined}
            onLargeComputer={() => (setBrowser(true), setPanel((p) => ({ ...p, open: false })))}
            onDelete={() => del(project)}
          />
        </>
      )}

      {shownModal === 'newbot' && (
        <NewBot
          ctx={ctx}
          project={space === 'projects' && !!project}
          closing={modalClosing}
          onClose={() => setModal(null)}
          onCreated={(p) => {
            setModal(null);
            void refresh().then(() => pick(p));
          }}
        />
      )}
      {(shownModal === 'newgroup' || (shownModal === 'groupsettings' && group)) && (
        <NewGroup
          ctx={ctx}
          group={shownModal === 'groupsettings' ? group || undefined : undefined}
          closing={modalClosing}
          onClose={() => setModal(null)}
          onSaved={(g) => {
            setModal(null);
            void refresh().then(() => pickGroup(g, shownModal === 'groupsettings' ? threadId : null));
          }}
        />
      )}
      {shownModal === 'deletegroup' && deleteTarget && (
        <DeleteGroupDialog
          ctx={ctx}
          group={deleteTarget}
          closing={modalClosing}
          onClose={() => setModal(null)}
          onDeleted={() => {
            const deletedId = deleteTarget.id;
            setModal(null);
            setDeleteTarget(null);
            setGroupPanelOpen(false);
            if (gid === deletedId) {
              setGid(null);
              remember('surfers-group', '');
              setThreadId(null);
            }
            void refresh();
          }}
        />
      )}
      {shownModal === 'inspect' && inspecting && <Inspector projectId={inspecting.projectId} rec={inspecting.rec} closing={modalClosing} onClose={() => setModal(null)} />}
      {shownModal === 'settings' && <Settings ctx={ctx} closing={modalClosing} section={setSec} onSection={setSetSec} onClose={() => setModal(null)} />}
      <ConnectHost ctx={ctx} />
      <FindBar />
      {palette && (
        <Palette
          ctx={ctx}
          project={group ? null : project}
          onClose={() => setPalette(false)}
          onNew={(k) => (setPalette(false), setModal(k))}
          onNav={(k) => (k === 'needs' ? nav.current?.needs() : k === 'pin' ? nav.current?.pin(0) : nav.current?.step(k === 'prev' ? -1 : 1))}
          onView={(v) => (setPalette(false), v === 'chat' ? ctx.openChat() : showPanel(v))}
          onOpen={(p, at) => {
            setPalette(false);
            pick(p, at?.taskId);
            if (at?.messageId) flashMessage(at.messageId);
            requestAnimationFrame(() => focusOpenBox());
          }}
          onOpenGroup={(g) => {
            setPalette(false);
            pickGroup(g);
          }}
        />
      )}
      {viewingFile && (
        <FileViewer
          source={viewingFile.source}
          files={[viewingFile.file]}
          index={0}
          onIndex={() => {}}
          onClose={() => setViewingFile(null)}
          onLink={viewingFile.projectId ? (u, w) => ctx.openLink(viewingFile.projectId!, u, w) : undefined}
        />
      )}
      <Toasts list={toasts} onDismiss={dismiss} onPause={pause} onResume={(id) => !list.current.find((t) => t.id === id)?.error && arm(id, 3000)} />
      {/* First run: one screen with everything filled in, until Start or Skip (setup.tsx). */}
      {!activeRemote && showSetupScreen(snapNow.settings, projects.length, groups.length) &&
        (accNow === ACC_PENDING ? <div className="au-screen su-screen" /> : accNow.setup ? <SetupScreen ctx={ctx} onStarted={(p) => void refresh().then(() => pick(p))} /> : null)}
      {signSheet && relayView && <SignInSheet v={relayView} setV={setRelayView} onClose={closeSignSheet} />}
      {addRemoteOpen && (
        <AddRemoteAccountDialog
          onClose={() => setAddRemoteOpen(false)}
          onAdded={(added) => {
            setAddRemoteOpen(false);
            upsertRemoteAccount(added);
            switchAccount(added.id);
            void refreshRemoteAccounts();
          }}
        />
      )}
      <ApproveHost v={relayView} setV={setRelayView} />
      <MenuHost />
    </div>
  );
}

interface Toast extends ToastOpts {
  id: number;
  text: string;
  leaving?: boolean;
}

/** Toasts at the bottom. A new one rises in under the others, and the rest slide to make room. */
function Toasts({ list, onDismiss, onPause, onResume }: { list: Toast[]; onDismiss: (id: number) => void; onPause: (id: number) => void; onResume: (id: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const tops = useRef(new Map<number, number>());
  useLayoutEffect(() => {
    const next = new Map<number, number>();
    box.current?.querySelectorAll<HTMLElement>('[data-toast]').forEach((el) => {
      const id = Number(el.dataset.toast);
      const top = el.offsetTop;
      next.set(id, top);
      const was = tops.current.get(id);
      if (was !== undefined && was !== top && !reduced()) el.animate([{ translate: `0 ${was - top}px` }, { translate: '0 0' }], { duration: D.d3, easing: EASE.out });
    });
    tops.current = next;
  });
  if (!list.length) return null;
  return (
    <div className="toasts" ref={box}>
      {list.map((t) => (
        <div
          key={t.id}
          data-toast={t.id}
          className={'toast' + (t.error ? ' error' : '') + (t.leaving ? ' leaving' : '')}
          role={t.error ? 'alert' : 'status'}
          onClick={t.error ? undefined : () => onDismiss(t.id)}
          onMouseEnter={() => onPause(t.id)}
          onMouseLeave={() => !t.leaving && onResume(t.id)}
        >
          {t.error && <Icon name="warn" size={16} className="toast-ic" />}
          <span className="toast-t">{t.text}</span>
          {t.error && (
            <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => onDismiss(t.id)}>
              <Icon name="close" size={14} />
            </button>
          )}
          {t.undo && (
            <button
              type="button"
              className="toast-undo"
              data-tip={`Undo  ${shortcut('⌘Z')}`}
              onClick={(e) => {
                e.stopPropagation();
                t.undo!();
                onDismiss(t.id);
              }}
            >
              Undo
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * A project's open jobs under its heading. While the pointer is on them (or you tab through them) they keep their
 * places, so a row never moves under a click; the list's own order comes back once you leave.
 */
function JobRows({ label, kids, row }: { label: string; kids: Task[]; row: (t: Task, leaving?: boolean) => JSX.Element }) {
  const [hover, setHover] = useState(false);
  const [keys, setKeys] = useState(false);
  const held = hover || keys;
  const shownIds = useRef<string[]>([]);
  const ordered = held ? heldOrder(shownIds.current, kids) : kids;
  shownIds.current = ordered.map((t) => t.id);
  const rows = useExiting(ordered, (t) => t.id);
  if (!rows.length) return null;
  return (
    <div
      className="subs"
      aria-label={label}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={(e) => setKeys(e.target.matches(':focus-visible'))}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setKeys(false)}
    >
      {rows.map((r) => row(r.item, r.leaving))}
    </div>
  );
}

/** Rename in place, like Finder: Return keeps the new name, Esc puts the old one back. */
function RenameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [v, setV] = useState(name);
  const done = useRef(false);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(keep ? v.trim() : null);
  };
  return (
    <input
      className="rename"
      aria-label="Name"
      value={v}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
    />
  );
}

/** True while the window is in front and visible, so what is on screen counts as seen. Also pauses CSS animations when unfocused/hidden. */
function useLooking() {
  const get = () => document.visibilityState === 'visible' && document.hasFocus();
  const [on, setOn] = useState(get);
  useEffect(() => {
    const sync = () => {
      const active = get();
      document.documentElement.classList.toggle('anim-paused', !active);
      if (!active) document.getAnimations?.().forEach(settle);
      setOn(active);
    };
    // Only what loops may stop where it is. A pane sliding in or a message fading in jumps to its end instead: paused at
    // its first frame, it stayed 18px off, or see-through, for as long as another app was in front.
    const settle = (a: Animation) => {
      const n = a.effect?.getComputedTiming().iterations;
      if (a instanceof CSSAnimation && n !== undefined && Number.isFinite(n)) a.finish();
    };
    const started = (e: AnimationEvent) => {
      if (!document.documentElement.classList.contains('anim-paused')) return;
      (e.target as Element).getAnimations?.({ subtree: true }).forEach(settle);
    };
    sync();
    document.addEventListener('animationstart', started, true);
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
      document.removeEventListener('animationstart', started, true);
      document.documentElement.classList.remove('anim-paused');
    };
  }, []);
  return on;
}
