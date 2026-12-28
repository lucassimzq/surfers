/**
 * The last message you sent from each message box, so ↑ in an empty box can bring it back (to fix a typo or send it
 * again). Kept in localStorage per box (its draft key), newest boxes last; only the newest KEEP boxes are kept.
 * Those of another computer's account stay in memory (its keys are scoped()): nothing of that account is saved here.
 */
import { onForgetProfile, profileOf } from './active-remote';

const KEY = 'surfers-last-sent';
const KEEP = 40;
const MAX_LEN = 20_000;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function read(store: Store): [string, string][] {
  try {
    const v = JSON.parse(store.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string') : [];
  } catch {
    return [];
  }
}

const inMemory = new Map<string, string>();
const memory: Store = { getItem: (k) => inMemory.get(k) ?? null, setItem: (k, v) => void inMemory.set(k, v) };
onForgetProfile((id) => memory.setItem(KEY, JSON.stringify(read(memory).filter(([k]) => profileOf(k) !== id))));

const own = (box: string): Store | null => {
  if (profileOf(box)) return memory;
  try {
    return localStorage;
  } catch {
    return null;
  }
};

export function rememberSent(box: string, text: string, store: Store | null = own(box)): void {
  if (!store || !text.trim() || text.length > MAX_LEN) return;
  const list = read(store).filter(([k]) => k !== box);
  list.push([box, text]);
  try {
    store.setItem(KEY, JSON.stringify(list.slice(-KEEP)));
  } catch {}
}

export function lastSent(box: string, store: Store | null = own(box)): string {
  if (!store) return '';
  return read(store).find(([k]) => k === box)?.[1] || '';
}
