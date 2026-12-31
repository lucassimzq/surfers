/*
 * Menus and popovers, as a Mac menu behaves (DESIGN.md, "Native feel"). While one is open it has the keyboard: letters
 * go to the row that starts with them, the arrows, Home and End move, and one filled row shows where you are, whether
 * the pointer or the keys brought you there. Closing it gives the keyboard back to where it was.
 *
 * A popover is anything with role="menu" or data-pop. useOutside (ui.tsx) and MenuHost (menu.tsx) call holdKeyboard.
 */
import { growFrom } from './grow';

export const POP = '[role="menu"], [data-pop]';
/** A popover's rows. The small buttons in one (Sign in, Refresh) are not. */
const ROW = '[role^="menuitem"], [role="option"], [data-pop-row]';
const ANY = 'button, a[href]';
const LEAVING = '.closing, .leaving';
const TYPED = 'input, textarea, select, [contenteditable="true"]';

const seen = (el: HTMLElement) => el.offsetWidth > 0 && !el.matches(':disabled, [aria-disabled="true"]');

/** The rows of a popover, top to bottom, or its buttons when it has none. */
export function itemsIn(pop: Element): HTMLElement[] {
  const rows = [...pop.querySelectorAll<HTMLElement>(ROW)].filter(seen);
  return rows.length ? rows : [...pop.querySelectorAll<HTMLElement>(ANY)].filter(seen);
}

/** The row at `t`. */
export function itemAt(t: Element, pop: Element): HTMLElement | null {
  const el = t.closest<HTMLElement>(ROW);
  return el && pop.contains(el) && seen(el) ? el : null;
}

/** The popover on top, if one is open. */
export function openPop(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>(POP)].filter((el) => el.offsetWidth > 0 && !el.closest(LEAVING) && !el.querySelector(':scope > .closing'));
  return all[all.length - 1] || null;
}

/**
 * Gives an opening popover the keyboard, unless something in it took it already (a search field). Returns what gives it
 * back when it closes: to where it was, unless it has gone somewhere else by then (another field, a dialog).
 */
export function holdKeyboard(pop: HTMLElement): () => void {
  growFrom(pop);
  const before = document.activeElement;
  if (!pop.contains(before)) {
    if (!pop.hasAttribute('tabindex')) pop.tabIndex = -1;
    pop.focus({ preventScroll: true });
  }
  return () => {
    const a = document.activeElement;
    if (a && a !== document.body && !pop.contains(a)) return;
    if (before instanceof HTMLElement && before !== document.body && !pop.contains(before) && before.isConnected && !before.closest('[inert]')) before.focus({ preventScroll: true });
    else if (a instanceof HTMLElement && pop.contains(a)) a.blur();
  };
}

/**
 * Which row the letters typed so far go to: the first that starts with them, after `at` when it is one letter again,
 * so typing it twice goes to the next. -1 when none does.
 */
export function matchTyped(names: string[], typed: string, at: number): number {
  const all = names.map((n) => n.trim().toLowerCase());
  const q = typed.toLowerCase();
  const same = [...q].every((c) => c === q[0]);
  const want = same ? q[0] : q;
  const from = same ? at + 1 : Math.max(at, 0);
  for (let i = 0; i < all.length; i++) {
    const n = (from + i) % all.length;
    if (all[n].startsWith(want)) return n;
  }
  return -1;
}

let typed = '';
let typedAt = 0;
let typedIn: Element | null = null;
/** Moves to the row of `list` you type the start of. Letters less than a second apart belong together. */
export function goToTyped(e: KeyboardEvent, list: Element, items: HTMLElement[]): boolean {
  if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return false;
  const going = typedIn === list && e.timeStamp - typedAt < 900;
  if (e.key === ' ' && !(going && typed)) return false;
  typed = going ? typed + e.key : e.key;
  typedAt = e.timeStamp;
  typedIn = list;
  const to = matchTyped(items.map((x) => x.textContent || ''), typed, items.indexOf(document.activeElement as HTMLElement));
  if (to >= 0) goTo(items[to]);
  return true;
}

/** The keys brought you to a row: the pointer, which hasn't moved, no longer marks the one it rests on. */
export function goTo(el: HTMLElement | undefined) {
  if (!el) return;
  document.documentElement.toggleAttribute('data-keys', true);
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest' });
}

/** Where ↑ ↓ Home and End go in a list of `n` rows. Round in a menu, and no further than its ends in a list. */
export function stepTo(key: string, at: number, n: number, round: boolean): number | null {
  if (!n) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  if (key === 'ArrowDown') return at < 0 ? 0 : at + 1 < n ? at + 1 : round ? 0 : at;
  if (key === 'ArrowUp') return at < 0 ? n - 1 : at > 0 ? at - 1 : round ? n - 1 : 0;
  return null;
}

/** The popover that has the keyboard. One that swapped its page (Run later) lost the row that had it, so it still does. */
function mine(): HTMLElement | null {
  const a = document.activeElement;
  return a?.closest<HTMLElement>(POP) || (!a || a === document.body ? openPop() : null);
}

function onKey(e: KeyboardEvent) {
  const t = document.activeElement;
  const pop = mine();
  if (!pop || !t || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  const items = itemsIn(pop);
  const take = () => (e.preventDefault(), e.stopImmediatePropagation());
  if (t.matches(TYPED)) {
    // From the field that filters the list, ↓ goes into it.
    if (e.key === 'ArrowDown' && t instanceof HTMLInputElement && !t.closest('[data-own-arrows]') && items.length) (take(), goTo(items[0]));
    return;
  }
  // The model menu's two lists have arrows of their own, and so does a row of choices like the effort.
  const own = !!t.closest('[data-own-arrows], [role="radiogroup"]');
  if (!own) {
    const at = items.indexOf(t as HTMLElement);
    // A line of small ones (the emoji): ← and → go along it, ↑ and ↓ past it.
    const line = t.parentElement?.matches('[role="group"]:not([data-pop])') ? items.filter((x) => x.parentElement === t.parentElement) : [];
    if (line.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      take();
      return goTo(line[Math.max(0, Math.min(line.length - 1, line.indexOf(t as HTMLElement) + (e.key === 'ArrowRight' ? 1 : -1)))]);
    }
    const from = line.length > 1 && e.key === 'ArrowDown' ? items.indexOf(line[line.length - 1]) : line.length > 1 && e.key === 'ArrowUp' ? items.indexOf(line[0]) : at;
    const to = stepTo(e.key, from, items.length, true);
    if (to !== null) {
      take();
      const field = pop.querySelector<HTMLElement>('input');
      return e.key === 'ArrowUp' && field && at === 0 ? field.focus() : goTo(items[to]);
    }
  }
  const find = pop.querySelector<HTMLInputElement>('input[type="search"], input[type="text"]');
  // The letter itself lands in the field: it has the keyboard by the time the key does its work.
  if (find && e.key.length === 1 && e.key !== ' ') return find.focus();
  if (goToTyped(e, pop, items)) take();
}

let lastX = -1;
let lastY = -1;
/** The row under a pointer that moved is the one you are on, for the keys too. A list you filter keeps its field. */
function onMove(e: PointerEvent) {
  if (e.clientX === lastX && e.clientY === lastY) return;
  lastX = e.clientX;
  lastY = e.clientY;
  document.documentElement.removeAttribute('data-keys');
  const a = document.activeElement;
  const pop = mine();
  if (!pop || !a || a.matches(TYPED) || pop.querySelector('input') || !(e.target instanceof Element)) return;
  if (a.closest('[role="tablist"], [role="radiogroup"]') && pop.contains(a)) return;
  const item = pop.contains(e.target) ? itemAt(e.target, pop) : null;
  if (item) {
    if (item !== a) item.focus({ preventScroll: true });
  } else if (a !== pop && itemsIn(pop).includes(a as HTMLElement)) pop.focus({ preventScroll: true });
}

export function watchPops(): () => void {
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointermove', onMove, true);
  return () => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pointermove', onMove, true);
  };
}
