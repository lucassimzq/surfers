import type { Snapshot } from '../shared/types';

/**
 * The newest snapshot the window has, for code that runs later than the render that set it up (an Undo a few seconds
 * after the toast showed). Saves downloading the whole state again to read one item.
 */
let latest: Snapshot | null = null;
export const keepSnap = (s: Snapshot | null) => void (latest = s);
export const snapNow = (): Snapshot | null => latest;
