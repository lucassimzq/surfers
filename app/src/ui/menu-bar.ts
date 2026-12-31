import { dispatchEscape } from './escape';
import { cmdKey } from './platform';

/*
 * The Mac's menu bar (src-tauri/src/menu_bar.rs). An item does what its shortcut does, by the same road: it presses the
 * keys. So the two can't drift apart, and what a shortcut leaves alone (a dialog that is open) the menu does too.
 */
type Keys = { key: string; code: string; shift?: boolean; alt?: boolean };
export const MENU_KEYS: Record<string, Keys> = {
  settings: { key: ',', code: 'Comma' },
  new: { key: 'n', code: 'KeyN' },
  'new-group': { key: 'n', code: 'KeyN', shift: true },
  attach: { key: 'u', code: 'KeyU' },
  talk: { key: 'd', code: 'KeyD' },
  find: { key: 'f', code: 'KeyF' },
  search: { key: 'k', code: 'KeyK' },
  side: { key: '\\', code: 'Backslash' },
  work: { key: '1', code: 'Digit1', alt: true },
  details: { key: 'i', code: 'KeyI' },
  back: { key: '[', code: 'BracketLeft' },
  previous: { key: 'ArrowUp', code: 'ArrowUp', alt: true },
  next: { key: 'ArrowDown', code: 'ArrowDown', alt: true },
  needs: { key: 'n', code: 'KeyN', alt: true },
};

/** Items with no shortcut, which the app does itself (App.tsx). */
export const MENU_EVENT = 'surfers-menu-bar';

/** As if you had pressed the shortcut, wherever the keyboard is. */
export function pressKeys({ key, code, shift, alt }: Keys) {
  (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, code, shiftKey: !!shift, altKey: !!alt, [cmdKey]: true, bubbles: true, cancelable: true }));
}

/** What ⌘W closes before the window: anything that lies over the whole of it. */
const OVER = '.backdrop, .mcp-scrim, .lightbox, .fv-dim, .aw-full';

export function closeTop(): boolean {
  if (![...document.querySelectorAll<HTMLElement>(OVER)].some((el) => el.offsetWidth > 0 && !el.closest('.closing, .leaving'))) return false;
  return dispatchEscape(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
}

/** True when it did something. */
export function fromMenuBar(id: string): boolean {
  if (id === 'close') return closeTop();
  if (MENU_KEYS[id]) pressKeys(MENU_KEYS[id]);
  else window.dispatchEvent(new CustomEvent(MENU_EVENT, { detail: id }));
  return true;
}

export function startMenuBar() {
  (window as unknown as { surfersMenu: typeof fromMenuBar }).surfersMenu = fromMenuBar;
}
