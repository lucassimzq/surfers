import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { copyChanges } from '../src/server/git';
import { githubChecks, githubReviews, githubStatuses, logTail } from '../src/server/hosts';
import { checkCounts, commentsAt, fileTree, parseUnifiedDiff, reviewVerdict, took } from '../src/shared/pr-view';
import type { PrComment, PrDetails } from '../src/shared/types';

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });

describe('copyChanges reads a copy as it is, without committing', () => {
  it('lists committed, uncommitted, new and deleted files with their status', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-cc-'));
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.ts'), 'a\n');
    fs.writeFileSync(path.join(dir, 'gone.ts'), 'x\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'init');
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(dir, 'b.ts'), 'b\nb\n');
    git(dir, 'add', 'b.ts');
    git(dir, 'commit', '-q', '-m', 'b');
    fs.writeFileSync(path.join(dir, 'a.ts'), 'a\nmore\n');
    fs.rmSync(path.join(dir, 'gone.ts'));
    fs.mkdirSync(path.join(dir, 'new dir'));
    fs.writeFileSync(path.join(dir, 'new dir', 'c.ts'), '1\n2\n3\n');
    fs.mkdirSync(path.join(dir, '.surfers'));
    fs.writeFileSync(path.join(dir, '.surfers', 'skip'), 'x');

    const { files, uncommitted } = await copyChanges(dir, base);
    expect(files).toEqual([
      { path: 'a.ts', added: 1, removed: 0, status: 'M' },
      { path: 'b.ts', added: 2, removed: 0, status: 'A' },
      { path: 'gone.ts', added: 0, removed: 1, status: 'D' },
      { path: 'new dir/c.ts', added: 4, removed: 0, status: 'A' },
    ]);
    expect(uncommitted).toBe(3);
    // Nothing got committed on the way.
    expect(git(dir, 'rev-list', '--count', 'HEAD').trim()).toBe('2');

    // Between two commits (a copy that's gone), only what was committed counts.
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    const range = await copyChanges(dir, base, head);
    expect(range.files.map((f) => f.path)).toEqual(['b.ts']);
    expect(range.uncommitted).toBe(0);
  });
});

describe("GitHub's answers in the workspace's words", () => {
  it('keeps the newest run of each check, with states, times and Actions jobs', () => {
    const checks = githubChecks([
      { id: 1, name: 'test', status: 'completed', conclusion: 'failure', started_at: '2026-12-01T10:00:00Z', completed_at: '2026-12-01T10:02:00Z', app: { slug: 'github-actions', name: 'GitHub Actions' }, output: { title: '3 tests failed' } },
      { id: 2, name: 'test', status: 'in_progress', started_at: '2026-12-01T11:00:00Z', app: { slug: 'github-actions', name: 'GitHub Actions' } },
      { id: 3, name: 'lint', status: 'completed', conclusion: 'success', started_at: '2026-12-01T10:00:00Z', completed_at: '2026-12-01T10:00:41Z', app: { slug: 'github-actions' } },
      { id: 4, name: 'deploy', status: 'completed', conclusion: 'cancelled', app: { slug: 'vercel', name: 'Vercel' } },
      { id: 5, name: 'docs', status: 'queued', app: { slug: 'github-actions' } },
    ]);
    expect(checks.map((c) => [c.name, c.state, c.job])).toEqual([
      ['test', 'running', 2],
      ['lint', 'pass', 3],
      ['deploy', 'fail', undefined],
      ['docs', 'queued', 5],
    ]);
    expect(checks[2].summary).toBe('Cancelled');
    expect(took(checks[1])).toBe('41s');
    expect(githubStatuses([{ context: 'ci/old', state: 'pending' }, { context: 'ci/old', state: 'success' }, { context: 'sonar', state: 'failure', description: 'Quality gate' }]).map((c) => [c.name, c.state])).toEqual([
      ['ci/old', 'running'],
      ['sonar', 'fail'],
    ]);
  });

  it('drops pending and empty comment-only reviews', () => {
    const r = githubReviews([
      { id: 1, user: { login: 'mia' }, state: 'CHANGES_REQUESTED', body: 'Use the cache', submitted_at: '2026-12-01T10:00:00Z' },
      { id: 2, user: { login: 'bo' }, state: 'COMMENTED', body: '', submitted_at: '2026-12-01T10:01:00Z' },
      { id: 3, user: { login: 'bo' }, state: 'PENDING' },
      { id: 4, user: { login: 'al' }, state: 'APPROVED', submitted_at: '2026-12-01T10:02:00Z' },
    ]);
    expect(r.map((x) => [x.user, x.state])).toEqual([
      ['mia', 'changes'],
      ['al', 'approved'],
    ]);
    expect(reviewVerdict(r)).toEqual({ tone: 'fail', text: 'mia asked for changes' });
    expect(reviewVerdict(r.filter((x) => x.user === 'al'))).toEqual({ tone: 'ready', text: 'Approved by al' });
    expect(reviewVerdict([])).toEqual({ tone: 'quiet', text: 'No reviews yet' });
  });

  it('cuts a CI log to the lines around its first error, without timestamps', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `2026-12-01T10:00:${String(i % 60).padStart(2, '0')}.1234567Z line ${i}`);
    lines.splice(50, 0, '2026-12-01T10:01:00.0000000Z ##[error]Process completed with exit code 1.');
    const tail = logTail(lines.join('\n'));
    expect(tail).not.toMatch(/\d{4}-\d\d-\d\dT/);
    expect(tail.split('\n')[0]).toBe('line 20');
    expect(tail).toContain('error: Process completed with exit code 1.');
    expect(logTail('a\nb\n\n')).toBe('a\nb');
  });
});

describe('the diff and its comments', () => {
  it('numbers lines, and keeps a removed "-- x" line inside a hunk', () => {
    const lines = parseUnifiedDiff(['diff --git a/x b/x', 'index 1..2', '--- a/x', '+++ b/x', '@@ -3,3 +3,3 @@ f()', ' keep', '--- old', '+new', ' end'].join('\n'));
    expect(lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text])).toEqual([
      ['hunk', undefined, undefined, '@@ -3,3 +3,3 @@ f()'],
      ['ctx', 3, 3, 'keep'],
      ['del', 4, undefined, '-- old'],
      ['add', undefined, 4, 'new'],
      ['ctx', 5, 5, 'end'],
    ]);
    const c = (line: number, side: 'old' | 'new'): PrComment => ({ id: side + line, user: 'mia', body: 'hm', at: 0, path: 'x', line, side });
    const notes = [c(4, 'new'), c(4, 'old')];
    expect(commentsAt(lines[3], notes).map((x) => x.id)).toEqual(['new4']);
    expect(commentsAt(lines[2], notes).map((x) => x.id)).toEqual(['old4']);
    expect(commentsAt(lines[0], notes)).toEqual([]);
  });

  it('groups files by folder and counts checks in words', () => {
    expect(fileTree([{ path: 'b/x.ts', added: 1, removed: 0 }, { path: 'top.md', added: 1, removed: 0 }, { path: 'a/y.ts', added: 1, removed: 0 }]).map((g) => [g.dir, g.files.map((f) => f.path)])).toEqual([
      ['', ['top.md']],
      ['a', ['a/y.ts']],
      ['b', ['b/x.ts']],
    ]);
    const k = (state: any) => ({ id: state, name: state, state });
    expect(checkCounts([k('fail'), k('running'), k('queued'), k('pass'), k('pass')])).toBe('1 failed · 2 running · 2 passed');
    expect(checkCounts([])).toBe('No checks');
  });
});

/** The fake engine, keeping every turn so a test can use its tools. */
class SpyEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    return super.run(req);
  }
}

describe('the PR workspace endpoints', () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  let engine: SpyEngine;
  let api: (method: string, p: string, body?: unknown) => Promise<any>;
  let calls: string[];
  let reruns: string[];
  let found: boolean;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-prw-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    const bare = path.join(tmp, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    calls = [];
    reruns = [];
    found = false;
    const fake: typeof fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push((init?.method || 'GET') + ' ' + u);
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.endsWith('/user')) return ok({ login: 'me' });
      if (u.endsWith('/pulls') && init?.method === 'POST') return ok({ number: 7, html_url: 'https://github.com/me/app/pull/7', head: { sha: 'abc' } });
      if (u.includes('/pulls?')) return ok(found ? [{ number: 7, html_url: 'https://github.com/me/app/pull/7', title: 'T', state: 'open', base: { ref: 'main' }, head: { sha: 'abc' } }] : []);
      if (u.endsWith('/pulls/7')) return ok({ number: 7, state: 'open', body: 'Speeds it up.', user: { login: 'me' }, created_at: '2026-12-01T10:00:00Z', additions: 3, deletions: 1, changed_files: 1, commits: 2, head: { sha: 'abc' }, base: { ref: 'main' }, mergeable_state: 'clean' });
      if (u.includes('/commits/abc/check-runs')) return ok({ check_runs: [{ id: 55, name: 'app tests', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions', name: 'GitHub Actions' } }] });
      if (u.includes('/commits/abc/status')) return ok({ statuses: [] });
      if (u.includes('/pulls/7/reviews')) return ok([{ id: 1, user: { login: 'mia' }, state: 'CHANGES_REQUESTED', body: 'Use the cache', submitted_at: '2026-12-01T10:00:00Z' }]);
      if (u.includes('/pulls/7/comments')) return ok([{ id: 9, user: { login: 'mia' }, body: 'here', path: 'FAKE_CHANGE.md', line: 1, side: 'RIGHT', created_at: '2026-12-01T10:00:00Z' }]);
      if (u.includes('/issues/7/comments')) return ok([]);
      if (u.includes('/compare/main...abc')) return ok({ behind_by: 4 });
      if (u.includes('/actions/jobs/55/logs')) return new Response('2026-12-01T10:00:00.0000000Z boom\n2026-12-01T10:00:01.0000000Z ##[error]exit 1\n', { status: 200 });
      if (u.includes('/actions/jobs/55/rerun') && init?.method === 'POST') return reruns.push(u), new Response('', { status: 201 });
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
    const repo = path.join(tmp, 'app');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'README.md'), '# r\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    git(repo, 'remote', 'add', 'origin', 'git@github.com:me/app.git');
    git(repo, 'remote', 'set-url', '--push', 'origin', bare);
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function taskWithPr() {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [path.join(tmp, 'app')] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const task = (await api('GET', '/api/state')).tasks[0];
    const open = engine.reqs.find((r) => r.role === 'task')!.tools.find((t) => t.name === 'open_pr')!;
    await open.run({});
    const pr = (await api('GET', '/api/state')).prs[0];
    return { task, pr };
  }

  it("reads a task's and a pull request's changes from the copy, uncommitted work included, without asking GitHub", async () => {
    const { task, pr } = await taskWithPr();
    const copy = task.worktrees[0].path;
    fs.writeFileSync(path.join(copy, 'later.ts'), 'not committed\n');
    calls = [];
    const changes = await api('GET', `/api/tasks/${task.id}/changes`);
    expect(changes.repos[0].files.map((f: any) => f.path)).toEqual(['FAKE_CHANGE.md', 'later.ts']);
    expect(changes.repos[0].uncommitted).toBe(1);
    const prc = await api('GET', `/api/prs/${pr.id}/changes`);
    expect(prc.source).toBe('copy');
    expect(prc.files.map((f: any) => f.path)).toEqual(['FAKE_CHANGE.md', 'later.ts']);
    const d = await api('GET', `/api/prs/${pr.id}/file?path=later.ts`);
    expect(d.diff).toContain('+not committed');
    const t = await api('GET', `/api/tasks/${task.id}/changes/file?folder=app&path=FAKE_CHANGE.md`);
    expect(t.diff).toContain('+# Fake change');
    // Only files inside the copy.
    await expect(api('GET', `/api/tasks/${task.id}/changes/file?folder=app&path=${encodeURIComponent('../../etc/hosts')}`)).rejects.toThrow(/outside the copy/);
    // Looking never asks the host or commits.
    expect(calls).toEqual([]);
    expect(git(copy, 'status', '--porcelain')).toContain('later.ts');
  });

  it('shows checks, reviews, comments and how far behind, reads a failed log and re-runs it', async () => {
    const { pr } = await taskWithPr();
    const d: PrDetails = await api('GET', `/api/prs/${pr.id}/details`);
    expect(d.checks).toEqual([expect.objectContaining({ name: 'app tests', state: 'fail', job: 55, app: 'GitHub Actions' })]);
    expect(d.reviews).toEqual([expect.objectContaining({ user: 'mia', state: 'changes', body: 'Use the cache' })]);
    expect(d.comments).toEqual([expect.objectContaining({ path: 'FAKE_CHANGE.md', line: 1, side: 'new' })]);
    expect(d).toMatchObject({ behindBy: 4, commits: 2, body: 'Speeds it up.', author: 'me' });
    expect((await api('GET', `/api/prs/${pr.id}/checks/55/log`)).text).toBe('boom\nerror: exit 1');
    await api('POST', `/api/prs/${pr.id}/checks/55/rerun`);
    expect(reruns).toEqual([expect.stringContaining('/repos/me/app/actions/jobs/55/rerun')]);
  });

  it('untracks a pull request so the app stops following it and does not pick it up again', async () => {
    const { task, pr } = await taskWithPr();
    await api('POST', `/api/prs/${pr.id}/untrack`);
    let s = await api('GET', '/api/state');
    expect(s.prs).toEqual([]);
    expect(s.messages.some((m: any) => m.taskId === task.id && m.text.startsWith('Stopped following pull request #7'))).toBe(true);
    // GitHub still has it on the branch: looking for pull requests leaves it out.
    found = true;
    await app.orch.linkPrs(app.store.task(task.id));
    s = await api('GET', '/api/state');
    expect(s.prs).toEqual([]);
    await expect(api('GET', `/api/prs/${pr.id}/details`)).rejects.toMatchObject({ status: 404 });
  });
});
