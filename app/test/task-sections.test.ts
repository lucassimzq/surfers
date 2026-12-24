import { describe, expect, it } from 'vitest';
import type { Message, PullRequest, Task } from '../src/shared/types';
import { fillReplied, finishedIdle, lastReply, markOf, needsNow, replyAge, sectionOf, sections } from '../src/shared/task-sections';

const H = 3_600_000;
const D = 24 * H;
const now = new Date(2026, 11, 24, 21, 55).getTime();
const task = (id: string, status: string, ago: number, more: Partial<Task> = {}) =>
  ({ id, status, createdAt: now - 90 * D, updatedAt: now, repliedAt: now - ago, ...more }) as Task;
const ids = (l: Task[]) => l.map((t) => t.id);

describe('task sections', () => {
  it('puts what needs you first, then ready, working, idle and resolved, latest reply on top', () => {
    const by = sections(
      [
        task('r-old', 'ready', 5 * D),
        task('w1', 'working', 1, { createdAt: now - 2 * H }),
        task('n-old', 'needs', 3 * D),
        task('d1', 'done', 0, { updatedAt: now - 9 }),
        task('n-new', 'needs', 5),
        task('w2', 'working', 9 * H, { createdAt: now - H }),
        task('merged', 'ready', H, { settled: { kind: 'merged', at: now } }),
        task('d2', 'done', 0),
        task('r-new', 'ready', H),
      ],
      now,
    );
    expect(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, ids(v)]))).toEqual({ needs: ['n-new', 'n-old'], ready: ['r-new', 'r-old'], working: ['w2', 'w1'], idle: ['merged'], resolved: ['d2', 'd1'] });
  });

  it('rests a task nobody heard from in two weeks, but never one that works, and marks one that still waits', () => {
    const asked = task('a', 'needs', 14 * D);
    expect(sectionOf(task('b', 'needs', 14 * D - 1), now)).toBe('needs');
    expect(sectionOf(asked, now)).toBe('idle');
    expect(markOf(asked, now)).toBe('waiting');
    expect(needsNow(asked, now)).toBe(false);
    expect(sectionOf(task('c', 'ready', 20 * D), now)).toBe('idle');
    expect(sectionOf(task('d', 'working', 60 * D), now)).toBe('working');
  });

  it('keeps a task that finished with nothing to merge in Ready, so what it made is not missed', () => {
    expect(sectionOf(task('a', 'ready', H, { settled: { kind: 'finished', at: now } }), now)).toBe('ready');
    expect(sectionOf(task('b', 'ready', H, { settled: { kind: 'closed', at: now } }), now)).toBe('idle');
  });

  it('tells a task that stopped from one that asks', () => {
    const q = (kind: string) => ({ question: { id: 'q', kind, text: '', options: [] } }) as unknown as Partial<Task>;
    expect(markOf(task('a', 'needs', 1, q('error')), now)).toBe('failed');
    expect(markOf(task('b', 'needs', 1, q('question')), now)).toBe('needs');
  });

  it('only offers to resolve idle tasks with nothing waiting and nothing left unmerged', () => {
    const idle = [
      task('merged', 'ready', D, { settled: { kind: 'merged', at: now } }),
      task('asks', 'needs', 40 * D),
      task('unmerged', 'ready', 40 * D, { hasChanges: true }),
      task('open-pr', 'ready', 40 * D, { hasChanges: false }),
      task('report', 'ready', 40 * D, { hasChanges: false }),
    ];
    const prs = [{ id: 'p', taskId: 'open-pr', state: 'open' }] as unknown as PullRequest[];
    expect(ids(finishedIdle(idle, prs))).toEqual(['merged', 'report']);
  });

  it('takes the last reply of an old task from its messages, never from yours', () => {
    const t = { ...task('t', 'needs', 0), repliedAt: undefined } as Task;
    const bare = { ...task('u', 'ready', 0), repliedAt: undefined, readyAt: 7 } as Task;
    const msg = (role: string, at: number) => ({ id: role + at, taskId: 't', role, at }) as unknown as Message;
    fillReplied([t, bare], [msg('assistant', 10), msg('form', 20), msg('user', 30), msg('system', 40)]);
    expect(t.repliedAt).toBe(20);
    expect(lastReply(bare)).toBe(7);
  });

  it('says how long ago in as few letters as it can', () => {
    expect([0, 4 * 60_000, 5 * H, 6 * D].map((a) => replyAge(now - a, now))).toEqual(['now', '4m', '5h', '6d']);
    expect(replyAge(now - 34 * D, now)).toMatch(/20/);
    expect(replyAge(now - 400 * D, now)).toMatch(/2025/);
  });
});
