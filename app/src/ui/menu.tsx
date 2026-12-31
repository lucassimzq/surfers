import { Emoji } from './reaction';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { backdropRef } from './backdrop';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { SWITCHED, api, getActiveRemote, runAs } from './api';
import { useEscape } from './escape';
import { clip } from '../shared/format';
import { Glide, usePresence } from './motion';
import { cmd, keys } from './platform';
import { holdKeyboard } from './pops';

/**
 * Right-click menus, drawn by the app so they look the same in the Mac app and the browser.
 * One menu and one "are you sure" dialog at a time, shown by <MenuHost /> at the app's root.
 */
export type MenuItem = { label: string; key?: string; danger?: boolean; disabled?: boolean; run?: () => void } | { head: string } | /** A row of emoji to put on a reply; on: the one already there, which takes it off. */ { react: string[]; on?: string; pick: (emoji: string) => void } | '-';

type Open = { x: number; y: number; items: MenuItem[]; target: HTMLElement | null };
export type Confirm = {
  /** The verb and the thing, like “Delete this note?”. */
  title: string;
  /** What goes, and what stays. */
  body: ReactNode;
  /** The red button's word, the same verb as the title: Delete, Remove, Sign out. */
  action: string;
  /** Throw to keep the dialog open: the error shows in it, and the button offers Try again. */
  run: () => Promise<unknown>;
  /** A toast once it worked, like “Note deleted”. */
  done?: string;
  /** Nothing is deleted (Stop and resolve): the button is the plain dark one, and ⌘⌫ does nothing. */
  calm?: boolean;
};

let open: Open | null = null;
let confirm: Confirm | null = null;
/**
 * The button whose menu this very press just closed. A press outside a menu closes it, and that includes the button
 * that opened it: without this the click that ends the press opened it again, so the menu could never be closed there.
 */
let pressedShut: HTMLElement | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

/**
 * The menu has the keyboard while it is open, and gives it back to where it was: the message box, or the row you opened
 * it on with the Menu key. Before it goes, not after: React puts the keyboard back on what had it when it draws.
 */
let giveBack: (() => void) | null = null;
function release() {
  const back = giveBack;
  giveBack = null;
  back?.();
}

export function openMenu(x: number, y: number, items: MenuItem[], target: HTMLElement | null = null) {
  if (!items.some((i) => typeof i === 'object' && 'label' in i)) return closeMenu();
  if (target && target === pressedShut) return void (pressedShut = null);
  release();
  mark(open?.target, false);
  mark(target, true);
  open = { x, y, items, target };
  emit();
}

/** Its opener looks pressed while the menu is up, and a menu button says so to a screen reader. */
function mark(el: HTMLElement | null | undefined, on: boolean) {
  if (!el) return;
  on ? el.setAttribute('data-menu', 'open') : el.removeAttribute('data-menu');
  if (el.getAttribute('aria-haspopup') === 'menu') el.setAttribute('aria-expanded', String(on));
}

/** A menu button's menu: under it, ending where it ends, so the button stays free to press again. */
export function openMenuUnder(el: HTMLElement, items: MenuItem[]) {
  const r = el.getBoundingClientRect();
  openMenu(r.right - 220, r.bottom + 6, items, el);
}

export function closeMenu() {
  if (!open) return;
  release();
  mark(open.target, false);
  open = null;
  emit();
}

/** Asks before anything that deletes. See DESIGN.md, “Asking before deleting”. */
export function confirmFirst(c: Confirm) {
  closeMenu();
  confirm = c;
  emit();
}

/** Another profile is about to show: a menu or question of this one goes, with what it would have done. */
export function closeMenus() {
  closeMenu();
  if (!confirm) return;
  confirm = null;
  emit();
}

// ---------- toasts ----------

/** `act`: the button does something other than undo, and says so. */
export type ToastOpts = { error?: boolean; undo?: () => void; act?: string; gone?: () => void };
type Toaster = { show: (text: string, o?: ToastOpts) => number; close: (id: number) => void };
let toaster: Toaster = { show: () => 0, close: () => undefined };
/** The app's root hands over its toasts here, so any screen can show one. */
export function setToaster(t: Toaster) {
  toaster = t;
}
export function toast(text: string) {
  toaster.show(text);
}
/** Something happened to a chat you are not in: one button takes you there. */
export function toastGo(text: string, act: string, go: () => void) {
  toaster.show(text, { undo: go, act });
}
/** A failure: red, stays until closed, and its words can be selected and copied. */
export function toastError(text: string) {
  // A read dropped because you switched profiles didn't fail.
  if (text !== SWITCHED) toaster.show(text, { error: true });
}
/** Copies and says so, so no copy is silent. Says it failed when the clipboard refuses. */
export async function copyToast(text: string, said = 'Copied') {
  const ok = await copyText(text);
  ok ? toast(said) : toastError('Couldn’t copy');
  return ok;
}

let lastUndo: { id: number; undo: () => void } | null = null;

/**
 * For small removals that lose nothing, like an always-allowed command: it goes at once,
 * and a toast offers Undo (also ⌘Z) for a few seconds. `commit` runs when the toast leaves without Undo,
 * for removals that should only reach the server then.
 */
export function withUndo(text: string, o: { undo: () => unknown; commit?: () => unknown }) {
  // Both go to the profile it was done in, whichever shows by then.
  const profile = getActiveRemote();
  let settled = false;
  const settle = () => {
    if (settled) return false;
    settled = true;
    if (lastUndo?.undo === undo) lastUndo = null;
    return true;
  };
  const undo = () => settle() && void runAs(profile, o.undo);
  const id = toaster.show(text, { undo, gone: () => settle() && void (o.commit && runAs(profile, o.commit)) });
  lastUndo = { id, undo };
}

/** onContextMenu for an element: builds its menu when you right-click it. */
export function onMenu(build: () => MenuItem[]) {
  return (e: ReactMouseEvent<HTMLElement>) => {
    // Text you selected inside it gets the selection menu instead.
    const sel = window.getSelection();
    if (sel?.toString().trim() && sel.rangeCount && e.currentTarget.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu(e.clientX, e.clientY, build(), e.currentTarget);
  };
}

/**
 * onMenu for a link. WebKit selects the word under a right-click before saying so, which would bring up the selection
 * menu instead of the link's: a selection that lies inside the link is that one, so it goes.
 */
export function onLinkMenu(build: () => MenuItem[]) {
  const open = onMenu(build);
  return (e: ReactMouseEvent<HTMLElement>) => {
    const sel = window.getSelection();
    if (sel?.rangeCount && e.currentTarget.contains(sel.getRangeAt(0).commonAncestorContainer)) sel.removeAllRanges();
    open(e);
  };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older web views refuse the clipboard API; a hidden text box still works.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/** Puts text in the message box of the chat or task the element is in, as a quote. */
export function quoteInReply(text: string, from: Element) {
  window.dispatchEvent(new CustomEvent('surfers-quote', { detail: { text, from } }));
}

/** Text you selected in a message, or null when there is none under the pointer. */
function selectionAt(target: Element): string | null {
  const sel = window.getSelection();
  const text = sel?.toString().trim();
  if (!sel || !text || !sel.rangeCount) return null;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const el = node instanceof Element ? node : node.parentElement;
  const box = el?.closest('.reply, .bubble, .brief, .qblock, .note, .diff');
  return box && box.contains(target) ? text : null;
}

export function MenuHost() {
  const cur = useSyncExternalStore(subscribe, () => open);
  const ask = useSyncExternalStore(subscribe, () => confirm);
  const [shown, closing] = usePresence(cur, 100);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // The browser's own menu (Reload, Inspect, Back) never shows. Text boxes keep the Mac's text menu,
  // and selected text in a message gets Copy and Quote.
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const el = e.target as Element;
      if (el.closest?.('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
      const text = selectionAt(el);
      if (!text) return closeMenu();
      openMenu(e.clientX, e.clientY, [
        { head: '“' + clip(text, 32) + '”' },
        { label: 'Copy', key: keys('⌘C'), run: () => void copyText(text) },
        { label: 'Quote in reply', run: () => quoteInReply(text, el) },
        '-',
        { label: 'Search the web', run: () => void api('POST', '/api/open-external', { url: 'https://www.google.com/search?q=' + encodeURIComponent(text) }).catch(() => undefined) },
      ]);
    };
    document.addEventListener('contextmenu', onCtx);
    return () => document.removeEventListener('contextmenu', onCtx);
  }, []);

  // The Menu key, or Shift+F10, opens the focused row's menu from the keyboard, at the row's middle.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || el === document.body || el.closest('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ⌘Z takes back the last small removal while its toast still shows. Text boxes keep their own undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'z' || !cmd(e) || e.shiftKey || e.altKey || !lastUndo || confirm) return;
      if ((e.target as Element).closest?.('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
      const { id, undo } = lastUndo;
      undo();
      toaster.close(id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Opens at the pointer or under its button, and flips to stay inside the window, never over that button.
  useLayoutEffect(() => {
    if (!cur || !box.current) return setPos(null);
    const r = box.current.getBoundingClientRect();
    const left = cur.x + r.width + 8 > window.innerWidth ? Math.max(8, cur.x - r.width) : cur.x;
    const button = cur.target?.getAttribute('aria-haspopup') === 'menu' ? cur.target.getBoundingClientRect() : null;
    const above = button && button.bottom <= cur.y ? button.top - 6 : cur.y;
    const top = cur.y + r.height + 8 > window.innerHeight ? Math.max(8, above - r.height) : cur.y;
    setPos({ left, top });
  }, [cur]);

  // Once it is placed (hidden, it can't take the keyboard).
  const placed = !!cur && !!pos;
  useLayoutEffect(() => {
    if (!placed || !box.current) return;
    release();
    giveBack = holdKeyboard(box.current);
  }, [cur, placed]);

  useEffect(() => {
    if (!cur) return;
    const away = (e: Event) => {
      if (box.current && e.target instanceof Node && box.current.contains(e.target)) return;
      // A plain press on the menu's own button: its click comes right after the button is let go, and must not reopen it.
      const from = open?.target;
      if (e instanceof MouseEvent && e.type === 'mousedown' && e.button === 0 && !e.ctrlKey && from && e.target instanceof Node && from.contains(e.target)) {
        pressedShut = from;
        window.addEventListener('mouseup', () => window.setTimeout(() => (pressedShut = null), 0), { once: true, capture: true });
      }
      closeMenu();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
      }
    };
    window.addEventListener('mousedown', away, true);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('surfers-menu-close', closeMenu);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', away, true);
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('surfers-menu-close', closeMenu);
      window.removeEventListener('keydown', key, true);
    };
  }, [cur]);

  const m = shown;
  return (
    <>
      {m && (
        <div
          ref={box}
          className="ctx-wrap"
          role="menu"
          tabIndex={-1}
          style={pos && cur ? { left: pos.left, top: pos.top } : { left: m.x, top: m.y, visibility: cur ? 'hidden' : undefined }}
        >
          <Glide items="button" className={'ctx-menu' + (closing ? ' closing' : '')}>
            {m.items.map((it, i) =>
              it === '-' ? (
                <span key={i} className="ctx-sep" role="separator" />
              ) : 'head' in it ? (
                <span key={i} className="ctx-head">{it.head}</span>
              ) : 'react' in it ? (
                <span key={i} className="ctx-react" role="group" aria-label="React">
                  {it.react.map((e) => (
                    <button key={e} type="button" role="menuitemradio" aria-checked={e === it.on} aria-label={e === it.on ? `Take ${e} off` : `React with ${e}`} onClick={() => (closeMenu(), it.pick(e === it.on ? '' : e))}>
                      <Emoji e={e} />
                    </button>
                  ))}
                </span>
              ) : (
                <button
                  key={i}
                  type="button"
                  role="menuitem"
                  className={it.danger ? 'danger' : undefined}
                  disabled={it.disabled}
                  onClick={() => {
                    closeMenu();
                    it.run?.();
                  }}
                >
                  <span>{it.label}</span>
                  {it.key && <span className="ctx-key">{it.key}</span>}
                </button>
              ),
            )}
          </Glide>
        </div>
      )}
      {ask && <ConfirmDialog c={ask} />}
    </>
  );
}

/** “Delete” becomes “Deleting…”, “Sign out” becomes “Signing out…”. */
export function busyLabel(action: string) {
  const [w, ...rest] = action.split(' ');
  return [w.replace(/e$/, '') + 'ing', ...rest].join(' ') + '…';
}

function ConfirmDialog({ c }: { c: Confirm }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [leaving, setLeaving] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const ok = useRef<HTMLButtonElement>(null);
  const from = useRef<Element | null>(null);
  const close = (refocus: boolean) => {
    setLeaving(true);
    window.setTimeout(() => {
      if (confirm === c) {
        confirm = null;
        emit();
      }
    }, 100);
    const el = from.current;
    if (refocus && el instanceof HTMLElement && el.isConnected) el.focus({ preventScroll: true });
  };
  const go = async () => {
    if (busy || leaving) return;
    setBusy(true);
    setErr('');
    try {
      await c.run();
    } catch (e) {
      setBusy(false);
      setErr((e as Error).message || 'That didn’t work. Try again.');
      window.setTimeout(() => ok.current?.focus(), 0);
      return;
    }
    close(false);
    if (c.done) toast(c.done);
  };
  // Cancel starts focused, so a stray Return does nothing. Focus goes back where it was if you cancel.
  useEffect(() => {
    from.current = document.activeElement;
    cancel.current?.focus();
  }, []);
  useEscape(!leaving, () => {
    if (!busy) close(true);
    return true;
  });
  const keysRef = useRef({ go, calm: c.calm });
  keysRef.current = { go, calm: c.calm };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey) && !keysRef.current.calm) {
        // ⌘⌫ a second time confirms. Holding it down from the first press doesn't.
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void keysRef.current.go();
      } else if (e.key === 'Tab') {
        // Focus stays on the two buttons.
        e.preventDefault();
        e.stopPropagation();
        (document.activeElement === cancel.current ? ok : cancel).current?.focus();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  return (
    <div ref={backdropRef} className={'backdrop' + (leaving ? ' closing' : '')} onMouseDown={(e) => e.target === e.currentTarget && !busy && close(true)}>
      <div className="dialog confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body">
        <h1 id="confirm-title">{c.title}</h1>
        <p className="muted" id="confirm-body">{c.body}</p>
        {err && <p className="confirm-err" role="alert">{err}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <span className="confirm-keys">{c.calm ? 'Esc to cancel' : `Esc to cancel · ${keys('⌘⌫')} to ${c.action.toLowerCase()}`}</span>
          <button ref={cancel} className="btn quiet" disabled={busy} onClick={() => close(true)}>Cancel</button>
          <button ref={ok} className={c.calm ? 'btn' : 'btn danger'} disabled={busy} onClick={() => void go()}>
            {busy ? busyLabel(c.action) : err ? 'Try again' : c.action}
          </button>
        </div>
      </div>
    </div>
  );
}
