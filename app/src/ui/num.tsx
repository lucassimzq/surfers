import { useLayoutEffect, useRef, useState } from 'react';
import { D, reduced } from './motion';

export interface Cell {
  now: string;
  /** What stood here before, when it changed: '' for a place that is new. */
  was?: string;
}

/** The characters of a number next to what stood in each place before, matched from the right, as digits are. */
export function cells(was: string, now: string): Cell[] {
  const skip = now.length - was.length;
  return [...now].map((c, i) => {
    const old = was[i - skip] ?? '';
    return old === c ? { now: c } : { now: c, was: old };
  });
}

/** Whether a number went up: "3/5" and "12%" count by their first number. */
export const rose = (was: string, now: string) => (parseFloat(now) || 0) >= (parseFloat(was) || 0);

/**
 * A number that rolls when it changes: only the digits that differ move, up when it grew and down when it fell. At
 * rest it is plain text, so it is read out, found and copied as one word. It never plays a change you didn't see:
 * not on its first draw, not while the window is hidden, and with reduced motion it just changes.
 */
export function Num({ v }: { v: string | number }) {
  const text = String(v);
  const last = useRef(text);
  const turn = useRef(0);
  const [roll, setRoll] = useState<{ id: number; now: string; up: boolean; cells: Cell[] } | null>(null);
  useLayoutEffect(() => {
    const was = last.current;
    last.current = text;
    if (was === text) return;
    if (reduced() || document.hidden) return setRoll(null);
    setRoll({ id: ++turn.current, now: text, up: rose(was, text), cells: cells(was, text) });
    const t = window.setTimeout(() => setRoll(null), D.d4 + 20);
    return () => clearTimeout(t);
  }, [text]);
  if (roll?.now !== text) return <data className="num" value={text}>{text}</data>;
  return (
    <data className={'num ' + (roll.up ? 'up' : 'down')} value={text}>
      {roll.cells.map((c, i) => (c.was === undefined ? <em key={i}>{c.now}</em> : <em key={roll.id + '.' + i} data-was={c.was}><em>{c.now}</em></em>))}
    </data>
  );
}
