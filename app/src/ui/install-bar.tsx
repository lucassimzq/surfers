import { useEffect, useState } from 'react';
import type { InstallProgress } from '../shared/types';

/*
 * An AI's program installing, shown the same way wherever it shows: the Connect sheet (InstallWait) and the row in
 * Settings (InstallBar). Kept apart from the sheet so it can be drawn in tests.
 */

/** "40 s", "2 min 5 s": how long an install has been going. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Ticks once a second while something installs, so the time shown keeps moving. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/**
 * The bar for an install, the same everywhere one shows (the Connect sheet and the row in Settings): filled to the
 * percent when the download knows its size, moving when the maker's own installer doesn't say how far it is.
 */
export function InstallBar({ p, label, big }: { p?: InstallProgress; label: string; big?: boolean }) {
  const known = p?.percent !== undefined;
  return (
    <span className={'cm-bar ag-bar' + (big ? ' big' : '') + (known ? '' : ' indet')} role="progressbar" aria-label={label} {...(known ? { 'aria-valuenow': p!.percent, 'aria-valuemin': 0, 'aria-valuemax': 100 } : {})} data-install-bar>
      <span style={known ? { width: `${Math.max(2, p!.percent!)}%` } : undefined} />
    </span>
  );
}

/**
 * An install under way, in the Connect sheet: what is happening, the bar, and proof that it is still going (the
 * percent, or how long it has run and the installer's latest line).
 */
export function InstallWait({ program, p, from }: { program: string; p?: InstallProgress; from: string }) {
  const now = useNow(true);
  const known = p?.percent !== undefined;
  const time = p?.since ? elapsed(now - p.since) : '';
  return (
    <div className="ag-wait" data-install-progress>
      <b>{known ? `Downloading ${program}… ${p!.percent}%` : `Installing ${program}…`}</b>
      <InstallBar p={p} label={`Installing ${program}`} big />
      {!known && (
        <span className="ag-wait-now" aria-live="polite">
          {p?.note || 'Working…'}
          {time && <span className="faint"> · {time} so far, usually a minute or two</span>}
        </span>
      )}
      <span className="faint">{from}. You can close this: it keeps going, and Settings shows how far it’s got.</span>
    </div>
  );
}
