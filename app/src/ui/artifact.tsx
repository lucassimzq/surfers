import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { appMessages } from './per-list';
import type { Attachment, DataStoreSnapshot, Message } from '../shared/types';
import { readsLiveData } from '../shared/page-frame';
import { usePageSrc } from './page-src';
import { api, fileUrl } from './api';
import { dragsOut } from './drag-out';
import { forgetIn, onForgetProfile, scoped } from './active-remote';
import { KIND_WORD, fileKind } from '../shared/file-kinds';
import { chatArtifacts } from '../shared/chat-artifacts';
import { appLetter, appTint, botApps, groupAppList, isApp } from '../shared/apps';
import { openArtifact, useOpenArtifactId } from './artifact-window';
import type { Making } from './making';
import { Glide, reduced, usePresence } from './motion';
import { Num } from './num';
import { Icon, Text, when } from './ui';

const KIND_ICON: Record<string, string> = { html: 'page', image: 'image', pdf: 'file-text' };

/** How long the frost takes to lift; the same as .art-thumb.lifts in styles.css. */
const LIFT_MS = 700;

/** "just now", "5 min ago", then the time or day. */
function ago(at: number): string {
  const min = Math.floor((Date.now() - at) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return min + ' min ago';
  return when(at);
}

/**
 * A page, document or picture an agent showed you, as a preview card in the chat: a picture of its top, then its
 * kind, title and version. The whole card opens the viewer. An older version (`updated`) is one quiet line instead.
 */
export function ArtifactCard({ m, version = 1, updated, fresh, waits, onReady }: {
  m: Message;
  /** Which version of this title it is in the chat. */
  version?: number;
  /** A newer version shows further down: this one is a one-line row. */
  updated?: boolean;
  fresh?: boolean;
  /** You saw it being made (making.ts): it stays out of sight until its own picture is there, then takes that card's place. */
  waits?: boolean;
  onReady?: () => void;
}) {
  const a = m.attachments?.[0];
  // One that comes while you look arrives behind frost, which lifts once its picture is there. Never again after that.
  const [frost, setFrost] = useState(!updated && (!!fresh || !!waits));
  const [there, setThere] = useState(false);
  const waited = useRef(false);
  if (waits) waited.current = true;
  const shown = useCallback(() => setThere(true), []);
  useEffect(() => {
    // One that can't be drawn doesn't keep the other card standing.
    const t = waits ? setTimeout(shown, 4000) : undefined;
    return () => clearTimeout(t);
  }, [waits, shown]);
  useEffect(() => {
    if (there && waits) onReady?.();
  }, [there, waits, onReady]);
  const showing = useOpenArtifactId() === m.id;
  const show = () => openArtifact(m);
  // A new one never opens by itself (owner, 2026-12-19): it popped over half the window while you typed. The card
  // is in the chat; a click opens it.
  if (!a) return null;
  const app = isApp(m);
  const kind = fileKind(a.name);
  const word = app ? 'App' : KIND_WORD[kind] || 'File';
  const icon = KIND_ICON[kind] || 'file';
  const keys = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    show();
  };
  if (updated) {
    return (
      <>
        <button className={'artifact-card art-row' + (fresh ? ' fresh' : '') + (showing ? ' showing' : '')} data-artifact={m.id} aria-label={`${m.text}, ${word} version ${version}, updated below. Open`} onClick={() => show()}>
          <Icon name={icon} size={14} />
          <b>{m.text}</b>
          <span>· {app ? 'App' : 'v' + version}, updated below</span>
        </button>
      </>
    );
  }
  return (
    <>
      <div
        className={'artifact-card art-card' + (app ? ' app-card' : '') + (waits ? ' waits' : fresh && !waited.current ? ' fresh' : '') + (showing ? ' showing' : '')}
        data-artifact={m.id}
        role="button"
        {...(app ? {} : dragsOut(m.projectId, m.attachments?.[0]))}
        tabIndex={0}
        aria-label={`${m.text}, ${word}${version > 1 ? ' version ' + version : ''}. Open`}
        onClick={() => show()}
        onKeyDown={keys}
      >
        <Thumb m={m} kind={kind} icon={icon} frost={!frost ? undefined : there && !waits ? 'lifts' : 'on'} onShown={shown} onClear={() => setFrost(false)} />
        <span className="art-foot">
          {app ? <AppIcon title={m.text} icon={m.artifact?.icon} size={30} /> : <span className="art-ic"><Icon name={icon} size={16} /></span>}
          <span className="art-main">
            {app && <span className="app-tag"><Icon name="apps" size={11} />{version > 1 ? 'App · updated' : 'App'}</span>}
            <b>{m.text}</b>
            <span>{app ? [version > 1 ? 'Data kept' : 'Keeps its data', ago(m.at)].join(' · ') : [word, 'v' + version, ago(m.at)].join(' · ')}</span>
          </span>
          <span className="art-open" aria-hidden="true">Open ↗</span>
        </span>
      </div>
    </>
  );
}

/** The card of a page being made. Same size and place as the finished one (ArtifactCard). */
export function MakingCard({ page }: { page: Making }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [drawn, setDrawn] = useState(false);
  // Before the paint: the chat keeps its end in view (useStickToBottom).
  useLayoutEffect(() => void box.current?.closest('.scroll')?.dispatchEvent(new Event('surfers-grew')), []);
  useEffect(() => box.current?.querySelector('.art-thumb')?.setAttribute('inert', ''), []);
  // An empty page is only a white box, so it shows once there is something on it.
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (frame.current && e.source === frame.current.contentWindow && e.data?.aoPage === 'drawing') setDrawn(true);
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);
  const title = page.title || 'A new page';
  return (
    <div ref={box} className="artifact-card art-card making fresh" data-making role="status" aria-label={`Making ${title}`}>
      <div className="art-thumb art-html frost" aria-hidden="true">
        <span className="art-ph"><Icon name="page" size={22} /></span>
        <div className="art-view">
          {page.url && <iframe ref={frame} className={drawn ? 'on' : ''} title="" tabIndex={-1} sandbox="allow-scripts" src={page.url} />}
        </div>
      </div>
      <span className="art-foot">
        <span className="art-ic"><Icon name="page" size={16} /></span>
        <span className="art-main">
          <b>{title}</b>
          <span>Being made</span>
        </span>
      </span>
    </div>
  );
}

/** At most this many pages run as live thumbnails at once per pool; the rest wait with the calm placeholder. */
const POOLS = {
  card: { max: 2, used: 0, queue: [] as (() => void)[] },
  pop: { max: 3, used: 0, queue: [] as (() => void)[] },
  // One just made is what you are waiting for: it doesn't queue behind older cards.
  now: { max: 4, used: 0, queue: [] as (() => void)[] },
};

/** A live-thumbnail slot while `want` is true. Waits its turn when they're all taken, and frees it when no longer wanted. */
function useSlot(want: boolean, pool: keyof typeof POOLS = 'card'): boolean {
  const [got, setGot] = useState(false);
  useEffect(() => {
    if (!want) return;
    const slots = POOLS[pool];
    let mine = false;
    const take = () => {
      mine = true;
      slots.used++;
      setGot(true);
    };
    if (slots.used < slots.max) take();
    else slots.queue.push(take);
    return () => {
      slots.queue = slots.queue.filter((f) => f !== take);
      if (!mine) return;
      slots.used--;
      setGot(false);
      while (slots.queue.length && slots.used < slots.max) slots.queue.shift()!();
    };
  }, [want, pool]);
  return got;
}

/** Whether the element is on screen or close to it, inside its scroller (the chat or the artifacts popover). */
function useNear(el: RefObject<HTMLElement>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === 'undefined') return setNear(true);
    const root = node.closest('.art-pop-list, .pop, .scroll');
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root, rootMargin: root?.classList.contains('scroll') ? '300px 0px' : '120px 0px' });
    io.observe(node);
    return () => io.disconnect();
  }, []);
  return near;
}

/** The text of a page or document, cached LRU so big HTML artifacts don't accumulate unbounded in RAM. */
const TEXT_CACHE_MAX = 40;
const texts = new Map<string, Promise<string>>();
onForgetProfile((id) => forgetIn(texts, id));
function textOf(m: Message, a: Attachment): Promise<string> {
  const key = scoped(a.id);
  let p = texts.get(key);
  if (p) {
    // Refresh recency for LRU eviction.
    texts.delete(key);
    texts.set(key, p);
    return p;
  }
  p = fetch(fileUrl(m.projectId, a)).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))));
  p.catch(() => texts.delete(key));
  if (texts.size >= TEXT_CACHE_MAX) {
    const oldest = texts.keys().next().value;
    if (oldest !== undefined) texts.delete(oldest);
  }
  texts.set(key, p);
  return p;
}

function useText(m: Message, a: Attachment, want: boolean): { text?: string; failed: boolean } {
  const [s, setS] = useState<{ text?: string; failed: boolean }>({ failed: false });
  useEffect(() => {
    if (!want || s.text !== undefined) return;
    let live = true;
    textOf(m, a).then((text) => live && setS({ text, failed: false }), () => live && setS({ failed: true }));
    return () => {
      live = false;
    };
  }, [want, a.id]);
  return s;
}

/** The PDF's first page as a picture, once it's near the screen: a data URL, false when it can't be drawn. */
function usePdfThumb(m: Message, a: Attachment, want: boolean, width: number): string | false | undefined {
  const [src, setSrc] = useState<string | false>();
  useEffect(() => {
    if (!want || src !== undefined) return;
    let live = true;
    const url = fileUrl(m.projectId, a);
    void import('./pdf-view').then(({ pdfThumb }) => pdfThumb(url, width)).then((s) => live && setSrc(s), () => live && setSrc(false));
    return () => {
      live = false;
    };
  }, [want, a.id, width]);
  return src;
}

/**
 * The top of the artifact, in a box of fixed height so the chat never shifts. Pages run scaled down in the viewer's
 * locked-down frame (no more access than the viewer gives), only while near the screen and a few at a time;
 * pictures cover the box; documents show their first lines. Anything that fails shows the kind's icon.
 */
function Thumb({ m, kind, icon, compact, frost, onShown, onClear }: {
  m: Message;
  kind: string;
  icon: string;
  compact?: boolean;
  /** Behind frost, or the frost on its way out. */
  frost?: 'on' | 'lifts';
  /** Its picture is there (or never will be). */
  onShown?: () => void;
  /** The frost is gone. */
  onClear?: () => void;
}) {
  const a = m.attachments![0];
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  // One that waits to take its place isn't laid out where it will be, so where it is says nothing.
  const near = useNear(box) || !!frost;
  const [pool] = useState<keyof typeof POOLS>(compact ? 'pop' : frost ? 'now' : 'card');
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [pic, setPic] = useState(false);
  const page = kind === 'html';
  const slot = useSlot(page && near && !broken, pool);
  const { text, failed } = useText(m, a, (page || kind === 'markdown') && near);
  const { src, error: noPage } = usePageSrc(page && slot ? text : null);
  const live = useMemo(() => page && !!text && readsLiveData(text), [page, text]);
  // Nothing in the thumbnail takes focus or clicks: the card is the one control.
  useEffect(() => box.current?.setAttribute('inert', ''), []);
  useEffect(() => setLoaded(false), [slot]);
  // Read-only data.get so live-data artifact thumbnails render real data too.
  useEffect(() => {
    if (!slot || !page) return;
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data || typeof e.data !== 'object') return;
      const d = e.data;
      if (d.surfersBridge !== 'req' || typeof d.id !== 'number') return;
      if (d.method === 'data.get' && live) {
        const col = typeof d.params?.collection === 'string' && d.params.collection ? d.params.collection : '';
        void api<DataStoreSnapshot>('GET', `/api/projects/${m.projectId}/data`)
          .then((store) => frame.current?.contentWindow?.postMessage({ surfersBridge: 'res', id: d.id, ok: true, data: col ? store.collections?.[col] : store }, '*'))
          .catch(() => frame.current?.contentWindow?.postMessage({ surfersBridge: 'res', id: d.id, ok: false, error: 'Unavailable' }, '*'));
      } else {
        frame.current?.contentWindow?.postMessage({ surfersBridge: 'res', id: d.id, ok: false, error: 'Read-only preview' }, '*');
      }
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [slot, page, live, m.projectId]);
  const pdf = usePdfThumb(m, a, kind === 'pdf' && near, compact ? 72 : 400);
  const calm = broken || failed || !!noPage || pdf === false || (kind !== 'html' && kind !== 'markdown' && kind !== 'image' && kind !== 'pdf');
  const there = calm || (page ? loaded : kind === 'markdown' ? text !== undefined : pic);
  useEffect(() => {
    if (!there || !onShown) return;
    // A page's own script often draws right after it has loaded.
    const t = setTimeout(onShown, page && !calm ? 120 : 0);
    return () => clearTimeout(t);
  }, [there, onShown]);
  const clear = useRef(onClear);
  clear.current = onClear;
  useEffect(() => {
    if (frost !== 'lifts') return;
    const t = setTimeout(() => clear.current?.(), reduced() ? 120 : LIFT_MS + 60);
    return () => clearTimeout(t);
  }, [frost]);
  return (
    <div ref={box} className={'art-thumb art-' + kind + (compact ? ' compact' : '') + (calm ? ' calm' : '') + (frost && !calm ? ' frost' + (frost === 'lifts' ? ' lifts' : '') : '')} aria-hidden="true">
      <span className="art-ph"><Icon name={icon} size={compact ? 18 : calm ? 30 : 22} /></span>
      {calm ? null : <div className="art-view">{kind === 'image' ? (
        near && <img src={fileUrl(m.projectId, a)} alt="" draggable={false} onLoad={() => setPic(true)} onError={() => setBroken(true)} />
      ) : kind === 'pdf' ? (
        pdf && <img src={pdf} alt="" draggable={false} onLoad={() => setPic(true)} />
      ) : kind === 'markdown' ? (
        text !== undefined && <div className="art-md md-doc"><Text doc text={text.slice(0, compact ? 900 : 1600)} /></div>
      ) : (
        slot && src && <iframe ref={frame} className={loaded ? 'on' : ''} title="" tabIndex={-1} sandbox="allow-scripts" src={src} onLoad={() => setLoaded(true)} />
      )}</div>}
    </div>
  );
}

/**
 * The Artifacts pill over a chat's message box: the newest artifact's title, "+N" for the rest. It opens a list of
 * this chat's artifacts with compact row thumbnails, oldest at the top and latest at the bottom (right next to the pill);
 * a row opens it in the artifact window. Put it inside a `.pills` row, which closes it on an outside click.
 * `msgs` are this chat's messages only.
 */
export function ArtifactsPill({ msgs, open, onToggle, onClose }: {
  msgs: Message[];
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const [shown, closing] = usePresence(open, 100);
  const popRef = useRef<HTMLDivElement>(null);
  const showingId = useOpenArtifactId();
  const list = useMemo(() => chatArtifacts(msgs.filter((m) => !isApp(m)), 'asc'), [msgs]);
  // Start scrolled to the bottom when opened so the latest artifact is immediately visible right above the pill.
  useLayoutEffect(() => {
    if (!shown || closing) return;
    const scroller = popRef.current?.querySelector('.art-pop-list');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [shown, closing, list.length]);
  if (!list.length) return null;
  const latest = list[list.length - 1];
  return (
    <>
      <button className="pill" aria-haspopup="dialog" aria-expanded={open} aria-label={`${list.length} ${list.length === 1 ? 'artifact' : 'artifacts'}, newest ${latest.m.text}`} data-tip={`${list.length === 1 ? 'Artifact' : list.length + ' artifacts'} · newest: ${latest.m.text}`} onClick={onToggle}>
        <Icon name="file-text" size={14} />
        <b><Num v={list.length} /></b>
        <span className="pill-word">{list.length === 1 ? 'artifact' : 'artifacts'}</span>
      </button>
      {shown && (
        <div ref={popRef} data-pop className={'pop art-pop' + (closing ? ' closing' : '')} role="group" aria-label="Artifacts in this chat">
          <div className="prlist-head"><span>Artifacts in this chat</span></div>
          <Glide items=".poprow" className="art-pop-list">
            {list.map(({ m, version, at }, idx) => {
              const kind = fileKind(m.attachments![0].name);
              const icon = KIND_ICON[kind] || 'file';
              const isLatest = list.length > 1 && idx === list.length - 1;
              return (
                <button data-pop-row key={m.id} className={'poprow art-poprow' + (showingId === m.id ? ' showing' : '')} onClick={() => (onClose(), openArtifact(m))}>
                  <Thumb m={m} kind={kind} icon={icon} compact />
                  <span className="t">
                    <span className="art-pop-title">
                      <b>{m.text}</b>
                      {isLatest && <span className="art-latest">Latest</span>}
                    </span>
                    <span className="faint">{[KIND_WORD[kind] || 'File', 'v' + version, when(at)].join(' · ')}</span>
                  </span>
                  <span className="art-pop-open" aria-hidden="true">Open ↗</span>
                </button>
              );
            })}
          </Glide>
        </div>
      )}
    </>
  );
}

/** An App's icon: its emoji (or first letter) on a rounded square in its colour. */
export function AppIcon({ title, icon, size = 30 }: { title: string; icon?: string; size?: number }) {
  return (
    <span className="app-ic" aria-hidden="true" style={{ width: size, height: size, borderRadius: Math.round(size * 0.27), background: appTint(title), fontSize: Math.round(size * (icon ? 0.52 : 0.44)) }}>
      {icon || appLetter(title)}
    </span>
  );
}

/**
 * The Apps pill over a chat's message box: every App this bot made, from any of its chats, newest first. A row opens it
 * in this chat's viewer (`chat`), so a change you ask for goes to the chat you're in. Put it inside a `.pills` row.
 */
/**
 * The Apps pill in a group thread: the group's own Apps (made in its threads; every crew member there can use them),
 * then each crew member's Apps, shared while in the group. `chatOf` says where an opened App's notes go.
 */
export function GroupAppsPill({ messages, groupId, members, chatOf, open, onToggle, onClose }: {
  messages: Message[];
  groupId: string;
  members: { id: string; name: string }[];
  chatOf: (m: Message) => string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const [shown, closing] = usePresence(open, 100);
  const ids = members.map((b) => b.id).join(' ');
  const { own, crew } = useMemo(() => groupAppList(appMessages(messages), groupId, ids ? ids.split(' ') : []), [messages, groupId, ids]);
  const all = [...own, ...crew.flatMap((c) => c.apps)];
  if (!all.length) return null;
  const nameOf = (id: string) => members.find((b) => b.id === id)?.name || '';
  const row = (m: Message, icon: string, line: string, who: string) => (
    <button data-pop-row key={m.id} className="poprow" onClick={() => (onClose(), openArtifact(m, chatOf(m)))}>
      <AppIcon title={m.text} icon={icon} size={34} />
      <span className="t">
        <b>{m.text}</b>
        <span className="faint">{line}</span>
      </span>
      {who && <span className="app-who">{who}</span>}
    </button>
  );
  return (
    <>
      <button className="pill app-pill" aria-haspopup="dialog" aria-expanded={open} aria-label={`${all.length} ${all.length === 1 ? 'App' : 'Apps'}`} data-tip={`${all.length} ${all.length === 1 ? 'App' : 'Apps'}`} onClick={onToggle}>
        <Icon name="layout-grid" size={14} />
        <b><Num v={all.length} /></b>
        <span className="pill-word">{all.length === 1 ? 'App' : 'Apps'}</span>
      </button>
      {shown && (
        <Glide items=".poprow" data-pop="" className={'pop' + (closing ? ' closing' : '')} role="group" aria-label="Apps in this group">
          {own.length > 0 && <div className="prlist-head"><span>This group</span><span>All crew can edit</span></div>}
          {own.map(({ m, icon }) => row(m, icon, `Updated ${ago(m.at)}`, ''))}
          {crew.length > 0 && <div className="prlist-head"><span>From the crew</span><span>Shared while in this group</span></div>}
          {crew.flatMap((c) => c.apps.map(({ m, icon }) => row(m, icon, `Updated ${ago(m.at)}`, nameOf(c.botId))))}
        </Glide>
      )}
    </>
  );
}

export function AppsPill({ messages, projectId, chat, open, onToggle, onClose }: {
  /** Every message in the app; only the bot's own Apps count. */
  messages: Message[];
  projectId: string;
  chat: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const [shown, closing] = usePresence(open, 100);
  const list = useMemo(() => botApps(appMessages(messages), projectId), [messages, projectId]);
  if (!list.length) return null;
  return (
    <>
      <button className="pill app-pill" aria-haspopup="dialog" aria-expanded={open} aria-label={`${list.length} ${list.length === 1 ? 'App' : 'Apps'}, newest ${list[0].m.text}`} data-tip={`${list.length === 1 ? 'App' : list.length + ' Apps'} · newest: ${list[0].m.text}`} onClick={onToggle}>
        <Icon name="layout-grid" size={14} />
        <b><Num v={list.length} /></b>
        <span className="pill-word">{list.length === 1 ? 'App' : 'Apps'}</span>
      </button>
      {shown && (
        <Glide items=".poprow" data-pop="" className={'pop' + (closing ? ' closing' : '')} role="group" aria-label="Apps from this crew member">
          <div className="prlist-head"><span>Apps from this crew member</span></div>
          {list.map(({ m, icon }) => (
            <button data-pop-row key={m.id} className="poprow" onClick={() => (onClose(), openArtifact(m, chat))}>
              <AppIcon title={m.text} icon={icon} size={34} />
              <span className="t">
                <b>{m.text}</b>
                <span className="faint">Updated {ago(m.at)}</span>
              </span>
            </button>
          ))}
        </Glide>
      )}
    </>
  );
}
