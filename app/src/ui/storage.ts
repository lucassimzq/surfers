import { forgetIn, onForgetProfile, scoped, type ProfileId } from './active-remote';

/** Reads a key from localStorage, returning null when unavailable. */
export function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves a value to localStorage, or removes the key when null/empty. */
export function remember(key: string, value: string | null): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {}
}

/** What another computer's account keeps of these: in memory only, because nothing of it is saved on this computer. */
const elsewhere = new Map<string, string>();
onForgetProfile((id) => forgetIn(elsewhere, id));

/** recall() for one profile's own things (which sections you folded): never another's. */
export const recallFor = (profile: ProfileId, key: string): string | null => (profile ? elsewhere.get(scoped(key, profile)) ?? null : recall(key));

export function rememberFor(profile: ProfileId, key: string, value: string | null): void {
  if (!profile) return remember(key, value);
  if (value) elsewhere.set(scoped(key, profile), value);
  else elsewhere.delete(scoped(key, profile));
}

/**
 * Keys the app saved before the rename start with ao- or ao. (ao-panel, ao.foldedBriefs, ao-plan-risk-seen:claude…);
 * they are surfers- and surfers. now. Copies each old value to its new key, unless that's already set, and drops the old
 * key, so layout and choices carry over. Runs once at start, before anything reads them.
 */
export function adoptLegacyKeys(store: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>): void {
  const old: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && /^ao[-.]/.test(k)) old.push(k);
  }
  for (const k of old) {
    const now = 'surfers' + k.slice(2);
    const v = store.getItem(k);
    if (store.getItem(now) === null && v !== null) store.setItem(now, v);
    store.removeItem(k);
  }
}

/** adoptLegacyKeys on this window's localStorage and sessionStorage, when they can be used. */
export function adoptLegacyStorage(): void {
  for (const get of [() => localStorage, () => sessionStorage]) {
    try {
      adoptLegacyKeys(get());
    } catch {}
  }
}
