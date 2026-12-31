import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { forgetPrCards, knowPrs } from './pr-link';
import { createPortal, flushSync } from 'react-dom';
import type { AccountsView, Group, Project, RemoteAccountView, Snapshot, Task } from '../shared/types';
import { agentLabel } from '../shared/types';
import { replyText } from '../shared/reply-text';
import { projectRunning } from '../shared/task-meta';
import { showInSidebar } from '../shared/active-chats';
import { api, apiFor, followState, getActiveRemote, isAborted, localApi, setActiveRemote, subscribe, subscribeRemote, token, type ApiError, type ProfileId } from './api';
import { speaksFor } from './active-remote';
import { ProfileKeeper } from './profiles';
import { KeepPlaces } from './chat-place';
import { openQuestionKeys, settleAnswers } from './pending-answer';
import { escapeTaken } from './escape';
import { Badge, Icon, NeedMark } from './ui';
import { BIG_FACE, MoreRow, NeedsBelow, RowEnd, RowWords, SIDE_FACE, SideHead, rowTip, rowWhen } from './side-list';
import { useSideLook } from './side-look';
import { MENU_EVENT } from './menu-bar';
import { allApps, classicList, foldedRaw, foldedSections, lastWords, sideSections, type SideItem, type SideLook, type SideSection } from '../shared/side';
import { appOwner, type BotApp } from '../shared/apps';
import { AppAvatar, ProjectAvatar } from './avatar';
import { Chat, TaskPanel, editNext, useMinute } from './views';
import { MenuHost, closeMenus, confirmFirst, onMenu, openMenuUnder, setToaster, toast, toastGo, withUndo, type MenuItem, type ToastOpts } from './menu';
import { talkNames } from './talk';
import { DeleteGroupDialog, NewBot, NewGroup } from './dialogs';
import { GroupMain, GroupRow, unreadIn } from './groups';
import { ConnectHost, resetAgentsForAccount } from './agents';
import { ConnLost, SideDock } from './side-dock';
import { UpdateButton } from './update-card';
import { Palette, flashMessage } from './palette';
import { FindBar } from './find';
import type { SettingsSection } from './settings';
import { ComputerPane } from './pane';
import { resetComputersForAccount } from './computers';
import { CHAT_MIN_W, Head, PANEL_W, SidePanel, WorkButton, panelTabs, type Column, type PanelTab } from './frame';
import type { DetailsPage } from './details';
import { closeArtifact, dockedOf, openArtifact, openNow, restoreArtifact, useOpenArtifact, type OpenArtifact } from './artifact-window';
import { D, EASE, reduced, settleMotion, usePresence } from './motion';
import { LatestList } from './latest-list';
import { latestFirst } from '../shared/order';
import { spaceOf } from '../shared/spaces';
import { needsNow, sections } from '../shared/task-sections';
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
import { appMessages, leadMessages, taskMessages } from './msg-index';
import { AppIcon } from './artifact';
import { perList } from './per-list';
import { keepSnap } from './snap-now';
import { settleSends } from './pending-send';
import { flushTaps } from './tap';
import { playedAll } from './travel';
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
  /** Show the project's sandbox, on the Computer page of Details. An open task stays open. */
  openBrowser: () => void;
  /** Opens a link from a reply in the project's sandbox, or in your own browser. From a task's reply, the task stays open. */
  openLink: (projectId: string, url: string, where?: 'here' | 'external', fromTask?: boolean) => void;
  /** Opens a local file/path link from a reply (in the file viewer, in another app, or in Finder). */
  openFile: (opts: { projectId?: string; taskId?: string; groupId?: string; href: string; action?: 'view' | 'open' | 'reveal' }) => void;
  /** Opens Settings, at a section if given. */
  openSettings: (section?: SettingsSection) => void;
  /** Shows the project's Memory, with one note open to edit when given. */
  openMemory: (editNoteId?: string) => void;
  /** The open project's settings (its AI, model and effort, folders…), in Details. */
  openProjectSettings: () => void;
  /** The project's tasks, in the column beside its chat. The changes standing in its place close. */
  openWork: () => void;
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
const CTX_ACTIONS = ['run', 'refreshAcc', 'openTask', 'openBrowser', 'openLink', 'openFile', 'openSettings', 'openMemory', 'openProjectSettings', 'openWork', 'openChat', 'openInspector', 'switchAccount'] as const satisfies readonly (keyof Ctx)[];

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
// The sidebar is one list with a quiet top (owner's pick, 2026-12-28): beside the traffic lights only the button that
// closes it. Closed, it is gone and that button stays where it was (owner, 2026-12-22: the folded rail was an almost
// empty strip).
const SIDE_MIN_W = 272;
/** What it opens at until you drag it. Classic's rows have a line of words, so they get a little more. */
const SIDE_DEFAULT_W: Record<SideLook, number> = { classic: 304, compact: SIDE_MIN_W };
const SIDE_MAX_W = 404;
// Dragging the sidebar narrower than this closes it.
const SIDE_SNAP_CLOSE = 190;
/** Whether you put the Work column away ('away'). */
const WORK_KEY = 'surfers-work';
const SECTIONS_KEY = 'surfers-side-folded';

/** How the window stood in a profile when you left it, so coming back is coming back to it. In memory only. */
interface Place {
  /** The profile that was drawn: a switch that came before this one was drawn leaves nothing to note. */
  profile: ProfileId;
  pid: string | null;
  gid: string | null;
  threadId: string | null;
  taskId: string | null;
  view: Exclude<View, 'settings'>;
  taskComputerFor: string | null;
  browser: boolean;
  column: Column;
  groupPanelOpen: boolean;
  shut: SideSection[];
  moreOut: boolean;
  memOpen: string;
  skillOpen: string;
  newSince: { pid: string; at: number } | null;
  art: OpenArtifact | null;
}

/** After a switch, how long new messages may take to come before what is on screen counts as read. */
const CATCH_UP_MS = 3000;

/** What this computer has going on, for the account switcher while you are in another account. */
function statsOf(snap: Snapshot): { needs: number; working: number } {
  let working = 0;
  let needs = 0;
  for (const t of snap.tasks) {
    if (t.status === 'working') working++;
    else if (needsNow(t, Date.now())) needs++;
  }
  for (const p of snap.projects) if (p.leadBusy) working++;
  for (const m of snap.messages) if ((m.role === 'form' && m.form?.status === 'open') || m.blocked) needs++;
  return { needs, working };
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
  // Each profile has its own; only this computer's is saved, so another's ids never land in it.
  const openedIn = useRef<Record<string, Record<string, string>>>({ local: openedOnMac() });
  const [activeRemoteId, setActiveRemoteId] = useState<ProfileId>(null);
  const lastKey = activeRemoteId || 'local';
  const opened = (openedIn.current[lastKey] ||= {});
  /** remember() for what belongs to this computer's own profile. Another account's lasts while the window is open. */
  const keep = (key: string, value: string | null) => void (activeRemoteId || remember(key, value));
  const [threadId, setThreadId] = useState<string | null>(() => (gid && opened[gid]) || null);
  // What fills the sheet besides the chat: Memory or Skills, opened from the side panel.
  const [view, setView] = useState<Exclude<View, 'settings'>>('chat');
  const [taskId, setTaskId] = useState<string | null>(() => (!gid && pid && opened[pid]) || null);
  // Task panel showing its crew's computer screen (holds the taskId it was opened for, mirroring GroupMain).
  const [taskComputerFor, setTaskComputerFor] = useState<string | null>(null);
  // The sandbox lives on the Computer page of Details; Open large shows it in the chat's place.
  const [browser, setBrowser] = useState(false);
  // The column beside the chat (frame.tsx): a project's Work stays out unless you put it away; Details opens in it.
  const [column, setColumn] = useState<Column>(() => ({ work: recall(WORK_KEY) !== 'away', details: false, n: 0, peek: false }));
  const [winW, setWinW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setWinW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  // Group Details side panel on the right (Model 1): mutually exclusive with an open thread or split artifact.
  const [groupPanelOpen, setGroupPanelOpen] = useState(false);
  // The sidebar: drag its edge to resize it (302–404px); drag it under 190px, press its button or ⌘\ to close it.
  const appRef = useRef<HTMLDivElement>(null);
  // The sidebar list's scroll bar width, as --sbw on the list's column: the list gives that room up from its right padding
  // (styles.css), so its rows end on the same line whether or not it scrolls.
  const sideScroll = useRef<HTMLDivElement | null>(null);
  const sideList = useCallback((el: HTMLDivElement | null) => {
    sideScroll.current = el;
    if (el?.parentElement) el.parentElement.style.setProperty('--sbw', `${el.offsetWidth - el.clientWidth}px`);
  }, []);
  const look = useSideLook();
  // null: never dragged, or double-clicked back, so each look opens at its own width.
  const [sideOwnW, setSideOwnW] = useState<number | null>(() => {
    const saved = Number(recall(SIDE_W_KEY));
    return saved > 0 ? clampSideW(saved) : null;
  });
  const sideW = sideOwnW ?? SIDE_DEFAULT_W[look];
  const setSideW = useCallback((w: number) => setSideOwnW(w === SIDE_DEFAULT_W[look] ? null : w), [look]);
  const [sideCollapsed, setSideCollapsed] = useState<boolean>(() => recall(SIDE_FOLD_KEY) === '1');
  const [sideDragging, setSideDragging] = useState(false);
  // The sections of the list you folded.
  const [shut, setShut] = useState<SideSection[]>(() => foldedSections(recall(SECTIONS_KEY)));
  const foldSection = (x: SideSection) => {
    const next = shut.includes(x) ? shut.filter((y) => y !== x) : [...shut, x];
    setShut(next);
    keep(SECTIONS_KEY, foldedRaw(next));
  };
  // Classic: whether what stands behind "10 more" is out. Every start begins with the short list.
  const [moreOut, setMoreOut] = useState(false);
  const [sideSnapZone, setSideSnapZone] = useState(false);
  useEffect(() => {
    remember(SIDE_W_KEY, sideOwnW ? String(sideOwnW) : null);
  }, [sideOwnW]);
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
    [sideW, setSideW],
  );
  const openArt = useOpenArtifact();
  // What stands on the right, also while an artifact opened full screen covers it.
  const docked = dockedOf(openArt);
  useEffect(() => {
    if (docked) setGroupPanelOpen(false);
  }, [docked?.key]);
  useEffect(() => {
    remember(WORK_KEY, column.work ? null : 'away');
  }, [column.work]);
  // A memory file picked in the panel, for Memory to open; and the one it has open, for the panel to mark.
  const [memWant, setMemWant] = useState<{ id: string; n: number } | undefined>(undefined);
  const [memOpen, setMemOpen] = useState('');
  // A skill picked in the panel, for SkillsView to open.
  const [skillWant, setSkillWant] = useState<{ id: string; n: number } | undefined>(undefined);
  const [skillOpen, setSkillOpen] = useState('');
  const [modal, setModal] = useState<null | 'newbot' | 'newproject' | 'newgroup' | 'groupsettings' | 'deletegroup' | 'settings' | 'inspect'>(null);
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
  const [remoteOffline, setRemoteOffline] = useState(false);
  const [remoteErr, setRemoteErr] = useState<RemoteLoadError | null>(null);
  const [addRemoteOpen, setAddRemoteOpen] = useState(false);
  const [localStats, setLocalStats] = useState({ needs: 0, working: 0 });
  const localAcc = useRef<AccountsView | null>(null);
  // Just switched: what is new since you left hasn't come yet.
  const [catchingUp, setCatchingUp] = useState(false);
  // What is on screen is the copy kept of another computer, and that one hasn't answered since you came back.
  const [behind, setBehind] = useState(false);
  // What went wrong in a profile that wasn't on screen, or was still showing when you left it: said when you are back.
  const heldErrors = useRef(new Map<ProfileId, string[]>());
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
    // It is about the profile you just left (its answer came after you switched): not over this one.
    const other = speaksFor();
    if (other) {
      if (o.error) heldErrors.current.set(other.id, [...(heldErrors.current.get(other.id) || []), text]);
      o.gone?.();
      return 0;
    }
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
  // You switch: every toast goes at once, settled for the profile it is about. Its failures wait there.
  const putAwayToasts = useCallback((profile: ProfileId) => {
    const live = list.current.filter((t) => !t.leaving);
    list.current = [];
    for (const t of live) window.clearTimeout(timers.current.get(t.id)), timers.current.delete(t.id);
    const errors = live.filter((t) => t.error).map((t) => t.text);
    if (errors.length) heldErrors.current.set(profile, errors);
    live.forEach((t) => t.gone?.());
    sync();
  }, []);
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
  // Every profile you use keeps its own copy and place (profiles.ts); only the one on screen is drawn.
  const keeper = useMemo(() => {
    let first = true;
    return new ProfileKeeper<Place>({
      follow: (id, onSnap, onError, onAnswer) => followState(onSnap, onError, id, onAnswer),
      onAnswer: (id) => id === getActiveRemote() && setBehind(false),
      visible: () => document.visibilityState === 'visible',
      onSnap: (id, next) => {
        settleAnswers(openQuestionKeys(next), id);
        if (!id) {
          const now = statsOf(next);
          setLocalStats((was) => (was.needs === now.needs && was.working === now.working ? was : now));
        }
        if (id !== getActiveRemote()) return settleSends(next, Date.now(), id);
        if (first) (first = false), preloadScreens();
        keepSnap(next);
        setSnap(next);
        setLoadErr(null);
        setRemoteOffline(false);
        setRemoteErr(null);
      },
      onDropped: (id) => {
        delete openedIn.current[id];
        heldErrors.current.delete(id);
        if (id !== getActiveRemote()) return;
        closeArtifact();
        keepSnap(null);
        setSnap(null);
      },
      onError: (id, e) => {
        if (isAborted(e) || id !== getActiveRemote()) return;
        if (id) {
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
    });
  }, []);
  // Started here and stopped in the cleanup, so it starts again when React runs the effect again (StrictMode in dev).
  useEffect(() => {
    keeper.start();
    return () => keeper.stop();
  }, [keeper]);
  // Before paint: an account that was signed out, or moved to another computer, never shows its old copy.
  useLayoutEffect(() => keeper.setAccounts(remoteAccounts), [keeper, remoteAccounts]);
  const refresh = keeper.refresh;
  /** Does it only while this profile is still the one on screen, for what follows an answer. */
  const ifStillHere = (fn: () => void) => () => void (getActiveRemote() === activeRemoteId && fn());
  const refreshAcc = useCallback(async () => {
    if (getActiveRemote()) return;
    const next = await localApi<AccountsView>('GET', '/api/accounts');
    localAcc.current = next;
    if (!getActiveRemote()) setAcc(next);
  }, []);

  // How the window stands now, for when you switch (set on every draw, below).
  const placeNow = useRef<Place | null>(null);
  const switchAccount = useCallback(
    (nextId: ProfileId) => {
      const from = getActiveRemote();
      if (nextId === from) return;
      // What you tapped or undid here goes to the computer you did it on, and nothing of here stays over the other.
      flushTaps();
      putAwayToasts(from);
      closeMenus();
      // The last draw may still be of the profile before this one, when you switch twice in a blink.
      const left = placeNow.current?.profile === from ? { ...placeNow.current, art: openNow() } : undefined;
      // Stop the other computer's reads synchronously before touching React state, freeing browser connections at once.
      setActiveRemote(nextId);
      const { snap: had, place } = keeper.activate(nextId, left);
      const back = place || null;
      keepSnap(had);
      forgetPrCards();
      // All in one draw, so no frame ever shows one profile's chat beside the other's list.
      flushSync(() => {
        setActiveRemoteId(nextId);
        setRemoteOffline(false);
        setRemoteErr(null);
        setLoadErr(null);
        setSnap(had);
        setAcc(nextId ? (localAcc.current ? { ...ACC_PENDING, inApp: localAcc.current.inApp } : null) : localAcc.current);
        setPid(back ? back.pid : nextId ? null : recall('surfers-project'));
        setGid(back ? back.gid : nextId ? null : recall('surfers-group'));
        setTaskId(back ? back.taskId : null);
        setThreadId(back ? back.threadId : null);
        setView(back ? back.view : 'chat');
        setBrowser(!!back?.browser);
        setTaskComputerFor(back ? back.taskComputerFor : null);
        setColumn((c) => back?.column || (c.details || c.peek ? { ...c, details: false, peek: false } : c));
        setGroupPanelOpen(!!back?.groupPanelOpen);
        setShut(back ? back.shut : foldedSections(nextId ? null : recall(SECTIONS_KEY)));
        setMoreOut(!!back?.moreOut);
        setNewSince(back ? back.newSince : null);
        setMemWant((w) => (back?.view === 'memory' && back.memOpen ? { id: back.memOpen, n: (w?.n || 0) + 1 } : undefined));
        setSkillWant((w) => (back?.view === 'skills' && back.skillOpen ? { id: back.skillOpen, n: (w?.n || 0) + 1 } : undefined));
        setModal(null);
        setPalette(false);
        setRenaming(null);
        setViewingFile(null);
        setInspecting(null);
        setDeleteTarget(null);
        setCatchingUp(!!had);
        setBehind(!!nextId && !!had);
        restoreArtifact(back ? back.art : null);
        resetAgentsForAccount(false);
        resetComputersForAccount();
      });
      // Coming back is not opening: it stands there, nothing slides or fades in. Again for what effects started.
      if (had) settleMotion(), requestAnimationFrame(settleMotion);
      for (const text of heldErrors.current.get(nextId) || []) showToast(text, { error: true });
      heldErrors.current.delete(nextId);
    },
    [keeper, putAwayToasts, showToast],
  );

  // If the active remote account was removed or revoked from the home computer, switch cleanly back to local.
  useEffect(() => {
    if (!activeRemoteId || remoteAccounts.some((a) => a.id === activeRemoteId)) return;
    // After this draw is done: switching draws at once.
    queueMicrotask(() => {
      if (getActiveRemote() !== activeRemoteId) return;
      switchAccount(null);
      showToast('Disconnected from remote account');
    });
  }, [activeRemoteId, remoteAccounts, switchAccount, showToast]);

  // A kept copy is shown while its computer is asked, but not once that one turns out not to answer.
  const remoteStatus = activeRemote ? resolveRemoteStatus(activeRemote, { hasSnap: !!snap && !(behind && remoteErr), offline: remoteOffline, err: remoteErr }) : null;
  const remoteReadyKey =
    activeRemote && !activeRemote.waiting && !activeRemote.refused && activeRemote.host?.online && !activeRemote.host?.tooOld
      ? `${activeRemote.id}:${activeRemote.host.id}`
      : '';

  // Subscribe to the active remote account's E2E event stream while viewing it.
  useEffect(() => {
    if (!token || !activeRemoteId) return;
    return subscribeRemote(
      activeRemoteId,
      () => {
        setRemoteOffline(false);
        setRemoteErr(null);
        keeper.changed(activeRemoteId);
      },
      (off) => setRemoteOffline(off),
    );
  }, [activeRemoteId, keeper]);

  // You are in a profile whose computer can answer (you switched, or it was allowed or came online): its copy is on
  // screen already when it was kept, and only what is new is asked for. At launch the event stream asks (below).
  const switched = useRef(false);
  useEffect(() => {
    if (activeRemoteId) switched.current = true;
    if (!token || !switched.current || (activeRemoteId && !remoteReadyKey)) return;
    setRemoteOffline(false);
    setRemoteErr(null);
    let on = true;
    const done = () => on && setCatchingUp(false);
    void keeper.refresh().then(done);
    const t = window.setTimeout(done, CATCH_UP_MS);
    resetAgentsForAccount(true);
    if (!activeRemoteId) refreshAcc().catch(() => {});
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [activeRemoteId, remoteReadyKey, keeper, refreshAcc]);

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

  useEffect(() => {
    if (!token) return;
    // A slow or failed answer is asked again later (the effect below), not a page error.
    refreshAcc().catch(() => {});
    // Every "changed" (and the stream's first message, when it opens or opens again) asks for what changed since
    // the window's cursor; a burst while a request is out is one more request. Coming back to the window checks too,
    // in case a message was missed while it slept. The window doesn't wait for accounts.
    // The profiles you aren't in are only marked as changed; they are caught up now and then (profiles.ts).
    const look = () => {
      if (document.visibilityState === 'visible') keeper.feed.poke();
      keeper.looked();
    };
    const far = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id !== getActiveRemote()) keeper.changed(id);
    };
    document.addEventListener('visibilitychange', look);
    window.addEventListener('surfers-remote-changed', far);
    const stop = subscribe(() => keeper.changed(null), setDown);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('surfers-remote-changed', far);
    };
  }, [keeper, refreshAcc]);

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
      // A read dropped because you switched profiles didn't fail.
      if (!isAborted(e)) showToast((e as Error).message, { error: true });
      return false;
    }
  }, [dismiss, showToast]);

  const projects = snap?.projects || [];
  const groups = snap?.groups || [];
  // Whether a crew member has a row: its own chat read from the message index, not the whole list per crew member.
  const inSidebar = (p: Project, open: string | null | undefined) => !!snap && showInSidebar(p, { groups: snap.groups, tasks: snap.tasks, messages: leadMessages(snap.messages, p.id) }, open);
  const visibleDefault = snap ? projects.filter((p) => inSidebar(p, null)) : projects;
  const group = gid ? groups.find((g) => g.id === gid) || null : null;
  // With nothing picked (first launch, or the open one was deleted), the first one there is.
  const project = projects.find((p) => p.id === pid) || visibleDefault.find((p) => spaceOf(p) === 'crews') || visibleDefault[0] || (!groups.length ? projects[0] : null) || null;
  useEffect(() => {
    if (!snap) return;
    // If no group is open and no direct chat is visible/selected, land on the first group rather than a hidden group-only crew member.
    if (!group && !project && groups.length > 0) {
      setGid(groups[0].id);
      keep('surfers-group', groups[0].id);
      return;
    }
    if (project && project.id !== pid) setPid(project.id);
  }, [snap, group, project, pid, groups]);

  // Without a thread, a group opens the thread you had open in it last.
  const pickGroup = (g: Group, th?: string | null) => {
    setGid(g.id);
    keep('surfers-group', g.id);
    setThreadId(th === undefined ? opened[g.id] || null : th);
    setGroupPanelOpen(false);
    setTaskId(null);
    setTaskComputerFor(null);
    setView('chat');
    setBrowser(false);
  };
  const pick = (p: Project, atTaskId?: string | null) => {
    if (p.id !== pid) setNewSince(null);
    // Someone else: the column is back to what it is at rest. The same one again: only what lay over the chat goes.
    setColumn((c) => (p.id !== pid || gid ? { ...c, details: false, peek: false } : c.peek ? { ...c, peek: false } : c));
    setGid(null);
    keep('surfers-group', '');
    setGroupPanelOpen(false);
    setPid(p.id);
    keep('surfers-project', p.id);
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
        if (docked) closeArtifact();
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
    if ((opened[at] || null) === open) return;
    if (open) opened[at] = open;
    else delete opened[at];
    keep(OPENED_KEY, JSON.stringify(opened));
  }, [opened, gid, pid, threadId, taskId]);
  // The column beside the chat. It has no room of its own on a narrow window: there it opens over the chat.
  const hasWork = !!project && !group && chatShape(project) !== 'plain';
  const narrow = winW - (sideCollapsed ? 0 : sideW) < CHAT_MIN_W + PANEL_W;
  const columnOpen = column.details || (hasWork && (narrow ? column.peek : column.work));
  const columnTab: PanelTab = column.details || !hasWork ? 'details' : 'work';
  // An artifact or the changes stand in the column's place. It is back by itself once they close.
  // One docked in another crew's chat waits there, and leaves this one's column alone.
  const dockedHere = (chat: string) => chat === 'lead:' + project?.id || !!snap?.tasks.some((t) => t.projectId === project?.id && chat === 'task:' + t.id);
  const columnAway = !!docked && dockedHere(docked.chat);
  const showWork = () => {
    if (columnAway) closeArtifact();
    setTaskComputerFor(null);
    setColumn((c) => ({ ...c, details: false, ...(narrow ? { peek: true } : { work: true }) }));
  };
  const showDetails = (page?: DetailsPage) => {
    if (columnAway) closeArtifact();
    setTaskComputerFor(null);
    setColumn((c) => ({ ...c, details: true, page, n: c.n + 1 }));
  };
  /** Out of Details (Work is back, if it was out), or off the chat it lay over. */
  const leaveColumn = () => {
    setColumn((c) => ({ ...c, details: false, peek: false }));
    // Focus goes back to the name that opens it.
    document.querySelector<HTMLElement>('.task-pill, .head-pill')?.focus({ preventScroll: true });
  };
  const hideColumn = () => {
    leaveColumn();
    if (hasWork && !narrow) setColumn((c) => ({ ...c, work: false }));
  };
  const toggleColumn = (tab: PanelTab) => {
    const on = columnOpen && !columnAway && columnTab === tab;
    if (tab === 'work') on ? hideColumn() : showWork();
    else on ? leaveColumn() : showDetails();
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
  // ⌘F find on the page is FindBar's own (find.tsx). ⌘K search, ⌘N new crew member, ⌘, settings, ⌘I details, ⌘1-⌘9 the pinned chats in their order (as in Messages), ⌥⌘1 Work and ⌥⌘2 Details, ⌘[ back to the lead or the chat.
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
      else if (!modal && project) toggleColumn('details');
    } else if (cmd(e) && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key) && !modal && !palette) {
      e.preventDefault();
      nav.current?.pin(Number(e.key) - 1);
    } else if (cmd(e) && e.altKey && !altGr(e) && !e.shiftKey && /^Digit[1-5]$/.test(e.code) && !modal && snap && project && !group) {
      // The side panel's tabs had ⌘1-⌘5 until the pins took them (2026-12-15). The code, not the key: ⌥ changes what a digit types.
      const tab = panelTabs(project)[Number(e.code.slice(5)) - 1];
      if (!tab) return;
      e.preventDefault();
      toggleColumn(tab);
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
    // An item of the Mac's menu bar that has no shortcut to press instead (menu-bar.ts).
    const fromMenu = (e: Event) => (e as CustomEvent<string>).detail === 'new-project' && setModal('newproject');
    window.addEventListener('keydown', key);
    window.addEventListener('keydown', details, true);
    window.addEventListener(MENU_EVENT, fromMenu);
    return () => {
      window.removeEventListener(MENU_EVENT, fromMenu);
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
    if (!focusKey || modal || palette || column.details || groupPanelOpen || renaming || browser || view !== 'chat') return;
    const frame = requestAnimationFrame(() => {
      const target =
        (threadId || taskId ? document.querySelector<HTMLElement>('.g-panel .composer .rich') : null) ||
        document.querySelector<HTMLElement>('.main .composer .rich');
      if (target && !document.activeElement?.closest('[role=dialog], .backdrop, input, textarea')) {
        target.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusKey, modal, palette, column.details, groupPanelOpen, renaming, browser, view, threadId, taskId]);

  // Unread badges. You are "looking" at the open chat while the window is in front and the chat is on screen.
  const looking = useLooking();
  // An open task takes the chat's place (owner's pick 2026-12-07, after Qoder's task list on the left): one chat,
  // one header and one message box on screen, never a task in half the window beside its crew's chat. The crew's
  // name in the sidebar, Back or Esc go back to its chat. An artifact the crew's own chat opened keeps the chat.
  const leadArtOpen = !!project && !group && docked?.chat === 'lead:' + project.id;
  const focusTask = !browser && !leadArtOpen && taskId && view === 'chat' && snap?.tasks.some((t) => t.id === taskId) ? taskId : null;
  // Back from a task the chat is simply there: what came in it before doesn't come in again.
  useLayoutEffect(() => void (focusTask || playedAll(document.querySelector('.main'))), [focusTask]);
  // What the task made sits beside it, where the task's own computer view would be.
  const taskArtOpen = !!focusTask && docked?.chat === 'task:' + focusTask;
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
    // Just switched to this profile: once what is new has come, so it counts as new and gets its line.
    if (!project || !looking || !chatShown || catchingUp) {
      arrived.current = '';
      return;
    }
    const api = apiFor(activeRemoteId);
    if (arrived.current !== project.id) {
      arrived.current = project.id;
      setNewSince(leadNew ? { pid: project.id, at: project.seenAt ?? 0 } : (n) => (n?.pid === project.id ? n : null));
      // Opening it again clears your own "Mark as unread" (marking the open one keeps its dot until you come back).
      if (project.unread && !leadNew) void api('POST', `/api/projects/${project.id}/seen`).catch(() => {});
    }
    if (leadNew || chatTasksNew) void api('POST', `/api/projects/${project.id}/seen`).catch(() => {});
  }, [activeRemoteId, catchingUp, project, looking, chatShown, leadNew, chatTasksNew]);
  // An open task counts as seen. That also brings back the chat of one resolved long ago (state-compact.ts).
  useEffect(() => {
    if (!snap || !looking || !taskId || catchingUp) return;
    const t = snap.tasks.find((x) => x.id === taskId);
    if (t && (t.archived || jobNew(t))) void apiFor(activeRemoteId)('POST', `/api/tasks/${t.id}/seen`).catch(() => {});
  }, [activeRemoteId, catchingUp, snap, looking, taskId]);
  // Coming back to the window checks open pull requests now (one may have merged meanwhile), at most every 15 seconds.
  const prsChecked = useRef(0);
  useEffect(() => {
    if (!looking || Date.now() - prsChecked.current < 15_000) return;
    prsChecked.current = Date.now();
    void apiFor(activeRemoteId)('POST', '/api/prs/refresh').catch(() => {});
  }, [looking]);

  // Dialogs, Settings and the side panel stay a moment after closing so they can animate out.
  const [shownModal, modalClosing] = usePresence(modal, D.d1);
  const [columnShown] = usePresence(columnOpen, D.d3);
  // Notifications skip the chat you're looking at, so the server hears which one that is: none of this computer's
  // while you are in another account.
  const viewingChat = !activeRemoteId && looking && !modal && (focusTask || (chatShown && pid)) ? `${pid}:${focusTask || ''}` : '';
  useEffect(() => {
    const [projectId, task] = viewingChat.split(':');
    void localApi('POST', '/api/viewing', { looking: !!viewingChat, projectId: projectId || null, taskId: task || null }).catch(() => {});
    // Told again after a reconnect: a restarted server starts out knowing nothing.
  }, [viewingChat, down]);
  // A click on a notification (or its Open or Review button): the app's shell brings the window up, the server says which chat.
  const openAfter = useRef<Event | null>(null);
  useEffect(() => {
    const open = (e: Event) => {
      // It is always about this computer's own chats: back to them first, then there.
      if (activeRemoteId) {
        openAfter.current = new CustomEvent('surfers-open', { detail: (e as CustomEvent).detail });
        return switchAccount(null);
      }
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
      keep('surfers-project', projectId);
      setModal(null);
      setView('chat');
      setBrowser(false);
      setTaskId(task && snap.tasks.some((t) => t.id === task) && chatShape(snap.projects.find((p) => p.id === projectId)) !== 'plain' ? task : null);
    };
    window.addEventListener('surfers-open', open);
    const waiting = openAfter.current;
    if (waiting && !activeRemoteId && snap) {
      openAfter.current = null;
      open(waiting);
    }
    return () => window.removeEventListener('surfers-open', open);
  }, [snap, pid, activeRemoteId, switchAccount]);
  // Talk instead of type: who it may be about, and where your words are when you went to another chat mid-sentence.
  useEffect(() => talkNames(() => [...(snap?.projects || []), ...(snap?.groups || [])].map((x) => x.name)), [snap?.projects, snap?.groups]);
  useEffect(() => {
    const leftBehind = (e: Event) => {
      const [kind, id] = (e as CustomEvent<{ key: string }>).detail.key.split(':');
      const t = kind === 'task' ? snap?.tasks.find((x) => x.id === id) : undefined;
      const p = snap?.projects.find((x) => x.id === (kind === 'lead' ? id : undefined));
      const th = kind === 'thread' ? snap?.threads?.find((x) => x.id === id) : undefined;
      const g = snap?.groups?.find((x) => x.id === (kind === 'group' ? id : th?.groupId));
      const name = (t?.title || p?.name || g?.name) ?? '';
      if (!name) return toast('Stopped listening. Your words are in the chat you left.');
      toastGo(`Stopped listening. Your words are in ${name}.`, 'Go back', () => (g ? pickGroup(g, th?.id ?? null) : window.dispatchEvent(new CustomEvent('surfers-open', { detail: { projectId: t?.projectId || p!.id, taskId: t?.id } }))));
    };
    window.addEventListener('surfers-talk-left', leftBehind);
    return () => window.removeEventListener('surfers-talk-left', leftBehind);
  });
  // What the window hands down keeps one identity while only the window's own state changes (the side panel opening,
  // a dialog), so the chats, which are memoised, don't render all their messages again. Its actions call the newest ones.
  // Messages you sent that this snapshot has now leave the store, after the chat drew the saved copies in their place.
  useEffect(() => {
    if (snap) settleSends(snap, Date.now(), activeRemoteId);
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

  placeNow.current = { profile: activeRemoteId, pid, gid, threadId, taskId, view, taskComputerFor, browser, column, groupPanelOpen, shut, moreOut, memOpen, skillOpen, newSince, art: null };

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
      // Something you started in a profile you have left since: it doesn't open over this one.
      if (speaksFor()) return;
      setView('chat');
      setBrowser(false);
      // A bot's work for a group thread stays hidden: opening it opens its thread instead.
      const t = id ? snapNow.tasks.find((x) => x.id === id) : undefined;
      const th = t?.threadId ? snapNow.threads?.find((x) => x.id === t.threadId) : undefined;
      const g = th ? groups.find((x) => x.id === th.groupId) : undefined;
      if (th && g) return pickGroup(g, th.id);
      if (t && (gid || t.projectId !== pid)) {
        setGid(null);
        keep('surfers-group', '');
        setPid(t.projectId);
        keep('surfers-project', t.projectId);
      }
      // A plain chat (a crew with no repo) has no task to open: its work shows in the chat, so the chat opens.
      if (t && !opts?.steps && !opts?.computer && plainTask(t, snapNow.projects.find((x) => x.id === t.projectId))) {
        setTaskId(null);
        return;
      }
      // The task takes the chat's place. An artifact the crew's own chat had open beside it goes with the chat.
      if (id && docked?.chat.startsWith('lead:')) closeArtifact();
      setTaskId(id);
      setTaskComputerFor(id && opts?.computer ? id : null);
      // Over the chat, the column makes way for what you opened.
      setColumn((c) => (c.peek ? { ...c, peek: false } : c));
    },
    openBrowser: () => {
      if (!browser) showDetails('computer');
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
        // Its profile isn't on screen any more: nothing of it opens over this one.
        if (getActiveRemote() !== activeRemoteId) return;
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
    openProjectSettings: () => showDetails(),
    openWork: () => showWork(),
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
  const needs = (p: Project) => snapNow.tasks.some((t) => t.projectId === p.id && !t.threadId && needsNow(t, Date.now())) || leadNeeds(p);
  // A message waiting for an AI says so on its row's tip, in place of the last line.
  const blockedLine = (p: Project) => {
    const b = perList(leadMessages(snapNow.messages, p.id), 'blocked', () => leadMessages(snapNow.messages, p.id).find((m) => m.blocked))?.blocked;
    return b ? (b.why === 'off' ? 'Connect an AI' : b.why === 'signin' ? `${agentLabel(b.agent)} sign-in expired` : b.why === 'error' ? `${agentLabel(b.agent)} stopped` : `${agentLabel(b.agent)} hit its usage limit`) : '';
  };
  // A project's tasks, listed in its Work column (work.tsx). A bot's work for a group thread stays hidden: it shows in the thread. A crew
  // with no repo has no jobs to list: its work lives in its chat.
  const tasksOf = (p: Project) => (chatShape(p) === 'plain' ? [] : snapNow.tasks.filter((t) => t.projectId === p.id && !t.threadId));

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
        if (getActiveRemote() !== activeRemoteId) return;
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
        keep('surfers-project', '');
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
      { label: spaceOf(p) === 'projects' ? 'Project settings…' : 'Crew member settings…', key: shortcut('⌘I'), run: () => (pick(p), showDetails()) },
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

  // What a crew member's row, and a folded section, counts as new: the open chat counts its own new replies only.
  // A plain chat (no repo) has no task to open, so its tasks never count here (rowTasksUnread).
  const rowNew = (p: Project, open: boolean) => (open ? (looking && chatShown ? 0 : leadNew) : unreadOf(p) + rowTasksUnread(p, snapNow.tasks, jobNew));
  // Marked unread by you: shows until you open it again. On the open row it shows too, so the mark is seen to land.
  const marked = (x: { unread?: boolean }, _open: boolean) => !!x.unread;
  const pinProject = (p: Project) => void run(() => api('PATCH', `/api/projects/${p.id}`, { pinned: !p.pinnedAt }));
  /** The name on a crew member's or project's row, or its field while you rename it, then the muted mark. */
  const rowName = (p: Project) => (
    <>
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
    </>
  );
  // One row per crew member and per project, and never a task under it (owner's pick 2026-12-28, "B"): a project's tasks
  // are in its Work column, and its row says how much is new there. A press opens the chat; a press on the yellow mark
  // goes straight to the task that waits for you.
  // big: Classic's row, with the chat's last words (or what it asks) under its name.
  const row = (p: Project, big = false) => {
    const open = !group && project?.id === p.id;
    const fresh = rowNew(p, open);
    // While you rename it, the row is not a button, so typing a space doesn't open it.
    const RowTag = (renaming === p.id ? 'div' : 'button') as 'button';
    const needNow = needs(p);
    const asks = sections(tasksOf(p), Date.now()).needs.find((t) => t.id !== taskId);
    const says = big ? blockedLine(p) || (asks ? replyText(asks.question?.text || '') || asks.title : lastWords(p.lastLine) || p.job || '') : '';
    return (
      <div className="pgroup" data-project={spaceOf(p) === 'projects' ? p.name : undefined}>
        <RowTag
          className={'prow' + (big ? ' big' : '') + (fresh || needNow || marked(p, open) ? ' has-new' : '')}
          data-press={renaming === p.id ? undefined : ''}
          data-list-item={renaming === p.id ? undefined : ''}
          aria-current={open ? 'page' : undefined}
          data-tip={renaming === p.id ? undefined : rowTip(big ? says : blockedLine(p) || replyText(p.lastLine))}
          data-tip-cut={big ? '' : undefined}
          data-tip-pos="right"
          data-needs={needNow ? p.name : undefined}
          {...(renaming === p.id ? {} : { onClick: () => pick(p, null), onContextMenu: onMenu(() => [...(fresh || needNow || marked(p, open) ? rowWhen(p.lastActivity) : []), ...projectMenu(p, open)]), onKeyDown: delKey(() => del(p)) })}
        >
          <span className="prow-av">
            <ProjectAvatar project={p} size={big ? BIG_FACE : SIDE_FACE} />
          </span>
          {big ? <RowWords name={rowName(p)} says={says} /> : rowName(p)}
          {renaming !== p.id && (
            <RowEnd
              at={p.lastActivity}
              pinned={!!p.pinnedAt}
              onPin={() => pinProject(p)}
              needs={needNow}
              onNeeds={asks && { title: asks.title, go: () => ctx.openTask(asks.id) }}
              fresh={fresh}
              marked={marked(p, open)}
            />
          )}
        </RowTag>
      </div>
    );
  };

  // Everything you can open, latest worked first (pinned ones first): all groups and the crew with a chat of their
  // own (Model 1 hides 0-DM group-only crew and tucked-away DMs), then in sections (shared/side.ts).
  const openDirectId = !group ? project?.id : null;
  const visibleProjects = projects.filter((p) => inSidebar(p, openDirectId));
  const hiddenIn = (x: 'crews' | 'projects') => projects.filter((p) => !visibleProjects.includes(p) && spaceOf(p) === x);
  const sideItems: SideItem[] = latestFirst<Project | Group>(groups, visibleProjects).map((x) => ({
    id: x.id,
    p: visibleProjects.find((y) => y.id === x.id),
    g: groups.find((y) => y.id === x.id),
  }));
  const bySection = sideSections(sideItems);
  const pinnedItems = bySection.pinned;
  const openItem = (x: SideItem) => (x.g ? pickGroup(x.g) : x.p ? pick(x.p) : undefined);
  const isOpen = (x: SideItem) => x.id === (group ? group.id : project?.id);
  const groupNeeds = (g: Group) => (snapNow.threads || []).some((th) => th.groupId === g.id && threadStatus(th, snapNow.tasks) === 'needs');
  const itemNeeds = (x: SideItem) => (x.p ? needs(x.p) : !!x.g && groupNeeds(x.g));
  const itemNew = (x: SideItem) =>
    x.p ? rowNew(x.p, isOpen(x)) : x.g && !isOpen(x) ? unreadIn(x.g, (snapNow.threads || []).filter((th) => th.groupId === x.g!.id), snapNow.messages) : 0;
  // A folded section still shows the chat you are in, and its heading speaks for the ones it hides.
  const shownIn = (x: 'crews' | 'projects') => (shut.includes(x) ? bySection[x].filter(isOpen) : bySection[x]);
  const hiddenSays = (x: 'crews' | 'projects') => {
    const out = shut.includes(x) ? bySection[x].filter((y) => !isOpen(y)) : [];
    return { needs: out.some(itemNeeds), fresh: out.reduce((n, y) => n + itemNew(y), 0) };
  };
  const classic = look === 'classic';
  const short = classicList(sideItems, {
    waits: (x) => itemNeeds(x) || itemNew(x) > 0 || marked((x.p || x.g)!, false),
    open: group ? group.id : project?.id,
    unfolded: moreOut,
    now: Date.now(),
  });
  // What the keys step through, and everything that can wait on you, both in the order it is drawn.
  const listItems = classic ? [...short.pinned, ...short.latest, ...(moreOut ? short.more : [])] : [...pinnedItems, ...shownIn('crews'), ...shownIn('projects')];
  const everyItem = classic ? [...short.pinned, ...short.latest, ...short.more] : [...pinnedItems, ...bySection.crews, ...bySection.projects];
  const apps = perList(appMessages(snapNow.messages), 'allApps', () => allApps(appMessages(snapNow.messages)));
  // An App opens in its owner's chat, so what you ask to change goes to whoever made it.
  const openApp = (a: BotApp) => {
    const owner = appOwner(a.m);
    const g = groups.find((x) => x.id === owner);
    const p = projects.find((x) => x.id === owner);
    if (g) pickGroup(g, null);
    else if (p) pick(p, null);
    openArtifact(a.m);
  };
  // What the closed sidebar's button says: what waits on you anywhere, here or on another account, and how much is new.
  const sideSays = () => {
    const elsewhere = (activeRemoteId ? localStats.needs : 0) + remoteAccounts.reduce((n, a) => n + (a.id === activeRemoteId ? 0 : a.summary?.needs || 0), 0);
    return { waiting: sideItems.filter(itemNeeds).length + elsewhere, fresh: sideItems.reduce((n, x) => n + itemNew(x), 0) };
  };
  nav.current = {
    // ⌘1 to ⌘9 open the pinned chats, in the order they show.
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
      for (const x of everyItem) {
        if (x.p) {
          const p = x.p;
          if (leadNeeds(p)) spots.push({ key: p.id, go: () => pick(p, null) });
          for (const t of snapNow.tasks) if (t.projectId === p.id && !t.threadId && needsNow(t, Date.now())) spots.push({ key: p.id + ':' + t.id, go: () => ctx.openTask(t.id) });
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
  const sideRow = (x: SideItem, big = false) =>
    x.g ? (
      <GroupRow
        key={x.id}
        ctx={ctx}
        group={x.g}
        big={big}
        open={group?.id === x.g.id}
        onOpen={(threadId) => (threadId ? pickGroup(x.g!, threadId) : pickGroup(x.g!))}
        onMenu={() => groupMenu(x.g!, group?.id === x.g!.id)}
        onPin={() => void run(() => api('PATCH', `/api/groups/${x.g!.id}`, { pinned: !x.g!.pinnedAt }))}
      />
    ) : x.p ? (
      row(x.p, big)
    ) : null;
  const bigRow = (x: SideItem) => sideRow(x, true);
  // What + adds, for the whole list or one section of it. Crew you hid, or who are only in a group, are offered too.
  const newMenu = (x?: 'crews' | 'projects'): MenuItem[] => {
    const again = (s: 'crews' | 'projects'): MenuItem[] =>
      x !== (s === 'crews' ? 'projects' : 'crews') && hiddenIn(s).length
        ? ['-', { head: s === 'projects' ? 'Open project' : 'Message crew' }, ...hiddenIn(s).slice(0, 8).map((p) => ({ label: p.name, run: () => pick(p) }))]
        : [];
    return [
      ...(x === 'projects'
        ? []
        : [
            { label: 'New crew member', key: shortcut('⌘N'), run: () => setModal('newbot') },
            { label: 'New group', key: shortcut('⇧⌘N'), run: () => setModal('newgroup') },
          ]),
      ...(x === 'crews' ? [] : [{ label: 'New project', run: () => setModal('newproject') }]),
      ...again('crews'),
      ...again('projects'),
    ];
  };
  const section = (x: 'crews' | 'projects') =>
    bySection[x].length > 0 && (
      <section data-section={x}>
        <SideHead
          section={x}
          folded={shut.includes(x)}
          onFold={() => foldSection(x)}
          {...hiddenSays(x)}
          addTip={x === 'crews' ? 'New crew member or group' : 'New project'}
          addMenu={x === 'crews' || hiddenIn(x).length > 0}
          onAdd={(b) => (x === 'projects' && !hiddenIn(x).length ? setModal('newproject') : openMenuUnder(b, newMenu(x)))}
        />
        <LatestList items={shownIn(x)} row={(y) => sideRow(y)} />
      </section>
    );
  const appRows = !shut.includes('apps') && (
    <LatestList
      items={apps.map((a) => ({ id: appOwner(a.m) + a.m.text, a }))}
      row={({ a }) => (
        <button className="prow app-row" data-press data-list-item data-tip={(groups.find((g) => g.id === appOwner(a.m)) || projects.find((p) => p.id === appOwner(a.m)))?.name} data-tip-pos="right" onClick={() => openApp(a)}>
          <span className="prow-av"><AppIcon title={a.m.text} icon={a.icon} size={24} /></span>
          <span className="prow-name">{a.m.text}</span>
        </button>
      )}
    />
  );
  const emptySide = !sideItems.length && (
    <p className="side-empty">
      {projects.length ? `No active chats. Click + or press ${shortcut('⌘K')} to start a group or message any crew member.` : 'Add a crew member or create a group to get started.'}
    </p>
  );
  const sideClassic = (
    <>
      {short.pinned.length > 0 && (
        <section data-section="pinned" aria-label="Pinned">
          <LatestList items={short.pinned} row={bigRow} />
        </section>
      )}
      {short.latest.length > 0 && (
        <section data-section="latest" aria-label="Latest">
          <LatestList items={short.latest} row={bigRow} />
        </section>
      )}
      {(short.more.length > 0 || apps.length > 0) && (
        <section data-section="more" aria-label="More">
          {short.more.length > 0 && <MoreRow label={moreOut ? 'Fewer' : `${short.more.length} more`} open={moreOut} onToggle={() => setMoreOut(!moreOut)} />}
          {moreOut && <LatestList items={short.more} row={(x) => sideRow(x)} />}
          {apps.length > 0 && <MoreRow label={shut.includes('apps') ? (apps.length === 1 ? '1 App' : `${apps.length} Apps`) : 'Hide Apps'} open={!shut.includes('apps')} onToggle={() => foldSection('apps')} />}
          {apps.length > 0 && appRows}
        </section>
      )}
      {emptySide}
    </>
  );
  const sideCompact = (
    <>
      {pinnedItems.length > 0 && (
        <section data-section="pinned">
          <SideHead
            section="pinned"
            note={
              <span className="side-h-keys" aria-hidden="true">
                {pinnedItems.length > 1 ? `${shortcut('⌘1')} – ${shortcut('⌘' + Math.min(9, pinnedItems.length))}` : shortcut('⌘1')}
              </span>
            }
          />
          <LatestList items={pinnedItems} row={(y) => sideRow(y)} />
        </section>
      )}
      {section('crews')}
      {section('projects')}
      {apps.length > 0 && (
        <section data-section="apps">
          <SideHead section="apps" folded={shut.includes('apps')} onFold={() => foldSection('apps')} />
          {appRows}
        </section>
      )}
      {emptySide}
    </>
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
              activeStatus={remoteStatus === 'live' && behind && !catchingUp ? 'loading' : remoteStatus}
              localLabel={localLabel}
              localNeeds={localStats.needs}
              localWorking={localStats.working}
              onPick={switchAccount}
              onPickHost={(id, hostId) =>
                void localApi('PATCH', `/api/remote-accounts/${id}`, { pickedHostId: hostId })
                  .then(() => {
                    // Another computer has other chats: nothing of the old one's stays.
                    if (id === getActiveRemote()) setRemoteErr(null), setRemoteOffline(false), keepSnap(null), setSnap(null);
                    void refreshRemoteAccounts();
                    keeper.restart(id);
                  })
                  .catch((e) => showToast((e as Error).message, { error: true }))
              }
              onSettings={() => setModal('settings')}
            />
          )
        }
        down={down}
        off={remoteNotLive}
        onSettings={() => setModal('settings')}
        onSearch={() => setPalette(true)}
        onNew={(b) => openMenuUnder(b, newMenu())}
      />
    </div>
  );

  const says = sideClosed ? sideSays() : { waiting: 0, fresh: 0 };
  const sideLabel = [
    sideClosed ? 'Open sidebar' : 'Close sidebar',
    says.waiting ? (says.waiting === 1 ? '1 needs you' : `${says.waiting} need you`) : '',
    says.fresh ? `${says.fresh} new` : '',
  ].filter(Boolean).join(' · ');
  // One button at one place, open or closed: right after the traffic lights. With the sidebar closed, a full screen
  // artifact or PR (drawn on the page itself, over the whole app) covers that place, so the button goes on top of it.
  const toggleOver = sideClosed && openArt?.mode === 'full';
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
      {says.waiting > 0 ? <NeedMark className="side-need" bare /> : says.fresh > 0 ? <Badge n={says.fresh} over className="side-nb" /> : null}
    </button>
  );

  // The word that brings Work back, while the column isn't out. Not beside an artifact or the changes, which stand in
  // its place and close back to it.
  const workWord = hasWork && project && !columnOpen && !columnAway ? (
    <WorkButton needs={tasksOf(project).some((t) => t.id !== taskId && needsNow(t, Date.now()))} fresh={rowTasksUnread(project, tasksOf(project).filter((t) => t.id !== taskId), jobNew)} onOpen={showWork} />
  ) : undefined;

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
      <nav className={'side' + (classic ? ' classic' : '')} aria-label="Sidebar">
        <div className="side-col">
          {/* Beside the traffic lights there is only the button that closes the sidebar; the rest of the row drags the window. */}
          <div className="side-bar" data-tauri-drag-region={drag('deep')} />
          {remoteNotLive && activeRemote ? (
            <div className="side-scroll" data-list ref={sideList}>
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
          ) : (
            <>
              <div className="side-scroll" data-list ref={sideList}>
                {/* One per profile, so no row, rename or "Show all" carries over to the other. */}
                <Fragment key={lastKey}>{classic ? sideClassic : sideCompact}</Fragment>
              </div>
              <NeedsBelow list={sideScroll} />
            </>
          )}
        </div>
        {dock}
      </nav>
      {!sideCollapsed && <button
        type="button"
        className={'side-gutter' + (sideDragging ? ' dragging' : '') + (sideSnapZone ? ' snap' : '')}
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize sidebar. Drag to resize, drag left to close it, double-click to reset, or press ${shortcut('⌘\\')} to close it`}
        aria-valuenow={sideW}
        aria-valuemin={SIDE_MIN_W}
        aria-valuemax={SIDE_MAX_W}
        onPointerDown={startSideResize}
        onDoubleClick={() => setSideW(SIDE_DEFAULT_W[look])}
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

      <KeepPlaces profile={activeRemoteId} shown={!remoteNotLive} />
      {/* One per profile: nothing a screen holds by itself (a menu, half an answer, a request) goes over to the other. */}
      <Fragment key={lastKey}>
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
            const again = () => {
              void refreshRemoteAccounts();
              // With a copy of it, only what is new; without one, from the start (the first try may still hang).
              if (keeper.peek(activeRemote.id)?.snap) keeper.changed(activeRemote.id);
              else keeper.restart(activeRemote.id);
            };
            void localApi('POST', `/api/remote-accounts/${activeRemote.id}/reconnect`).then(again, again);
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
            <div className="row" style={{ justifyContent: 'center', gap: 12 }}>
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
              where={browser ? 'Computer' : view === 'chat' ? undefined : view.charAt(0).toUpperCase() + view.slice(1)}
              leadNew={leadNew}
              panelOpen={columnOpen && columnTab === 'details'}
              onPill={() => toggleColumn('details')}
              onBack={browser || view !== 'chat' ? ctx.openChat : undefined}
              menu={() => projectMenu(project, true)}
              live={!browser && livePcTask ? { bot: project, onOpen: () => ctx.openTask(livePcTask.id, { computer: true }) } : undefined}
              work={workWord}
            />
            {browser ? (
              <section className="col" aria-label="Sandbox">
                <ComputerPane ctx={ctx} project={project} large onLarge={() => (setBrowser(false), showDetails('computer'))} onClose={() => setBrowser(false)} />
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
              panelOpen={columnOpen && columnTab === 'details'}
              onPill={() => toggleColumn('details')}
              onComputer={(on) => (on && closeArtifact(), setTaskComputerFor(on ? focusTask : null))}
              onLargeComputer={() => (setTaskComputerFor(null), setBrowser(true))}
              work={workWord}
              onClose={() => (closeArtifact(), setTaskComputerFor(null), setTaskId(null))}
            />
          )}
          <div id="artifact-split-slot" className="aw-split-slot" />
          <SidePanel
            // One per crew: another one's column stands there at once, nothing slides.
            key={project.id}
            ctx={ctx}
            project={project}
            open={columnOpen}
            shown={columnOpen || columnShown}
            away={columnAway}
            over={narrow}
            tab={columnTab}
            page={column.page}
            asked={column.n}
            tasks={tasksOf(project)}
            newIn={(t) => (taskId === t.id && looking ? 0 : jobNew(t))}
            onTab={(tab) => (tab === 'work' ? showWork() : showDetails())}
            onHide={hideColumn}
            onLeave={leaveColumn}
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
            onLargeComputer={() => (setBrowser(true), setColumn((c) => ({ ...c, details: false, peek: false })))}
            onDelete={() => del(project)}
          />
        </>
      )}

      {(shownModal === 'newbot' || shownModal === 'newproject') && (
        <NewBot
          ctx={ctx}
          project={shownModal === 'newproject'}
          closing={modalClosing}
          onClose={() => setModal(null)}
          onCreated={(p) => {
            setModal(null);
            void refresh().then(ifStillHere(() => pick(p)));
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
            void refresh().then(ifStillHere(() => pickGroup(g, shownModal === 'groupsettings' ? threadId : null)));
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
            if (getActiveRemote() !== activeRemoteId) return;
            const deletedId = deleteTarget.id;
            setModal(null);
            setDeleteTarget(null);
            setGroupPanelOpen(false);
            if (gid === deletedId) {
              setGid(null);
              keep('surfers-group', '');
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
      </Fragment>
      {palette && (
        <Palette
          ctx={ctx}
          project={group ? null : project}
          onClose={() => setPalette(false)}
          onNew={(k) => (setPalette(false), setModal(k))}
          onNav={(k) => (k === 'needs' ? nav.current?.needs() : k === 'pin' ? nav.current?.pin(0) : nav.current?.step(k === 'prev' ? -1 : 1))}
          onView={(v) => (setPalette(false), v === 'chat' ? ctx.openChat() : v === 'computer' ? ctx.openBrowser() : v === 'work' ? showWork() : showDetails())}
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
        (accNow === ACC_PENDING ? <div className="au-screen su-screen" /> : accNow.setup ? <SetupScreen ctx={ctx} onStarted={(p) => void refresh().then(ifStillHere(() => pick(p)))} /> : null)}
      {signSheet && relayView && <SignInSheet v={relayView} setV={setRelayView} onClose={closeSignSheet} />}
      {addRemoteOpen && (
        <AddRemoteAccountDialog
          onClose={() => setAddRemoteOpen(false)}
          onAdded={(added) => {
            // Before the switch, which draws at once: the dialog would still be over it, and an account that isn't in
            // the list yet counts as removed.
            flushSync(() => {
              setAddRemoteOpen(false);
              upsertRemoteAccount(added);
            });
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
              data-tip={t.act ? undefined : `Undo  ${shortcut('⌘Z')}`}
              onClick={(e) => {
                e.stopPropagation();
                t.undo!();
                onDismiss(t.id);
              }}
            >
              {t.act || 'Undo'}
            </button>
          )}
        </div>
      ))}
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
      data-ends-on-press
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
