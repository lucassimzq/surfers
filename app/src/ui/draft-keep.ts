/**
 * Draft text kept across a restart or an update: what you typed in each message box (not its files, which are
 * uploads that may be gone), in localStorage under one key, newest boxes last; only the newest KEEP are kept.
 */
const KEY = 'surfers-drafts';
const KEEP = 40;
const MAX_LEN = 20_000;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const own = (): Store | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

/** Every kept draft, oldest first. */
export function keptDrafts(store: Store | null = own()): [string, string][] {
  if (!store) return [];
  try {
    const v = JSON.parse(store.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string' && x[1]) : [];
  } catch {
    return [];
  }
}

/** Keeps (or, with no text, forgets) one box's draft. Text too long to keep is left out rather than cut. */
export function keepDraft(box: string, text: string, store: Store | null = own()): void {
  if (!store) return;
  const list = keptDrafts(store).filter(([k]) => k !== box);
  if (text && text.length <= MAX_LEN) list.push([box, text]);
  try {
    store.setItem(KEY, JSON.stringify(list.slice(-KEEP)));
  } catch {}
}
