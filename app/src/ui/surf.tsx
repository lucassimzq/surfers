import { LOGO_HEAD, LOGO_TILT, LOGO_VIEWBOX, logoEyes } from '../shared/logo';

/*
 * The app's waits, Surfers style.
 *
 * PaddleOut: the start screen (owner's pick "Blink", 2026-12-22). The logo blinks now and then above a thin moving line,
 * and says nothing unless it takes over 4 seconds. The shell's own page (src-tauri/loading/index.html) draws the same at
 * the same place while the local server starts, so going from one to the other doesn't jump. Keep the two in step.
 *
 * Foam: placeholder lines for a list or pane that is loading; a soft blue swell runs over them, row after row.
 *
 * Both wait a moment before showing (CSS), so quick loads show nothing new, and stand still with Reduce Motion.
 */

/** line: what to say at once (a remote account connecting); without it, "Starting…" shows after 4 seconds. */
export function PaddleOut({ line }: { line?: string }) {
  return (
    <div className="paddle" role="status" aria-label={line || 'Starting Surfers'}>
      {/* The logo with its eyes drawn over it in the page's own colour, so they can close. */}
      <svg className="paddle-logo" viewBox={LOGO_VIEWBOX} width="64" height="64" aria-hidden="true">
        <g transform={LOGO_TILT}>
          <path fill="currentColor" d={LOGO_HEAD} />
          {logoEyes().map(([x, y, w, h]) => <rect key={x} className="paddle-eye" x={x} y={y} width={w} height={h} rx={w / 2} />)}
        </g>
      </svg>
      <div className="paddle-bar" aria-hidden="true"><i /></div>
      <div className={'paddle-line' + (line ? '' : ' late')} aria-hidden="true">{line || 'Starting…'}</div>
    </div>
  );
}

const WIDTHS = ['62%', '92%', '78%', '86%', '70%'];

/** Placeholder lines while something loads. */
export function Foam({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="foam" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, n) => <i key={n} style={{ width: WIDTHS[n % WIDTHS.length], ['--n' as string]: n }} />)}
    </div>
  );
}
