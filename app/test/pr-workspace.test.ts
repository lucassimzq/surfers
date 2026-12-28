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
import { GitHub, githubChecks, githubReviews, githubStatuses, logTail } from '../src/server/hosts';
import { autoMergeLabel, checkCounts, commentsAt, fileTree, groupPrsForNav, parseUnifiedDiff, reviewVerdict, took, zebraRow } from '../src/shared/pr-view';
import type { PrComment, PrDetails, PullRequest } from '../src/shared/types';
import { PR_DESC } from './pr-desc';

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
    const plain = files.map(({ v, ...f }) => (expect(v).toBeTruthy(), f));
    expect(plain).toEqual([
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

  it('takes a job GitHub had no machine for as not run, and a cancelled one as failed', async () => {
    const job = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'cancelled', app: { slug: 'github-actions' }, output: { annotations_count: 1 } });
    const notes: Record<string, string> = { 1: 'The job was not acquired by Runner of type hosted even after multiple attempts', 2: 'The run was canceled by @someone.' };
    let runs = [job(1, 'iPhone')];
    const gh = new GitHub('t', (async (url: string) => {
      const id = /check-runs\/(\d+)\/annotations/.exec(url)?.[1];
      const body = id ? [{ message: notes[id] }] : url.includes('/check-runs') ? { check_runs: runs } : url.includes('/status') ? { statuses: [] } : { state: 'open', head: { sha: 'abc' } };
      return new Response(JSON.stringify(body));
    }) as typeof fetch);
    const fo = { name: 'r', path: '/r', owner: 'o', repo: 'r' } as any;
    expect((await gh.refresh(fo, 1)).checks).toBe('pass');
    expect((await gh.checksOnly(fo, 1, 'abc')).checks[0]).toMatchObject({ state: 'neutral', summary: 'Didn’t run: GitHub had no free machine' });
    runs = [job(1, 'iPhone'), job(2, 'App')];
    expect((await gh.refresh(fo, 1)).checks).toBe('fail');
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
    // Zebra bands only unchanged lines at odd positions; the phone's PRView.zebra stripes the same ones.
    expect(lines.map((l, i) => zebraRow(l, i))).toEqual([false, true, false, false, false]);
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

  it('groups and finds pull requests, and says how auto-merge stands', () => {
    const mk = (id: string, title: string, number: number, extra: Partial<PullRequest> = {}): PullRequest => ({
      id, projectId: 'p1', taskId: 't1', folderName: 'surfers', host: 'github', number, url: '', title, state: 'open', checks: 'pass', mergeable: 'clean', updatedAt: 0, ...extra,
    });
    const list = [
      mk('1', 'Ready feature', 10),
      mk('2', 'Failing check', 11, { checks: 'fail' }),
      mk('3', 'Running CI', 12, { checks: 'pending' }),
      mk('4', 'Old merged', 9, { state: 'merged' }),
    ];
    expect(groupPrsForNav(list).map((g) => [g.key, g.prs.map((r) => r.number)])).toEqual([
      ['attention', [11]],
      ['running', [12]],
      ['ready', [10]],
      ['merged', [9]],
    ]);
    expect(groupPrsForNav(list, '#12').map((g) => g.prs.map((r) => r.number))).toEqual([[12]]);
    expect(groupPrsForNav(list, 'ready').map((g) => g.prs.map((r) => r.number))).toEqual([[10]]);

    expect(autoMergeLabel({ mode: 'host', method: 'squash', armedAt: 0 })).toBe('Auto-merge on (squash · GitHub)');
    expect(autoMergeLabel({ mode: 'app', method: 'rebase', armedAt: 0 })).toBe('Auto-merge on (rebase · while this computer is awake)');
    expect(autoMergeLabel({ mode: 'app', method: 'squash', armedAt: 0, paused: 'A check failed.' })).toBe('Auto-merge paused: A check failed.');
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
  let prHeadSha: string;
  let checkRunState: 'fail' | 'pending' | 'pass';
  let nativeAutoMergeOk: boolean;
  let mergedViaApi: boolean;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-prw-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    const bare = path.join(tmp, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    calls = [];
    reruns = [];
    found = false;
    prHeadSha = 'abc';
    checkRunState = 'fail';
    nativeAutoMergeOk = true;
    mergedViaApi = false;
    const fake: typeof fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push((init?.method || 'GET') + ' ' + u);
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.endsWith('/user')) return ok({ login: 'me' });
      if (u.endsWith('/pulls') && init?.method === 'POST') return ok({ number: 7, html_url: 'https://github.com/me/app/pull/7', head: { sha: prHeadSha } });
      if (u.includes('/pulls?')) return ok(found ? [{ number: 7, html_url: 'https://github.com/me/app/pull/7', title: 'T', state: 'open', base: { ref: 'main' }, head: { sha: prHeadSha } }] : []);
      if (u.endsWith('/pulls/7/merge') && init?.method === 'PUT') return (mergedViaApi = true), ok({ merged: true });
      if (u.endsWith('/graphql') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        if (String(body.query).includes('disablePullRequestAutoMerge')) return ok({ data: { disablePullRequestAutoMerge: { pullRequest: { id: 'PR_node_7' } } } });
        if (!nativeAutoMergeOk) return ok({ errors: [{ message: 'Auto merge is not allowed for this repository' }] });
        return ok({ data: { enablePullRequestAutoMerge: { pullRequest: { autoMergeRequest: { mergeMethod: body.variables?.method || 'SQUASH' } } } } });
      }
      if (u.endsWith('/pulls/7')) return ok({ number: 7, node_id: 'PR_node_7', state: mergedViaApi ? 'closed' : 'open', merged: mergedViaApi, body: 'Speeds it up.', user: { login: 'me' }, created_at: '2026-12-01T10:00:00Z', additions: 3, deletions: 1, changed_files: 1, commits: 2, head: { sha: prHeadSha }, base: { ref: 'main' }, mergeable_state: 'clean' });
      if (u.includes(`/commits/${prHeadSha}/check-runs`)) {
        const run =
          checkRunState === 'pending'
            ? { id: 55, name: 'app tests', status: 'in_progress', app: { slug: 'github-actions', name: 'GitHub Actions' } }
            : checkRunState === 'pass'
              ? { id: 55, name: 'app tests', status: 'completed', conclusion: 'success', app: { slug: 'github-actions', name: 'GitHub Actions' } }
              : { id: 55, name: 'app tests', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions', name: 'GitHub Actions' } };
        return ok({ check_runs: [run] });
      }
      if (u.includes(`/commits/${prHeadSha}/status`)) return ok({ statuses: [] });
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
    // Its pull request has a failing check; autofix (test/pr-autofix.test.ts) would send the task to fix it.
    app.store.data.settings = { ...app.store.data.settings, prAutofix: false };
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
    // A merge resolves the task, which tidies its copy in the background; let that finish before deleting, and retry
    // the delete in case git is still writing objects (ENOTEMPTY on slow CI runners).
    await app.orch.idle();
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  async function taskWithPr() {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [path.join(tmp, 'app')] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it' });
    await app.orch.idle();
    const task = (await api('GET', '/api/state')).tasks[0];
    const open = engine.reqs.find((r) => r.role === 'task')!.tools.find((t) => t.name === 'open_pr')!;
    await open.run(PR_DESC);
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
    // Or all of them in one go.
    for (const p of [`/api/prs/${pr.id}/diffs`, `/api/tasks/${task.id}/changes/diffs?folder=app`]) {
      const all = await api('GET', p);
      expect(all.files.map((f: any) => f.path)).toEqual(['FAKE_CHANGE.md', 'later.ts']);
      expect(all.files[1].diff).toContain('+not committed');
    }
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

  it('polls only checks (2 calls, not 7) on GET /api/prs/:id/checks and updates PR check summary', async () => {
    checkRunState = 'pending';
    const { pr } = await taskWithPr();
    calls = [];
    const r = await api('GET', `/api/prs/${pr.id}/checks`);
    expect(r.summary).toBe('pending');
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.includes('/check-runs') || c.includes('/status'))).toBe(true);
  });

  it('enables GitHub native auto-merge when allowed, and cancels it cleanly', async () => {
    checkRunState = 'pending';
    nativeAutoMergeOk = true;
    const { pr } = await taskWithPr();
    const res = await api('POST', `/api/prs/${pr.id}/auto-merge`, { method: 'squash' });
    expect(res.mode).toBe('host');
    expect((await api('GET', '/api/state')).prs[0].autoMerge).toMatchObject({ mode: 'host', method: 'squash' });
    await api('DELETE', `/api/prs/${pr.id}/auto-merge`);
    expect((await api('GET', '/api/state')).prs[0].autoMerge).toBeUndefined();
  });

  it('falls back to Surfers app-side auto-merge when GitHub declines, merges once CI passes, and pauses on new commits', async () => {
    checkRunState = 'pending';
    nativeAutoMergeOk = false;
    const { task, pr } = await taskWithPr();
    // Arm through the agent merge tool with when='checks_pass'.
    const mergeTool = engine.reqs.find((r) => r.role === 'task')!.tools.find((t) => t.name === 'merge')!;
    const said = await mergeTool.run({ when: 'checks_pass', method: 'squash' });
    expect(said).toContain('Auto-merge armed in Surfers');
    expect((await api('GET', '/api/state')).prs[0].autoMerge).toMatchObject({ mode: 'app', method: 'squash', headSha: 'abc' });

    // Safety guardrail: new commit pauses auto-merge so unreviewed code is never merged.
    prHeadSha = 'def';
    checkRunState = 'pass';
    await app.orch.refreshPrs();
    let s = await api('GET', '/api/state');
    expect(s.prs[0].state).toBe('open');
    expect(s.prs[0].autoMerge?.paused).toContain('New commits');

    // Re-arm on the new headSha while checks are pending, then pass -> merges automatically & resolves task.
    checkRunState = 'pending';
    await app.orch.refreshPrs();
    await api('POST', `/api/prs/${pr.id}/auto-merge`, { method: 'squash' });
    checkRunState = 'pass';
    await app.orch.refreshPrs();
    s = await api('GET', '/api/state');
    expect(mergedViaApi).toBe(true);
    expect(s.prs[0].state).toBe('merged');
    expect(s.prs[0].autoMerge).toBeUndefined();
    expect(s.tasks.find((t: any) => t.id === task.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
  });

  it('handles a targeted PR webhook nudge immediately without waiting for the poll timer', async () => {
    checkRunState = 'pending';
    nativeAutoMergeOk = false;
    const { task, pr } = await taskWithPr();
    await app.orch.refreshPrs();
    await api('POST', `/api/prs/${pr.id}/auto-merge`, { method: 'squash' });

    // Unrelated repo nudge does nothing.
    calls = [];
    const miss = await app.orch.handlePrNudge({ repo: 'other/repo', prNumber: 7, event: 'check_run', action: 'completed', at: Date.now() });
    expect(miss).toEqual({ checked: 0 });
    expect(calls).toEqual([]);

    // Matching PR nudge immediately checks ONLY this PR and fires app-side auto-merge.
    checkRunState = 'pass';
    const hit = await app.orch.handlePrNudge({ repo: 'me/app', prNumber: 7, headSha: 'abc', event: 'check_run', action: 'completed', at: Date.now() });
    expect(hit).toEqual({ checked: 1 });
    const s = await api('GET', '/api/state');
    expect(mergedViaApi).toBe(true);
    expect(s.prs[0].state).toBe('merged');
    expect(s.tasks.find((t: any) => t.id === task.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
  });
});
