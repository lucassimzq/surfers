import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { cleanChecklist, noPrWanted } from '../src/server/orchestrator';
import { checklistCount, nextCardPlace } from '../src/shared/next-steps';
import { prOfTask } from '../src/shared/pr-status';
import { botThreads, sentKey } from '../src/shared/bot-threads';
import type { Message, PullRequest, Task } from '../src/shared/types';
import { PR_DESC } from './pr-desc';

/* Automatic Done, the Fixed and left list, the agent's next steps, and reopening a Done task by writing to it. */

/** The fake engine, keeping every turn. A test can hand task turns to its own script instead. */
class ScriptEngine extends FakeEngine {
  /** The main chat's turns, when a test scripts them. */
  leadScript?: (req: TurnRequest) => Promise<TurnResult>;
  reqs: TurnRequest[] = [];
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    if (req.role === 'task' && this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    if (req.role !== 'task' && this.leadScript) return this.leadScript(req);
    return super.run(req);
  }
}

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();

function repo(dir: string, remote?: string) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  g(dir, 'add', '.');
  g(dir, 'commit', '-q', '-m', 'init');
  if (remote) g(dir, 'remote', 'add', 'origin', remote);
  return dir;
}

const text = async (p: Promise<string | { text: string }>) => {
  const r = await p;
  return typeof r === 'string' ? r : r.text;
};

let tmp: string;
let engine: ScriptEngine;
let pr7: { merged: boolean; state: 'open' | 'closed' };
/** Pull requests the fake host finds by branch, as if the agent opened them itself with gh. */
let listed: Record<string, object>;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;
let bare: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-life-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  bare = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  pr7 = { merged: false, state: 'open' };
  listed = {};
  // GitHub's API, faked: one pull request, #7, that a test merges or closes.
  const fake: typeof fetch = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.endsWith('/user')) return ok({ login: 'me' });
    if (u.endsWith('/pulls') && init?.method === 'POST') return ok({ number: 7, html_url: 'https://github.com/me/app/pull/7', head: { sha: 'abc' } });
    if (u.endsWith('/pulls/7/merge') && init?.method === 'PUT') {
      pr7 = { merged: true, state: 'closed' };
      return ok({ merged: true });
    }
    if (u.endsWith('/pulls/7')) return ok({ merged: pr7.merged, state: pr7.state, head: { sha: 'abc' } });
    if (u.includes('/check-runs')) return ok({ check_runs: [] });
    if (u.includes('/pulls?')) {
      const head = new URL(u).searchParams.get('head')?.split(':')[1] || '';
      return ok(listed[head] ? [{ ...listed[head], ...(pr7.merged ? { state: 'closed', merged_at: 'now' } : {}) }] : []);
    }
    if (u.includes('/pulls')) return ok([]);
    return new Response('{}', { status: 404 });
  }) as never;
  engine = new ScriptEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', fetch: fake, gh: ghVia(fake) });
  api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
});

afterEach(async () => {
  await app.close();
  // A git command the app started can still be writing objects for a moment after close (ENOTEMPTY on slow runners).
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A project on a repo with a GitHub remote (pushes go to a bare repo), or with no remote at all. */
async function project(kind: 'github' | 'local' | 'none' = 'github') {
  if (kind === 'none') return api('POST', '/api/projects', { name: 'Research' });
  const a = repo(path.join(tmp, 'app'), kind === 'github' ? 'git@github.com:me/app.git' : undefined);
  if (kind === 'github') g(a, 'remote', 'set-url', '--push', 'origin', bare);
  return api('POST', '/api/projects', { name: 'P', folders: [a] });
}

async function task(projectId: string, brief = 'Fix the login button'): Promise<Task> {
  const t = await app.orch.startTask(app.store.project(projectId), { title: 'Fix the login button', brief });
  await app.orch.idle();
  return app.store.task(t.id);
}

const state = () => api('GET', '/api/state');
const taskTurns = () => engine.reqs.filter((r) => r.role === 'task');
const toolOf = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name)!;
// Copies are removed just after Done, and a busy machine (the whole suite at once) can take a while: a few rounds.
const settle = async () => {
  await app.orch.idle();
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 150));
    await app.orch.idle();
  }
};

describe('automatic Done', { timeout: 20_000 }, () => {
  it('keeps a code task Ready until its pull request is merged on the host, then stays Ready as merged', async () => {
    const p = await project();
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    expect(app.store.project(p.id).pending.some((x) => x.includes('is ready:'))).toBe(true);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    await api('POST', '/api/prs/refresh');
    expect((await state()).tasks[0].status).toBe('ready');
    pr7 = { merged: true, state: 'closed' };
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
    pr7 = { merged: false, state: 'closed' };
    await api('POST', '/api/prs/refresh');
    expect((await state()).tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'closed' }, line: 'Closed without merging.' });
    expect(app.store.project(p.id).pending.some((x) => x.includes('is closed:'))).toBe(true);
  });

  it('settles as merged after Merge here', async () => {
    const p = await project('local');
    const t = await task(p.id);
    expect(t.status).toBe('ready');
    await api('POST', `/api/tasks/${t.id}/merge`);
    expect((await state()).tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged here.' });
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
    pr7 = { merged: true, state: 'closed' };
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

    pr7 = { merged: true, state: 'closed' };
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
    pr7 = { merged: true, state: 'closed' };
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
    pr7 = { merged: true, state: 'closed' };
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

describe('Fixed and left', () => {
  it('replaces the whole list on each call and keeps it on the task', async () => {
    const p = await project('none');
    let said = '';
    engine.script = async (req) => {
      const list = toolOf(req, 'update_checklist');
      await list.run({ items: [{ text: 'Read the brief', done: false }, { text: 'Fix it', done: false }] });
      said = await text(list.run({ items: [{ text: '  Read   the brief ', done: true }, { text: '', done: true }, { text: 'Fix it', done: false }, { text: 'Add a test', done: false }] }));
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(said).toBe('Saved. 1 of 3 done.');
    expect(app.store.task(t.id).checklist).toEqual([
      { text: 'Read the brief', done: true },
      { text: 'Fix it', done: false },
      { text: 'Add a test', done: false },
    ]);
    expect(checklistCount(app.store.task(t.id))).toBe('1 of 3');
  });

  it('refuses finish while items are open, unless it says what is missing', async () => {
    const p = await project('none');
    const answers: string[] = [];
    engine.script = async (req) => {
      await toolOf(req, 'update_checklist').run({ items: [{ text: 'Read the brief', done: true }, { text: 'Fix it', done: false }] });
      answers.push(await text(toolOf(req, 'finish').run({ summary: 'Done.' })));
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(answers[0]).toMatch(/^Not yet\. One item on your list is still open: "Fix it"/);
    expect(answers[0]).toContain('ask_user');
    // It ended without finishing, so the app wraps up from its last reply; the list is still open.
    expect(app.store.task(t.id).checklist?.filter((x) => !x.done)).toHaveLength(1);
  });

  it('is cleaned of empty and overlong items', () => {
    expect(cleanChecklist([{ text: 'x'.repeat(200), done: true }, { text: ' ' }, null, { text: 'ok', done: 'yes' }])).toEqual([
      { text: 'x'.repeat(160), done: true },
      { text: 'ok', done: false },
    ]);
    expect(cleanChecklist('nope')).toEqual([]);
  });

  it('is written and ticked off by the fake engine, so the demo shows it', async () => {
    const p = await project('local');
    const t = await task(p.id);
    expect(t.checklist).toEqual([
      { text: 'Read the brief', done: true },
      { text: 'Make the change', done: true },
      { text: 'Check the result', done: true },
    ]);
  });
});

describe('next steps', { timeout: 20_000 }, () => {
  const finishWith = (steps: unknown) => {
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'x.md'), req.prompt + '\n');
      await toolOf(req, 'finish').run({ summary: 'Changed x.', next_steps: steps });
      return { sessionId: 's1' };
    };
  };

  const labels = (id: string) => app.store.task(id).nextSteps?.map((s) => s.label);
  const say = async (id: string, text: string) => {
    await api('POST', `/api/tasks/${id}/messages`, { text });
    await app.orch.idle();
  };

  it('shows one true step for the work, in the app’s own words, and one idea of the agent’s', async () => {
    const p = await project();
    finishWith([
      { label: 'Open a pull request', line: 'For review.' },
      { label: 'Merge it' },
      { label: 'Add a test' },
      { label: 'One too many' },
    ]);
    const t = await task(p.id);
    expect(t.nextSteps).toEqual([{ label: 'Open a pull request', line: 'Pushes the branch and opens one for review.', recommended: true }, { label: 'Add a test' }]);
  });

  it('never offers what is done: opening a pull request turns into merging it, with no finish in between', async () => {
    const p = await project();
    finishWith([{ label: 'Open a pull request' }, { label: 'Add a test' }]);
    const t = await task(p.id);
    // The tapped step: the agent opens it and only replies.
    engine.script = async (req) => {
      expect(app.store.task(t.id).nextSteps).toBeUndefined();
      await toolOf(req, 'open_pr').run(PR_DESC);
      req.onText('The pull request is open: #7.');
      return { sessionId: 's1' };
    };
    await say(t.id, 'Open a pull request');
    expect(labels(t.id)).toEqual(['Merge PR #7']);
  });

  it('shows no old idea under an answer, and never offers the same one twice', async () => {
    const p = await project();
    finishWith([{ label: 'Add a test' }]);
    const t = await task(p.id);
    expect(labels(t.id)).toEqual(['Open a pull request', 'Add a test']);
    engine.script = async (req) => {
      req.onText('It is x.md.');
      return { sessionId: 's1' };
    };
    await say(t.id, 'which file is it?');
    expect(labels(t.id)).toEqual(['Open a pull request']);
    finishWith([{ label: 'add a  test' }, { label: 'Write the docs' }]);
    await say(t.id, 'one more thing');
    expect(labels(t.id)).toEqual(['Open a pull request', 'Write the docs']);
  });

  it('takes the merge step away while auto-merge is on, and brings it back when that is cancelled', async () => {
    const p = await project();
    finishWith(undefined);
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    await api('POST', '/api/prs/refresh');
    await app.orch.idle();
    expect(labels(t.id)).toEqual(['Merge PR #7']);
    const pr = app.store.data.prs[0];
    pr.autoMerge = { mode: 'host', method: 'squash', armedAt: 1 };
    await app.orch.refreshPrs();
    expect(labels(t.id)).toBeUndefined();
    await api('DELETE', `/api/prs/${pr.id}/auto-merge`);
    expect(labels(t.id)).toEqual(['Merge PR #7']);
  });

  it('takes a [!NEXT] block out of the words and checks its idea like any other', async () => {
    const p = await project();
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'x.md'), 'x\n');
      await toolOf(req, 'finish').run({ summary: 'Changed x.' });
      req.onText('Changed x.\n\n> [!NEXT]\n> - Merge it\n> - Add a test');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(app.store.data.messages.filter((m) => m.taskId === t.id && m.role === 'assistant').at(-1)!.text).toBe('Changed x.');
    expect(labels(t.id)).toEqual(['Open a pull request', 'Add a test']);
  });

  it('keeps one checked idea on the main chat’s last reply, until you write', async () => {
    const p = await project();
    engine.leadScript = async (req) => {
      req.onText('Three tasks are open.\n\n> [!NEXT]\n> - Merge #7\n> - Tidy the old branches\n> - Something else');
      return { sessionId: 'l1' };
    };
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'what is open?' });
    await app.orch.idle();
    const reply = () => app.store.data.messages.find((m) => !m.taskId && m.role === 'assistant')!;
    expect(reply()).toMatchObject({ text: 'Three tasks are open.', next: [{ label: 'Tidy the old branches' }] });
    engine.leadScript = async (req) => {
      expect(reply().next).toBeUndefined();
      req.onText('Done.');
      return { sessionId: 'l1' };
    };
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Tidy the old branches' });
    await app.orch.idle();
    expect(app.store.data.messages.some((m) => m.next)).toBe(false);
  });

  it('offers a pull request or a local merge when the agent has no idea', async () => {
    const p = await project();
    finishWith(undefined);
    expect((await task(p.id)).nextSteps).toEqual([{ label: 'Open a pull request', line: 'Pushes the branch and opens one for review.', recommended: true }]);

    fs.rmSync(path.join(tmp, 'app'), { recursive: true, force: true });
    const q = await project('local');
    finishWith([{ label: 'Open a pull request' }]);
    expect((await task(q.id)).nextSteps).toEqual([{ label: 'Merge into main', line: "Merges it into your folder's branch.", recommended: true }]);
  });

  it('offers no pull request or merge for a task with nothing to ship', async () => {
    const p = await project();
    // Changed nothing (installed the app on the phone, say), and said a step was left: no Next card.
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Installed it on the phone.', incomplete: 'The phone was locked for the last check.' });
      return { sessionId: 's1' };
    };
    let t = await task(p.id);
    expect(t.hasChanges).toBe(false);
    expect(t.nextSteps).toBeUndefined();
    // Changed a file but said nothing_to_merge, with steps that only read like a pull request or a merge.
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'README.md'), 'signing team\n');
      await toolOf(req, 'finish').run({ summary: 'Installed it.', nothing_to_merge: true, next_steps: [{ label: 'Open a pull request', action: 'other' }, { label: 'Merge it into main' }, { label: 'Run the tests', action: 'other' }] });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'install it again' });
    await app.orch.idle();
    t = app.store.task(t.id);
    expect(labels(t.id)).toEqual(['Run the tests', 'Mark it done']);
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'README.md'), 'again\n');
      await toolOf(req, 'finish').run({ summary: 'Installed it.', nothing_to_merge: true });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'and once more' });
    await app.orch.idle();
    expect(labels(t.id)).toEqual(['Mark it done']);
  });

  it('offers no pull request when the brief says no PR, even with changes on a GitHub repo', async () => {
    const p = await project();
    finishWith([{ label: 'Open a pull request', action: 'open_pr' }, { label: 'Run the tests', action: 'other' }]);
    let t = await task(p.id, 'Branch housekeeping. Open no PR.');
    expect(t.hasChanges).toBe(true);
    expect(t.nextSteps).toEqual([{ label: 'Run the tests', recommended: true }]);
    // No steps from the agent: the app adds no "Open a pull request" of its own either.
    finishWith(undefined);
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'one more branch' });
    await app.orch.idle();
    t = app.store.task(t.id);
    expect(t.nextSteps).toBeUndefined();
    // The owner changes their mind: the latest word wins.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Actually, open a PR for it' });
    await app.orch.idle();
    expect(app.store.task(t.id).nextSteps?.[0].label).toBe('Open a pull request');
  });

  it('offers no pull request when the branch only has what main already has', async () => {
    const p = await project();
    // Your local main is behind the remote one the task started from (a reopened task starts from origin/main).
    const a = path.join(tmp, 'app');
    fs.writeFileSync(path.join(a, 'later.md'), 'merged on GitHub\n');
    g(a, 'add', '.');
    g(a, 'commit', '-q', '-m', 'merged elsewhere');
    g(a, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    g(a, 'reset', '-q', '--hard', 'HEAD~1');
    engine.script = async (req) => {
      // Started from origin's main, as a reopened task does.
      const w = app.store.data.tasks.at(-1)!.worktrees[0];
      g(path.join(req.cwd, 'app'), 'reset', '-q', '--hard', 'origin/main');
      w.baseCommit = g(a, 'rev-parse', 'origin/main');
      await toolOf(req, 'finish').run({ summary: 'Deleted old branches.', next_steps: [{ label: 'Open a pull request', action: 'open_pr' }] });
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Tidy branches');
    const done = app.store.task(t.id);
    expect(done.hasChanges).toBe(false);
    expect(done.nextSteps).toBeUndefined();
  });

  it('drops merge when there is nothing to merge', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Wrote it up.', next_steps: [{ label: 'Merge it', action: 'merge' }, { label: 'Make it shorter', action: 'other' }] });
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    expect(t.nextSteps).toEqual([{ label: 'Make it shorter', recommended: true }]);
  });

  it('lets a task merge its own pull request when the owner says so, and tells it how in the prompt', async () => {
    const p = await project();
    const t = await task(p.id);
    const req = taskTurns()[0];
    expect(req.system).toContain('next_steps');
    expect(req.system).toContain('update_checklist');
    const said = await text(toolOf(req, 'merge').run(PR_DESC));
    expect(said).toContain('Merged https://github.com/me/app/pull/7.');
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
  });
});

describe("waiting on the owner's pick", { timeout: 20_000 }, () => {
  const CHOICE = 'Two ways.\n\n> [!CHOOSE] Which layout?\n> - A · List: One row each.\n> - B · Grid: Cards. (recommended)';

  it('stays Needs you, not Resolved, when a turn ends on a choice, and builds after the pick', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText(CHOICE);
      return { sessionId: 's1' };
    };
    let t = await task(p.id, 'Mock the drawer first, wait for my pick');
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(t.question).toBeUndefined();
    expect(t.readyAt).toBeUndefined();
    expect(t.nextSteps).toBeUndefined();
    expect(app.store.project(p.id).pending.some((x) => x.includes("waits for the owner's pick: Which layout?"))).toBe(true);
    const { thingsOf } = await import('../src/server/notify');
    expect(thingsOf(await state(), new Map()).some((x) => x.kind === 'needs' && x.taskId === t.id && x.body === 'Needs you: Which layout?')).toBe(true);
    // The pick (a tap on the choice card sends its text) goes to the task, which builds it in the same session.
    engine.script = async (req) => {
      expect(req.sessionId).toBe('s1');
      expect(req.prompt).toContain('B · Grid');
      await toolOf(req, 'finish').run({ summary: 'Built the grid.' });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'B · Grid' });
    await settle();
    t = app.store.task(t.id);
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
  });

  it('shows working from the moment you write while its turn is still ending, and does not go back to Needs you', async () => {
    const p = await project('none');
    let release!: () => void;
    const ending = new Promise<void>((r) => (release = r));
    engine.script = async (req) => {
      if (!req.sessionId) {
        req.onText(CHOICE);
        await ending; // The engine still closing after its last text, when you already see the choice.
        return { sessionId: 's1' };
      }
      expect(req.prompt).toContain('the name gets too long');
      req.onText('Shortened the names.');
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Fix the login button', brief: 'Mock the drawer first' });
    await new Promise((r) => setTimeout(r, 50));
    // What the chat would show after each change: once your message is in, it never sits there without the working row.
    const after: string[] = [];
    app.store.onChange(() => {
      const x = app.store.task(t.id);
      const msgs = app.store.data.messages.filter((m: Message) => m.taskId === t.id);
      if (msgs.some((m: Message) => m.role === 'user')) after.push(`${x.status} ${x.busy ? 'busy' : 'idle'}`);
    });
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Nice, but the name gets too long' });
    expect(app.store.task(t.id)).toMatchObject({ status: 'working', busy: true });
    release();
    await app.orch.idle();
    // Busy and Working throughout, until your turn ends; only your turn decides how (a plain answer, so Ready, settled as finished).
    const end = after.findIndex((x) => x.endsWith('idle'));
    expect(end).toBeGreaterThan(0);
    expect(after.slice(0, end).filter((x) => x !== 'working busy')).toEqual([]);
    expect(after.slice(end).filter((x) => x !== 'ready idle')).toEqual([]);
    expect(app.store.task(t.id).settled?.kind).toBe('finished');
    // The lead isn't told it waits on your pick: you already answered.
    expect(app.store.project(p.id).pending.some((x) => x.includes("waits for the owner's pick"))).toBe(false);
  });

  it('stays Needs you when it calls finish with waiting_on_owner, even with nothing_to_merge', async () => {
    const p = await project('local');
    engine.script = async (req) => {
      await toolOf(req, 'show_artifact').run({ title: 'Drawer mock', content: '<p>mock</p>' });
      const said = await text(toolOf(req, 'finish').run({ summary: 'Which drawer do you want?', nothing_to_merge: true, waiting_on_owner: true }));
      expect(said).toMatch(/^Waiting: the task shows Needs you/);
      req.onText('Here is the mock. Which drawer do you want?');
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Mock the drawer first');
    expect(t).toMatchObject({ status: 'needs', line: 'Which drawer do you want?' });
    expect(t.readyAt).toBeUndefined();
    // The card's ask line is the question it waits on.
    const { askOf } = await import('../src/shared/task-meta');
    expect(askOf(t)).toBe('Which drawer do you want?');
  });

  it('waits on the owner, with no Next card, when it ends on a choice after calling finish', async () => {
    const p = await project();
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'x.md'), 'x\n');
      await toolOf(req, 'finish').run({ summary: 'Deleted the merged ones.', next_steps: [{ label: 'Open a pull request', action: 'open_pr' }] });
      req.onText('Deleted the merged branches. ' + CHOICE);
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(t.nextSteps).toBeUndefined();
  });

  it('sends it back for the options when it waits on you with nothing to pick from', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      if (taskTurns().length === 1) {
        // The options went into the finish summary, which the owner never sees.
        const said = await text(toolOf(req, 'finish').run({ summary: 'A: clean cut. B: keep old items.', waiting_on_owner: true }));
        expect(said).toContain('The owner has NOT seen any options yet');
        req.onText("I've sent the options above. I'll start building once you pick one.");
      } else {
        expect(req.prompt).toMatch(/^\[no options shown\]/);
        req.onText(CHOICE);
      }
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?', busy: false });
    const msgs = app.store.data.messages.filter((m: Message) => m.taskId === t.id);
    expect(msgs.filter((m: Message) => m.role === 'assistant').pop()!.text).toBe(CHOICE);
    expect(msgs.some((m: Message) => m.role === 'system' && m.text.includes('asked it to send them'))).toBe(true);
  });

  it('sends it back only once, and keeps waiting on you when it asks in words', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      if (taskTurns().length === 1) await toolOf(req, 'finish').run({ summary: 'Waiting.', waiting_on_owner: true });
      req.onText(taskTurns().length === 1 ? 'Pick one of the options above.' : 'Tell me which drawer you want.');
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t).toMatchObject({ status: 'needs', line: 'Tell me which drawer you want.' });
    expect(t.readyAt).toBeUndefined();
  });

  it('sends it back when it says "once you pick one" with no options and no finish', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText(taskTurns().length === 1 ? "I'll start building once you pick one." : CHOICE);
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
  });

  it('keeps the choice card in the last reply when the agent writes more after it', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText(CHOICE);
      req.onStep('Wrapped up', 'mcp__surfers__finish');
      const said = await text(toolOf(req, 'finish').run({ summary: 'Options sent.', waiting_on_owner: true }));
      expect(said).toContain('Your choice card is already in the chat');
      req.onText("I've sent the options above. I'll start building once you pick one.");
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(1);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    const said = app.store.data.messages.filter((m: Message) => m.taskId === t.id && m.role === 'assistant');
    expect(said).toHaveLength(1);
    expect(said[0].text).toBe(CHOICE + "\n\nI've sent the options above. I'll start building once you pick one.");
    // The card is still open: nothing was said after the reply that holds it.
    const { choiceState } = await import('../src/ui/reply-format');
    expect(choiceState(app.store.data.messages.filter((m: Message) => m.taskId === t.id), said[0].id)).toEqual({ kind: 'open' });
  });

  it('asks you itself when the task, sent back once, still shows nothing to answer', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'A: clean cut. B: keep old items.', waiting_on_owner: true });
      req.onText('The options are above.');
      return { sessionId: 's1' };
    };
    let t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t.status).toBe('needs');
    expect(t.question).toMatchObject({ kind: 'error', text: 'It is waiting on you, but showed no options. It said: A: clean cut. B: keep old items.', options: ['Ask again'] });
    // Ask again sends it back for them once more.
    engine.script = async (req) => {
      expect(req.prompt).toMatch(/^\[no options shown\]/);
      req.onText(CHOICE);
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question!.id, answer: 'Ask again' });
    await settle();
    t = app.store.task(t.id);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(t.question).toBeUndefined();
  });

  it('notifies you when it waits on a question asked in words', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Which drawer do you want?', waiting_on_owner: true });
      req.onText('Here is the mock. Which drawer do you want?');
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Mock it first');
    expect(taskTurns()).toHaveLength(1);
    const { thingsOf } = await import('../src/server/notify');
    expect(thingsOf(await state(), new Map()).some((x) => x.kind === 'needs' && x.taskId === t.id && x.body === 'Needs you: Which drawer do you want?')).toBe(true);
  });

  it('does not send back a finished reply that only mentions options, and stays Ready when there was nothing to pick', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText('Added a theme dropdown so users can pick one of three themes. The options described above are documented.');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(taskTurns()).toHaveLength(1);
    expect(t.status).not.toBe('needs');
    // Sent back by mistake, a reply with no question goes on to its normal end instead of Needs you.
    const q = await project('none');
    engine.reqs.length = 0;
    engine.script = async (req) => {
      req.onText(taskTurns().length === 1 ? 'Built it.\n\nLet me know which you prefer.' : 'There is nothing to pick. The work is done.');
      return { sessionId: 's2' };
    };
    const u = await task(q.id);
    expect(taskTurns()).toHaveLength(2);
    expect(u.status).not.toBe('needs');
  });

  it('leaves a card the agent worked past as history, and uses a card with only notes after it', async () => {
    const p = await project('none');
    // It showed a card, decided itself, built and finished: Ready (settled as finished), not Needs you.
    engine.script = async (req) => {
      req.onText(CHOICE);
      req.onStep('Edited drawer.tsx', 'Edit');
      await toolOf(req, 'finish').run({ summary: 'Went with the grid.' });
      req.onText('Went with the grid and built it.');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    expect(app.store.data.messages.filter((m: Message) => m.taskId === t.id && m.role === 'assistant')).toHaveLength(2);
    // A card, a note, a tool, then finish waiting with no closing text: the card is the question; nobody is sent back.
    const q = await project('none');
    engine.reqs.length = 0;
    engine.script = async (req) => {
      req.onText(CHOICE);
      req.onStep('Showed the mock', 'mcp__surfers__show_artifact');
      req.onText('Saved the mock.');
      req.onStep('Updated the list', 'mcp__surfers__update_checklist');
      await toolOf(req, 'finish').run({ summary: 'Mock shown.', waiting_on_owner: true });
      return { sessionId: 's2' };
    };
    const u = await task(q.id, 'Mock it first');
    expect(taskTurns()).toHaveLength(1);
    expect(u).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(u.question).toBeUndefined();
  });

  it('is Needs you with Continue, not Ready, when a turn stops without finishing or a reply', async () => {
    const p = await project();
    // The agent ran one command and its plan ran out, without saying so: no finish, no closing reply.
    engine.script = async (req) => {
      req.onStep('Ran git branch -D old', 'Bash');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t.status).toBe('needs');
    expect(t.question).toMatchObject({ kind: 'error', text: 'It stopped without finishing or saying what it did.', options: ['Continue'] });
    expect(t.readyAt).toBeUndefined();
    expect(t.nextSteps).toBeUndefined();
    // Continue picks up in the same session.
    engine.script = async (req) => {
      expect(req.prompt).toContain('Continue where you stopped');
      await toolOf(req, 'finish').run({ summary: 'Done.' });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question!.id, answer: 'Continue' });
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
  });

  it('keeps an open form as the question when a turn ends on it', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'ask_form').run({
        title: 'Drawer',
        sections: [
          {
            title: 'Look',
            questions: [
              { id: 'size', label: 'How wide?', type: 'text' },
              { id: 'side', label: 'Which side?', type: 'text' },
              { id: 'pin', label: 'Keep pinned?', type: 'yesno' },
            ],
          },
        ],
      });
      req.onText(CHOICE);
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t.status).toBe('needs');
    expect(t.question?.kind).toBe('form');
  });

  it('gives tasks the tools and rules for plan or mock first: show_artifact, ask_form and the choose block', async () => {
    const p = await project('local');
    const t = await task(p.id, 'Mock first: the drawer');
    const req = taskTurns()[0];
    for (const n of ['show_artifact', 'ask_form', 'ask_user', 'finish']) expect(req.tools.some((x) => x.name === n)).toBe(true);
    expect(req.system).toContain('plan, design or mock first');
    expect(req.system).toContain('Do not build and do not call finish before the owner answers');
    expect(req.system).toContain('> [!CHOOSE]');
    expect(req.system).toContain('you are not waiting on their pick');
    // The fake engine shows the mock, ends on a choice and waits; the owner's pick builds it.
    expect(app.store.task(t.id).status).toBe('needs');
    const msgs = (await state()).messages.filter((m: Message) => m.taskId === t.id);
    expect(msgs.some((m: Message) => m.role === 'artifact')).toBe(true);
    expect(msgs.some((m: Message) => m.role === 'assistant' && m.text.includes('[!CHOOSE]'))).toBe(true);
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'B and C · Close at the top and keep the chat' });
    await app.orch.idle();
    expect(app.store.task(t.id).status).toBe('ready');
  });
});

describe('where the Next card sits', () => {
  const t = (over: Partial<Task> = {}) => ({ status: 'ready', busy: false, readyAt: 100, nextSteps: [{ label: 'Merge PR #7', recommended: true }, { label: 'Take screenshots' }], ...over }) as Task;
  const m = (id: string, role: Message['role'], text: string, at: number) => ({ id, role, text, at });

  it('goes under the last reply, and is gone while the task works or asks', () => {
    const msgs = [m('a', 'assistant', 'Working on it', 50), m('b', 'assistant', 'Done, ready to merge.', 101), m('c', 'system', 'Pull request opened.', 102)];
    expect(nextCardPlace(t(), msgs)).toEqual({ replyId: 'b' });
    expect(nextCardPlace(t({ status: 'working', busy: true }), msgs)).toBeNull();
    expect(nextCardPlace(t({ question: { id: 'q', text: 'Which?' } as Task['question'] }), msgs)).toBeNull();
  });

  it('is left out with no steps, and sits at the end with no reply', () => {
    expect(nextCardPlace(t({ nextSteps: undefined }), [])).toBeNull();
    expect(nextCardPlace(t(), [])).toEqual({ replyId: '' });
  });
});

describe('reopening a Done task', { timeout: 20_000 }, () => {
  it('carries on the same branch when its work was not merged', async () => {
    const p = await project('local');
    const t = await task(p.id);
    const branch = t.branch;
    const lead = await app.orch.closeTask(t.id, 'Not needed any more.');
    expect(lead).toContain('Closed');
    await settle();
    let now = app.store.task(t.id);
    expect(now).toMatchObject({ status: 'done', line: 'Closed: not needed any more.' });
    expect(now.worktrees[0].removed).toBe(true);
    expect(g(path.join(tmp, 'app'), 'branch', '--list', branch)).toContain(branch);

    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Also fix the logout button' });
    // Busy at once, while its copy is made again, so the chat shows it working.
    expect(app.store.task(t.id)).toMatchObject({ status: 'working', line: 'Reopened.', busy: true });
    await app.orch.idle();
    now = app.store.task(t.id);
    expect(now.status).toBe('ready');
    expect(now.worktrees[0]).toMatchObject({ removed: false, merged: false, branch });
    expect(fs.existsSync(now.worktrees[0].path)).toBe(true);
    expect(g(now.worktrees[0].path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    const msgs = (await state()).messages.filter((m: Message) => m.taskId === t.id);
    expect(msgs.filter((m: Message) => m.role === 'system').map((m: Message) => m.text)).toContain('Reopened');
    const turn = taskTurns().at(-1)!;
    expect(turn.prompt).toContain(`on your branch ${branch} as you left it`);
    expect(turn.prompt).toMatch(/Also fix the logout button$/);
    // The same session carries on, with a recap only for engines that can't open it.
    expect(turn.sessionId).toBe(taskTurns()[0].sessionId || app.store.task(t.id).sessionId);
    expect(turn.fallback).toContain('Brief: Fix the login button');
    expect(turn.fallback).toContain('- [x] Check the result');
  });

  it('starts a new branch from the latest base when you write to it after its work was merged, and says so', async () => {
    const p = await project('local');
    const a = path.join(tmp, 'app');
    const t = await task(p.id);
    const branch = t.branch;
    await api('POST', `/api/tasks/${t.id}/merge`);
    await settle();
    expect(g(a, 'branch', '--list', branch)).toBe('');

    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Add a test for it' });
    await app.orch.idle();
    const now = app.store.task(t.id);
    expect(now.worktrees[0].branch).toBe(branch + '-2');
    expect(now.branch).toBe(branch);
    // The new copy starts from main, which has the merged work.
    expect(fs.readFileSync(path.join(now.worktrees[0].path, 'FAKE_CHANGE.md'), 'utf8')).toContain('Fake change');
    const lines = (await state()).messages.filter((m: Message) => m.taskId === t.id && m.role === 'system').map((m: Message) => m.text);
    expect(lines).toContain(`Picked up again · new branch ${branch}-2 from main`);
    const turn = taskTurns().at(-1)!;
    expect(turn.prompt).toContain(`on a new branch ${branch}-2`);
    expect(turn.prompt).toContain('Your earlier work is already merged into main');
    expect(turn.system).toContain(`on branch ${branch}-2`);
    expect(now.status).toBe('ready');

    // Merged again and reopened again: -3.
    await api('POST', `/api/tasks/${t.id}/merge`);
    await settle();
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'One more' });
    await app.orch.idle();
    expect(app.store.task(t.id).worktrees[0].branch).toBe(branch + '-3');
  });

  it('stays open after you reopen it, even when you only asked something, until you mark it done', async () => {
    const p = await project('local');
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/merge`);
    await settle();
    // Merged, it stays Ready (settled); you resolve it, then reopen it by writing.
    await api('POST', `/api/tasks/${t.id}/done`);
    await settle();
    expect(app.store.task(t.id).status).toBe('done');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'which file did you change?' });
    await settle();
    let now = app.store.task(t.id);
    expect(now.status).toBe('ready');
    expect(now.reopenedAt).toBeTypeOf('number');
    expect(now.nextSteps?.map((s) => s.label)).toContain('Mark it done');
    expect(taskTurns().at(-1)!.prompt).toContain('It stays open (Ready) until the owner says it is done');
    // A second question doesn't close it either.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'and why?' });
    await settle();
    expect(app.store.task(t.id).status).toBe('ready');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Mark it done' });
    await settle();
    now = app.store.task(t.id);
    expect(now.status).toBe('done');
    expect(now.reopenedAt).toBeUndefined();
  });

  it('is not closed again by the pull request that closed it before it was reopened', async () => {
    const p = await project();
    engine.script = async (req) => {
      if (/^\[The owner reopened/.test(req.prompt)) {
        await toolOf(req, 'finish').run({ summary: 'Answered.' });
        return { sessionId: 's1' };
      }
      return undefined;
    };
    const t = await task(p.id);
    await text(toolOf(taskTurns()[0], 'open_pr').run(PR_DESC));
    await text(toolOf(taskTurns()[0], 'merge').run(PR_DESC));
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
    await api('POST', `/api/tasks/${t.id}/done`);
    await settle();
    expect(app.store.task(t.id).status).toBe('done');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Does it handle empty names?' });
    await settle();
    expect(app.store.task(t.id).status).toBe('ready');
    // The PR poll looks at Ready tasks again: the old merged PR doesn't resolve it.
    await api('POST', '/api/prs/refresh');
    await settle();
    expect(app.store.task(t.id).status).toBe('ready');
  });

  it('reopens from the lead: message_task reaches a Done task, and the lead is told to use it', async () => {
    const p = await project('none');
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    await app.orch.resolveTask((await state()).tasks[0].id);
    const t = (await state()).tasks[0];
    expect(t.status).toBe('done');
    const lead = engine.reqs.find((r) => r.role === 'lead')!;
    expect(lead.system).toContain('send it to that task with message_task instead of starting a new one');
    expect(lead.system).toContain('Use close_task only when the owner asks');
    const said = await text(toolOf(lead, 'message_task').run({ task_id: t.id, text: 'Add the pricing page too' }));
    expect(said).toBe(`Sent. "${t.title}" was Resolved, so it reopened and picks up where it left off. Its card shows in the chat; name it by its title when you tell the owner.`);
    await app.orch.idle();
    // That turn started the task under the same message of yours: it already hangs there, so no second card.
    expect((await state()).messages.some((m: Message) => m.cardSent)).toBe(false);
    const msgs = (await state()).messages.filter((m: Message) => m.taskId === t.id);
    // Signed with the crew member's name, as the Mac calls it, not "the lead".
    expect(msgs.some((m: Message) => m.role === 'user' && m.text === `From ${p.name}: Add the pricing page too`)).toBe(true);
    expect(msgs.some((m: Message) => /^From the lead:/.test(m.text))).toBe(false);
    expect(msgs.some((m: Message) => m.role === 'system' && m.text === 'Reopened')).toBe(true);
    expect(taskTurns().at(-1)!.prompt).toContain('Add the pricing page too');
  });

  it('leaves a tagged card under your message when the lead reopens or messages a task', async () => {
    const p = await project('none');
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    const t = (await state()).tasks[0];
    await app.orch.resolveTask(t.id);
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'the feature needs a pricing page' });
    await app.orch.idle();
    const ask = (await state()).messages.find((m: Message) => m.role === 'user' && m.text === 'the feature needs a pricing page')!;
    const lead = engine.reqs.filter((r) => r.role === 'lead').at(-1)!;
    await text(toolOf(lead, 'message_task').run({ task_id: t.id, text: 'Add the pricing page' }));
    // Twice in the same turn: still one card.
    expect(await text(toolOf(lead, 'message_task').run({ task_id: t.id, text: 'And a FAQ' }))).toBe('Sent.');
    const cards = (await state()).messages.filter((m: Message) => m.role === 'card' && m.cardSent);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ cardTaskId: t.id, cardSent: 'reopened', cardFrom: ask.id });
    const s = await state();
    const out = botThreads(s.messages.filter((m: Message) => m.projectId === p.id && !m.taskId), s.tasks);
    expect(out.under.get(ask.id)?.map((x: Task) => x.id)).toEqual([t.id]);
    expect(out.sent.get(sentKey(ask.id, t.id))).toBe('reopened');
  });

  it('reopens through the phone message endpoint the same way, and waits Ready with your change', async () => {
    const p = await project('none');
    const t0 = await task(p.id);
    await app.orch.resolveTask(t0.id);
    const t = app.store.task(t0.id);
    expect(t.status).toBe('done');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Add a summary at the top' });
    expect(app.store.task(t.id).status).toBe('working');
    await app.orch.idle();
    expect(app.store.task(t.id).status).toBe('ready');
  });
});

describe('close_task', { timeout: 20_000 }, () => {
  it('closes a task when the owner asks the lead, stopping it if it is working', async () => {
    const p = await project('local');
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it, but ask me first' });
    for (let i = 0; i < 60 && (await state()).tasks[0]?.status !== 'needs'; i++) await new Promise((r) => setTimeout(r, 50));
    const t = (await state()).tasks[0];
    expect(t.status).toBe('needs');
    const lead = engine.reqs.find((r) => r.role === 'lead')!;
    const said = await text(toolOf(lead, 'close_task').run({ task_id: t.id, reason: 'The owner dropped it' }));
    expect(said).toBe(`Closed "${t.title}". Its branch stays, and messaging it reopens it.`);
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'done', line: 'Closed: the owner dropped it.', busy: false });
    expect(await text(toolOf(lead, 'close_task').run({ task_id: t.id, reason: 'again' }))).toBe('That task is already done.');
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

describe('settled tasks', { timeout: 20_000 }, () => {
  /** A task on GitHub whose pull request #7 was merged on the host. */
  async function mergedTask() {
    const p = await project();
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    pr7 = { merged: true, state: 'closed' };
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
