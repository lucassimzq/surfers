// Which computer the window runs on, for the few things that differ: the key that carries shortcuts and how
// shortcuts are written. A Mac unless the browser says Windows or Linux.
const where = typeof navigator === 'undefined' ? '' : `${navigator.platform || ''} ${navigator.userAgent || ''}`;

// Whole words only: Node calls a Mac "darwin", which has "win" in it.
export const isWindows = /\bWin(32|64|dows)\b/i.test(where);
export const isMac = !isWindows && !/Linux|X11/i.test(where);

/** True when the shortcut key is down: ⌘ on a Mac, Ctrl elsewhere. */
export function cmd(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac ? e.metaKey : e.ctrlKey;
}

/** The field to set on a made-up key event so it counts as the shortcut key. */
export const cmdKey: 'metaKey' | 'ctrlKey' = isMac ? 'metaKey' : 'ctrlKey';

const WORDS: Record<string, string> = { '⌘': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift', '⌫': 'Backspace', '↩': 'Enter' };

/**
 * A shortcut as this computer writes it. They are written the Mac way in the code ("⌥⌘N"); elsewhere the same
 * keys read "Ctrl+Alt+N".
 */
export function keys(mac: string, onMac = isMac): string {
  if (onMac) return mac;
  const parts = [...mac];
  const mods = ['⌘', '⌥', '⇧'].filter((m) => parts.includes(m)).map((m) => WORDS[m]);
  const rest = parts.filter((c) => !['⌘', '⌥', '⇧'].includes(c)).map((c) => WORDS[c] || c);
  return [...mods, ...rest].join('+');
}

/** The file manager's name. */
export const FINDER = isMac ? 'Finder' : 'File Explorer';
export const SHOW_IN_FINDER = `Show in ${FINDER}`;

/**
 * Where saved keys and sign-ins are kept, as the sentence names it. On a Mac that's the Keychain, in the words the
 * sentence already uses ("your Keychain", "the macOS Keychain"); on Windows they are sealed by Windows for your
 * account (secrets.ts), which every sentence calls the same thing.
 */
export function vault(mac: string): string {
  return isMac ? mac : 'this PC’s protected storage';
}

/**
 * The value for data-tauri-drag-region. A Mac's window has no title bar of its own, so its headers move it. Windows
 * draws its own title bar: there a header that moved the window (or maximised it on a double click) would only surprise.
 */
export function drag<T extends 'deep' | true>(how: T): T | undefined {
  return isMac ? how : undefined;
}

/** True while AltGr is held. Windows reports it as Ctrl+Alt, though it types a character ("@" on a German keyboard, "ń" on a Polish one). */
export function altGr(e: { getModifierState?: (key: 'AltGraph') => boolean }): boolean {
  return !!e.getModifierState?.('AltGraph');
}

/** A path with your home folder written short: ~/code/app on a Mac, ~\code\app on Windows. */
export function shortHome(p: string): string {
  return p.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Z]:\\Users\\[^\\]+(?=\\|$)/i, '~');
}

/** An example path under your home folder, written the way this computer writes paths. */
export function homeExample(rest: string, onMac = isMac): string {
  return onMac ? `~/${rest}` : `~\\${rest.replace(/\//g, '\\')}`;
}

/** Where a sign-in that needs typing happens, as a sentence names it: "Finish signing in, in Terminal". */
export const TERMINAL = isMac ? 'Terminal' : 'the console window';

/** What this computer is called in a sentence: "this Mac", "this PC". */
export const MAC = isMac ? 'Mac' : 'PC';
