import { useEffect, useRef } from 'react';

export type EscapeHandler = (e: KeyboardEvent) => boolean | void;

const stack: EscapeHandler[] = [];

/**
 * Esc pressed in a message box that the box itself had no use for (no mention list open). The editor still has to
 * mark it handled, or ProseMirror would run its own Esc command; listed here, the app's Esc handlers treat it as free.
 */
const loose = new WeakSet<Event>();
export const looseEscape = (e: Event) => void loose.add(e);
/** True when something already used this Esc, so no other handler should act on it. */
export const escapeTaken = (e: KeyboardEvent) => e.defaultPrevented && !loose.has(e);

/** Runs Escape handlers in LIFO order; returns true if one handled the event. */
export function dispatchEscape(e: KeyboardEvent): boolean {
  if (e.key !== 'Escape' || escapeTaken(e)) return false;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i](e) !== false) {
      loose.delete(e);
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
  }
  return false;
}

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', dispatchEscape);
}

/** Pushes an Escape handler onto the LIFO stack; returns a cleanup that removes it. */
export function pushEscape(fn: EscapeHandler): () => void {
  stack.push(fn);
  return () => {
    const i = stack.lastIndexOf(fn);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Registers an Escape handler while `active` is true, topmost (most recently opened) first. */
export function useEscape(active: boolean, onEscape: EscapeHandler) {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!active) return;
    return pushEscape((e) => ref.current(e));
  }, [active]);
}
