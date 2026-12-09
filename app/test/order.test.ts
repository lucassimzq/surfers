import { describe, it, expect } from 'vitest';
import { heldOrder, latestFirst, latestTasks, orderByIds } from '../src/shared/order';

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

describe('sidebar task order', () => {
  const t = (id: string, createdAt: number, updatedAt: number, status = 'ready', pinnedAt?: number) => ({ id, createdAt, updatedAt, status, pinnedAt });

  it('lists a crew\'s tasks latest active first, not oldest made first', () => {
    const tasks = [t('login', 1, 90), t('footer', 2, 10), t('header', 3, 50)];
    expect(ids(latestTasks(tasks))).toEqual(['login', 'header', 'footer']);
  });

  it('puts working tasks on top, newest started first, so their steps never swap them', () => {
    const tasks = [t('old', 1, 60), t('w1', 2, 95, 'working'), t('w2', 3, 20, 'working'), t('needs', 4, 99, 'needs')];
    expect(ids(latestTasks(tasks))).toEqual(['w2', 'w1', 'needs', 'old']);
    // w1 takes a step: still below w2.
    tasks[1].updatedAt = 200;
    expect(ids(latestTasks(tasks))).toEqual(['w2', 'w1', 'needs', 'old']);
  });

  it('keeps pinned tasks on top in pin order and breaks ties by newest made', () => {
    const tasks = [t('a', 1, 50), t('b', 2, 50), t('p2', 3, 1, 'ready', 20), t('p1', 4, 1, 'working', 10)];
    expect(ids(latestTasks(tasks))).toEqual(['p1', 'p2', 'b', 'a']);
  });

  it('holds the shown order while held: rows keep their place, new ones go on top, gone ones drop out', () => {
    const now = [{ id: 'c' }, { id: 'new' }, { id: 'a' }];
    expect(ids(heldOrder(['a', 'b', 'c'], now))).toEqual(['new', 'a', 'c']);
    expect(ids(heldOrder([], now))).toEqual(['c', 'new', 'a']);
  });
});
