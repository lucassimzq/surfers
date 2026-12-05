import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FIND_HIGHLIGHT, FIND_HIGHLIGHT_NOW, makeFinder, type Finder, type FindState } from '../shared/find';
import { useEscape } from './escape';
import { Icon } from './ui';
import { cmd, isMac, keys as shortcut } from './platform';

/**
 * Where ⌘F looks: a part of the app (a chat, a thread, a Markdown artifact, a file) or an HTML page in its frame.
 * `box` is what the bar sits on top of.
 */
type Target = { kind: 'dom'; root: HTMLElement; box: HTMLElement } | { kind: 'frame'; frame: HTMLIFrameElement; box: HTMLElement };

const NONE: FindState = { n: 0, i: -1, more: false };

/** The areas ⌘F can search, most specific first. */
const AREAS = '.aw-body, .fv-body, .chatbody, [role=dialog]';

/** The last thing you clicked or focused, so ⌘F searches the side you're working in. */
let last: Element | null = null;
if (typeof window !== 'undefined') {
  const note = (e: Event) => {
    const el = e.target as Element | null;
    if (el?.closest && !el.closest('.findbar')) last = el;
  };
  window.addEventListener('pointerdown', note, true);
  window.addEventListener('focusin', note, true);
  // Clicking into a page's frame moves focus to the frame without telling the app's document.
  window.addEventListener('blur', () => window.setTimeout(() => {
    if (document.activeElement?.tagName === 'IFRAME') last = document.activeElement;
  }));
}

function within(area: HTMLElement): Target | null {
  const frame = area.querySelector<HTMLIFrameElement>('iframe.fv-page');
  if (frame) return { kind: 'frame', frame, box: area };
  const root = area.matches('.chatbody') ? area.querySelector<HTMLElement>(':scope > .scroll') : area;
  return root ? { kind: 'dom', root, box: area } : null;
}

/** What ⌘F should search right now. */
export function findTarget(from: Element | null = last): Target | null {
  // A file open on top of everything is what you're looking at.
  const sheet = document.querySelector<HTMLElement>('.fv-body');
  if (sheet) return within(sheet);
  const at = from?.isConnected ? from : document.activeElement;
  // Anywhere on an artifact (its title bar too) means the artifact, even when it floats over the chat.
  const art = at?.closest('.aw')?.querySelector<HTMLElement>('.aw-body');
  const area = art || at?.closest<HTMLElement>(AREAS);
  const t = area ? within(area) : null;
  if (t) return t;
  const chat = document.querySelector<HTMLElement>('.main .chatbody') || document.querySelector<HTMLElement>('.chatbody');
  return chat ? within(chat) : null;
}

const frameOf = (source: MessageEventSource | null) =>
  Array.from(document.querySelectorAll('iframe')).find((f) => f.contentWindow === source) || null;

/**
 * ⌘F: a small find bar over the chat, thread or artifact you're in. Enter and ⇧Enter (or ⌘G and ⇧⌘G) step through
 * the matches, Esc closes it. Mounted once in App.
 */
export function FindBar() {
  const [target, setTarget] = useState<Target | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<FindState>(NONE);
  const [spot, setSpot] = useState<{ top: number; right: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const finder = useRef<Finder | null>(null);
  const before = useRef<Element | null>(null);
  const live = useRef({ target, q });
  live.current = { target, q };

  const send = (t: Target, msg: Record<string, unknown>) => t.kind === 'frame' && t.frame.contentWindow?.postMessage({ aoPage: 'find', ...msg }, '*');

  const run = (t: Target | null, words: string) => {
    if (!t) return;
    if (t.kind === 'frame') {
      if (words) send(t, { op: 'search', q: words });
      else (send(t, { op: 'clear' }), setFound(NONE));
      return;
    }
    if (!finder.current) finder.current = makeFinder(t.root, [FIND_HIGHLIGHT, FIND_HIGHLIGHT_NOW]);
    // A long chat draws its newest part: it draws back to where these words are first found (useShownFrom in
    // views.tsx), and says so (`more`); the words are looked for again once that is on screen.
    const ask = { root: t.root, query: words, more: false };
    if (words) window.dispatchEvent(new CustomEvent('surfers-reveal', { detail: ask }));
    setFound(words ? finder.current.search(words, true) : (finder.current.clear(), NONE));
    if (ask.more) {
      const again = () => live.current.q === words && live.current.target === t && finder.current && setFound(finder.current.search(words, true));
      requestAnimationFrame(() => requestAnimationFrame(again));
      // The chat may need a second go to draw a part it only just took on.
      window.setTimeout(again, 400);
    }
  };

  const step = (dir: number) => {
    const t = live.current.target;
    if (!t || !live.current.q) return;
    if (t.kind === 'frame') send(t, { op: 'step', dir });
    else if (finder.current) setFound(finder.current.step(dir));
  };

  const drop = (t: Target | null) => {
    finder.current?.clear();
    finder.current = null;
    if (t) send(t, { op: 'clear' });
  };

  const open = (t: Target | null) => {
    if (!t) return;
    const was = live.current.target;
    const same = was && (was.kind === 'frame' ? t.kind === 'frame' && t.frame === was.frame : t.kind === 'dom' && t.root === was.root);
    if (!was) before.current = document.activeElement;
    // A long chat draws only its newest part: searching it draws all of it (useShownFrom in views.tsx).
    if (t.kind === 'dom') window.dispatchEvent(new CustomEvent('surfers-reveal', { detail: { root: t.root } }));
    if (!same) {
      drop(was);
      setTarget(t);
      setFound(NONE);
      // The same words, now in the new place.
      if (live.current.q) window.setTimeout(() => run(t, live.current.q));
    }
    window.requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  };

  const close = () => {
    drop(live.current.target);
    setTarget(null);
    setFound(NONE);
    const el = before.current as HTMLElement | null;
    before.current = null;
    if (el?.isConnected && el.focus) el.focus({ preventScroll: true });
  };

  // ⌘F opens (or focuses) the bar, ⌘G and ⇧⌘G step; caught first so a message box doesn't take them.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (!cmd(e) || e.altKey || (isMac && e.ctrlKey)) return;
    if (k === 'f' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      const inBar = (e.target as Element | null)?.closest?.('.findbar');
      open(inBar ? live.current.target : findTarget());
    } else if (k === 'g' && live.current.target) {
      e.preventDefault();
      e.stopPropagation();
      step(e.shiftKey ? -1 : 1);
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys.current(e);
    // Pages in a frame forward their ⌘F and report what they found.
    const msg = (e: MessageEvent) => {
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.aoPage === 'findKey') {
        const frame = frameOf(e.source);
        if (!frame) return;
        if (d.key === 'f') open(findTarget(frame));
        else if (live.current.target) step(d.shift ? -1 : 1);
      } else if (d.aoPage === 'found') {
        const t = live.current.target;
        if (t?.kind === 'frame' && t.frame.contentWindow === e.source && typeof d.n === 'number') setFound({ n: d.n, i: d.i, more: !!d.more });
      }
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('message', msg);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('message', msg);
    };
  }, []);

  useEscape(!!target, () => close());

  // Sit over the top right of what's searched, and follow it as the window and panels change size.
  useLayoutEffect(() => {
    if (!target) return;
    const place = () => {
      const r = target.box.getBoundingClientRect();
      setSpot({ top: Math.max(8, r.top + 10), right: Math.max(8, window.innerWidth - r.right + 18) });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(target.box);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [target]);

  // A chat keeps changing (replies stream in): find again as it does, without moving you. Closes if it goes away.
  useEffect(() => {
    if (!target) return;
    const node = target.kind === 'dom' ? target.root : target.frame;
    let timer = 0;
    const again = () => {
      if (!node.isConnected) return close();
      if (target.kind === 'dom' && finder.current && live.current.q) setFound(finder.current.refresh());
    };
    const mo = new MutationObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(again, 200);
    });
    if (target.kind === 'dom') mo.observe(target.root, { childList: true, subtree: true, characterData: true });
    const gone = window.setInterval(() => !node.isConnected && close(), 1000);
    return () => {
      mo.disconnect();
      clearTimeout(timer);
      clearInterval(gone);
    };
  }, [target]);

  if (!target || !spot) return null;
  const count = !q ? '' : found.n === 0 ? 'No results' : `${found.i + 1} of ${found.n}${found.more ? '+' : ''}`;
  return createPortal(
    <div className="findbar" role="search" style={{ top: spot.top, right: spot.right }} data-find-skip>
      <Icon name="search" size={14} />
      <input
        ref={input}
        value={q}
        placeholder="Find"
        aria-label="Find on this page"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setQ(e.target.value);
          run(target, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className={'findbar-n' + (q && found.n === 0 ? ' none' : '')} aria-live="polite">{count}</span>
      <button className="iconbtn" aria-label="Previous match" data-tip={`Previous  ${shortcut('⇧↩')}`} disabled={found.n < 2} onClick={() => step(-1)}><Icon name="up" size={14} /></button>
      <button className="iconbtn" aria-label="Next match" data-tip={`Next  ${shortcut('↩')}`} disabled={found.n < 2} onClick={() => step(1)}><Icon name="down" size={14} /></button>
      <button className="iconbtn" aria-label="Close find" data-tip="Close  Esc" onClick={close}><Icon name="close" size={14} /></button>
    </div>,
    document.body,
  );
}
