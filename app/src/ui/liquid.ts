import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { reduced } from './motion';

/*
 * The drop of glass behind the picked half of the Crews and Projects switch (owner's pick 2026-12-24, "Liquid").
 * Each side edge of the drop is its own spring. The edge in front is quicker than the one behind, so the drop stretches
 * as it leaves, thins a little, and gathers itself again where it lands.
 *
 * Where it rests is plain CSS (.rail-drop in styles.css); this only plays the way there, so it can never end a fraction
 * off. The frames are worked out ahead and handed to the browser, which moves the drop by itself while the page is busy
 * drawing the other list. No backdrop blur: WebKit redraws one all the time, so the glass is light and shade.
 */
type Edge = { x: number; v: number };
export type Edges = { l: Edge; r: Edge };
/** How long one swing takes (seconds) and how much it is damped (1: no swing at all). */
type Feel = { swing: number; damp: number };

export const FRONT: Feel = { swing: 0.32, damp: 0.82 };
export const BACK: Feel = { swing: 0.5, damp: 0.86 };
const FPS = 60;
/** The drop never gets thinner than this, however far it stretches. */
const THINNEST = 0.8;

/** A spring under way: where it is and how fast it goes, t seconds after it left `from` for `to`. Needs damp < 1. */
export function spring(from: Edge, to: number, { swing, damp }: Feel, t: number): Edge {
  const w = (2 * Math.PI) / swing;
  const wd = w * Math.sqrt(1 - damp * damp);
  const d = from.x - to;
  const b = (from.v + damp * w * d) / wd;
  const fade = Math.exp(-damp * w * t);
  const c = Math.cos(wd * t);
  const s = Math.sin(wd * t);
  return { x: to + fade * (d * c + b * s), v: fade * ((b * wd - damp * w * d) * c - (d * wd + damp * w * b) * s) };
}

export const still = (x: number, width: number): Edges => ({ l: { x, v: 0 }, r: { x: x + width, v: 0 } });

/** The way from wherever the drop is now (and however fast it moves) to its place at x. */
export function slide(from: Edges, x: number, width: number): { at: (t: number) => Edges; seconds: number } {
  const right = x + width / 2 > (from.l.x + from.r.x) / 2;
  const at = (t: number): Edges => ({
    l: spring(from.l, x, right ? BACK : FRONT, t),
    r: spring(from.r, x + width, right ? FRONT : BACK, t),
  });
  // Over once neither edge is a tenth of a pixel from its place any more.
  let frames = 1;
  for (let i = 0; i < FPS * 2; i++) {
    const e = at(i / FPS);
    if (Math.abs(e.l.x - x) > 0.08 || Math.abs(e.r.x - x - width) > 0.08) frames = i + 1;
  }
  return { at, seconds: frames / FPS };
}

/** The drop's shape for two edges, as a move and a scale of its resting box (which starts at 0). */
export function shape(e: Edges, width: number): { x: number; sx: number; sy: number } {
  const w = Math.max(width / 2, e.r.x - e.l.x);
  return { x: (e.l.x + e.r.x) / 2 - width / 2, sx: w / width, sy: Math.min(1.06, Math.max(THINNEST, 1 - 0.5 * (1 - width / w))) };
}

/** How much of an icon the drop is behind, 0 to 1. */
export const covered = (e: Edges, left: number, size: number): number => Math.max(0, Math.min(1, (Math.min(e.r.x, left + size) - Math.max(e.l.x, left)) / size));

const hex = (v: string): number[] | null => {
  const m = /^\s*#([0-9a-f]{6})\s*$/i.exec(v);
  return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null;
};

/**
 * Plays the slide whenever the picked half changes, from a click or from anything else that opens. Never on launch:
 * the switch first follows what was open last time, which is not a move anyone made.
 */
export function useLiquid(box: RefObject<HTMLElement | null>, picked: number, loaded: boolean): void {
  const last = useRef(picked);
  const run = useRef<{ drop: Animation; all: Animation[]; at: (t: number) => Edges } | null>(null);
  const ready = useRef(false);
  useEffect(() => {
    if (!loaded || ready.current) return;
    // The first list settles before the first frame, so anything after that frame is a real change.
    const id = requestAnimationFrame(() => void (ready.current = true));
    return () => cancelAnimationFrame(id);
  }, [loaded]);
  // Before paint, in the same frame as the new list: the page never waits for the drop.
  useLayoutEffect(() => {
    const was = last.current;
    if (was === picked) return;
    last.current = picked;
    const before = run.current;
    run.current = null;
    const t = Number(before?.drop.currentTime ?? 0) / 1000;
    before?.all.forEach((a) => a.cancel());
    const el = box.current;
    const drop = el?.querySelector<HTMLElement>('.rail-drop');
    const glint = el?.querySelector<HTMLElement>('.rail-glint');
    const btns = el ? Array.from(el.querySelectorAll<HTMLElement>('.rail-btn')) : [];
    if (!el || !drop?.animate || !glint || !ready.current || reduced()) return;
    const width = btns[picked]?.offsetWidth;
    if (!width) return; // the sidebar is closed
    const x = (i: number) => btns[i].offsetLeft - btns[0].offsetLeft;
    const { at, seconds } = slide(before ? before.at(t) : still(x(was), width), x(picked), width);
    const css = getComputedStyle(el);
    const ink = hex(css.getPropertyValue('--ink'));
    const quiet = hex(css.getPropertyValue('--ink3'));
    const moves: Keyframe[] = [];
    const light: Keyframe[] = [];
    // An icon under the pointer is dark already, and stays so.
    const over = btns.map((b) => b.matches(':hover'));
    const tints: Keyframe[][] = btns.map(() => []);
    const frames = Math.round(seconds * FPS);
    for (let i = 0; i <= frames; i++) {
      const e = i === frames ? still(x(picked), width) : at(i / FPS);
      const s = shape(e, width);
      moves.push({ transform: `translateX(${s.x.toFixed(3)}px) scale(${s.sx.toFixed(4)}, ${s.sy.toFixed(4)})` });
      light.push({ opacity: Math.min(1, Math.abs(e.l.v + e.r.v) / 340) });
      if (ink && quiet) {
        btns.forEach((_, k) => {
          const c = over[k] ? 1 : covered(e, x(k) + width / 4, width / 2);
          tints[k].push({ color: `rgb(${quiet.map((q, n) => Math.round(q + (ink[n] - q) * c)).join(', ')})` });
        });
      }
    }
    const time = { duration: seconds * 1000 };
    const moving = drop.animate(moves, time);
    const all = [moving, glint.animate(light, time), ...(ink && quiet ? btns.map((b, k) => b.animate(tints[k], time)) : [])];
    const mine = (run.current = { drop: moving, all, at });
    moving.onfinish = () => {
      if (run.current === mine) run.current = null;
    };
  }, [picked]);
}
