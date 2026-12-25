import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { PR_DESC } from './pr-desc';
import type { Task } from '../src/shared/types';

/* Meaningful pull request descriptions with no AI attribution, and autofix when CI fails. */

class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    if (req.role === 'task' && this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    return super.run(req);
  }
}

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();
const text = async (p: Promise<string | { text: string }>) => {
  const r = await p;
  return typeof r === 'string' ? r : r.text;
};

let tmp: string;
let bare: string;
let engine: ScriptEngine;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;
/** What the fake GitHub saw and says. */
let opened: { title: string; body: string }[];
let patched: { body: string }[];
let head: string;
let ci: 'fail' | 'pending' | 'pass';

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-autofix-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  bare = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  opened = [];
  patched = [];
  head = 'abc';
  ci = 'fail';
  const fake: typeof fetch = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.endsWith('/user')) return ok({ login: 'me' });
    if (u.endsWith('/pulls') && init?.method === 'POST') {
      opened.push(JSON.parse(String(init.body)));
      return ok({ number: 7, html_url: 'https://github.com/me/app/pull/7', head: { sha: head } });
    }
    if (u.endsWith('/pulls/7') && init?.method === 'PATCH') {
      patched.push(JSON.parse(String(init.body)));
      return ok({ number: 7 });
    }
    if (u.endsWith('/pulls/7')) return ok({ number: 7, state: 'open', merged: false, head: { sha: head }, base: { ref: 'main' }, mergeable_state: 'clean' });
    if (u.includes('/check-runs')) {
      const app = { slug: 'github-actions', name: 'GitHub Actions' };
      const run = ci === 'pending' ? { id: 55, name: 'app tests', status: 'in_progress', app } : { id: 55, name: 'app tests', status: 'completed', conclusion: ci === 'pass' ? 'success' : 'failure', app, output: { title: '1 test failed' } };
      return ok({ check_runs: [run] });
    }
    if (u.includes('/status')) return ok({ statuses: [] });
    if (u.includes('/actions/jobs/55/logs')) return new Response('2026-12-01T10:00:00.0000000Z FAIL login.test.ts\n2026-12-01T10:00:01.0000000Z ##[error]expected 200, got 500\n', { status: 200 });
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
  await app.orch.idle();
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function task(): Promise<Task> {
  const a = path.join(tmp, 'app');
  fs.mkdirSync(a);
  g(a, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(a, 'README.md'), '# r\n');
  g(a, 'add', '.');
  g(a, 'commit', '-q', '-m', 'init');
  g(a, 'remote', 'add', 'origin', 'git@github.com:me/app.git');
  g(a, 'remote', 'set-url', '--push', 'origin', bare);
  const p = await api('POST', '/api/projects', { name: 'P', folders: [a] });
  const t = await app.orch.startTask(app.store.project(p.id), { title: 'Fix the login button', brief: '[Ego Lite] a note for agents\nThe login button does nothing on Safari. Fix it.' });
  await app.orch.idle();
  return app.store.task(t.id);
}

const firstTurn = () => engine.reqs.find((r) => r.role === 'task')!;
const toolOf = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name)!;
const pr = () => app.store.data.prs[0];
const messages = (t: Task) => app.store.data.messages.filter((m) => m.taskId === t.id).map((m) => m.text);
const refresh = async () => {
  await api('POST', '/api/prs/refresh');
  await app.orch.idle();
};

describe('pull request descriptions', { timeout: 20_000 }, () => {
  it('asks the agent for Problem, Solution and Examples before it opens one, then builds the body from them', async () => {
    const t = await task();
    const open = toolOf(firstTurn(), 'open_pr');
    expect(await text(open.run({}))).toMatch(/^Write the pull request description first: pass problem, solution and examples\./);
    expect(await text(open.run({ problem: 'P' }))).toMatch(/pass solution and examples/);
    expect(opened).toHaveLength(0);

    expect(await text(open.run(PR_DESC))).toBe('Opened: https://github.com/me/app/pull/7.');
    expect(opened[0].title).toBe('Fix the login button');
    expect(opened[0].body).toBe(`## Problem\n\n${PR_DESC.problem}\n\n## Solution\n\n${PR_DESC.solution}\n\n## Examples\n\n${PR_DESC.examples.map((e) => '- ' + e).join('\n')}`);
    expect(app.store.task(t.id).prText).toMatchObject(PR_DESC);

    // Pushing again needs no description; a new one goes onto the open pull request.
    expect(await text(open.run({}))).toContain('already open');
    expect(patched).toHaveLength(0);
    await text(open.run({ ...PR_DESC, testing: ['Ran the login tests'], body: undefined }));
    expect(patched[0].body).toContain('## Testing\n\n- Ran the login tests');
  });

  it('takes AI attribution out of commits not pushed yet and out of the description, whichever agent wrote them', async () => {
    const t = await task();
    const copy = t.worktrees[0].path;
    fs.writeFileSync(path.join(copy, 'safari.ts'), 'export const fix = 1;\n');
    g(copy, 'add', '.');
    g(copy, 'commit', '-q', '-m', 'Fix Safari login\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>');
    await text(toolOf(firstTurn(), 'open_pr').run({ body: 'Fixes login on Safari.\n\nGenerated by Codex\nCo-authored-by: ChatGPT <noreply@openai.com>' }));
    expect(opened[0].body).toBe('Fixes login on Safari.');
    const pushed = g(bare, 'log', '--format=%B', t.branch);
    expect(pushed).toContain('Fix Safari login');
    expect(pushed).not.toMatch(/Co-Authored-By|Generated with|Claude/i);
  });

  it("writes one from the owner's request and the summary when the owner opens it before any agent wrote one", async () => {
    const t = await task();
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    expect(opened[0].body).toMatch(/^## Problem\n\nThe login button does nothing on Safari\. Fix it\.\n\n## Solution\n\n.+\n\n## Files changed\n\n- `FAKE_CHANGE\.md`$/s);
    expect(opened[0].body).not.toMatch(/Opened from Surfers|Ego Lite/);
  });

  it('uses the description from finish when the owner opens the pull request', async () => {
    const t = await task();
    engine.script = async (req) => {
      fs.writeFileSync(path.join(app.store.task(t.id).worktrees[0].path, 'more.ts'), '1\n');
      await toolOf(req, 'finish').run({ summary: 'Fixed it.', pr: PR_DESC });
      return { sessionId: req.sessionId };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Also handle Enter' });
    await app.orch.idle();
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    expect(opened[0].body).toContain(`## Problem\n\n${PR_DESC.problem}`);
  });

  it('tells every agent in its rules to leave AI attribution out', async () => {
    await task();
    expect(firstTurn().system).toContain('never mention AI, Claude, Codex, Gemini, Grok or any assistant');
  });
});

describe('autofix when CI fails', { timeout: 30_000 }, () => {
  async function withPr() {
    const t = await task();
    await text(toolOf(firstTurn(), 'open_pr').run(PR_DESC));
    return t;
  }
  /** Task turns that autofix started. */
  const fixTurns = () => engine.reqs.filter((r) => r.role === 'task' && r.prompt.includes('[Autofix'));
  /** The agent fixes it: a commit, open_pr to push, finish. The host then sees a new commit on the pull request. */
  const fixes = (t: Task, after: 'pending' | 'fail' = 'pending') => {
    let n = 0;
    engine.script = async (req) => {
      if (!req.prompt.includes('[Autofix')) return undefined;
      const copy = app.store.task(t.id).worktrees[0].path;
      fs.writeFileSync(path.join(copy, 'fix.ts'), `export const n = ${++n};\n`);
      await text(toolOf(req, 'open_pr').run({}));
      head = 'fix' + n;
      ci = after;
      await toolOf(req, 'finish').run({ summary: 'Fixed the login test.' });
      return { sessionId: req.sessionId };
    };
  };

  it('sends the failing logs to the task, which pushes a fix; checks passing ends it', async () => {
    const t = await withPr();
    fixes(t);
    await refresh();
    expect(fixTurns()).toHaveLength(1);
    const prompt = fixTurns()[0].prompt;
    expect(prompt).toContain('[Autofix · try 1 of 3] CI failed on your pull request app #7 (https://github.com/me/app/pull/7)');
    expect(prompt).toContain('- app tests: 1 test failed');
    expect(prompt).toContain('error: expected 200, got 500');
    // A check's words and log are outside text; what to do about them isn't.
    const block = /<outside-([0-9a-f]{12})>\n([\s\S]*)\n<\/outside-\1>/.exec(prompt)!;
    expect(block[2]).toContain('error: expected 200, got 500');
    expect(prompt.slice(block.index + block[0].length)).toContain('call open_pr to push the fix');
    expect(messages(t)).toContain('Autofix try 1 of 3: app tests failed on app #7. Fixing it.');
    expect(pr().autofix).toMatchObject({ state: 'pushed', tries: 1, sha: 'abc', failed: ['app tests'] });

    // Still running on the fix: nothing new.
    await refresh();
    expect(fixTurns()).toHaveLength(1);
    ci = 'pass';
    await refresh();
    expect(pr().autofix).toBeUndefined();
    expect(messages(t)).toContain('app #7: checks pass after one autofix try.');
    expect(app.store.task(t.id).status).toBe('ready');
  });

  it('waits for every check to finish, and never tries the same commit twice', async () => {
    const t = await withPr();
    ci = 'pending';
    engine.script = async (req) => (req.prompt.includes('[Autofix') ? (await toolOf(req, 'finish').run({ summary: 'Flaky test, not the code.' }), { sessionId: req.sessionId }) : undefined);
    await refresh();
    expect(fixTurns()).toHaveLength(0);
    ci = 'fail';
    await refresh();
    expect(fixTurns()).toHaveLength(1);
    // No push: it stops, says why, and the task needs you.
    expect(pr().autofix).toMatchObject({ state: 'stopped', tries: 1, why: 'No fix pushed: Flaky test, not the code.' });
    expect(app.store.task(t.id).status).toBe('needs');
    expect(app.store.task(t.id).nextSteps?.map((x) => x.label)).toEqual(['Fix the failed checks on PR #7']);
    expect(messages(t)).toContain('Autofix stopped on app #7. No fix pushed: Flaky test, not the code.');
    await refresh();
    expect(fixTurns()).toHaveLength(1);
  });

  it('stops after three tries in a row', async () => {
    const t = await withPr();
    fixes(t, 'fail');
    for (let i = 0; i < 4; i++) await refresh();
    expect(fixTurns().map((r) => /try (\d) of 3/.exec(r.prompt)?.[1])).toEqual(['1', '2', '3']);
    expect(pr().autofix).toMatchObject({ state: 'stopped', tries: 3, why: 'Checks still fail after 3 tries.' });
    expect(app.store.task(t.id)).toMatchObject({ status: 'needs', line: 'Autofix stopped on app #7: Checks still fail after 3 tries.' });
    expect(app.store.task(t.id).nextSteps?.map((x) => x.label)).toEqual(['Fix the failed checks on PR #7']);

    // Fix checks starts the count over with a try right away.
    expect(await api('POST', `/api/prs/${pr().id}/fix`)).toEqual({ started: true });
    await app.orch.idle();
    expect(fixTurns()).toHaveLength(4);
    expect(fixTurns()[3].prompt).toContain('try 1 of 3');
  });

  it('stays off when Settings or the pull request turns it off', async () => {
    // Off before the pull request opens: its first look at the checks comes right after.
    await api('PATCH', '/api/settings', { prAutofix: false });
    const t = await withPr();
    fixes(t);
    await refresh();
    expect(fixTurns()).toHaveLength(0);
    expect((await api('POST', `/api/prs/${pr().id}/autofix`, { off: true })).note).toContain('Autofix is off for app #7');
    await api('PATCH', '/api/settings', { prAutofix: true });
    await refresh();
    // Nobody is on it, so the step to fix it is yours to tap.
    expect(app.store.task(t.id).nextSteps?.[0].label).toBe('Fix the failed checks on PR #7');
    expect(fixTurns()).toHaveLength(0);
    expect(pr().autofixOff).toBe(true);
    // Turning it back on looks right away.
    await api('POST', `/api/prs/${pr().id}/autofix`, { off: false });
    await app.orch.idle();
    await refresh();
    expect(fixTurns()).toHaveLength(1);
  });
});

describe('autofix from the phone', { timeout: 20_000 }, () => {
  it("has a Settings route of its own the phone may call, and the rest of Settings stays on the Mac", async () => {
    const { PHONE_ROUTES } = await import('../src/server/relay-link');
    const allowed = (m: string, p: string) => PHONE_ROUTES.some(([mm, re]) => mm === m && re.test(p));
    expect(allowed('PATCH', '/api/settings/pr-autofix')).toBe(true);
    expect(allowed('PATCH', '/api/settings')).toBe(false);
    expect(allowed('POST', '/api/prs/p1/autofix')).toBe(true);
    expect(allowed('POST', '/api/prs/p1/fix')).toBe(true);

    expect(await api('PATCH', '/api/settings/pr-autofix', { on: false })).toEqual({ prAutofix: false });
    expect(app.store.data.settings?.prAutofix).toBe(false);
    expect(await api('PATCH', '/api/settings/pr-autofix', { on: true })).toEqual({ prAutofix: true });
    expect(app.store.data.settings?.prAutofix).toBe(true);
    await expect(api('PATCH', '/api/settings/pr-autofix', { on: 'yes', myBrowser: true })).rejects.toMatchObject({ status: 400 });
    expect(app.store.data.settings?.myBrowser).toBeUndefined();
  });
});
