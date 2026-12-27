import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Mark } from '../shared/task-sections';
import { D, EASE, reduced } from './motion';

/*
 * How a status mark (StatusIcon in ui.tsx) turns into the next one: one circle all the way. The turning line slows down
 * into Needs you's half, or closes into a ring that breaks into Ready's dots; the check's disc grows out of the middle.
 *
 * Each mark at rest is its own plain drawing. While one changes, the old drawing (.was) and the new one (.now) are both
 * there with one line between them (.run) that every line comes from or goes to. When it is over only the new drawing
 * is left, so a mark can never end up a fraction off.
 */
export type MarkName = Mark | 'paused';

/** The circle's own length, and how much of it each mark's line covers, clockwise from the top. */
const ROUND = 44;
const LINE: Record<MarkName, number> = { needs: 22, waiting: 22, failed: ROUND, working: 11, paused: 11, ready: 0, idle: 0, resolved: 0 };
const WIDTH: Record<MarkName, number> = { needs: 2.1, waiting: 1.9, failed: 2.1, working: 1.8, paused: 1.8, ready: 2.1, idle: 1.9, resolved: 1.8 };
/** The dots each mark has, by place: 0 is at three o'clock, then clockwise. */
const ALL = [0, 1, 2, 3, 4, 5, 6, 7];
const DOTS: Partial<Record<MarkName, number[]>> = { needs: [3, 4, 5], waiting: [3, 4, 5], ready: ALL, idle: ALL };
/** Marks with the same drawing in another colour: only the colour changes. */
const SHAPE: Record<MarkName, string> = { needs: 'half', waiting: 'half', failed: 'ring', working: 'turn', paused: 'turn', ready: 'dots', idle: 'dots', resolved: 'check' };

/** The whole change, however many parts it has. */
export const MARK_MS = 480;

export const sameShape = (a: MarkName, b: MarkName) => SHAPE[a] === SHAPE[b];

type Line = { from: number; to: number; turn: [number, number]; fades: boolean; ms: number };
type Way = { line: Line | null; dotsIn: { i: number; delay: number }[]; dotsOut: number[]; disc: number | null };

/** The way from one mark to another. angle: how far the turning line had come (0 to 360). */
export function wayOf(from: MarkName, to: MarkName, angle = 0): Way {
  const a = LINE[from] ? angle : 0;
  const old = DOTS[from] || [];
  const fresh = (DOTS[to] || []).filter((i) => !old.includes(i));
  // Where the line's front is, so the dots appear in the order it passes them.
  const front = a + (LINE[from] / ROUND) * 360;
  const behind = (i: number) => (((i * 45 + 90 - front) % 360) + 360) % 360;
  let line: Line | null = null;
  if (LINE[to]) {
    // It always ends at the top. Forward, unless it has only just left: then its two ends part instead of a full turn.
    const end = to === 'working' || a <= 90 ? 0 : 360;
    line = { from: LINE[from], to: LINE[to], turn: to === 'working' ? [0, 0] : [a, end], fades: false, ms: D.d4 };
  } else if (LINE[from]) {
    line = { from: LINE[from], to: ROUND, turn: [a, a + 90], fades: true, ms: D.d3 };
  }
  return {
    line,
    dotsIn: fresh.map((i) => ({ i, delay: LINE[to] ? 140 + DOTS[to]!.indexOf(i) * 40 : 40 + Math.round((behind(i) / 360) * 180) })),
    dotsOut: old.filter((i) => !(DOTS[to] || []).includes(i)),
    disc: to === 'resolved' ? (LINE[from] ? 100 : 20) : null,
  };
}

/** How far the turning line has come, in degrees. */
function angleOf(el: Element | null): number {
  if (!el) return 0;
  const m = /^matrix\(([^,]+),\s*([^,]+)/.exec(getComputedStyle(el).transform);
  return m ? ((Math.atan2(Number(m[2]), Number(m[1])) * 180) / Math.PI + 360) % 360 : 0;
}

/** Plays the change in a mark that is showing both drawings. */
export function playMark(svg: SVGSVGElement, from: MarkName, to: MarkName): void {
  const was = svg.querySelector('.was');
  const now = svg.querySelector('.now');
  const run = svg.querySelector('.run');
  if (!was || !now || !run) return;
  const way = wayOf(from, to, angleOf(was.querySelector('.turn')));
  const pop = (el: Element | null, delay: number, ms: number) => el?.animate([{ transform: 'scale(0)' }, { transform: 'scale(1)' }], { duration: ms, delay, easing: EASE.spring, fill: 'backwards' });
  const go = (el: Element | null, ms = D.d1) => el?.animate([{ opacity: 0 }], { duration: ms, easing: 'linear', fill: 'forwards' });

  if (way.line) {
    const { from: a, to: b, turn, fades, ms } = way.line;
    run.animate(
      [
        { strokeDasharray: `${a} 60`, strokeWidth: WIDTH[from] },
        { strokeDasharray: `${b} 60`, strokeWidth: LINE[to] ? WIDTH[to] : WIDTH[from] },
      ],
      { duration: ms, easing: EASE.out, fill: 'both' },
    );
    if (turn[0] !== turn[1]) run.animate([{ transform: `rotate(${turn[0]}deg)` }, { transform: `rotate(${turn[1]}deg)` }], { duration: ms, easing: EASE.out, fill: 'both' });
    run.animate(fades ? [{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }] : [{ opacity: 1 }, { opacity: 1 }], { duration: ms, fill: 'both' });
  }

  const dot = (g: Element, i: number) => g.querySelector(`[data-dot="${i}"]`);
  for (const { i, delay } of way.dotsIn) pop(dot(now, i), delay, 220);
  // A dot both have stays put: the new drawing's is there at once and the old one's goes.
  for (const el of was.querySelectorAll('[data-dot]')) {
    if (way.dotsOut.includes(Number((el as SVGElement).dataset.dot))) el.animate([{ transform: 'scale(1)' }, { transform: 'scale(0)' }], { duration: D.d2, easing: EASE.in, fill: 'forwards' });
    else (el as SVGElement).style.opacity = '0';
  }

  if (now.querySelector('.track')) now.querySelector('.track')!.animate([{ opacity: 0 }, { opacity: 0.28 }], { duration: D.d2 });
  go(was.querySelector('.track'), D.d2);
  go(was.querySelector('.bang'));
  now.querySelector('.bang')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: D.d1, delay: 220, fill: 'backwards' });

  go(was.querySelector('.tick'));
  was.querySelector('.disc')?.animate([{ transform: 'scale(1)' }, { transform: 'scale(0)' }], { duration: D.d2, easing: EASE.in, fill: 'forwards' });
  if (way.disc !== null) {
    pop(now.querySelector('.disc'), way.disc, D.d3);
    const tick = now.querySelector('.tick');
    tick?.animate([{ strokeDasharray: '10 20', strokeDashoffset: 10 }, { strokeDasharray: '10 20', strokeDashoffset: 0 }], { duration: 220, delay: way.disc + 130, easing: EASE.out, fill: 'backwards' });
    tick?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1, delay: way.disc + 130, fill: 'backwards' });
  }
}

/** What a mark shows. was: the drawing it is turning from. moved: it has changed since it was first drawn. */
type At = { of?: string; now: MarkName; was: MarkName | null; moved: boolean; soft: boolean };

/**
 * The marks on screen, by task. A task's row often moves to another list as its status changes, which draws it anew;
 * this lets the new row take up the mark where the old one left it.
 */
const shown = new Map<string, { mark: MarkName; rows: number }>();

/** A change you couldn't see (the window hidden, another task in the same place) isn't played, only drawn. */
function next(at: At, now: MarkName, of?: string): At {
  if (at.of !== of) return { of, now, was: null, moved: false, soft: false };
  const seen = !document.hidden && !sameShape(at.now, now);
  return { of, now, was: seen && !reduced() ? at.now : null, moved: true, soft: seen && reduced() };
}

/** Plays a status mark's change from the one it showed before. of: the task it belongs to. */
export function useMark(mark: MarkName, of?: string): { svg: RefObject<SVGSVGElement>; was: MarkName | null; moved: boolean } {
  const svg = useRef<SVGSVGElement>(null);
  const [at, setAt] = useState<At>(() => {
    const now = (of && shown.get(of)?.mark) || mark;
    return { of, now, was: null, moved: false, soft: false };
  });
  let cur = at;
  if (at.now !== mark || at.of !== of) setAt((cur = next(at, mark, of)));

  useLayoutEffect(() => {
    if (!of) return;
    const e = shown.get(of) || { mark, rows: 0 };
    e.rows++;
    shown.set(of, e);
    return () => {
      if (!--e.rows) shown.delete(of);
    };
  }, [of]);
  useLayoutEffect(() => {
    const e = of && shown.get(of);
    if (e) e.mark = mark;
  }, [of, mark]);

  useLayoutEffect(() => {
    if (cur.soft) svg.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100 });
    if (!cur.was || !svg.current) return;
    playMark(svg.current, cur.was, cur.now);
    const t = window.setTimeout(() => setAt((a) => (a === cur ? { ...a, was: null } : a)), MARK_MS);
    return () => clearTimeout(t);
  }, [cur]);
  return { svg, was: cur.was, moved: cur.moved };
}
