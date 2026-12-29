// Every dialog's backdrop takes this ref. While one is on screen, <html> has .dialog-open, which hides the scroll
// bars behind dialogs (styles.css). The rule used to be `.app:has(.backdrop) …`: with :has(), Chromium (the Windows
// app) works out the style of the whole window again on every element added anywhere, 4 ms a time against 0.5 ms
// with a class, so every streamed paragraph, toast and menu paid for it.
//
// It also keeps the keyboard inside the dialog on top: everything beside that dialog (the sidebar, the chat, a
// dialog under it) is `inert` until it leaves, so Tab can't walk out behind the backdrop. The newest backdrop is the
// one on top, the same order Esc closes them in (escape.ts).

import { POP } from './pops';

type Entry = { el: HTMLElement; from: HTMLElement | null };

/** Open backdrops, the newest (the one on top) last. */
const stack: Entry[] = [];
/** What this file made inert, so only that is given back. */
const held = new Set<Element>();
/** The last places that had the keyboard, newest first. */
let seen: HTMLElement[] = [];

/**
 * Layers that sit over a dialog, or belong to whatever is on top, and so stay usable: toasts, the tooltip, the
 * right-click menu, floating menus, the picture viewer, the find bar and the Connect sheets (which have their own scrim).
 */
const ABOVE = '.toasts, .tip-bubble, .ctx-wrap, [data-floating], .lightbox, .findbar, .mcp-scrim';

if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    // A menu gives the keyboard back when it goes, so a row in one is never where you were.
    if (t instanceof HTMLElement && !t.closest(POP)) seen = [t, ...seen.filter((x) => x !== t)].slice(0, 3);
  });
}

function release(): void {
  for (const el of held) el.removeAttribute('inert');
  held.clear();
}

/** Makes everything beside `top` inert: its siblings, its parent's siblings, and so on up to the page. */
function hold(top: HTMLElement): void {
  for (let node: Element = top; node.parentElement && node !== document.body; node = node.parentElement) {
    for (const sib of node.parentElement.children) {
      if (sib === node || sib.hasAttribute('inert') || sib.matches(ABOVE) || sib.querySelector('.mcp-scrim')) continue;
      if (sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE') continue;
      sib.setAttribute('inert', '');
      held.add(sib);
    }
  }
}

function apply(): void {
  const gone: Entry[] = [];
  for (let i = stack.length - 1; i >= 0; i--) if (!stack[i].el.isConnected) gone.push(...stack.splice(i, 1));
  document.documentElement.classList.toggle('dialog-open', stack.length > 0);
  release();
  const top = stack[stack.length - 1];
  if (top) hold(top.el);
  // An "are you sure" dialog hands the keyboard back itself, but what it came from was inert when it tried.
  // Other dialogs are handed back by the app (App.tsx), which may choose the message box instead.
  const back = gone.find((g) => g.el.querySelector('[role=alertdialog]'))?.from;
  const a = document.activeElement;
  if (back?.isConnected && (!a || a === document.body) && !back.closest('[inert]')) back.focus({ preventScroll: true });
}

export function backdropRef(el: HTMLElement | null): void {
  // On the way out the element is still in the page when React lets go of it, so look again once it has gone.
  if (!el) return queueMicrotask(apply);
  if (!stack.some((s) => s.el === el)) {
    stack.push({ el, from: seen.find((x) => x.isConnected && !el.contains(x)) || null });
    // Only one floating thing at a time: a dialog coming up closes any popover still open (useOutside in ui.tsx).
    closeFloats();
  }
  apply();
}

/**
 * Asks every open popover to close (useOutside listens), so one floating thing shows at a time. `from` is the popover
 * that is opening: the ones it sits inside (a menu's own submenu) stay open.
 */
export const FLOATS_CLOSE = 'surfers-floats-close';
export function closeFloats(from?: Element | null): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(FLOATS_CLOSE, { detail: from || null }));
}
