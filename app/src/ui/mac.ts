import { FIELD } from './hands';
import { isMac } from './platform';

/*
 * What you chose for your Mac and a web page can't see, told by the app's shell (src-tauri/src/feel.rs) when the page
 * loads and each time you come back to the window. In a browser nothing calls this, and everything stays as it is drawn.
 */
export type MacSettings = {
  /** You picked an accent colour: the ring on what the keyboard is on takes it. On Multicolour it stays Surfers'. */
  accent: boolean;
  /** "Show scroll bars: Always". */
  bars: boolean;
  /** A double-click on a window's title bar: "Maximize", "Fill", "Minimize" or "None". */
  doubleClick: string;
  /** "Keyboard navigation" is on: Tab stops at every control, not only where you type. */
  allKeys: boolean;
};

let mac: MacSettings = { accent: false, bars: false, doubleClick: 'Maximize', allKeys: true };

export function applyMac(s: Partial<MacSettings>) {
  mac = { ...mac, ...s };
  const html = document.documentElement.classList;
  html.toggle('mac-accent', mac.accent);
  html.toggle('bars-always', mac.bars);
}

const CLICKABLE = 'a, button, input, select, textarea, label, summary, [contenteditable="true"], [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [role^="menuitem"]';
/** True where the window can be moved by, as the shell's own drag script reads it. */
export function movesWindow(t: Element): boolean {
  const region = t.closest('[data-tauri-drag-region]');
  if (!region || region.getAttribute('data-tauri-drag-region') === 'false') return false;
  const button = t.closest(CLICKABLE);
  if (button && region.contains(button) && button !== region) return false;
  return region.getAttribute('data-tauri-drag-region') === 'deep' || region === t;
}

/** Zooming on a double-click is the shell's own; the other two choices are done here, before it sees the click. */
function onDouble(e: MouseEvent) {
  if (e.button !== 0 || e.detail !== 2 || !(e.target instanceof Element) || !movesWindow(e.target)) return;
  if (mac.doubleClick !== 'Minimize' && mac.doubleClick !== 'None') return;
  e.stopImmediatePropagation();
  const shell = (window as unknown as { __TAURI_INTERNALS__?: { invoke: (cmd: string) => Promise<unknown> } }).__TAURI_INTERNALS__;
  if (mac.doubleClick === 'Minimize') void shell?.invoke('plugin:window|minimize').catch(() => undefined);
}

/**
 * With "Keyboard navigation" off, Tab goes from field to field and to nothing else, as in every Mac app. In the message
 * box that usually means nowhere: it stays there, where the web view would drop the keyboard. ⌥Tab goes to every button.
 */
function onTab(e: KeyboardEvent) {
  if (mac.allKeys || e.key !== 'Tab' || e.altKey || e.metaKey || e.ctrlKey || e.defaultPrevented) return;
  const here = document.activeElement?.closest<HTMLElement>(FIELD);
  if (!here) return;
  const others = [...document.querySelectorAll<HTMLElement>(`${FIELD}, [tabindex="0"]`)].filter((el) => el !== here && el.offsetWidth > 0 && !el.closest('[inert]') && !el.matches(':disabled'));
  if (!others.length) e.preventDefault();
}

/** While another app is in front, the sidebar steps back a little, as every Mac window's does. */
function inBack() {
  // The keyboard going into an artifact's page also counts as leaving this one, for a moment.
  window.setTimeout(() => document.documentElement.classList.toggle('in-back', !document.hasFocus()), 0);
}

export function startMac() {
  if (!isMac) return;
  (window as unknown as { surfersMac: typeof applyMac }).surfersMac = applyMac;
  window.addEventListener('mouseup', onDouble, true);
  window.addEventListener('keydown', onTab);
  window.addEventListener('focus', inBack);
  window.addEventListener('blur', inBack);
  inBack();
}
