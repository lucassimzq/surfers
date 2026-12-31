import { useSyncExternalStore } from 'react';
import type { SideLook } from '../shared/side';
import { recall, remember } from './storage';

/** Classic or Compact (Settings, General; shared/side.ts). Kept on this computer, like the theme. */
const KEY = 'surfers-side-look';
const watchers = new Set<() => void>();

export const sideLook = (): SideLook => (recall(KEY) === 'compact' ? 'compact' : 'classic');

export function setSideLook(look: SideLook): void {
  remember(KEY, look === 'compact' ? look : null);
  for (const f of watchers) f();
}

const watch = (f: () => void) => {
  watchers.add(f);
  return () => void watchers.delete(f);
};

export const useSideLook = (): SideLook => useSyncExternalStore(watch, sideLook);
