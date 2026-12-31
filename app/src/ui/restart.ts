import { useEffect } from 'react';
import type { AppUpdateState } from '../shared/types';
import { keepDraftsNow } from './attach';
import { finishTalk } from './talk';

/** Surfers is about to restart: what you were saying and typing is kept for when it's back. */
export async function beforeRestart(): Promise<void> {
  await finishTalk();
  keepDraftsNow();
}

/** The same when the restart wasn't pressed in this window: on your iPhone, or it waited for work to finish. */
export function useRestartGuard(u: AppUpdateState | undefined): void {
  const going = u?.state === 'installing';
  useEffect(() => {
    if (going) void beforeRestart();
  }, [going]);
}
