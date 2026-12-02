import { useEffect, useState } from 'react';
import { AppAvatar } from './avatar';

/*
 * The app's waits, Surfers style.
 *
 * PaddleOut: the start screen. The penguin rides a small rolling swell on its board, with spray off the tail, over
 * "Surfers" and one quiet line. The shell's own page (src-tauri/loading/index.html) draws the same scene at the same
 * place while the local server starts, so going from one to the other doesn't jump. Keep the two in step.
 *
 * Foam: placeholder lines for a list or pane that is loading; a soft blue swell runs over them, row after row.
 *
 * Both wait a moment before showing (CSS), so quick loads show nothing new, and stand still with Reduce Motion.
 */

/** What the start screen says, in order. The shell's page says the first two while the server starts. */
export const PADDLE_LINES = ['Waking the crew', 'Checking the tide', 'Paddling out'];

// Two swells, the back one higher and slower. Each is 320 wide in a 220 box, rolled left by one 80 crest.
const SWELL = 'M0 26 Q20 16 40 26 T80 26 T120 26 T160 26 T200 26 T240 26 T280 26 T320 26';
const BACK = 'M0 22 Q20 12 40 22 T80 22 T120 22 T160 22 T200 22 T240 22 T280 22 T320 22 V44 H0Z';

export function PaddleOut({ lines = PADDLE_LINES.slice(2) }: { lines?: string[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (i >= lines.length - 1) return;
    const t = window.setTimeout(() => setI(i + 1), 1800);
    return () => clearTimeout(t);
  }, [i, lines.length]);
  return (
    <div className="paddle" role="status" aria-label="Starting Surfers">
      <div className="paddle-rider" aria-hidden="true">
        <span className="paddle-board" />
        <span className="paddle-who"><AppAvatar size={64} /></span>
        <svg className="paddle-spray" width="1" height="1"><circle r="3" style={{ ['--dx' as string]: '-20px', ['--dy' as string]: '-14px' }} /><circle r="2" style={{ ['--dx' as string]: '-30px', ['--dy' as string]: '-4px' }} /><circle r="2.5" style={{ ['--dx' as string]: '-12px', ['--dy' as string]: '-22px' }} /></svg>
        <svg className="paddle-sea" viewBox="0 0 220 44" preserveAspectRatio="none">
          <g className="paddle-back"><path d={BACK} /></g>
          <g className="paddle-front"><path d={SWELL + ' V44 H0Z'} /><path className="paddle-foam" d={SWELL} /></g>
        </svg>
      </div>
      <div className="paddle-word" aria-hidden="true">Surfers</div>
      <div className="paddle-line" aria-hidden="true"><span key={i}>{lines[i]}</span></div>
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
