import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { riskyCommand } from '../src/server/safe-commands';
import { prRule } from '../src/server/prompts';
import type { Task } from '../src/shared/types';
import { PR_DESC } from './pr-desc';

/** The fake engine, keeping every turn it was asked to run so a test can look at its tools and prompt. */
class SpyEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    return super.run(req);
  }
}

function repo(dir: string, remote: string) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  g('remote', 'add', 'origin', remote);
  return dir;
}

const text = async (p: Promise<string | { text: string }>) => {
  const r = await p;
  return typeof r === 'string' ? r : r.text;
};

let tmp: string;
let engine: SpyEngine;
let opened: number;
let merges: { url: string; body: any }[];
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;
let bare: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-pr-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  // A bare repo stands in for GitHub's git side; its API is faked.
  bare = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  opened = 0;
  merges = [];
  const fake: typeof fetch = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.endsWith('/user')) return ok({ login: 'me' });
    if (u.endsWith('/pulls') && init?.method === 'POST') {
      opened++;
      return ok({ number: 7, html_url: 'https://github.com/me/app/pull/7', head: { sha: 'abc' } });
    }
    if (u.endsWith('/pulls/7/merge') && init?.method === 'PUT') {
      merges.push({ url: u, body: JSON.parse(String(init.body)) });
      return ok({ merged: true });
    }
    if (u.includes('/pulls')) return ok([]);
    return new Response('{}', { status: 404 });
  }) as never;
  engine = new SpyEngine();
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
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function project(name = 'P') {
  const a = repo(path.join(tmp, name.toLowerCase()), 'git@github.com:me/app.git');
  execFileSync('git', ['remote', 'set-url', '--push', 'origin', bare], { cwd: a });
  return api('POST', '/api/projects', { name, folders: [a] });
}

const turns = (role: 'lead' | 'task') => engine.reqs.filter((r) => r.role === role);
const toolOf = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name);

describe('agents open pull requests when asked', () => {
  it('gives a task without a workflow open_pr, and tells it when to use it', async () => {
    const p = await project();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const t = turns('task')[0];
    expect(toolOf(t, 'open_pr')).toBeDefined();
    expect(toolOf(t, 'finish_step')).toBeUndefined();
    expect(toolOf(t, 'merge')).toBeDefined();
    expect(t.system).toContain('Whenever the owner or your brief asks for it, open a pull request with open_pr, or merge with merge');
    expect(t.system).toContain("don't ask the owner to press a button");
    expect(t.system).not.toMatch(/Do not push, open pull requests or merge/);
  });

  it('opens the pull request from the task itself, and a second call says it is already open', async () => {
    const p = await project();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const task = (await api('GET', '/api/state')).tasks[0];
    const tool = toolOf(turns('task')[0], 'open_pr')!;
    expect(await text(tool.run(PR_DESC))).toBe('Opened: https://github.com/me/app/pull/7.');
    let s = await api('GET', '/api/state');
    expect(s.tasks[0].line).toBe('Pull request opened.');
    expect(s.prs).toHaveLength(1);
    expect(s.prs[0]).toMatchObject({ taskId: task.id, number: 7, state: 'open' });
    expect(s.messages.some((m: any) => m.taskId === task.id && m.text === 'Pull request opened.')).toBe(true);
    expect(execFileSync('git', ['branch', '--list'], { cwd: bare }).toString()).toContain(task.branch);

    const again = await text(tool.run({}));
    expect(again).toContain('already open');
    expect(again).toContain('Pushed the latest work to https://github.com/me/app/pull/7');
    s = await api('GET', '/api/state');
    expect(s.prs).toHaveLength(1);
    expect(opened).toBe(1);
  });

  it('lets the lead open a pull request for one of its tasks, like the Review button', async () => {
    const p = await project();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const task = (await api('GET', '/api/state')).tasks[0];
    const lead = turns('lead')[0];
    expect(lead.system).toContain('call open_task_pr with its id');
    const tool = toolOf(lead, 'open_task_pr')!;
    expect(tool).toBeDefined();
    expect(await text(tool.run({ ...PR_DESC, task_id: task.id }))).toBe('Opened: https://github.com/me/app/pull/7.');
    expect((await api('GET', '/api/state')).tasks[0].line).toBe('Pull request opened.');
    expect(await text(tool.run({ task_id: task.id }))).toContain('already open');
    expect(opened).toBe(1);

    // Another project's lead can't open it.
    const q = await project('Q');
    await api('POST', `/api/projects/${q.id}/messages`, { text: 'hello' });
    await app.orch.idle();
    const other = turns('lead').find((r) => r.system.includes('"Q"'))!;
    await expect(toolOf(other, 'open_task_pr')!.run({ ...PR_DESC, task_id: task.id })).rejects.toThrow(/another project/);
  });

  it('keeps open_pr and the workflow wording for a task that follows a workflow', async () => {
    await api('POST', '/api/workflows', { name: 'Ship', steps: [{ title: 'Work on it' }, { title: 'Open a PR', proof: { link: true } }] });
    const p = await project();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const t = turns('task')[0];
    expect(toolOf(t, 'open_pr')).toBeDefined();
    expect(toolOf(t, 'finish_step')).toBeDefined();
    expect(t.system).toContain("Whenever the owner, your brief or a step of the owner's workflow asks for it");
  });
});

describe('the pull request rule', () => {
  const task = (extra: Partial<Task> = {}) => ({ workflow: undefined, ...extra }) as Task;
  const copy = { inPlace: false } as Task['worktrees'][number];
  it('says when, and leaves it out for a task without a repo', () => {
    expect(prRule(task(), [copy])).toContain('Use these rather than git push or gh');
    expect(prRule(task(), [{ ...copy, inPlace: true }])).toContain("You work in the owner's own folder");
    expect(prRule(task(), [])).toBe('');
  });
});

describe('agents merge when asked', () => {
  it('merges the task\'s pull request from the task itself, opening it first, and the task settles as merged', async () => {
    const p = await project();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const said = await text(toolOf(turns('task')[0], 'merge')!.run(PR_DESC));
    expect(said).toContain('Opened https://github.com/me/app/pull/7.');
    expect(said).toContain('Merged https://github.com/me/app/pull/7.');
    expect(merges).toEqual([{ url: expect.stringContaining('/repos/me/app/pulls/7/merge'), body: { merge_method: 'squash' } }]);
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    expect(s.prs[0].state).toBe('merged');
    expect(s.tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
    expect(s.tasks[0].line).toBe('Merged on github.');
  });

  it('lets the lead merge a task with the method the owner asked for', async () => {
    const p = await project();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const task = (await api('GET', '/api/state')).tasks[0];
    const lead = turns('lead')[0];
    expect(lead.system).toContain('call merge_task');
    await text(toolOf(lead, 'open_task_pr')!.run({ ...PR_DESC, task_id: task.id }));
    const said = await text(toolOf(lead, 'merge_task')!.run({ ...PR_DESC, task_id: task.id, method: 'merge' }));
    expect(said).toBe('Merged https://github.com/me/app/pull/7.');
    expect(merges[0].body).toEqual({ merge_method: 'merge' });
    expect(opened).toBe(1);
    expect((await api('GET', '/api/state')).tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
  });

  it("says why when the host won't merge, and leaves the task open", async () => {
    const p = await project();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const task = (await api('GET', '/api/state')).tasks[0];
    const real = app.orch.gh!;
    app.orch.gh = async (args, input) =>
      args[4]?.endsWith('/merge') ? { code: 1, stdout: 'HTTP/2.0 405 X\n\n' + JSON.stringify({ message: 'Required status check "test" is failing.' }) } : real(args, input);
    const said = await text(toolOf(turns('lead')[0], 'merge_task')!.run({ ...PR_DESC, task_id: task.id }));
    expect(said).toContain("Couldn't merge https://github.com/me/app/pull/7: 405 Required status check");
    expect((await api('GET', '/api/state')).tasks[0].status).not.toBe('done');
  });

  it('merges a repo without a remote into your folder, like Merge here', async () => {
    const a = path.join(tmp, 'local');
    fs.mkdirSync(a);
    const g = (...x: string[]) => execFileSync('git', x, { cwd: a });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(a, 'README.md'), '# r\n');
    g('add', '.');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    const p = await api('POST', '/api/projects', { name: 'L', folders: [a] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const task = (await api('GET', '/api/state')).tasks[0];
    const said = await text(toolOf(turns('lead')[0], 'merge_task')!.run({ ...PR_DESC, task_id: task.id }));
    expect(said).toBe("Merged local into the owner's folder.");
    expect(fs.existsSync(path.join(a, 'FAKE_CHANGE.md'))).toBe(true);
    expect((await api('GET', '/api/state')).tasks[0]).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged here.' });
  });
});

describe('commands that cannot be undone', () => {
  it('asks only for those', () => {
    for (const c of ['git push --force origin feature/x', 'git push -f', 'git push --force-with-lease', 'git push origin +feature/x', 'git push origin --delete feature/x', 'git push origin :feature/x', 'git reset --hard HEAD~1', 'cd app && git clean -fd', 'git branch -D feature/x', 'git filter-branch --tree-filter x', 'git stash clear', 'gh repo delete me/app --yes', 'rm -rf /Users/me/app', 'rm -rf ~/work', 'rm -r ../other', 'sudo rm -rf .'])
      expect(riskyCommand(c), c).toBeDefined();
    for (const c of ['git push -u origin feature/x', 'git push origin main', 'git push', 'git push --all', 'git reset HEAD~1', 'git clean -n', 'git branch -d feature/x', 'rm -rf node_modules dist', 'rm file.txt', 'npm test', 'gh pr merge 7 --squash', 'git status && ls'])
      expect(riskyCommand(c), c).toBeUndefined();
    expect(riskyCommand('git push -f')).toMatch(/^Force push\?/);
  });
});

