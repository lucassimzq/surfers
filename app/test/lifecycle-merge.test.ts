import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { prOfTask } from '../src/shared/pr-status';
import { PR_DESC } from './pr-desc';
import type { TurnRequest } from '../src/server/engine';
import type { Message, PullRequest } from '../src/shared/types';
import { api, app, bare, engine, g, listed, project, repo, setPr7, settle, state, task, taskTurns, text, tmp, toolOf, useLifecycleApp } from './lifecycle-kit';

/* A task settles when its work is merged, whatever branch the task is on and whoever merged it. */

useLifecycleApp();

describe('Settled after a merge, whatever branch the task is on', { timeout: 20_000 }, () => {
  const BRANCH = 'fix/pill-tooltip-cursor';
  const PR7 = { number: 7, html_url: 'https://github.com/me/app/pull/7', title: 'Pill tooltip', state: 'open', merged_at: null, head: { sha: 'abc' }, base: { ref: 'main' } };

  /** The task's first turn moves its copy of app to its own branch (or another task's), commits and pushes there. */
  const onBranch = (branch: string, after?: (req: TurnRequest) => Promise<unknown>) => {
    engine.script = async (req) => {
      engine.script = undefined;
      const c = path.join(req.cwd, 'app');
      g(c, 'checkout', '-q', ...(g(path.join(tmp, 'app'), 'branch', '--list', branch) ? [branch] : ['-b', branch]));
      fs.appendFileSync(path.join(c, 'pill.md'), 'tooltip\n');
      g(c, 'add', '.');
      g(c, 'commit', '-q', '-m', 'Pill tooltip');
      g(c, 'push', '-q', '-u', 'origin', branch);
      await after?.(req);
      await toolOf(req, 'finish').run({ summary: 'Fixed the pill.' });
      return { sessionId: 's1' };
    };
  };

  it('settles as merged when it merges the pull request it opened from its own branch with its merge tool', async () => {
    const p = await project();
    onBranch(BRANCH, (req) => toolOf(req, 'open_pr').run(PR_DESC));
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    expect(t.worktrees[0].branch).toBe(BRANCH);
    expect(t.branch).not.toBe(BRANCH);
    expect(await text(toolOf(taskTurns()[0], 'merge').run(PR_DESC))).toContain('Merged https://github.com/me/app/pull/7.');
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
  });

  it("settles as merged when the lead's merge_task merges it", async () => {
    const p = await project();
    onBranch(BRANCH);
    listed[BRANCH] = PR7;
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const t = (await state()).tasks[0];
    expect(t.status).toBe('ready');
    const lead = engine.reqs.find((r) => r.role === 'lead')!;
    expect(await text(toolOf(lead, 'merge_task').run({ ...PR_DESC, task_id: t.id }))).toBe('Merged https://github.com/me/app/pull/7.');
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
  });

  it('settles as merged when its pull request, opened with gh, is squash merged on GitHub by hand', async () => {
    const p = await project();
    const a = path.join(tmp, 'app');
    onBranch(BRANCH);
    listed[BRANCH] = PR7;
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    expect((await state()).prs).toMatchObject([{ number: 7, branch: BRANCH, taskId: t.id, state: 'open' }]);
    // A squash merge: main gets one new commit with the same content, and the branch's commits never reach it.
    g(a, 'merge', '-q', '--squash', BRANCH);
    g(a, 'commit', '-q', '-m', 'Pill tooltip (#7)');
    expect(() => g(a, 'merge-base', '--is-ancestor', BRANCH, 'main')).toThrow();
    setPr7({ merged: true, state: 'closed' });
    await api('POST', '/api/prs/refresh');
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
  });

  it('settles a task an older build left Ready with its pull request already merged', async () => {
    const p = await project();
    onBranch(BRANCH, (req) => toolOf(req, 'open_pr').run(PR_DESC));
    const t = await task(p.id);
    // What the merge tool used to leave behind: the pull request marked merged, the copy's old branch name, still Ready.
    const now = app.store.task(t.id);
    app.store.data.prs[0].state = 'merged';
    delete now.worktrees[0].branch;
    expect(now.status).toBe('ready');
    await app.orch.refreshPrs();
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
  });

  it("settles as merged when the pull request of another task it pushed to is merged, and shows that pull request once", async () => {
    const p = await project();
    const first = await task(p.id);
    await api('POST', `/api/tasks/${first.id}/open-pr`);
    const theirs = app.store.data.prs[0].branch!;
    await app.orch.closeTask(first.id, 'Handed on');
    await settle();
    listed[theirs] = PR7;

    onBranch(theirs);
    const t = await task(p.id, 'Merge the new layout with the send-jump fix');
    expect(t.status).toBe('ready');
    let s = await state();
    expect(s.prs).toHaveLength(1);
    expect(s.prs[0]).toMatchObject({ taskId: first.id, alsoTasks: [t.id] });
    // One row in the project's list, and the same pull request in each task's list.
    for (const id of [t.id, first.id]) expect(s.prs.filter((r: PullRequest) => prOfTask(r, id)).map((r: PullRequest) => r.number)).toEqual([7]);
    expect(s.messages.some((m: Message) => m.taskId === t.id && m.text.startsWith('Found pull request #7 for ' + theirs))).toBe(true);
    expect(t.nextSteps?.[0].label).toBe('Merge PR #7');

    setPr7({ merged: true, state: 'closed' });
    await api('POST', '/api/prs/refresh');
    await settle();
    s = await state();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
    expect(app.store.task(first.id)).toMatchObject({ status: 'done', line: 'Closed: handed on.' });
    expect(s.prs).toHaveLength(1);
  });

  it('finds the other task\'s pull request on a later check when it only pushed to it, as older builds left it', async () => {
    const p = await project();
    const first = await task(p.id);
    await api('POST', `/api/tasks/${first.id}/open-pr`);
    const theirs = app.store.data.prs[0].branch!;
    await app.orch.closeTask(first.id, 'Handed on');
    await settle();
    onBranch(theirs);
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    expect(app.store.data.prs[0].alsoTasks).toBeUndefined();
    // It merged on GitHub; the next check finds it on the task's branch.
    listed[theirs] = PR7;
    setPr7({ merged: true, state: 'closed' });
    await app.orch.refreshPrs();
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
  });

  it('stays Ready with two repos when only one is merged', async () => {
    const a = repo(path.join(tmp, 'app'), 'git@github.com:me/app.git');
    g(a, 'remote', 'set-url', '--push', 'origin', bare);
    const b = repo(path.join(tmp, 'web'), 'git@github.com:me/web.git');
    g(b, 'remote', 'set-url', '--push', 'origin', bare);
    const p = await api('POST', '/api/projects', { name: 'P', folders: [a, b] });
    onBranch(BRANCH, async (req) => fs.appendFileSync(path.join(req.cwd, 'web', 'web.md'), 'web\n'));
    listed[BRANCH] = PR7;
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    setPr7({ merged: true, state: 'closed' });
    await api('POST', '/api/prs/refresh');
    await settle();
    expect(app.store.task(t.id).status).toBe('ready');
    expect(app.store.data.prs[0]).toMatchObject({ folderName: 'app', state: 'merged' });
  });

  it('reopens on a new branch after its own branch was merged, and on that branch when it was not', async () => {
    const p = await project();
    onBranch(BRANCH, (req) => toolOf(req, 'open_pr').run(PR_DESC));
    const t = await task(p.id);
    await text(toolOf(taskTurns()[0], 'merge').run(PR_DESC));
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Also the caret' });
    await app.orch.idle();
    let now = app.store.task(t.id);
    expect(now.worktrees[0].branch).toBe(t.branch + '-2');
    expect(taskTurns().at(-1)!.prompt).toContain('Your earlier work is already merged into main');

    fs.rmSync(path.join(tmp, 'app'), { recursive: true, force: true });
    const q = await project();
    onBranch(BRANCH + '-b');
    const u = await task(q.id);
    await app.orch.closeTask(u.id, 'Later');
    await settle();
    await api('POST', `/api/tasks/${u.id}/messages`, { text: 'Carry on' });
    await app.orch.idle();
    now = app.store.task(u.id);
    expect(now.worktrees[0].branch).toBe(BRANCH + '-b');
    expect(taskTurns().at(-1)!.prompt).toContain(`on your branch ${BRANCH}-b as you left it`);
  });
});
