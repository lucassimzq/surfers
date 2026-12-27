import { describe, expect, it } from 'vitest';
import { cells, rose } from '../src/ui/num';

describe('a rolling number', () => {
  it('moves only the digits that changed', () => {
    expect(cells('41%', '42%')).toEqual([{ now: '4' }, { now: '2', was: '1' }, { now: '%' }]);
    expect(cells('3/5', '4/5')).toEqual([{ now: '4', was: '3' }, { now: '/' }, { now: '5' }]);
  });

  it('matches places from the right, so a longer number gains a digit in front', () => {
    expect(cells('9', '10')).toEqual([{ now: '1', was: '' }, { now: '0', was: '9' }]);
    expect(cells('100%', '7%')).toEqual([{ now: '7', was: '0' }, { now: '%' }]);
  });

  it('goes up when it grew and down when it fell', () => {
    expect(rose('9', '10')).toBe(true);
    expect(rose('98', '99+')).toBe(true);
    expect(rose('62%', '8%')).toBe(false);
    expect(rose('2/5', '3/5')).toBe(true);
    expect(rose('3/5', '3/6')).toBe(true);
  });
});
