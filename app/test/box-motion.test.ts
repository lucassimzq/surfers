import { describe, expect, it } from 'vitest';
import { step, type Off } from '../src/ui/box-motion';

const run = (o: Off, seconds: number, dt = 1 / 60) => {
  const seen = [o];
  for (let t = 0; t < seconds - 1e-9; t += dt) seen.push((o = step(o, dt)));
  return seen;
};

describe('the message box spring', () => {
  it('closes the distance without going past it, and is there in about 260ms', () => {
    const seen = run({ x: 54, v: 0 }, 0.26);
    for (let i = 1; i < seen.length; i++) expect(seen[i].x).toBeLessThan(seen[i - 1].x);
    expect(seen.at(-1)!.x).toBeGreaterThan(0);
    expect(seen.at(-1)!.x).toBeLessThan(0.5);
  });
  it('is in the same place however the frames fall', () => {
    const fast = run({ x: 80, v: 0 }, 0.1, 0.005).at(-1)!;
    const slow = run({ x: 80, v: 0 }, 0.1, 0.05).at(-1)!;
    expect(fast.x).toBeCloseTo(slow.x, 6);
    expect(fast.v).toBeCloseTo(slow.v, 6);
  });
  it('keeps every part in step: the same share of its own way at the same moment', () => {
    const a = run({ x: 54, v: 0 }, 0.1).at(-1)!;
    const b = run({ x: -27, v: 0 }, 0.1).at(-1)!;
    expect(a.x / 54).toBeCloseTo(b.x / -27, 9);
  });
  it('turns around without a jolt: a new target keeps the speed it had', () => {
    const mid = run({ x: 54, v: 0 }, 0.07).at(-1)!;
    const back = step({ x: mid.x - 54, v: mid.v }, 1 / 1000);
    expect(Math.abs(back.x - (mid.x - 54))).toBeLessThan(1);
    expect(back.v).toBeLessThan(0);
  });
});
