import { describe, it, expect } from 'vitest';
import { latestFirst, orderByIds } from '../src/shared/order';

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('sidebar order', () => {
  it('puts listed ids first, keeps the rest in order and ignores unknown or repeated ids', () => {
    const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    expect(ids(orderByIds(items, ['c', 'a']))).toEqual(['c', 'a', 'b', 'd']);
    expect(ids(orderByIds(items, ['x', 'd', 'd']))).toEqual(['d', 'a', 'b', 'c']);
    expect(ids(orderByIds(items, []))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('lists bots and groups together, the one that worked last on top', () => {
    const groups = [{ id: 'g1', lastActivity: 50 }, { id: 'g2', lastActivity: 10 }];
    const bots = [{ id: 'dev', lastActivity: 90 }, { id: 'books', lastActivity: 5 }, { id: 'social', lastActivity: 30 }];
    expect(ids(latestFirst(groups, bots))).toEqual(['dev', 'g1', 'social', 'g2', 'books']);
  });

  it('keeps pinned rows on top in the order they were pinned, whatever worked last', () => {
    const groups = [{ id: 'g1', lastActivity: 50, pinnedAt: 200 }];
    const bots = [{ id: 'dev', lastActivity: 90 }, { id: 'books', lastActivity: 5, pinnedAt: 100 }, { id: 'social', lastActivity: 30 }];
    expect(ids(latestFirst(groups, bots))).toEqual(['books', 'g1', 'dev', 'social']);
  });

  it('keeps ties in their order, groups before bots', () => {
    expect(ids(latestFirst([{ id: 'g', lastActivity: 7 }], [{ id: 'a', lastActivity: 7 }, { id: 'b', lastActivity: 7 }]))).toEqual(['g', 'a', 'b']);
  });
});
