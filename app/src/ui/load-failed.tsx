import { useCallback, useEffect, useRef, useState } from 'react';

/*
 * A part of a screen that loads on its own (the Apps catalog, the week's tokens, the CLI card, a routine's webhook
 * address): while it loads the screen shows its placeholder, and a load that failed says so with Try again, instead
 * of a placeholder that never ends or a card that isn't there.
 */

/** Loads once (and again on reload), keeping the last answer while the next one comes. */
export function useLoaded<T>(load: () => Promise<T>): { data: T | null; error: string; loading: boolean; reload: () => Promise<void> } {
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const alive = useRef(true);
  const fn = useRef(load);
  fn.current = load;
  const reload = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fn.current();
      if (alive.current) setState({ data, error: '', loading: false });
    } catch (e) {
      if (alive.current) setState((s) => ({ ...s, error: (e as Error).message || 'Something went wrong.', loading: false }));
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void reload();
    return () => void (alive.current = false);
  }, [reload]);
  return { ...state, reload };
}

/** "Couldn’t load the apps · Try again", as a settings row. `row`: only the row, for inside a group that is already there. */
export function LoadFailed({ what, error, loading, onRetry, row }: { what: string; error?: string; loading?: boolean; onRetry: () => void; row?: boolean }) {
  const line = (
    <div className="grow" role={row ? 'alert' : undefined} data-load-failed>
      <span className="frow-name dv-text"><b>Couldn’t load {what}</b>{error && <span>{error}</span>}</span>
      <button type="button" className="btn small quiet" disabled={loading} onClick={onRetry}>{loading ? 'Trying…' : 'Try again'}</button>
    </div>
  );
  return row ? line : <div className="group" role="alert">{line}</div>;
}
