import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { branchesMadeBy, branchSlug, guessType, pickBranch, validBranch } from '../src/server/branches';
import { guessSetup, copyInto } from '../src/server/worktree-setup';

// Skipped on Windows for now: the ask-first rules only know Mac paths so far.
const WIN = process.platform === 'win32';

function repo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# ' + path.basename(dir) + '\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
}
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString().trim();

let tmp: string;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-wt-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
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

async function start(projectId: string, spec: Record<string, unknown>) {
  const t = await app.orch.startTask(app.store.project(projectId), { brief: 'do it', ...spec } as any);
  await app.orch.idle();
  return app.store.task(t.id);
}

describe('branch names', () => {
  it('are always type/slug', () => {
    expect(branchSlug('Fix the login button', 'fix')).toBe('login-button');
    expect(branchSlug('Show branch name in Review on the task page and more words here', 'feature')).toBe('show-branch-name-review-task-page-more');
    expect(guessType('Fix the login button')).toBe('fix');
    expect(guessType('Show branch in Review')).toBe('feature');
    expect(pickBranch('fix', 'Fix login', (n) => n === 'fix/login')).toBe('fix/login-2');
    expect(validBranch('fix/login-button')).toBe(true);
    expect(validBranch('ao/login-8e5a')).toBe(false);
    expect(validBranch('login')).toBe(false);
    expect(validBranch('Fix/Login')).toBe(false);
  });

  it('finds the branches a shell command makes', () => {
    expect(branchesMadeBy('git checkout -b wip')).toEqual(['wip']);
    expect(branchesMadeBy('cd x && git switch -c fix/ok')).toEqual(['fix/ok']);
    expect(branchesMadeBy('git branch temp')).toEqual(['temp']);
    expect(branchesMadeBy('git branch -m better')).toEqual(['better']);
    expect(branchesMadeBy('git branch -D old')).toEqual([]);
    expect(branchesMadeBy('git branch --show-current')).toEqual([]);
    expect(branchesMadeBy('git -C app worktree add -b spike ../x')).toEqual(['spike']);
    expect(branchesMadeBy('git push origin HEAD:release')).toEqual(['release']);
    expect(branchesMadeBy('git status && git log')).toEqual([]);
  });
});

describe('setup guess', () => {
  it('guesses an install from lock files and copies env files in', () => {
    const r = path.join(tmp, 'r');
    fs.mkdirSync(path.join(r, 'app'), { recursive: true });
    fs.writeFileSync(path.join(r, 'app', 'package-lock.json'), '{}');
    expect(guessSetup(r)).toBe('(cd app && npm ci)');
    fs.writeFileSync(path.join(r, 'pnpm-lock.yaml'), '');
    expect(guessSetup(r)).toBe('pnpm install --frozen-lockfile && (cd app && npm ci)');
    fs.writeFileSync(path.join(r, 'app', '.env.local'), 'A=1');
    const dest = path.join(tmp, 'd');
    fs.mkdirSync(dest);
    expect(copyInto(r, dest, ['app/.env*', '../etc/passwd'])).toEqual(['app/.env.local']);
    expect(fs.readFileSync(path.join(dest, 'app', '.env.local'), 'utf8')).toBe('A=1');
  });
});

describe('task copies', () => {
  it('puts each copy in <repo>/.surfers/worktrees on a type/slug branch, hidden from git, with env files and setup', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    fs.writeFileSync(path.join(a, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(a, 'wip.txt'), 'not committed');
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    await api('PATCH', `/api/projects/${p.id}`, { setup: { [a]: 'echo set up > setup-ran.txt' } });
    const t = await start(p.id, { title: 'Fix the bus fallback' });
    expect(t.branch).toBe('fix/bus-fallback');
    const w = t.worktrees[0];
    expect(w.path).toBe(path.join(a, '.surfers', 'worktrees', 'fix-bus-fallback'));
    expect(w.leftOut).toEqual(['wip.txt']);
    expect(fs.readFileSync(path.join(w.path, '.env'), 'utf8')).toBe('SECRET=1');
    expect(t.setup?.[0]).toMatchObject({ folderName: 'kl-app', copied: ['.env'], command: 'echo set up > setup-ran.txt', ok: true });
    // Your folder doesn't see the copies as changes.
    expect(git(a, 'status', '--porcelain')).toBe('?? wip.txt');
    expect(fs.readFileSync(path.join(a, '.git', 'info', 'exclude'), 'utf8')).toContain('/.surfers/');
    // The task's folder points at the copy, and the agent worked there.
    expect(fs.realpathSync(path.join(t.dir, 'kl-app'))).toBe(fs.realpathSync(w.path));
    expect(fs.existsSync(path.join(w.path, 'FAKE_CHANGE.md'))).toBe(true);
    expect(fs.existsSync(path.join(a, 'FAKE_CHANGE.md'))).toBe(false);
  });

  it.skipIf(WIN)('blocks commands that touch your own folder or make a badly named branch', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const t = await start(p.id, { title: 'Add search', type: 'feature' });
    const rule = (command: string) => (app.orch as any).taskRule(t, 'Bash', { command });
    expect(rule(`cd ${a} && git checkout main`)?.decision).toBe('deny');
    expect(rule(`cat ${a}/README.md`)?.decision).toBe('deny');
    expect(rule(`cd ${t.worktrees[0].path} && git status`)?.decision).toBe('allow');
    expect(rule('git checkout -b wip')).toMatchObject({ decision: 'deny' });
    expect(rule('git checkout -b fix/typo')?.decision).not.toBe('deny');
    const write = (file: string) => (app.orch as any).taskRule(t, 'Write', { file_path: file });
    expect(write(path.join(t.dir, 'kl-app', 'x.ts'))?.decision).toBe('allow');
    expect(write(path.join(t.worktrees[0].path, 'x.ts'))?.decision).toBe('allow');
    expect(write(path.join(a, 'x.ts'))?.decision).toBe('deny');
  });

  it('removes the copy when a task is marked done, keeps the branch, and still shows its changes', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const t = await start(p.id, { title: 'Add search' });
    await api('POST', `/api/tasks/${t.id}/done`);
    // The copy goes in the background; Windows takes longer to let go of a folder.
    for (let i = 0; i < 50 && !app.store.task(t.id).worktrees[0].removed; i++) await new Promise((r) => setTimeout(r, 100));
    const after = app.store.task(t.id);
    expect(after.worktrees[0].removed).toBe(true);
    expect(fs.existsSync(after.worktrees[0].path)).toBe(false);
    expect(git(a, 'branch', '--list', 'feature/search')).toContain('feature/search');
    const rv = await api('GET', `/api/tasks/${t.id}/review`);
    expect(rv.repos[0].files.map((f: any) => f.path)).toEqual(['FAKE_CHANGE.md']);
    expect(rv.repos[0].removed).toBe(true);
  });

  it('merges into main without touching your folder when it is on another branch, then deletes the merged branch', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const t = await start(p.id, { title: 'Add search' });
    git(a, 'checkout', '-q', '-b', 'feature/mine');
    const rv = await api('GET', `/api/tasks/${t.id}/review`);
    expect(rv.repos[0]).toMatchObject({ branch: 'feature/search', yourBranch: 'feature/mine', yourChanges: 0 });
    await api('POST', `/api/tasks/${t.id}/merge`);
    expect(git(a, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/mine');
    expect(fs.existsSync(path.join(a, 'FAKE_CHANGE.md'))).toBe(false);
    expect(git(a, 'show', 'main:FAKE_CHANGE.md')).toContain('Fake change');
    expect(git(a, 'branch', '--list', 'feature/search')).toBe('');
    expect(git(a, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(app.store.task(t.id).line).toContain('your folder untouched');
  });

  it('refuses to merge into a folder on main with changes you have not committed', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const t = await start(p.id, { title: 'Add search' });
    fs.appendFileSync(path.join(a, 'README.md'), 'mine\n');
    await expect(api('POST', `/api/tasks/${t.id}/merge`)).rejects.toThrow(/haven't committed/);
  });

  it('flags two tasks that change the same file, and brings in newer changes from main', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const one = await start(p.id, { title: 'Add search', brief: 'search' });
    const two = await start(p.id, { title: 'Add filters', brief: 'filters' });
    expect(app.store.task(one.id).overlaps).toEqual([{ taskId: two.id, title: 'Add filters', files: ['FAKE_CHANGE.md'] }]);
    expect(app.store.task(two.id).overlaps?.[0].taskId).toBe(one.id);

    await api('POST', `/api/tasks/${one.id}/merge`);
    await new Promise((r) => setTimeout(r, 200));
    expect(app.store.task(two.id).overlaps).toBeUndefined();
    const rv = await api('GET', `/api/tasks/${two.id}/review`);
    expect(rv.repos[0]).toMatchObject({ behind: 2, behindOverlap: ['FAKE_CHANGE.md'] });
    // Both appended to the same new file, so bringing main in clashes and the task is asked to sort it out.
    const r = await api('POST', `/api/tasks/${two.id}/update-base`);
    expect(r.clashes).toEqual(['FAKE_CHANGE.md']);
    await app.orch.idle();
    const s = await api('GET', '/api/state');
    expect(s.messages.some((m: any) => m.taskId === two.id && /clash/.test(m.text))).toBe(true);
  });

  it('flags an overlap on a file past the first 300 a task changed (review)', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const one = await start(p.id, { title: 'Add search', brief: 'search' });
    // 305 files that sort before FAKE_CHANGE.md, so the stored list (300 names) leaves it out.
    for (let i = 0; i < 305; i++) fs.writeFileSync(path.join(one.worktrees[0].path, `A${String(i).padStart(3, '0')}.txt`), 'x');
    await api('POST', `/api/tasks/${one.id}/messages`, { text: 'more' });
    await app.orch.idle();
    expect(app.store.task(one.id).worktrees[0].changed).toHaveLength(300);
    const two = await start(p.id, { title: 'Add filters', brief: 'filters' });
    expect(app.store.task(two.id).overlaps).toEqual([{ taskId: one.id, title: 'Add search', files: ['FAKE_CHANGE.md'] }]);
    expect(app.store.task(one.id).overlaps?.[0]).toMatchObject({ taskId: two.id, files: ['FAKE_CHANGE.md'] });
  });

  it('brings main in cleanly when nothing clashes', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const t = await start(p.id, { title: 'Add search' });
    fs.writeFileSync(path.join(a, 'other.txt'), 'x');
    git(a, 'add', 'other.txt');
    git(a, 'commit', '-q', '-m', 'other');
    expect((await api('GET', `/api/tasks/${t.id}/review`)).repos[0]).toMatchObject({ behind: 1, behindOverlap: [] });
    expect(await api('POST', `/api/tasks/${t.id}/update-base`)).toEqual({ updated: ['kl-app'], clashes: [] });
    expect(fs.existsSync(path.join(t.worktrees[0].path, 'other.txt'))).toBe(true);
  });

  it('works straight in your folder when the project says so, one task at a time', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a], });
    // Safe ones, so the shell command asks and holds the first task.
    await api('PATCH', `/api/projects/${p.id}`, { workIn: 'folder', commands: 'safe' });
    const proj = app.store.project(p.id);
    // Hold the first task on a question so the second has to wait.
    const first = await app.orch.startTask(proj, { title: 'Add search', brief: 'shell please' });
    const second = await app.orch.startTask(proj, { title: 'Add filters', brief: 'do it' });
    expect(first.inPlace).toBe(true);
    expect(first.branch).toBe('');
    expect(app.store.task(second.id).waitingFor).toBe(first.id);
    const q = await vi.waitFor(() => app.store.task(first.id).question ?? Promise.reject(new Error('no question yet')), { timeout: 10_000 });
    await api('POST', `/api/tasks/${first.id}/answer`, { questionId: q.id, answer: 'Deny' });
    await app.orch.idle();
    await vi.waitFor(() => expect(app.store.task(second.id).waitingFor).toBeUndefined(), { timeout: 10_000 });
    await app.orch.idle();
    expect(fs.existsSync(path.join(a, 'FAKE_CHANGE.md'))).toBe(true);
    expect(git(a, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(app.store.task(second.id).waitingFor).toBeUndefined();
    // Its changes are already in your folder, so there is nothing to merge: settled as finished, still Ready.
    expect(app.store.task(second.id)).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    const rv = await api('GET', `/api/tasks/${first.id}/review`);
    expect(rv.repos[0].inPlace).toBe(true);
    expect(rv.repos[0].files.map((f: any) => f.path)).toEqual(['FAKE_CHANGE.md']);
    await expect(api('POST', `/api/tasks/${first.id}/merge`)).rejects.toThrow(/already there/);
    await api('DELETE', `/api/tasks/${first.id}`);
    expect(fs.existsSync(path.join(a, 'README.md'))).toBe(true);
  });

  it('lists copies left behind and removes them, keeping the branch', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    // A copy from before this change: in the app's data folder, on an old-style branch, no task knows it.
    const old = path.join(app.store.dir, 'worktrees', p.id, 't_old', 'kl-app');
    fs.mkdirSync(path.dirname(old), { recursive: true });
    git(a, 'worktree', 'add', '-q', '-b', 'ao/old-task-1234', old);
    const t = await start(p.id, { title: 'Add search' });
    const list = await api('GET', '/api/copies?sizes=1');
    expect(list.map((c: any) => [c.branch, c.leftover])).toEqual([['feature/search', false], ['ao/old-task-1234', true]]);
    expect(typeof list[0].mb).toBe('number');
    expect(await api('POST', '/api/copies/remove', { paths: [old, t.worktrees[0].path] })).toEqual({ removed: 1 });
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(t.worktrees[0].path)).toBe(true);
    expect(git(a, 'branch', '--list', 'ao/old-task-1234')).toContain('ao/old-task-1234');
  });

  it('still knows copies in .ao/worktrees from before the rename, and keeps them out of git', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    fs.appendFileSync(path.join(a, '.git', 'info', 'exclude'), '# Surfers task copies\n/.ao/\n');
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const old = path.join(a, '.ao', 'worktrees', 'fix-old');
    git(a, 'worktree', 'add', '-q', '-b', 'fix/old', old);
    const t = await start(p.id, { title: 'Add search' });
    expect(t.worktrees[0].path.startsWith(path.join(a, '.surfers', 'worktrees') + path.sep)).toBe(true);
    const exclude = fs.readFileSync(path.join(a, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('/.ao/');
    expect(exclude).toContain('/.surfers/');
    expect(git(a, 'status', '--porcelain')).toBe('');
    const list = await api('GET', '/api/copies');
    expect(list.map((c: any) => [c.branch, c.leftover])).toEqual([['feature/search', false], ['fix/old', true]]);
  });

  it('shows the setup guess and saved choices in Project settings', async () => {
    const a = repo(path.join(tmp, 'kl-app'));
    fs.writeFileSync(path.join(a, 'package-lock.json'), '{}');
    fs.writeFileSync(path.join(a, '.env'), 'A=1');
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    let v = await api('GET', `/api/projects/${p.id}/copy-settings`);
    expect(v).toEqual({ folders: [{ path: a, name: 'kl-app', guess: 'npm ci', custom: false, command: 'npm ci' }], copyFiles: ['.env'], copyGuess: true });
    await api('PATCH', `/api/projects/${p.id}`, { setup: { [a]: '' }, copyFiles: ['.env', 'app/.env.local'], keepMergedBranches: true });
    v = await api('GET', `/api/projects/${p.id}/copy-settings`);
    expect(v.folders[0]).toMatchObject({ custom: true, command: '' });
    expect(v.copyFiles).toEqual(['.env', 'app/.env.local']);
    await expect(api('PATCH', `/api/projects/${p.id}`, { copyFiles: ['../x'] })).rejects.toThrow();
    await expect(api('PATCH', `/api/projects/${p.id}`, { workIn: 'nowhere' })).rejects.toThrow();
  });
});
