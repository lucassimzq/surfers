import { describe, expect, it } from 'vitest';
import { covered, shape, slide, spring, still, FRONT } from '../src/ui/liquid';

// The switch: two 32px halves, 34px apart, 4px of track around them.
const W = 32;
const frames = (s: ReturnType<typeof slide>) => Array.from({ length: Math.round(s.seconds * 60) + 1 }, (_, i) => s.at(i / 60));

describe('the drop of glass', () => {
  it('leaves from rest, stretches, and ends in place in well under a second', () => {
    const s = slide(still(0, W), 34, W);
    const way = frames(s);
    expect(shape(way[0], W)).toEqual({ x: 0, sx: 1, sy: 1 });
    const widest = Math.max(...way.map((e) => shape(e, W).sx));
    expect(widest).toBeGreaterThan(1.2);
    expect(widest).toBeLessThan(1.4);
    expect(s.seconds).toBeLessThan(0.75);
    const end = way.at(-1)!;
    expect(Math.abs(end.l.x - 34)).toBeLessThan(0.1);
    expect(Math.abs(end.r.x - 66)).toBeLessThan(0.1);
  });

  it('stays inside its track, both ways', () => {
    for (const [from, to] of [[0, 34], [34, 0]]) {
      for (const e of frames(slide(still(from, W), to, W))) {
        expect(e.l.x).toBeGreaterThan(-2);
        expect(e.r.x).toBeLessThan(68);
        expect(shape(e, W).sy).toBeLessThanOrEqual(1.06);
      }
    }
  });

  it('is the same slide mirrored on the way back', () => {
    const there = slide(still(0, W), 34, W).at(0.1);
    const back = slide(still(34, W), 0, W).at(0.1);
    expect(back.r.x).toBeCloseTo(66 - there.l.x, 6);
    expect(back.l.x).toBeCloseTo(66 - there.r.x, 6);
  });

  it('turns back from where it is, at the speed it had', () => {
    const mid = slide(still(0, W), 34, W).at(0.12);
    const back = slide(mid, 0, W);
    expect(back.at(0)).toEqual({ l: { x: expect.closeTo(mid.l.x, 6), v: expect.closeTo(mid.l.v, 6) }, r: { x: expect.closeTo(mid.r.x, 6), v: expect.closeTo(mid.r.v, 6) } });
    expect(Math.abs(back.at(back.seconds).l.x)).toBeLessThan(0.1);
  });

  it('gives a speed that matches how the edge moves', () => {
    const from = { x: 0, v: 0 };
    const h = 1e-5;
    const slope = (spring(from, 34, FRONT, 0.1 + h).x - spring(from, 34, FRONT, 0.1 - h).x) / (2 * h);
    expect(spring(from, 34, FRONT, 0.1).v).toBeCloseTo(slope, 2);
  });

  it('knows how much of an icon it is behind', () => {
    expect(covered(still(0, W), 8, 16)).toBe(1);
    expect(covered(still(0, W), 42, 16)).toBe(0);
    expect(covered(still(16, W), 8, 16)).toBe(0.5);
  });
});
