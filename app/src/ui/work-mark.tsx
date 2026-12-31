import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AvatarId } from '../shared/avatars';
import { FUR_DRAWN, HEAD_IN, JOB_SHAPES, LOW, furOf, type FurColor, type Job } from '../shared/job-look';
import { LOGO_HEAD } from '../shared/logo';
import { reduced } from './motion';

/*
 * What an agent is doing, as a small flat shape in its cat's fur (shared/job-look.ts), 20px beside the words of the work
 * pill. Every shape is the same few pieces: an outline of 84 points, two strokes of 12, and two markings cut off at the
 * outline. So any of them flows into any other, and can turn round halfway.
 *
 * Only a change is drawn frame by frame, for about half a second. What goes on while it works (the eyes look about, the
 * lines are written, it rocks a little) is CSS, so it stops with everything else when the window is away.
 */

const OUTLINE = 84;
const STROKE = 12;
/** A shape stays at least this long, so a run of quick steps doesn't flicker through them. */
export const HOLD_MS = 900;
/** The mark that has just left a chat: the next one there goes on from it, as the pill does. */
const PLACE_MS = 300;

type Points = [outline: number[], a: number[], b: number[], fur: number[]];

let measure: SVGPathElement | undefined;
function along(d: string, n: number, closed: boolean): [number, number][] {
  measure ||= document.createElementNS('http://www.w3.org/2000/svg', 'path');
  measure.setAttribute('d', d);
  const long = measure.getTotalLength();
  return Array.from({ length: n }, (_, i) => {
    const p = measure!.getPointAtLength((long * i) / (closed ? n : n - 1));
    return [p.x, p.y];
  });
}

const TILT = (-3.2 * Math.PI) / 180;
/** From the cats' 120-unit space into the 24-unit square, tilted. */
function fromHead(low: boolean) {
  return ([x, y]: [number, number]): [number, number] => {
    const a = x - 60;
    const b = y - 66;
    const px = 60 + a * Math.cos(TILT) - b * Math.sin(TILT);
    const py = 66 + a * Math.sin(TILT) + b * Math.cos(TILT);
    const s = HEAD_IN.scale;
    return [12 + (px - HEAD_IN.x) * s, 12 + (py - HEAD_IN.y) * s * (low ? LOW.flat : 1) + (low ? LOW.down : 0)];
  };
}

/** Every outline starts at its top middle and goes clockwise, so nothing twists on the way from one to the next. */
function outline(d: string): number[] {
  const head = d.endsWith('head');
  let p = along(head ? LOGO_HEAD : d, OUTLINE * 4, true);
  if (head) p = p.map(fromHead(d === 'low head'));
  const turn = p.reduce((sum, [x, y], i) => {
    const [nx, ny] = p[(i + 1) % p.length];
    return sum + x * ny - nx * y;
  }, 0);
  if (turn < 0) p.reverse();
  const middle = p.reduce((sum, q) => sum + q[0], 0) / p.length;
  let start = 0;
  let best = Infinity;
  p.forEach(([x, y], i) => {
    const off = Math.abs(x - middle) + (y > 12 ? 99 : 0);
    if (off < best) [best, start] = [off, i];
  });
  return [...p.slice(start), ...p.slice(0, start)].filter((_, i) => i % 4 === 0).flat();
}

const known = new Map<Job, Points>();
function pointsOf(job: Job): Points {
  let p = known.get(job);
  if (!p) {
    const s = JOB_SHAPES[job];
    known.set(job, (p = [outline(s.outline), along(s.a, STROKE, false).flat(), along(s.b, STROKE, false).flat(), [...s.fur]]));
  }
  return p;
}

const copy = (p: Points): Points => p.map((a) => [...a]) as Points;
const pairs = (a: number[]) => {
  let s = '';
  for (let i = 0; i < a.length; i += 2) s += a[i].toFixed(2) + ' ' + a[i + 1].toFixed(2) + ' ';
  return s;
};

/** One mark on screen: where its points are now, and the way to where they belong. */
class Flow {
  private x: Points;
  private v: number[][];
  private frame = 0;
  constructor(private svg: SVGSVGElement, public job: Job, from?: Points) {
    this.x = copy(from || pointsOf(job));
    this.v = this.x.map((a) => a.map(() => 0));
    if (from) this.go();
    else this.rest();
  }
  get now() { return copy(this.x); }
  to(job: Job) {
    if (job === this.job) return;
    this.keep();
    this.job = job;
    if (reduced()) {
      this.stop();
      this.x = copy(pointsOf(job));
      this.rest();
    } else this.go();
  }
  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
  /** The eyes and lines go on from where their loop had them. */
  private keep() {
    if (!this.svg.hasAttribute('data-rest')) return;
    this.svg.querySelectorAll('.wm-ln').forEach((el, i) => {
      const css = getComputedStyle(el);
      const line = this.x[i + 1];
      const move = css.transform && css.transform !== 'none' ? new DOMMatrix(css.transform) : null;
      const cut = 1 - (parseFloat(css.strokeDashoffset) || 0);
      const [x0, y0] = line;
      for (let j = 0; j < line.length; j += 2) {
        line[j] = x0 + (line[j] - x0) * cut + (move?.e || 0);
        line[j + 1] = y0 + (line[j + 1] - y0) * cut + (move?.f || 0);
      }
    });
  }
  private rest() {
    this.x = copy(pointsOf(this.job));
    this.draw();
    this.svg.setAttribute('data-rest', '');
  }
  private go() {
    this.svg.removeAttribute('data-rest');
    if (this.frame) return;
    this.draw();
    let last = performance.now();
    const step = (at: number) => {
      const goal = pointsOf(this.job);
      const dt = Math.min(0.034, Math.max(0, at - last) / 1000) / 3;
      last = at;
      let left = 0;
      for (let k = 0; k < 3; k++) {
        goal.forEach((g, i) => {
          for (let j = 0; j < g.length; j++) {
            // The strokes are there first, and the outline's points not all at once: it flows rather than scales.
            const w = i === 0 ? 13 + 1.6 * Math.sin((j / g.length) * 2 * Math.PI + 0.6) : i === 3 ? 11 : 16;
            const off = g[j] - this.x[i][j];
            this.v[i][j] += (w * w * off - 2 * w * 0.84 * this.v[i][j]) * dt;
            this.x[i][j] += this.v[i][j] * dt;
            left = Math.max(left, Math.abs(off), Math.abs(this.v[i][j]) * 0.05);
          }
        });
      }
      if (left < 0.02) {
        this.frame = 0;
        this.v.forEach((a) => a.fill(0));
        return this.rest();
      }
      this.draw();
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
  private draw() {
    const [shape, a, b, fur] = this.x;
    const d = 'M' + pairs(shape) + 'Z';
    this.svg.querySelectorAll('.wm-out').forEach((el) => el.setAttribute('d', d));
    this.svg.querySelectorAll('.wm-ln').forEach((el, i) => el.setAttribute('d', 'M' + pairs(i ? b : a)));
    this.svg.querySelectorAll('.wm-fur').forEach((el, i) => el.setAttribute('transform', `translate(${fur[i * 3].toFixed(2)} ${fur[i * 3 + 1].toFixed(2)}) scale(${fur[i * 3 + 2].toFixed(3)})`));
  }
}

const left = new WeakMap<Element, { points: Points; cat: AvatarId; at: number }>();

/** The newest job, but never a new one within HOLD_MS of the last. */
function useHeld(job: Job): Job {
  const [shown, setShown] = useState(job);
  const since = useRef(performance.now());
  useEffect(() => {
    if (job === shown) return;
    const id = window.setTimeout(() => {
      since.current = performance.now();
      setShown(job);
    }, Math.max(0, since.current + HOLD_MS - performance.now()));
    return () => clearTimeout(id);
  }, [job, shown]);
  return shown;
}

const both = (c: FurColor | undefined) => (typeof c === 'string' ? [c, c] : c || ['transparent', 'transparent']);

/** Markings in a unit of their own, so they grow and move with the shape. */
const MARKING = {
  patch: <circle r="1" />,
  stripes: <path d={FUR_DRAWN.stripes} fill="none" strokeWidth=".34" strokeLinecap="round" />,
  spots: <path d={FUR_DRAWN.spots} />,
  hood: <path d={FUR_DRAWN.hood} />,
};

export function WorkMark({ job: wanted, cat }: { job: Job; cat: AvatarId }) {
  const job = useHeld(wanted);
  const svg = useRef<SVGSVGElement>(null);
  const flow = useRef<Flow | null>(null);
  const clip = useId();
  const fur = furOf(cat);

  useLayoutEffect(() => {
    const el = svg.current!;
    const scroll = el.closest('.scroll');
    const before = scroll && left.get(scroll);
    if (scroll) left.delete(scroll);
    const goes = before && before.cat === cat && performance.now() - before.at < PLACE_MS && !reduced();
    const f = (flow.current = new Flow(el, job, goes ? before.points : undefined));
    return () => {
      f.stop();
      if (scroll) left.set(scroll, { points: f.now, cat, at: performance.now() });
    };
    // One flow for as long as it is this cat's; the job is followed below.
  }, [cat]);
  useLayoutEffect(() => flow.current?.to(job), [job]);

  const css = Object.fromEntries(
    ([['coat', fur.coat], ['near', fur.near], ['far', fur.far], ['handle', fur.handle], ['pen', fur.ink]] as const).flatMap(([name, c]) => both(c).map((v, i) => [`--wm-${name}-${i ? 'd' : 'l'}`, v])),
  );
  return (
    <svg ref={svg} className="work-mark" data-job={job} style={css} viewBox="0 0 24 24" aria-hidden="true">
      <clipPath id={clip}><path className="wm-out" /></clipPath>
      <path className="wm-out wm-edge" />
      <path className="wm-out wm-coat" />
      <g clipPath={`url(#${clip})`}>
        <g className="wm-fur wm-near">{fur.near && MARKING[fur.how || 'patch']}</g>
        <g className="wm-fur wm-far">{fur.far && MARKING.patch}</g>
      </g>
      <path className="wm-ln" pathLength={1} />
      <path className="wm-ln" pathLength={1} />
    </svg>
  );
}
