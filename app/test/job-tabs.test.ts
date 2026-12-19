import { describe, it, expect } from 'vitest';
import { pickTabs } from '../src/shared/job-tabs';

const job = (id: string, status: 'needs' | 'working' | 'ready', createdAt: number, updatedAt = createdAt) => ({ id, status, createdAt, updatedAt });
const ids = (l: { id: string }[]) => l.map((t) => t.id);

describe('which jobs get a tab', () => {
  const jobs = [job('r1', 'ready', 1, 50), job('w1', 'working', 2), job('n1', 'needs', 3, 40), job('w2', 'working', 4), job('r2', 'ready', 5, 60), job('w3', 'working', 6)];

  it('shows them all when they fit, needs you first, in a steady order', () => {
    const { shown, hidden } = pickTabs(jobs, { current: '', recent: [], closed: [], fit: 10 });
    expect(ids(shown)).toEqual(['n1', 'w1', 'w2', 'w3', 'r1', 'r2']);
    expect(hidden).toEqual([]);
  });

  it('keeps the open job, then needs you, then recent, then the newest working, the rest behind +N', () => {
    const { shown, hidden } = pickTabs(jobs, { current: 'r1', recent: ['w1'], closed: [], fit: 4 });
    expect(new Set(ids(shown))).toEqual(new Set(['r1', 'n1', 'w1', 'w3']));
    expect(new Set(ids(hidden))).toEqual(new Set(['w2', 'r2']));
  });

  it('keeps a closed tab behind +N until it needs you or you open it', () => {
    const closedWorking = pickTabs(jobs, { current: '', recent: [], closed: ['w3'], fit: 10 });
    expect(ids(closedWorking.hidden)).toEqual(['w3']);
    const closedNeeds = pickTabs(jobs, { current: '', recent: [], closed: ['n1'], fit: 10 });
    expect(ids(closedNeeds.shown)).toContain('n1');
    const reopened = pickTabs(jobs, { current: 'w3', recent: [], closed: ['w3'], fit: 10 });
    expect(ids(reopened.shown)).toContain('w3');
  });

  it('always shows at least one tab', () => {
    expect(pickTabs(jobs, { current: '', recent: [], closed: [], fit: 0 }).shown.length).toBe(1);
  });
});
