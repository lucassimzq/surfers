import type { RemoteAccountView } from './types.js';

export type RemoteStatus = 'waiting' | 'refused' | 'too_old' | 'offline' | 'error' | 'loading' | 'live';

export interface RemoteLoadError {
  message: string;
  timeout?: boolean;
  maybeOldVersion?: boolean;
  tooOld?: boolean;
}

/** Single source of truth for the active remote account's state across sidebar, main pane, and footer strip. */
export function resolveRemoteStatus(
  account: RemoteAccountView | null,
  opts: { hasSnap: boolean; offline: boolean; err: RemoteLoadError | null },
): RemoteStatus {
  if (!account) return 'offline';
  if (account.waiting) return 'waiting';
  if (account.refused) return 'refused';
  if (account.host?.tooOld || opts.err?.tooOld) return 'too_old';
  if (!account.host?.online || opts.offline) return 'offline';
  if (opts.hasSnap) return 'live';
  if (opts.err) return 'error';
  return 'loading';
}
