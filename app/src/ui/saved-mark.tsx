import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './ui';

/*
 * Fields that save when you leave them (a crew member's name and job, an MCP server's URL and command) say so: a
 * quiet "Saved" tick for a moment, or "Not saved" that stays with the field until a save works. Nothing new is
 * saved differently: the mark only reports what the save did.
 */

export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** How long the "Saved" tick shows. */
export const SAVED_MS = 2000;

/** Follows one field's saves. `run` answers whether it worked (ctx.run does, and has shown the error). */
export function useSaved(): { state: SaveState; save: (run: () => Promise<boolean>) => Promise<boolean>; clear: () => void } {
  const [state, setState] = useState<SaveState>('idle');
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  useEffect(() => {
    if (state !== 'saved') return;
    const t = setTimeout(() => setState('idle'), SAVED_MS);
    return () => clearTimeout(t);
  }, [state]);
  const save = useCallback(async (run: () => Promise<boolean>) => {
    setState('saving');
    const ok = await run().catch(() => false);
    if (alive.current) setState(ok ? 'saved' : 'failed');
    return ok;
  }, []);
  const clear = useCallback(() => setState('idle'), []);
  return { state, save, clear };
}

/** The tick or the "Not saved" note beside a field. Nothing while idle or saving. */
export function SavedMark({ state, onRetry }: { state: SaveState; onRetry?: () => void }) {
  if (state === 'saved')
    return (
      <span className="saved-mark" role="status" data-saved>
        <Icon name="check" size={12} sw={2} /> Saved
      </span>
    );
  if (state === 'failed')
    return (
      <span className="saved-mark bad" role="alert" data-not-saved>
        Not saved
        {onRetry && <> · <button type="button" className="linkbtn inline" onClick={onRetry}>Try again</button></>}
      </span>
    );
  return null;
}
