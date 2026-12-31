import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { appMessages } from './per-list';
import { createPortal } from 'react-dom';
import type { DataStoreSnapshot, Message, Snapshot } from '../shared/types';
import { readsLiveData } from '../shared/page-frame';
import { usePageSrc } from './page-src';
import { NEEDS_PRESS, PAGE_MESSAGE_GAP_MS, pressedIn } from './page-tap';
import { KIND_WORD, fileKind } from '../shared/file-kinds';
import { artifactLayout } from '../shared/chat-artifacts';
import { appOwner, appVersion, botApps, groupApps, isApp, newestApp } from '../shared/apps';
import { AppIcon } from './artifact';
import { artifactMessage, type ArtifactPin } from '../shared/artifact-notes';
import { replyLine } from '../shared/reply-text';
import { EDGES, MIN_H, MIN_W, fitPlace, fitSplitWidth, resizePlace, type Edge, type Place } from './artifact-place';
import { api, fileUrl, getActiveRemote } from './api';
import { useEscape } from './escape';
import { useCardMotion } from './grow';
import { reduced } from './motion';
import { copyToast, openMenu, toastError } from './menu';
import { Picture } from './file-viewer';
import { PdfView, whatInPdf } from './pdf-view';
import { Icon, Text } from './ui';
import { SHOW_IN_FINDER, drag } from './platform';

/*
 * The artifact viewer: a page, document or picture an agent showed you.
 * - Full screen (what a press opens): fills the chat area. Close and Esc really close it, and what was docked before is
 *   back as it was; Dock to right moves it into the split panel.
 * - Split panel: sits as a resizable twin sheet to the right of the chat (a thread or task panel moves left beside it),
 *   and is where a fresh artifact slides in by itself, never stealing focus. Since the chat composer is right beside
 *   it, the artifact's own reply bar only appears while Commenting or when pins are waiting.
 *   Full screen and split are drawn in the same place in the page (.aw-split-slot) and differ only in CSS: a page that
 *   moves in the DOM reloads, and would lose its place and whatever you did in it.
 * - Picture in picture (PiP): floats over the full-width chat; drag by its header and resize from any side or corner.
 */

export type ArtifactMode = 'split' | 'pip' | 'full';

export interface OpenArtifact {
  id: string;
  chat: string;
  mode: ArtifactMode;
  /** One per opening, the same through every mode and new version, so the viewer is never drawn anew. */
  key: number;
  /** What was beside (or floating over) the chat when this opened full screen: still there under it, and back once it closes. */
  under?: OpenArtifact;
}

let keys = 0;
let open: OpenArtifact | null = null;
/** Closed, and on its way back into its card (grow.ts). Only its picture is left: the chat is yours again at once. */
let going: OpenArtifact | null = null;
const subs = new Set<() => void>();
const set = (next: OpenArtifact | null) => {
  open = next;
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

/** The chat a message belongs to, as the viewer keys it. */
export const chatOf = (m: Pick<Message, 'taskId' | 'projectId'>) => (m.taskId ? 'task:' + m.taskId : 'lead:' + m.projectId);

/**
 * Opens an artifact message (in place of whatever was open). `chat` opens it in another chat's viewer: an App, which
 * belongs to its bot, opens in whichever of the bot's chats you're in.
 * - Pressed (a card, the Artifacts or Apps pill, a sidebar App): always full screen. Dock to right moves it to the
 *   split panel beside the chat.
 * - `auto` (a fresh artifact opening by itself): the split panel, or the mode already open in this chat, so it never
 *   covers the window or takes focus while you type.
 */
export const openArtifact = (m: Message, chat = chatOf(m), how: 'press' | 'auto' = 'press') => {
  const mode = how === 'press' ? 'full' : open?.chat === chat ? open.mode : 'split';
  const at = [open, open?.under, going].find((x) => x?.id === m.id && x.chat === chat);
  const beside = open?.mode === 'full' ? open.under : open || undefined;
  if (at === going) going = null;
  set({ id: m.id, chat, mode, key: at?.key ?? ++keys, ...(mode === 'full' && beside && beside !== at ? { under: beside } : {}) });
};

/** Closes everything, for when the place it belongs to goes. */
export const closeArtifact = () => ((going = null), set(null));
/** Close and Esc: closes the one in front. What it covered is back as it was. */
export const dismissArtifact = () => {
  going = open?.mode === 'full' && open.id !== PR_VIEW && !reduced() ? open : null;
  set(open?.under || null);
};
const gone = (key: number) => {
  if (going?.key !== key) return;
  going = null;
  set(open && { ...open });
};
/** What stands beside the chat in the split panel, also while something else covers it full screen. */
export const dockedOf = (o: OpenArtifact | null): OpenArtifact | null => (o?.mode === 'split' ? o : o?.under?.mode === 'split' ? o.under : null);
/**
 * What a chat's screen runs as it goes, to close what was open beside it. Not when it goes because you switched
 * profiles: by then the other one's own is back in its place, and may even have the same id.
 */
export const closeOnLeave = (close: () => void) => {
  const mine = getActiveRemote();
  return () => void (getActiveRemote() === mine && close());
};

/** Back as it was, when its profile shows again. */
export const restoreArtifact = (was: OpenArtifact | null) => set(was);

/**
 * The PR workspace (pr-workspace.tsx) opens in the artifact's place, under this id: the same split beside the chat,
 * so one thing shows there at a time and the chat makes room (or promotes) the same way.
 */
export const PR_VIEW = 'prs';
export const openPrView = (chat: string) => set({ id: PR_VIEW, chat, mode: open?.id === PR_VIEW && open.chat === chat ? open.mode : 'split', key: ++keys });
/** The PR workspace's own state, also while an artifact covers it. */
export const prViewOf = (o: OpenArtifact | null): OpenArtifact | null => (o?.id === PR_VIEW ? o : o?.under?.id === PR_VIEW ? o.under : null);
/** What's open beside a chat right now, outside React. */
export const openNow = () => open;

/** Closes the open artifact only when it belongs to a matching chat (so closing a task keeps a lead App open). */
export const closeArtifactFor = (match: string | ((chat: string) => boolean)) => {
  if (!open) return;
  const hit = (o: OpenArtifact) => (typeof match === 'function' ? match(o.chat) : o.chat === match);
  if (hit(open)) set(open.under && !hit(open.under) ? open.under : null);
  else if (open.under && hit(open.under)) set({ ...open, under: undefined });
};

export const setArtifactMode = (mode: ArtifactMode) => {
  if (!open) return;
  // Docked or floating, it takes the place of what it covered: one thing on the right.
  set({ ...open, mode, under: mode === 'full' ? open.under : undefined });
};

/** A new version of an open artifact, in its place. */
const swapVersion = (key: number, id: string) => {
  if (open?.key === key) set({ ...open, id });
  else if (open?.under?.key === key) set({ ...open, under: { ...open.under, id } });
};

/** The open artifact's state (id, chat, mode), or null when closed. */
export function useOpenArtifact(): OpenArtifact | null {
  return useSyncExternalStore(subscribe, () => open);
}

/** The open artifact's message id, or ''. */
export function useOpenArtifactId(): string {
  return useSyncExternalStore(subscribe, () => open?.id || '');
}

function useOpen(): OpenArtifact | null {
  return useSyncExternalStore(subscribe, () => open);
}

const KIND_ICON: Record<string, string> = { html: 'page', image: 'image', pdf: 'file-text' };

/** An App's icon emoji, kept from an earlier version when this one gave none. */
const appIconOf = (snap: Snapshot | undefined, m: Message) =>
  m.artifact?.icon || (snap ? (m.artifact?.groupId ? groupApps(appMessages(snap.messages), m.artifact.groupId) : botApps(appMessages(snap.messages), m.projectId)).find((a) => a.m.text === m.text)?.icon : '') || '';

/** The live data revision of the store an artifact's page reads: its group's for a group App, else its bot's. */
const dataRevOf = (snap: Snapshot | undefined, m: Message) => {
  const owner = appOwner(m);
  return (snap?.projects.find((p) => p.id === owner) || snap?.groups?.find((g) => g.id === owner))?.dataRev || 0;
};

const PLACE_KEY = 'surfers.artifactWindow';
const SPLIT_KEY = 'surfers.artifactSplitW';

function savedPlace(): Place | null {
  try {
    const p = JSON.parse(localStorage.getItem(PLACE_KEY) || 'null');
    return p && [p.right, p.top, p.w, p.h].every((n) => typeof n === 'number') ? p : null;
  } catch {
    return null;
  }
}

function savedSplitW(): number | null {
  try {
    const n = Number(localStorage.getItem(SPLIT_KEY));
    return Number.isFinite(n) && n >= 240 ? n : null;
  } catch {
    return null;
  }
}

interface WindowProps {
  chat: string;
  /** This chat's messages. */
  msgs: Message[];
  /** Current app snapshot, for live data rev inside artifacts. */
  snap?: Snapshot;
  /** Sends a message to this chat. */
  onSend: (text: string) => Promise<unknown> | void;
  onLink?: (url: string, where: 'here' | 'external') => void;
}

/** The artifact viewer for one chat. Put it inside that chat's `.chatbody`. */
export function ArtifactWindow(props: WindowProps) {
  const o = useOpen();
  const leaves = useSyncExternalStore(subscribe, () => going);
  // The covered one first, so the one in front hears Esc before it.
  return <>{[o?.under, o, leaves].map((x) => x && x.chat === props.chat && <OpenOne key={x.key} o={x} leaving={x === leaves} {...props} />)}</>;
}

function OpenOne({ o, leaving, msgs, snap, onSend, onLink }: WindowProps & { o: OpenArtifact; leaving: boolean }) {
  // An App can be open here from another of the bot's chats (the Apps pill or the sidebar).
  const m = msgs.find((x) => x.id === o.id && x.role === 'artifact') || snap?.messages.find((x) => x.id === o.id && isApp(x));
  const versions = useMemo(() => artifactLayout(msgs).version, [msgs]);
  const app = !!m && isApp(m);
  // A new version of the open artifact swaps in by itself, keeping the current mode. An App's can come from any of the bot's chats.
  const newest = m ? (app && snap ? newestApp(snap.messages, m) : [...msgs].reverse().find((x) => x.role === 'artifact' && x.text === m.text)) : undefined;
  const seenNewest = useRef('');
  useEffect(() => {
    if (!newest) return;
    if (seenNewest.current && newest.id !== seenNewest.current && o.id === seenNewest.current) swapVersion(o.key, newest.id);
    seenNewest.current = newest.id;
  }, [newest?.id]);
  if (!m || !m.attachments?.length) return null;
  const reply = [...msgs].reverse().find((x) => x.role === 'assistant' && !x.progress);
  const version = app && snap ? appVersion(snap.messages, m) : versions.get(m.id) || 1;
  return <Viewer m={m} snap={snap} mode={o.mode} leaving={leaving} gone={() => gone(o.key)} version={version} reply={reply ? replyLine(reply.text, 160) : ''} onSend={onSend} onLink={onLink} />;
}

function Viewer({ m, snap, mode, leaving, gone, version, reply, onSend, onLink }: {
  m: Message;
  snap?: Snapshot;
  mode: ArtifactMode;
  /** Closed: only its picture is still on its way out. */
  leaving: boolean;
  gone: () => void;
  version: number;
  reply: string;
  onSend: (text: string) => Promise<unknown> | void;
  onLink?: (url: string, where: 'here' | 'external') => void;
}) {
  const a = m.attachments![0];
  const kind = fileKind(a.name);
  const win = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  // Where full screen and split are drawn. Looked up once the chat is in the page: on the first draw it isn't yet.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById('artifact-split-slot') || document.body), []);
  const [chatSize, setChatSize] = useState({ W: 0, H: 0 });
  const [wsW, setWsW] = useState(0);
  const [place, setPlace] = useState<Place | null>(savedPlace);
  const [splitW, setSplitW] = useState<number | null>(savedSplitW);
  const [commenting, setCommenting] = useState(false);
  const [pins, setPins] = useState<ArtifactPin[]>([]);
  const [draft, setDraft] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const body = useRef<BodyHandle>({ scrollY: () => 0, what: async () => ({ what: '' }), wheel: () => undefined });
  const [scrollY, setScrollY] = useState(0);

  // Measure the chat (.chatbody) for PiP bounds and the app workspace for split width clamping.
  useLayoutEffect(() => {
    const host = anchor.current?.parentElement;
    if (!host) return;
    const measureChat = () => setChatSize({ W: host.clientWidth, H: host.clientHeight });
    measureChat();
    const ro = new ResizeObserver(measureChat);
    ro.observe(host);
    const app = host.closest('.app');
    const side = app?.querySelector('.side');
    const measureWs = () => {
      if (!app) return;
      const sw = side ? side.getBoundingClientRect().width : 0;
      setWsW(Math.max(0, app.clientWidth - sw));
    };
    measureWs();
    const roApp = app ? new ResizeObserver(measureWs) : null;
    if (app && roApp) roApp.observe(app);
    // Closing or opening the sidebar changes the room without the window changing size.
    if (side && roApp) roApp.observe(side);
    return () => {
      ro.disconnect();
      roApp?.disconnect();
    };
  }, []);

  useEffect(() => {
    setText(null);
    setError('');
    setPins([]);
    setScrollY(0);
    if (kind !== 'html' && kind !== 'markdown') return;
    let live = true;
    fetch(fileUrl(m.projectId, a))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.status === 404 ? 'This artifact is gone.' : `Couldn't load it (${r.status})`))))
      .then((t) => live && setText(t), (e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [m.id]);

  // Leaving full screen puts focus in the panel it lands in, so the next Esc closes it there.
  const wasMode = useRef(mode);
  useLayoutEffect(() => {
    if (wasMode.current === 'full' && mode !== 'full') win.current?.focus({ preventScroll: true });
    wasMode.current = mode;
  }, [mode]);

  // Esc: leaves comment mode first, then closes, as Close does. In split/pip only when focus is inside.
  const escape = () => (commenting ? setCommenting(false) : dismissArtifact());
  useCardMotion(win, m.id, mode === 'full', leaving, gone);
  useEscape(!leaving, (e) => {
    const el = win.current;
    if ((e.target as HTMLElement | null)?.closest('.aw-note')) return false;
    if (mode === 'full') {
      escape();
      return true;
    }
    // Pressing Comment leaves the keyboard where it was, so Esc ends commenting from anywhere.
    if (commenting) return setCommenting(false), true;
    if (!el) return false;
    const t = e.target as HTMLElement | null;
    // Opened from a thread or task panel (split beside a promoted thread, or PiP inside the panel), the artifact is
    // that layer's top view: Esc closes the artifact first so the thread returns beside main chat, wherever focus is.
    // A message box keeps its own first Esc.
    const typing = !!t?.closest?.('input, textarea, select, [contenteditable="true"]');
    const inPanel = (!!el.closest('.g-panel') || (mode === 'split' && !!document.querySelector('.g-panel.g-promoted'))) && !typing;
    if (!inPanel && !el.contains(t)) return false;
    escape();
    return true;
  });

  const W = chatSize.W;
  const H = chatSize.H;
  const fallback: Place = { right: 16, top: 12, w: Math.min(480, Math.max(MIN_W, W * 0.48)), h: Math.min(520, Math.max(MIN_H, H - 180)) };
  const at = W ? fitPlace(place || fallback, W, H) : null;
  const keepPlace = (p: Place) => {
    setPlace(p);
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify(p));
    } catch {
      /* private mode */
    }
  };

  const effectiveSplitW = wsW ? fitSplitWidth(splitW ?? Math.round(wsW * 0.5), wsW) : splitW ?? 480;
  const keepSplitW = (w: number) => {
    setSplitW(w);
    try {
      localStorage.setItem(SPLIT_KEY, String(w));
    } catch {
      /* private mode */
    }
  };

  const dragPip = (how: 'move' | Edge) => (e: ReactPointerEvent) => {
    if (mode !== 'pip' || !at || e.button !== 0 || (how === 'move' && (e.target as HTMLElement).closest('button'))) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, ...at };
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    win.current?.focus({ preventScroll: true });
    win.current?.classList.add('moving');
    let last = at;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      last = how === 'move' ? fitPlace({ ...start, right: start.right - dx, top: start.top + dy }, W, H) : resizePlace(start, how, dx, dy, W, H);
      setPlace(last);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      win.current?.classList.remove('moving');
      keepPlace(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const dragSplit = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    win.current?.classList.add('moving');
    const startX = e.clientX;
    const startW = win.current?.getBoundingClientRect().width || effectiveSplitW;
    let last = startW;
    const move = (ev: PointerEvent) => {
      last = fitSplitWidth(startW - (ev.clientX - startX), wsW);
      setSplitW(last);
    };
    const up = () => {
      el.classList.remove('dragging');
      win.current?.classList.remove('moving');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      keepSplitW(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const run = (fn: () => Promise<unknown>) => void fn().catch((e: Error) => toastError(e.message));
  const more = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    openMenu(r.right - 220, r.bottom + 6, [
      { label: kind === 'html' ? 'Open in browser' : 'Open in another app', run: () => run(() => api('POST', `/api/artifacts/${m.id}/open`)) },
      { label: SHOW_IN_FINDER, run: () => run(() => api('POST', `/api/artifacts/${m.id}/reveal`)) },
      ...(text !== null ? ['-' as const, { label: kind === 'html' ? 'Copy source' : 'Copy text', run: () => void copyToast(text) }] : []),
    ], e.currentTarget);
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const msg = artifactMessage(m.text, version, pins, draft);
    if (!msg) return;
    const before = { pins, draft };
    setPins([]);
    setDraft('');
    setCommenting(false);
    try {
      if ((await onSend(msg)) === false) throw new Error();
    } catch {
      setPins(before.pins);
      setDraft(before.draft);
    }
  };

  const notes = pins.filter((p) => p.note);
  const dataRev = dataRevOf(snap, m);
  const app = isApp(m);
  const meta = app
    ? ['App', ...(version > 1 ? ['v' + version] : []), dataRev > 0 ? `Data #${dataRev}` : 'Keeps its data'].join(' · ')
    : [KIND_WORD[kind] || 'File', 'v' + version, ...(dataRev > 0 ? [`Data #${dataRev}`] : [])].join(' · ');
  const showFoot = mode !== 'split' || commenting || notes.length > 0;
  const toggleFull = () => setArtifactMode(mode === 'full' ? 'split' : 'full');

  const panelEl = (
    <div
      ref={win}
      className={'aw ' + (mode === 'split' ? 'aw-split' : mode === 'full' ? 'aw-full' : 'aw-pip')}
      role={mode === 'split' ? 'region' : 'dialog'}
      {...(leaving ? { inert: '', 'aria-hidden': true, 'data-leaving': '' } : {})}
      aria-label={m.text}
      tabIndex={-1}
      data-pane=""
      style={
        mode === 'split'
          ? { width: effectiveSplitW }
          : mode === 'pip'
            ? (at ? { right: at.right, top: at.top, width: at.w, height: at.h } : { visibility: 'hidden' })
            : undefined
      }
    >
      <div
        className="aw-head"
        data-tauri-drag-region={mode === 'full' ? drag('deep') : undefined}
        onPointerDown={mode === 'pip' ? dragPip('move') : undefined}
        onDoubleClick={(e) => !(e.target as HTMLElement).closest('button') && toggleFull()}
      >
        {app ? <AppIcon title={m.text} icon={appIconOf(snap, m)} size={26} /> : <span className="aw-ic"><Icon name={KIND_ICON[kind] || 'file'} size={15} /></span>}
        <span className="aw-name"><b>{m.text}</b><span>{meta}</span></span>
        <button className={'aw-comment' + (commenting ? ' on' : '')} aria-label="Comment" aria-pressed={commenting} data-tip="Click the artifact to pin a note" onClick={() => setCommenting(!commenting)}>
          <Icon name="edit" size={14} /><span>Comment</span>
        </button>
        <button className="iconbtn" aria-label="More" aria-haspopup="menu" data-tip="More" onClick={more}><Icon name="more" size={16} /></button>
        {mode === 'pip' ? (
          <button className="iconbtn" aria-label="Dock to right" data-tip="Dock to right" onClick={() => setArtifactMode('split')}><Icon name="dock" size={15} /></button>
        ) : (
          <button className="iconbtn" aria-label="Picture in picture" data-tip="Picture in picture" onClick={() => setArtifactMode('pip')}><Icon name="pip" size={15} /></button>
        )}
        {mode === 'full' ? (
          // Spelled out, since it's how you read it beside the chat. Its pair in the panel is Full screen.
          <button className="aw-min" aria-label="Dock to right" data-tip="Dock to right" onClick={toggleFull}>
            <Icon name="dock" size={14} />Dock to right
          </button>
        ) : (
          <button className="iconbtn" aria-label="Full screen" data-tip="Full screen" onClick={toggleFull}>
            <Icon name="expand" size={15} />
          </button>
        )}
        <button className="iconbtn" aria-label="Close" data-tip="Close  Esc" onClick={dismissArtifact}><Icon name="close" size={16} /></button>
      </div>
      <div className="aw-body">
        <Body m={m} snap={snap} kind={kind} text={text} error={error} onSend={onSend} onLink={onLink} handle={body} onScroll={setScrollY} anchors={() => pins.flatMap((p) => (p.anchor ? [{ n: p.n, ...p.anchor }] : []))} onPins={(at) => setPins((ps) => (ps.some((p) => at[p.n]) ? ps.map((p) => (at[p.n] && Number.isFinite(at[p.n].x) && Number.isFinite(at[p.n].y) ? { ...p, x: Math.min(1, Math.max(0, at[p.n].x)), y: at[p.n].y } : p)) : ps))} onClose={escape} />
        <Pins
          pins={pins}
          setPins={setPins}
          commenting={commenting}
          scrollY={scrollY}
          what={(x, y, n) => body.current.what(x, y, n)}
          page={() => body.current.scrollY()}
          onWheel={(e) => body.current.wheel(e)}
        />
      </div>
      {showFoot && (
        <form className="aw-foot" onSubmit={send}>
          <div className="aw-foot-in">
            {reply && mode !== 'split' && <div className="aw-last"><span className="aw-dot" aria-hidden="true" /><span className="aw-last-t">{reply}</span></div>}
            {notes.length > 0 && (
              <div className="aw-chips">
                {notes.map((p) => (
                  <span key={p.n} className="aw-chipnote"><i>{p.n}</i>{p.note}<button type="button" aria-label={`Remove note ${p.n}`} onClick={() => setPins(pins.filter((x) => x.n !== p.n))}><Icon name="close" size={10} /></button></span>
                ))}
              </div>
            )}
            <div
              className="aw-box"
              onMouseDown={(e) => {
                if (e.button !== 0 || (e.target as HTMLElement).closest('input, button')) return;
                e.preventDefault();
                e.currentTarget.querySelector('input')?.focus();
              }}
            >
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={notes.length ? `Send ${notes.length} note${notes.length > 1 ? 's' : ''}, or add a message` : commenting ? 'Click the artifact to pin a note' : `Reply about ${m.text}`}
                aria-label={`Reply about ${m.text}`}
              />
              <button className="send" type="submit" aria-label="Send" disabled={!draft.trim() && !notes.length}><Icon name="up" size={16} /></button>
            </div>
          </div>
        </form>
      )}
      {mode === 'pip' && EDGES.map((e) => <div key={e} className={`aw-edge ${e}`} onPointerDown={dragPip(e)} aria-hidden="true" />)}
      {mode === 'pip' && <svg className="aw-grip" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M9 1 1 9M9 5 5 9" /></svg>}
    </div>
  );

  const rendered =
    mode === 'pip'
      ? panelEl
      : slot && createPortal(
          <>
            {mode === 'split' && (
              <div
                className="aw-gutter"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize artifact panel"
                onPointerDown={dragSplit}
                onDoubleClick={() => wsW && keepSplitW(fitSplitWidth(Math.round(wsW * 0.5), wsW))}
              />
            )}
            {panelEl}
          </>,
          slot,
        );

  return (
    <>
      <span ref={anchor} style={{ display: 'none' }} />
      {rendered}
    </>
  );
}

/** What the window asks of the artifact's body: where it's scrolled, what's at a point, and scrolling for the note layer. */
interface BodyHandle {
  scrollY(): number;
  /** n: the pin dropped there, which the page then keeps on that element as it reflows. */
  what(x: number, y: number, n?: number): Promise<{ what: string; anchor?: ArtifactPin['anchor'] }>;
  wheel(e: ReactWheelEvent): void;
}

let asks = 0;

function Body({ m, snap, kind, text, error, onSend, onLink, handle, onScroll, onPins, anchors, onClose }: {
  m: Message;
  snap?: Snapshot;
  kind: string;
  text: string | null;
  error: string;
  onSend: (text: string) => Promise<unknown> | void;
  onLink?: (url: string, where: 'here' | 'external') => void;
  handle: { current: BodyHandle };
  onScroll: (y: number) => void;
  onPins: (at: Record<number, { x: number; y: number }>) => void;
  /** The pins' elements, handed to the page again whenever it (re)loads, as it does when the viewer changes mode. */
  anchors: () => { n: number; path: string; dx: number; dy: number }[];
  onClose: () => void;
}) {
  const a = m.attachments![0];
  const onPinsRef = useRef(onPins);
  onPinsRef.current = onPins;
  const frame = useRef<HTMLIFrameElement>(null);
  const doc = useRef<HTMLDivElement>(null);
  const frameY = useRef(0);
  const { src, error: noPage } = usePageSrc(kind === 'html' ? text : null);
  // A page is blank white until it has loaded: shown then, or soon enough when something in it takes its time.
  const [ready, setReady] = useState('');
  useEffect(() => {
    if (!src) return;
    const t = window.setTimeout(() => setReady(src), 700);
    return () => clearTimeout(t);
  }, [src]);
  // Only a page that names the live data gets it, and that page gets nothing from other sites (shared/page-frame.ts).
  const live = useMemo(() => kind === 'html' && text !== null && readsLiveData(text), [kind, text]);
  const sentAt = useRef(0);
  const waiting = useRef(new Map<number, (said: { what: string; anchor?: ArtifactPin['anchor'] }) => void>());
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const dataRev = dataRevOf(snap, m);
  // Whose live store the page reads and writes: its group's for a group App, else its bot's.
  const store = appOwner(m);

  useEffect(() => {
    const replyBridge = (id: number, ok: boolean, data?: unknown, err?: string) => {
      frame.current?.contentWindow?.postMessage({ surfersBridge: 'res', id, ok, ...(ok ? { data } : { error: err || 'Request failed' }) }, '*');
    };
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data || typeof e.data !== 'object') return;
      const d = e.data;
      if (d.surfersBridge === 'req' && typeof d.id === 'number' && typeof d.method === 'string') {
        const id = d.id as number;
        const params = (d.params && typeof d.params === 'object' ? d.params : {}) as Record<string, unknown>;
        void (async () => {
          try {
            if (typeof d.method === 'string' && d.method.startsWith('data.') && !live) {
              throw new Error('This page has no live data. Use window.surfers.data by that name.');
            } else if (d.method === 'data.get') {
              const snapData = await api<DataStoreSnapshot>('GET', `/api/projects/${store}/data`);
              const col = typeof params.collection === 'string' && params.collection ? params.collection : '';
              replyBridge(id, true, col ? snapData.collections?.[col] : snapData);
            } else if (d.method === 'data.mutate') {
              const out = await api<DataStoreSnapshot>('POST', `/api/projects/${store}/data/mutate`, params);
              replyBridge(id, true, out);
            } else if (d.method === 'prompt') {
              const msg = String(params.text || '').trim();
              if (!msg) throw new Error('Prompt text is empty.');
              if (!pressedIn(frame.current)) throw new Error(NEEDS_PRESS);
              if (Date.now() - sentAt.current < PAGE_MESSAGE_GAP_MS) throw new Error('A message from this page was just sent.');
              sentAt.current = Date.now();
              await onSendRef.current(msg);
              replyBridge(id, true, { ok: true });
            } else {
              replyBridge(id, false, undefined, `Unknown bridge method: ${d.method}`);
            }
          } catch (err) {
            replyBridge(id, false, undefined, (err as Error).message || 'Request failed');
          }
        })();
        return;
      }
      if (d.aoPage === 'close') onClose();
      else if (d.aoPage === 'link' && typeof d.url === 'string' && /^(https?:|mailto:)/i.test(d.url) && pressedIn(frame.current)) onLink?.(d.url, 'external');
      else if (d.aoPage === 'scroll' && typeof d.y === 'number') {
        frameY.current = d.y;
        onScroll(d.y);
      } else if (d.aoPage === 'pins' && d.at && typeof d.at === 'object') {
        onPinsRef.current(d.at as Record<number, { x: number; y: number }>);
      } else if (d.aoPage === 'what' && typeof d.id === 'number') {
        const an = d.anchor && typeof d.anchor.path === 'string' && Number.isFinite(d.anchor.dx) && Number.isFinite(d.anchor.dy) ? { path: d.anchor.path.slice(0, 600), dx: d.anchor.dx, dy: d.anchor.dy } : undefined;
        waiting.current.get(d.id)?.({ what: typeof d.what === 'string' ? d.what.slice(0, 120) : '', anchor: an });
        waiting.current.delete(d.id);
      }
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [m.projectId, store, live, onLink, onClose]);

  // Push live data updates into the open artifact without reloading its HTML.
  useEffect(() => {
    if (!live) return;
    let on = true;
    const push = () => {
      void api<DataStoreSnapshot>('GET', `/api/projects/${store}/data`)
        .then((store) => {
          if (on) frame.current?.contentWindow?.postMessage({ surfersBridge: 'event', name: 'data', data: store }, '*');
        })
        .catch(() => undefined);
    };
    const onData = (e: Event) => {
      const detail = (e as CustomEvent<{ projectId?: string }>).detail;
      if (detail?.projectId === store) push();
    };
    window.addEventListener('surfers-data', onData);
    return () => {
      on = false;
      window.removeEventListener('surfers-data', onData);
    };
  }, [live, store]);

  const seenRev = useRef(dataRev);
  useEffect(() => {
    if (!live || dataRev === seenRev.current) return;
    seenRev.current = dataRev;
    void api<DataStoreSnapshot>('GET', `/api/projects/${store}/data`)
      .then((store) => frame.current?.contentWindow?.postMessage({ surfersBridge: 'event', name: 'data', data: store }, '*'))
      .catch(() => undefined);
  }, [live, store, dataRev]);

  handle.current = {
    scrollY: () => (kind === 'html' ? frameY.current : doc.current?.scrollTop || 0),
    what: (x, y, n) => {
      if (kind === 'html') {
        const w = frame.current?.contentWindow;
        if (!w) return Promise.resolve({ what: '' });
        const id = ++asks;
        return new Promise((done) => {
          waiting.current.set(id, done);
          w.postMessage({ aoPage: 'what', id, x, y, n }, '*');
          // A page that broke its own script never answers; the note still goes, with its place.
          setTimeout(() => waiting.current.has(id) && (waiting.current.delete(id), done({ what: '' })), 400);
        });
      }
      if (kind === 'markdown' && doc.current) return Promise.resolve({ what: whatInDoc(doc.current, x, y) });
      if (kind === 'pdf' && doc.current) return Promise.resolve({ what: whatInPdf(doc.current, x, y) });
      return Promise.resolve({ what: '' });
    },
    wheel: (e) => {
      if (kind === 'html') {
        const r = frame.current?.getBoundingClientRect();
        if (r) frame.current?.contentWindow?.postMessage({ aoPage: 'wheel', x: e.clientX - r.left, y: e.clientY - r.top, dx: e.deltaX, dy: e.deltaY }, '*');
      } else doc.current?.scrollBy(e.deltaX, e.deltaY);
    },
  };

  if (error) return <div className="fv-none"><b>Couldn't open this</b><p>{error}</p></div>;
  if (kind === 'image') return <div className="aw-scroll"><Picture src={fileUrl(m.projectId, a)} alt={m.text} /></div>;
  if (kind === 'pdf') return <PdfView url={fileUrl(m.projectId, a)} name={a.name} scrollRef={doc} onScroll={onScroll} onOpen={() => void api('POST', `/api/artifacts/${m.id}/open`, { app: 'preview' }).catch((e: Error) => toastError(e.message))} />;
  if (kind !== 'html' && kind !== 'markdown') return <div className="fv-none"><b>The app can't show this here</b><p>Open it from ⋯ in the corner.</p></div>;
  if (text === null) return <div className="fv-wait" aria-label="Loading" />;
  if (kind === 'markdown') return <div ref={doc} className="aw-scroll" onScroll={(e) => onScroll(e.currentTarget.scrollTop)}><div className="fv-md md-doc"><Text doc text={text} onLink={onLink} /></div></div>;
  if (noPage) return <div className="fv-none"><b>Couldn't open this</b><p>{noPage}</p></div>;
  if (!src) return <div className="fv-wait" aria-label="Loading" />;
  return <iframe ref={frame} className={'fv-page aw-page' + (ready === src ? ' on' : '')} title={m.text} sandbox="allow-scripts allow-forms" src={src} onLoad={() => { setReady(src); const pins = anchors(); if (pins.length) frame.current?.contentWindow?.postMessage({ aoPage: 'anchors', pins }, '*'); }} />;
}

/** The same words as the page's __aoWhat, for a document the app draws itself. */
function whatInDoc(root: HTMLElement, x: number, y: number): string {
  const r = root.getBoundingClientRect();
  const el = document.elementFromPoint(r.left + x, r.top + y);
  if (!el || !root.contains(el) || el === root) return '';
  const named = el.closest('a,img,h1,h2,h3,h4,h5,h6,li,td,th,pre') || el;
  const kind = ({ A: 'link', IMG: 'picture', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading', LI: 'list item', TD: 'table cell', TH: 'table heading', PRE: 'code block' } as Record<string, string>)[named.tagName] || '';
  let t = ((named as HTMLElement).innerText || named.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
  if (t.length > 60) t = t.slice(0, 57).trim() + '…';
  if (kind === 'link' || kind === 'picture') return 'the ' + (t ? `"${t}" ` : '') + kind;
  if (kind) return t ? `the ${kind} "${t}"` : 'a ' + kind;
  return t ? `the text "${t}"` : '';
}

/** The note layer over the artifact: pins where you clicked, and the note box for the newest one. */
function Pins({ pins, setPins, commenting, scrollY, what, page, onWheel }: {
  pins: ArtifactPin[];
  setPins: React.Dispatch<React.SetStateAction<ArtifactPin[]>>;
  commenting: boolean;
  scrollY: number;
  what: (x: number, y: number, n: number) => Promise<{ what: string; anchor?: ArtifactPin['anchor'] }>;
  page: () => number;
  onWheel: (e: ReactWheelEvent) => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [note, setNote] = useState('');
  // Leaving comment mode drops a pin that never got its note.
  useEffect(() => {
    if (commenting) return;
    setEditing(null);
    setPins((ps) => ps.filter((p) => p.note));
  }, [commenting]);

  const drop = async (e: React.MouseEvent) => {
    if (!commenting || e.target !== e.currentTarget) return;
    const r = layer.current!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const kept = pins.filter((p) => p.note);
    const n = (kept.length ? Math.max(...kept.map((p) => p.n)) : 0) + 1;
    const pin: ArtifactPin = { n, x: x / r.width, y: y + page(), what: '', note: '' };
    setPins([...kept, pin]);
    setEditing(n);
    setNote('');
    const said = await what(x, y, n);
    if (said.what || said.anchor) setPins((ps) => ps.map((p) => (p.n === n ? { ...p, what: said.what, ...(said.anchor ? { anchor: said.anchor } : {}) } : p)));
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const t = note.trim();
    setPins((ps) => (t ? ps.map((p) => (p.n === editing ? { ...p, note: t } : p)) : ps.filter((p) => p.n !== editing)));
    setEditing(null);
  };
  const height = layer.current?.clientHeight || 0;
  return (
    <div ref={layer} className={'aw-pins' + (commenting ? ' on' : '')} onClick={drop} onWheel={commenting ? onWheel : undefined}>
      {pins.map((p) => {
        const top = p.y - scrollY;
        if (top < -24 || (height && top > height + 24)) return null;
        return (
          <button
            key={p.n}
            type="button"
            className="aw-pin"
            style={{ left: `${p.x * 100}%`, top }}
            title={p.note ? `${p.note} · click to edit` : 'Edit note'}
            aria-label={`Edit note ${p.n}`}
            onClick={(e) => {
              e.stopPropagation();
              setEditing(p.n);
              setNote(p.note);
            }}
          >
            {p.n}
          </button>
        );
      })}
      {editing !== null && (() => {
        const p = pins.find((x) => x.n === editing);
        if (!p) return null;
        return (
          <form className="aw-note" style={{ left: `min(calc(${p.x * 100}% + 8px), calc(100% - 268px))`, top: Math.max(8, Math.min(p.y - scrollY + 6, height - 60)) }} onSubmit={save} onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={p.what ? `Note on ${p.what}` : 'Your note'}
              aria-label={`Note ${p.n}`}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.preventDefault();
                e.stopPropagation();
                if (!p.note) setPins((ps) => ps.filter((x) => x.n !== editing));
                setEditing(null);
              }}
            />
            <button className="btn small">{p.note ? 'Save' : 'Add'}</button>
          </form>
        );
      })()}
    </div>
  );
}
