import { describe, expect, it } from 'vitest';
import { MARK_MS, sameShape, wayOf, type MarkName } from '../src/ui/mark-motion';

const MARKS: MarkName[] = ['needs', 'waiting', 'failed', 'ready', 'idle', 'working', 'paused', 'resolved'];
const pairs = MARKS.flatMap((a) => MARKS.filter((b) => !sameShape(a, b)).map((b) => [a, b] as const));
const HALF = 22;
const ROUND = 44;

describe('a status mark turning into the next one', () => {
  it('is over in time, whatever turns into whatever', () => {
    for (const [a, b] of pairs) {
      for (const angle of [0, 90, 200, 359]) {
        const w = wayOf(a, b, angle);
        expect(w.line?.ms ?? 0, `${a} to ${b}`).toBeLessThanOrEqual(MARK_MS);
        for (const d of w.dotsIn) expect(d.delay + 220, `${a} to ${b}`).toBeLessThanOrEqual(MARK_MS);
        if (w.disc !== null) expect(w.disc + 130 + 220, `${a} to ${b}`).toBeLessThanOrEqual(MARK_MS);
      }
    }
  });

  it("ends Needs you's half at the top from wherever the turning line was, without a whole extra turn", () => {
    for (let angle = 0; angle < 360; angle += 15) {
      const { line } = wayOf('working', 'needs', angle);
      expect(line!.to).toBe(HALF);
      expect(line!.turn[0]).toBe(angle);
      expect(line!.turn[1] % 360).toBe(0);
      expect(Math.abs(line!.turn[1] - angle)).toBeLessThan(270);
    }
  });

  it('closes the line into a ring that leaves the dots behind it, in the order it passes them', () => {
    const { line, dotsIn, dotsOut } = wayOf('working', 'ready', 0);
    expect(line).toMatchObject({ to: ROUND, fades: true });
    expect(dotsIn).toHaveLength(8);
    // The line's front is at three o'clock (dot 0), and goes clockwise.
    expect([...dotsIn].sort((a, b) => a.delay - b.delay).map((d) => d.i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(dotsOut).toEqual([]);
  });

  it('leaves the dots both marks have where they are', () => {
    expect(wayOf('ready', 'needs').dotsIn).toEqual([]);
    expect(wayOf('ready', 'needs').dotsOut).toEqual([0, 1, 2, 6, 7]);
    expect(wayOf('needs', 'ready').dotsIn.map((d) => d.i)).toEqual([0, 1, 2, 6, 7]);
  });

  it('draws no line between two marks that have none', () => {
    expect(wayOf('ready', 'resolved').line).toBeNull();
    expect(wayOf('resolved', 'ready').line).toBeNull();
  });

  it('only changes the colour of the same drawing', () => {
    expect(sameShape('ready', 'idle')).toBe(true);
    expect(sameShape('needs', 'waiting')).toBe(true);
    expect(sameShape('working', 'paused')).toBe(true);
    expect(sameShape('needs', 'failed')).toBe(false);
  });
});
