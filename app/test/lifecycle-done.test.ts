import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { noPrWanted } from '../src/server/orchestrator';
import { api, app, engine, g, project, setPr7, settle, state, task, taskTurns, tmp, toolOf, useLifecycleApp } from './lifecycle-kit';

/* When a task is done: Ready until merged, Mark as resolved, and settling by itself after its quiet days. */

useLifecycleApp();

describe('automatic Done', { timeout: 20_000 }, () => {
  it('keeps a code task Ready until its pull request is merged on the host, then stays Ready as merged', async () => {
    const p = await project();
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    expect(app.store.project(p.id).pending.some((x) => x.includes('is ready:'))).toBe(true);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    await api('POST', '/api/prs/refresh');
    expect((await state()).tasks[0].status).toBe('ready');
    setPr7({ merged: true, state: 'closed' });
    await api('POST', '/api/prs/refresh');
    const s = await state();
    expect(s.tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
    // The merge step is gone; the idea it hasn't been asked for yet stays.
    expect(s.tasks[0].nextSteps?.map((x: { label: string }) => x.label)).toEqual(['Take screenshots', 'Mark it done']);
    expect(app.store.project(p.id).pending.some((x) => x.includes('is merged:'))).toBe(true);
    await settle();
    expect(app.store.task(t.id).worktrees[0].removed).toBe(true);
  });

  it('settles as closed with "Closed without merging." when its only pull request is closed', async () => {
    const p = await project();
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    setPr7({ merged: false, state: 'closed' });
    await api('POST', '/api/prs/refresh');
    expect((await state()).tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'closed' }, line: 'Closed without merging.' });
    expect(app.store.project(p.id).pending.some((x) => x.includes('is closed:'))).toBe(true);
  });

  it('settles as merged after Merge here', async () => {
    const p = await project('local');
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    expect(engine.released).toEqual([]);
    await api('POST', `/api/tasks/${t.id}/merge`);
    expect((await state()).tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged here.' });
    // Its copy is gone, so a program left open for the next message stopped first.
    expect(engine.released).toEqual([app.store.task(t.id).sessionId]);
  });

  it('settles as finished, staying Ready, with nothing to merge and nothing made', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Checked it: the button already works.' });
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    expect(t.nextSteps).toBeUndefined();
    expect(app.store.project(p.id).pending.some((x) => x.includes('is ready:'))).toBe(true);

    const q = await project('local');
    const m = await task(q.id, 'Check the login button');
    expect(m).toMatchObject({ status: 'ready', settled: { kind: 'finished' }, hasChanges: false });
    await settle();
    expect(app.store.task(m.id).worktrees[0].removed).toBe(true);
  });

  it('waits Ready, not Resolved, when it made files for you outside the repos, with steps to go on', async () => {
    const p = await project('none');
    const t = await task(p.id, 'Design a landing page');
    expect(t.status).toBe('ready');
    expect(t.report?.files.map((f) => f.path)).toEqual(['results.md']);
    // The agent's own step first; Mark it done always closes the list.
    expect(t.nextSteps?.map((s) => s.label)).toEqual(['Turn it into a short list', 'Mark it done']);
    expect(app.store.project(p.id).pending.some((x) => x.includes('is ready:'))).toBe(true);
    // Mark it done closes it, and the file stays.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Mark it done' });
    await app.orch.idle();
    expect(app.store.task(t.id).status).toBe('done');
    expect(fs.existsSync(path.join(t.dir, 'results.md'))).toBe(true);
  });

  it('offers to put the files in the repo when there is one on GitHub, and takes the agent’s own steps first', async () => {
    const p = await project('github');
    engine.script = async (req) => {
      fs.writeFileSync(path.join(req.cwd, 'landing.html'), '<h1>Surf</h1>');
      await toolOf(req, 'finish').run({ summary: 'Made the landing page.', next_steps: [{ label: 'Try a darker hero' }, { label: 'Merge PR #3', action: 'merge' }] });
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Design a landing page');
    expect(t.status).toBe('ready');
    // Merge has nothing to merge, so it goes; Mark it done always closes the list.
    expect(t.nextSteps?.map((s) => s.label)).toEqual(['Try a darker hero', 'Mark it done']);

    engine.script = async (req) => {
      fs.writeFileSync(path.join(t.dir, 'landing.html'), '<h1>Surf!</h1>');
      await toolOf(req, 'finish').run({ summary: 'Darker hero.' });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Make the hero darker' });
    await app.orch.idle();
    expect(app.store.task(t.id).nextSteps?.map((s) => s.label)).toEqual(['Add the files to app', 'Mark it done']);
  });

  it('waits Ready while you are still sending changes, even with nothing to merge, until you say it is done', async () => {
    const q = await project('local');
    // Working straight in your folder: its changes are there already, so nothing is left to merge.
    const t0 = await app.orch.startTask(app.store.project(q.id), { title: 'Tweak the page', brief: 'Tweak the page', inPlace: true });
    await app.orch.idle();
    expect(app.store.task(t0.id)).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    engine.script = async (req) => {
      if (/mark it done/i.test(req.prompt)) return undefined;
      fs.writeFileSync(path.join(app.store.task(t0.id).worktrees[0].path, 'header.css'), 'h1 { color: green }\n');
      req.onText('Made the header green.');
      return { sessionId: req.sessionId };
    };
    await api('POST', `/api/tasks/${t0.id}/messages`, { text: 'Make the header green instead' });
    await app.orch.idle();
    let now = app.store.task(t0.id);
    expect(now.status).toBe('ready');
    expect(now.nextSteps).toEqual([{ label: 'Mark it done', line: 'Closes the task.', recommended: true }]);
    await api('POST', `/api/tasks/${t0.id}/messages`, { text: 'Mark it done' });
    await app.orch.idle();
    now = app.store.task(t0.id);
    expect(now.status).toBe('done');
  });

  it('still resolves a routine run that made files', async () => {
    const p = await project('none');
    const r = await app.orch.startTask(app.store.project(p.id), { title: 'Daily digest', brief: 'Write the digest', routineId: 'r1' });
    await app.orch.idle();
    expect(app.store.task(r.id).report?.files.length).toBe(1);
    expect(app.store.task(r.id).status).toBe('done');
  });

  it('stays Ready when it says part of the work is missing', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Found two of the three.', incomplete: 'The third site needs a sign-in.' });
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    expect(t.report?.incomplete).toBe('The third site needs a sign-in.');
  });

});

describe('Mark as resolved from the ⋯ menu', { timeout: 20_000 }, () => {
  it('resolves a Ready task without an agent turn, keeps its branch, and reopens on it when you write', async () => {
    const p = await project('local');
    const t = await task(p.id);
    const branch = t.branch;
    const turns = engine.reqs.length;
    await api('POST', `/api/tasks/${t.id}/done`);
    await settle();
    expect(engine.reqs.length).toBe(turns);
    const now = app.store.task(t.id);
    expect(now).toMatchObject({ status: 'done', line: 'Marked resolved.', busy: false });
    expect(now.worktrees[0].removed).toBe(true);
    expect(engine.released).toEqual([now.sessionId]);
    expect(g(path.join(tmp, 'app'), 'branch', '--list', branch)).toContain(branch);
    // Again is a no-op.
    await api('POST', `/api/tasks/${t.id}/done`);
    expect(engine.reqs.length).toBe(turns);

    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'One more thing' });
    expect(app.store.task(t.id)).toMatchObject({ status: 'working', line: 'Reopened.' });
    await app.orch.idle();
    expect(app.store.task(t.id).worktrees[0]).toMatchObject({ removed: false, branch });
  });

  it('stops a working task first', async () => {
    const p = await project('local');
    let started!: () => void;
    const going = new Promise<void>((r) => (started = r));
    engine.script = (req) =>
      new Promise((resolve) => {
        started();
        req.signal.addEventListener('abort', () => resolve({ sessionId: 's1', error: 'Stopped' }));
      });
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Long job', brief: 'Take your time' });
    await going;
    expect(app.store.task(t.id).status).toBe('working');
    const turns = engine.reqs.length;
    await api('POST', `/api/tasks/${t.id}/done`);
    await settle();
    expect(engine.reqs.length).toBe(turns);
    expect(app.store.task(t.id)).toMatchObject({ status: 'done', line: 'Marked resolved.', busy: false });
  });
});

describe('settled tasks', { timeout: 20_000 }, () => {
  /** A task on GitHub whose pull request #7 was merged on the host. */
  async function mergedTask() {
    const p = await project();
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    setPr7({ merged: true, state: 'closed' });
    await api('POST', '/api/prs/refresh');
    await settle();
    return { p, t: app.store.task(t.id) };
  }

  /** A task with no repos that finished with nothing to merge. */
  async function finishedTask(brief = 'Check the login button') {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Checked it.' });
      return { sessionId: 's1' };
    };
    const t = await task(p.id, brief);
    engine.script = undefined;
    return app.store.task(t.id);
  }

  it('stays Ready after a merge, marked merged, and its card says which pull requests', async () => {
    const { t } = await mergedTask();
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
    expect(t.settled!.at).toBeTypeOf('number');
    expect(t.worktrees[0].removed).toBe(true);
    const { taskMeta, settledLook } = await import('../src/shared/task-meta');
    const s = await state();
    expect(taskMeta(t, { prs: s.prs, msgs: s.messages, now: Date.now() })).toMatchObject({ icon: 'git-merge', text: 'Merged #7' });
    // Several merged pull requests: the newest three, then +N.
    const many = [3, 9, 5, 12, 7].map((n) => ({ ...s.prs[0], id: 'pr' + n, number: n, state: 'merged' }));
    expect(settledLook(t, many).text).toBe('Merged #7 #9 #12 +2');
    expect(settledLook({ ...t, settled: { kind: 'finished', at: 1 } }, []).text).toBe('Finished');
    expect(settledLook({ ...t, settled: { kind: 'closed', at: 1 } }, []).text).toBe('Closed');
  });

  it('resolves on Mark it done without an agent turn', async () => {
    const { t } = await mergedTask();
    const turns = engine.reqs.length;
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Mark it done' });
    await settle();
    expect(engine.reqs.length).toBe(turns);
    const now = app.store.task(t.id);
    expect(now).toMatchObject({ status: 'done', line: 'Merged on github.' });
    expect(now.settled).toBeUndefined();
  });

  it('resolves by itself after its quiet days, with no notification, but not when you reopened it', async () => {
    const a = await finishedTask();
    const b = await finishedTask('Check the logout button');
    expect(a).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    app.store.task(b.id).reopenedAt = Date.now();
    // Not quiet long enough yet.
    app.orch.resolveQuiet();
    expect(app.store.task(a.id).status).toBe('ready');
    app.orch.quietResolveMs = 0;
    app.orch.resolveQuiet();
    const now = app.store.task(a.id);
    expect(now).toMatchObject({ status: 'done', autoResolved: true, line: 'Checked it.' });
    expect(now.settled).toBeUndefined();
    expect(app.store.task(b.id).status).toBe('ready');
    const { thingsOf } = await import('../src/server/notify');
    const things = thingsOf(await state(), new Map([[a.id, Date.now() + 1]]));
    expect(things.some((x) => x.taskId === a.id)).toBe(false);
  });

  it('pings once as merged, not Ready, when it merges while you were away', async () => {
    const { t } = await mergedTask();
    const { thingsOf } = await import('../src/server/notify');
    const mine = thingsOf(await state(), new Map()).filter((x) => x.taskId === t.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ key: `merged:${t.id}:${t.settled!.at}`, kind: 'done', body: 'Merged on github.' });
    // Seen: no ping.
    app.store.task(t.id).seenAt = Date.now() + 1;
    expect(thingsOf(await state(), new Map()).filter((x) => x.taskId === t.id)).toHaveLength(0);
  });

  it('goes back to merged, with its copy gone again, when you only ask about it', async () => {
    const p = await project('local');
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/merge`);
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged here.' });
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'which file did you change?' });
    expect(app.store.task(t.id).status).toBe('working');
    await settle();
    const now = app.store.task(t.id);
    expect(now).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged here.' });
    expect(now.reopenedAt).toBeUndefined();
    expect(now.nextSteps?.map((s) => s.label)).toEqual(['Mark it done']);
    expect(now.worktrees[0].removed).toBe(true);
    expect(taskTurns().at(-1)!.prompt).toContain('after its work was merged or finished');
  });
});
describe('no pull request wanted', () => {
  it('reads the brief and the owner', () => {
    for (const no of ['Open no PR.', 'No PR is needed.', "Don't open a pull request", 'do not create any PRs', 'No need for a PR here', 'A PR isn’t needed', 'Clean up branches without a PR']) expect(noPrWanted([no]), no).toBe(true);
    for (const yes of ['Open PRs, don’t merge.', "Don't merge; open a PR", 'Fix the login button', 'Merge PR #12', '']) expect(noPrWanted([yes]), yes).toBe(false);
    // The latest text that mentions one decides.
    expect(noPrWanted(['No PR.', 'Thanks', 'Now open a PR'])).toBe(false);
    expect(noPrWanted(['Open a PR', 'Never mind, no PR'])).toBe(true);
    expect(noPrWanted(['No PR.', 'Looks good'])).toBe(true);
  });
});
