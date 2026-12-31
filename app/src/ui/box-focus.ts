import { altGr } from './platform';
/*
 * The message box takes the keyboard by itself (sweep M22): when the app opens, when a chat, task, group or thread
 * opens (the box that opened last wins, so a task opened beside a chat gets it), after ⌘K and after adding a crew
 * member. And when nothing has the keyboard, a typed letter goes to the open chat's box.
 * It never takes the keyboard from a dialog, search, the find bar, the artifact window, a menu, any other field, or
 * from text you have selected (⌘C still copies it).
 */

interface Box {
  el: HTMLElement;
  focus: () => void;
}

/** Message boxes on screen, in the order they opened. */
const boxes: Box[] = [];

/** Something else that wants the keyboard is open: a dialog, search, a menu, the find bar or an artifact window. */
function overlayOpen(): boolean {
  return !!document.querySelector('.backdrop, [aria-modal="true"], [role="menu"], [data-pop], .findbar, .aw:focus-within');
}

/** True when nothing that matters has the keyboard, so a message box may take it. */
export function boxMayTakeFocus(): boolean {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString()) return false;
  if (overlayOpen()) return false;
  const a = document.activeElement as HTMLElement | null;
  if (!a || a === document.body || a === document.documentElement) return true;
  if (a.closest('[role=dialog], [data-floating], .aw, .findbar, [data-find-skip]')) return false;
  // Another message box (the chat beside a task you just opened) gives way; any other field keeps it.
  if (a.closest('input, textarea, select, [contenteditable="true"]')) return !!a.closest('.composer');
  return true;
}

/** Where you clicked last: with a thread open beside the chat, the side you clicked is the one you're working in. */
let clicked: Element | null = null;
/** The chat, task or thread column a box or a click is in. */
const column = (el: Element | null) => el?.closest('aside, main, .col') || null;

/**
 * The box of the chat in front: the one in the column you clicked last, else the newest one still on screen and not
 * hidden behind a promoted panel.
 */
function current(): Box | undefined {
  const usable = (b: Box) => b.el.isConnected && b.el.offsetParent !== null && !b.el.closest('[aria-hidden="true"], .disabled');
  const side = clicked?.isConnected ? column(clicked) : null;
  if (side) for (let i = boxes.length - 1; i >= 0; i--) if (usable(boxes[i]) && column(boxes[i].el) === side) return boxes[i];
  for (let i = boxes.length - 1; i >= 0; i--) if (usable(boxes[i])) return boxes[i];
  return undefined;
}

/** A message box opened: it takes the keyboard on the next frame if nothing else should keep it. */
export function boxOpened(el: HTMLElement, focus: () => void): () => void {
  const b: Box = { el, focus };
  boxes.push(b);
  // The box that just opened wins over an earlier click elsewhere.
  clicked = null;
  requestAnimationFrame(() => {
    if (current() === b && boxMayTakeFocus()) b.focus();
  });
  return () => {
    const i = boxes.indexOf(b);
    if (i >= 0) boxes.splice(i, 1);
  };
}

/** The message box of the chat in front, for a shortcut that acts on it (⌘D). */
export const openBox = (): HTMLElement | undefined => current()?.el;

/** Puts the keyboard in the open chat's box, when nothing else should keep it. */
export function focusOpenBox(): boolean {
  const b = current();
  if (!b || !boxMayTakeFocus()) return false;
  b.focus();
  return true;
}

if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      const t = e.target as Element | null;
      // A click in a column with a message box picks that box. A click anywhere else (the sidebar's empty part, the
      // header) keeps the column clicked before; with none since a box opened, the chat's own box.
      const col = column(t);
      if (col && boxes.some((b) => column(b.el) === col)) clicked = t;
      else if (!clicked?.isConnected) clicked = document.querySelector('[aria-label="Chat"], section[aria-label="Group"]');
    },
    true,
  );
  // With nothing focused, a typed letter starts a message: the box takes the keyboard before the key lands.
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey || ((e.ctrlKey || e.altKey) && !altGr(e)) || e.isComposing || e.key.length !== 1 || e.key === ' ') return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== document.documentElement) return;
    focusOpenBox();
  });
}
