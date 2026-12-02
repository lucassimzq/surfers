import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addWorktree, changedFiles, forkPoint } from '../src/server/git';

const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();
const commit = (cwd: string, file: string, msg: string) => {
  fs.writeFileSync(path.join(cwd, file), msg + '\n');
  run(cwd, 'add', '.');
  run(cwd, 'commit', '-q', '-m', msg);
};

describe('review base', () => {
  it('shows only the task’s own work when the task branch was reset onto another commit', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-base-'));
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    run(repo, 'init', '-q', '-b', 'main');
    commit(repo, 'a.txt', 'main');
    run(repo, 'checkout', '-q', '-b', 'feature/parent');
    commit(repo, 'parent.txt', 'parent work');

    const wt = path.join(root, 'wt');
    const { baseBranch, baseCommit } = await addWorktree(repo, wt, 'ao/task');
    expect(baseBranch).toBe('feature/parent');

    // Untouched task: compared with the parent branch, nothing of main or parent shows.
    commit(wt, 'task.txt', 'task work');
    expect((await changedFiles(wt, await forkPoint(wt, baseBranch, baseCommit))).map((f) => f.path)).toEqual(['task.txt']);

    // The agent resets its branch onto main and redoes its work.
    run(wt, 'reset', '-q', '--hard', 'main');
    commit(wt, 'task.txt', 'task work again');
    const old = (await changedFiles(wt, baseCommit)).map((f) => f.path).sort();
    expect(old).toEqual(['parent.txt', 'task.txt']); // parent.txt shows as deleted: the old, confusing view
    expect((await changedFiles(wt, await forkPoint(wt, baseBranch, baseCommit))).map((f) => f.path)).toEqual(['task.txt']);
  });

  it('falls back to the start commit for a detached checkout', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-base-'));
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    run(repo, 'init', '-q', '-b', 'main');
    commit(repo, 'a.txt', 'one');
    run(repo, 'checkout', '-q', '--detach');
    const wt = path.join(root, 'wt');
    const { baseBranch, baseCommit } = await addWorktree(repo, wt, 'ao/task');
    expect(baseBranch).toBe('HEAD');
    commit(wt, 'b.txt', 'two');
    expect(await forkPoint(wt, baseBranch, baseCommit)).toBe(baseCommit);
  });

  it('measures from the newest base when your local main is behind the remote one the task started from', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-base-'));
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    run(repo, 'init', '-q', '-b', 'main');
    commit(repo, 'a.txt', 'old main');
    commit(repo, 'b.txt', 'merged on GitHub');
    run(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    run(repo, 'reset', '-q', '--hard', 'HEAD~1');
    const wt = path.join(root, 'wt');
    run(repo, 'worktree', 'add', '-q', '-b', 'ao/task', wt, 'origin/main');
    const baseCommit = run(repo, 'rev-parse', 'origin/main');
    // Nothing of its own: no changes, though local main lacks b.txt.
    expect(await changedFiles(wt, await forkPoint(wt, 'main', baseCommit))).toEqual([]);
    // Its own work only, and the same when asked about the branch from your folder.
    commit(wt, 'task.txt', 'task work');
    expect((await changedFiles(wt, await forkPoint(wt, 'main', baseCommit))).map((f) => f.path)).toEqual(['task.txt']);
    expect((await changedFiles(repo, await forkPoint(repo, 'main', baseCommit, 'ao/task'), 'ao/task')).map((f) => f.path)).toEqual(['task.txt']);
    // The remote's main gets the task merged: nothing left.
    run(repo, 'update-ref', 'refs/remotes/origin/main', 'ao/task');
    expect(await changedFiles(wt, await forkPoint(wt, 'main', baseCommit))).toEqual([]);
  });
});

