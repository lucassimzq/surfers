import { closeFloats } from './backdrop';
import { itemAt, openPop, POP } from './pops';

/*
 * What a press does, for the whole window (DESIGN.md, "Native feel"). One set of rules here, so a new screen has them
 * without doing anything:
 *
 *  - A press on a button leaves the keyboard where it was. A web page takes it away from the message box, so after any
 *    click Return no longer sent and typing went nowhere you could see.
 *  - What opens something acts on the press, not when you let go: menu buttons and rows in a list. What does something
 *    (Send, Merge, Delete) still waits until you let go, so sliding off it takes the press back.
 *  - A menu opened that way also takes press, slide, let go: the row you let go on is the one you picked.
 *
 * data-press            acts on the press (rows in a list; anything with aria-haspopup does already)
 * data-own-press        inside one of those: does its own thing on a click (the pin on a row)
 * data-pane             a pane Esc closes: pressing its title or its empty space makes it the one Esc is for
 * data-ends-on-press    a field that saves when you leave it, so a press anywhere else must still take its keyboard
 */

/** What you type in. */
export const FIELD = 'input:not([type="button"], [type="submit"], [type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="color"]), textarea, select, [contenteditable="true"]';
const ON_PRESS = '[data-press], [aria-haspopup="menu"], [aria-haspopup="dialog"], [aria-haspopup="listbox"]';
const CONTROL = 'button, a[href], input, select, textarea, label, summary, [role="button"], [role="tab"], [role="option"], [data-own-press]';
const TICK = 'input[type="checkbox"], input[type="radio"]';

/** What a press on `t` opens at once, if anything. A button inside a row is its own thing. */
export function opensOnPress(t: Element): HTMLElement | null {
  const el = t.closest<HTMLElement>(ON_PRESS);
  if (!el || el.matches(':disabled, [aria-disabled="true"]')) return null;
  const own = t.closest(CONTROL);
  return !own || own === el || own.contains(el) ? el : null;
}

/** True when a press on `t` must not take the keyboard from `active`. */
export function leavesKeyboard(t: Element, active: Element | null): boolean {
  if (!active || active === document.body || active.closest('[data-ends-on-press]')) return false;
  if (!active.matches(FIELD) && !active.closest(POP)) return false;
  if (t.closest(TICK)) return true;
  const label = t.closest('label');
  if (label) return !!label.querySelector(TICK);
  // These need the press themselves: another field, a slider, a page, a video's controls, something you drag.
  if (t.closest(`${FIELD}, input, iframe, video, audio, [draggable="true"]`)) return false;
  if (t.closest(CONTROL)) return true;
  if (t.closest('[data-pane]')) return false;
  // Text you can select takes the keyboard, so ⌘C copies it. The space around controls doesn't.
  const s = getComputedStyle(t);
  return (s.userSelect || (s as unknown as { webkitUserSelect: string }).webkitUserSelect) === 'none';
}

/** A press on a scroll bar is a press on the box it scrolls. */
function onScrollBar(e: MouseEvent, t: Element): boolean {
  if (t.scrollHeight <= t.clientHeight && t.scrollWidth <= t.clientWidth) return false;
  const r = t.getBoundingClientRect();
  return e.clientX > r.left + t.clientLeft + t.clientWidth || e.clientY > r.top + t.clientTop + t.clientHeight;
}

/** Slid this far, for this long, a press that opened a menu is on its way to a row in it. */
const SLID = 4;
const HELD_MS = 200;

type Press = { from: Element; x: number; y: number; at: number; menu: boolean; visited: boolean };
let press: Press | null = null;
let due: (() => void) | null = null;
let swallow = false;
let lent: HTMLElement | null = null;

const slid = (p: Press, e: MouseEvent) => Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLID && e.timeStamp - p.at > HELD_MS;

function onDown(e: MouseEvent) {
  swallow = false;
  due = null;
  press = null;
  const t = e.target;
  if (!(t instanceof Element) || onScrollBar(e, t)) return;
  const active = document.activeElement;
  if (e.button !== 0 || e.ctrlKey) {
    // A right-click is about what you point at, and leaves the keyboard alone too.
    if (e.button !== 1 && leavesKeyboard(t, active)) e.preventDefault();
    return;
  }
  const el = opensOnPress(t);
  lent = null;
  if (!el) {
    if (leavesKeyboard(t, active)) {
      e.preventDefault();
      // Inside an open menu the button you press is where you are, so the arrows go on from it (a logo in the model menu).
      const pop = active!.closest(POP);
      if (pop?.contains(t) && !active!.matches(FIELD)) t.closest<HTMLElement>('button')?.focus({ preventScroll: true });
    }
    // A picture you can drag has to get the press whole, and that takes the keyboard. It is back once you let go.
    else if (t.closest('[draggable="true"]') && active instanceof HTMLElement && active.matches(FIELD) && !active.closest('[data-ends-on-press]')) lent = active;
    return;
  }
  e.preventDefault();
  press = { from: el, x: e.clientX, y: e.clientY, at: e.timeStamp, menu: el.hasAttribute('aria-haspopup'), visited: false };
  // Acts once the press has gone all the way through the page, so whatever it closes is closed by then.
  due = () => {
    due = null;
    if (active instanceof HTMLElement && active.closest('[data-ends-on-press]')) active.blur();
    if (!el.isConnected) return;
    swallow = true;
    el.click();
  };
  window.setTimeout(act, 0); // a press that something stopped on its way
}

const act = () => due?.();

function onMove(e: MouseEvent) {
  if (press?.menu && !press.visited && e.target instanceof Element && e.target.closest(POP)) press.visited = true;
}

function onUp(e: MouseEvent) {
  act();
  const back = lent;
  lent = null;
  if (back?.isConnected && document.activeElement === document.body) back.focus({ preventScroll: true });
  const p = press;
  press = null;
  if (swallow) window.setTimeout(() => (swallow = false), 0);
  const t = e.target;
  if (!p?.menu || !(t instanceof Element) || p.from.contains(t) || !slid(p, e)) return;
  const pop = openPop();
  if (!pop) return;
  if (pop.contains(t)) itemAt(t, pop)?.click();
  else if (p.visited) shut();
}

/** Closes the menu or popover that is open, the way a press outside it does. */
function shut() {
  closeFloats();
  window.dispatchEvent(new Event('surfers-menu-close'));
}

/** The click that ends a press which has already acted, wherever it lands. */
function onClick(e: MouseEvent) {
  if (!swallow || !e.isTrusted) return;
  swallow = false;
  e.preventDefault();
  e.stopImmediatePropagation();
}

/** A right-click opens its menu on the press too: sliding to a row and letting go picks it. */
function onContext(e: MouseEvent) {
  if (e.target instanceof Element && e.button !== -1 && (e.clientX || e.clientY)) press = { from: e.target, x: e.clientX, y: e.clientY, at: e.timeStamp, menu: true, visited: false };
}

/**
 * The text cursor belongs to whatever has the keyboard. In a web view it stays drawn in the message box after the
 * keyboard has moved on, and what you type still lands there: letters typed for an open menu ended up in your message.
 * The box remembers its own place, and puts the cursor back when it gets the keyboard again. Another app coming to the
 * front changes nothing.
 */
function onFocusOut(e: FocusEvent) {
  const el = e.target;
  if (!(el instanceof HTMLElement) || !el.isContentEditable || !document.hasFocus()) return;
  const sel = window.getSelection();
  if (sel?.rangeCount && el.contains(sel.anchorNode)) sel.removeAllRanges();
}

export function watchHands(): () => void {
  const key = () => void (swallow = false);
  const on: [string, EventListener, boolean][] = [
    ['mousedown', onDown as EventListener, true],
    ['mousedown', act, false],
    ['mousemove', onMove as EventListener, true],
    ['mouseup', onUp as EventListener, true],
    ['click', onClick as EventListener, true],
    ['contextmenu', onContext as EventListener, true],
    ['focusout', onFocusOut as EventListener, true],
    ['keydown', key, true],
  ];
  for (const [name, fn, capture] of on) window.addEventListener(name, fn, capture);
  return () => {
    for (const [name, fn, capture] of on) window.removeEventListener(name, fn, capture);
  };
}
