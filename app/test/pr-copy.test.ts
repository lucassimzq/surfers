import { describe, it, expect } from 'vitest';
import { prCopy, shortPath } from '../src/shared/pr-status';
import type { PullRequest, Snapshot, Task, Worktree } from '../src/shared/types';

const copy = (o: Partial<Worktree>): Worktree => ({ folderPath: '/code/app', folderName: 'app', path: '/code/app/.surfers/worktrees/x', baseBranch: 'main', baseCommit: 'abc', merged: false, ...o });
const task = (id: string, worktrees: Worktree[], branch = ''): Task => ({ id, branch, worktrees } as unknown as Task);
const pr = (o: Partial<PullRequest>): PullRequest => ({ id: 'r1', projectId: 'p1', taskId: 't1', folderName: 'app', host: 'github' as any, url: 'u', title: 'T', state: 'open', checks: 'none', updatedAt: 1, ...o });
const snap = (tasks: Task[]) => ({ tasks } as unknown as Snapshot);

describe('prCopy', () => {
  it("finds the task's copy of the PR's repo folder", () => {
    const s = snap([task('t1', [copy({ folderName: 'web', path: '/w' }), copy({ path: '/a' })])]);
    expect(prCopy(s, pr({}))).toEqual({ taskId: 't1', copy: expect.objectContaining({ path: '/a' }) });
  });

  it('skips copies that were removed or merged', () => {
    expect(prCopy(snap([task('t1', [copy({ removed: true }), copy({ merged: true })])]), pr({}))).toBeUndefined();
  });

  it("prefers the copy on the PR's own branch, from a task that pushed to it", () => {
    const s = snap([task('t1', [copy({ path: '/old', branch: 'fix/a' })]), task('t2', [copy({ path: '/new', branch: 'fix/b' })])]);
    expect(prCopy(s, pr({ alsoTasks: ['t2'], branch: 'fix/b' }))?.copy.path).toBe('/new');
    expect(prCopy(s, pr({ alsoTasks: ['t2'], branch: 'fix/zzz' }))?.copy.path).toBe('/old');
  });

  it("uses the task's branch when the copy doesn't name one", () => {
    const s = snap([task('t1', [copy({ path: '/a' })], 'feature/x')]);
    expect(prCopy(s, pr({ branch: 'feature/x' }))?.copy.path).toBe('/a');
  });
});

describe('shortPath', () => {
  it('cuts a copy path to ~, …, and its last two folders', () => {
    expect(shortPath('/Users/lu/own-project/slowjar/.surfers/worktrees/fix-login')).toBe('~/…/worktrees/fix-login');
    expect(shortPath('/private/var/folders/tg/x/slowjar/.surfers/worktrees/fix-login')).toBe('/…/worktrees/fix-login');
  });
  it('keeps short paths whole', () => {
    expect(shortPath('/Users/lu/code/slowjar')).toBe('~/code/slowjar');
    expect(shortPath('/srv/app')).toBe('/srv/app');
  });
});
