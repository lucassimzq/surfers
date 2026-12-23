import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { type GhRun, ghFetch, ghPooledFetch, ghResponse } from '../src/server/gh-cli';
import { hostFor } from '../src/server/hosts';
import { HostHints } from '../src/server/pr-poll';
import { namesGonePr } from '../src/server/orchestrator';
import { stepAction } from '../src/shared/next-steps';
import type { Folder } from '../src/shared/types';
import { PR_DESC } from './pr-desc';

/*
 * The app reaches GitHub only through the gh CLI's sign-in: pull requests are opened, checked (with ETags) and merged
 * with gh, and a pull request the agent merged itself with gh makes the task Done with no stale "Merge PR #1" step.
 */

/** What `gh api --include` prints. */
const httpOut = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  `HTTP/2.0 ${status} ${status === 200 ? 'OK' : 'Error'}\nContent-Type: application/json\n${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}\n`)
    .join('')}\n${JSON.stringify(body)}`;

describe('gh CLI as a fetch', () => {
  it('reads status, headers and body from gh api --include', async () => {
    const res = ghResponse(httpOut(200, { a: 1 }, { ETag: 'W/"x"' }))!;
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('W/"x"');
    expect(await res.json()).toEqual({ a: 1 });
    expect(ghResponse('HTTP/2.0 304 Not Modified\nETag: y\n\n')!.status).toBe(304);
    expect(ghResponse('To get started with GitHub CLI, please run:  gh auth login')).toBeUndefined();
  });

  it('turns a request into gh api arguments, leaving out the token and sending the body on stdin', async () => {
    const calls: { args: string[]; input?: string }[] = [];
    const run: GhRun = async (args, input) => (calls.push({ args, input }), { code: 0, stdout: httpOut(200, { number: 3 }) });
    await ghFetch(run)('https://api.github.com/repos/o/r/pulls?state=all', { method: 'POST', headers: { Authorization: 'Bearer gh', 'If-None-Match': 'e1' }, body: '{"title":"t"}' });
    expect(calls[0].args).toEqual(['api', '--include', '-X', 'POST', 'repos/o/r/pulls?state=all', '-H', 'if-none-match: e1', '--input', '-']);
    expect(calls[0].input).toBe('{"title":"t"}');
    await expect(ghFetch(async () => ({ code: 1, stdout: '' }))('https://api.github.com/user')).rejects.toThrow(/gh auth login/);
  });
  it('pools gh auth token over direct fetch without spawning gh api per request, refreshing once on 401', async () => {
    let tokenCalls = 0;
    let tok = 'gho_v1';
    const run: GhRun = async (args) => {
      if (args[0] === 'auth' && args[1] === 'token') return tokenCalls++, { code: 0, stdout: tok + '\n' };
      throw new Error('should not spawn gh api while token works');
    };
    const authSeen: string[] = [];
    const fx = (async (_u: string, init?: RequestInit) => {
      const a = new Headers(init?.headers).get('authorization') || '';
      authSeen.push(a);
      if (a === 'Bearer gho_v1' && authSeen.length === 3) {
        tok = 'gho_v2';
        return new Response('{}', { status: 401 });
      }
      return new Response('{"ok":true}', { status: 200 });
    }) as never;
    const f = ghPooledFetch(run, fx);
    await Promise.all([f('https://api.github.com/a'), f('https://api.github.com/b')]);
    expect(tokenCalls).toBe(1);
    // 3rd call hits 401 -> refreshes token once -> retries with gho_v2.
    const r3 = await f('https://api.github.com/c');
    expect(r3.status).toBe(200);
    expect(tokenCalls).toBe(2);
    expect(authSeen).toEqual(['Bearer gho_v1', 'Bearer gho_v1', 'Bearer gho_v1', 'Bearer gho_v2']);
  });
});

describe('GitHub through gh', () => {
  const folder = { host: 'github', owner: 'heysurfers', repo: 'site' } as Folder;
  const secrets = () => new FileSecrets(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-s-')));

  it('sends the last ETag through gh, so an unchanged pull request is a 304', async () => {
    const seen: (string | undefined)[] = [];
    const run: GhRun = async (args) => {
      if (args[4].includes('/check-runs')) return { code: 0, stdout: httpOut(200, { check_runs: [] }) };
      if (args[4].includes('/status')) return { code: 0, stdout: httpOut(200, { statuses: [] }) };
      const inm = args.find((x) => x.startsWith('if-none-match: '))?.slice('if-none-match: '.length);
      seen.push(inm);
      if (inm === 'W/"1"') return { code: 1, stdout: 'HTTP/2.0 304 Not Modified\nETag: W/"1"\n\n' };
      return { code: 0, stdout: httpOut(200, { state: 'open', head: { sha: 'abc' }, base: { ref: 'main' } }, { ETag: 'W/"1"' }) };
    };
    const api = (await hostFor(folder, secrets(), fetch, new HostHints(), run))!;
    expect(await api.refresh(folder, 1)).toMatchObject({ state: 'open' });
    expect(await api.refresh(folder, 1)).toMatchObject({ state: 'open' });
    expect(seen).toEqual([undefined, 'W/"1"']);
  });

  it('has no GitHub without gh', async () => {
    expect(await hostFor(folder, secrets(), fetch, undefined, undefined)).toBeUndefined();
  });
});

describe('next steps naming a pull request', () => {
  it('knows merge and pull request steps, and ones naming a merged or closed pull request', () => {
    expect(stepAction('Merge PR #1')).toBe('merge');
    expect(stepAction('Open a pull request')).toBe('open_pr');
    expect(stepAction('Deploy to Vercel')).toBe('');
    const prs = [{ number: 1, state: 'merged' as const }, { number: 2, state: 'open' as const }];
    expect(namesGonePr('Merge PR #1', prs)).toBe(true);
    expect(namesGonePr('Review pull request #1', prs)).toBe(true);
    expect(namesGonePr('Merge PR #2', prs)).toBe(false);
    expect(namesGonePr('Fix issue #12', prs)).toBe(false);
  });
});

/* The whole app, on a GitHub repo, with gh as its only way to GitHub. */

class ScriptEngine extends FakeEngine {
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    if (req.role === 'task' && this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    return super.run(req);
  }
}

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();
const BRANCH = 'feature/next-monorepo';

let tmp: string;
let engine: ScriptEngine;
let app: Awaited<ReturnType<typeof startApp>>;
/** PR #1 on GitHub, as gh sees it. */
let pr1: { exists: boolean; merged: boolean };
let ghCalls: string[];

const ghFake: GhRun = async (args) => {
  const method = args[args.indexOf('-X') + 1];
  const p = args[4];
  ghCalls.push(method + ' ' + p);
  const body = { number: 1, html_url: 'https://github.com/heysurfers/site/pull/1', title: 'Monorepo', head: { sha: 'abc' }, base: { ref: 'main' }, state: pr1.merged ? 'closed' : 'open', merged: pr1.merged, merged_at: pr1.merged ? 'now' : null };
  if (method === 'POST' && p.endsWith('/pulls')) return (pr1.exists = true), { code: 0, stdout: httpOut(201, body) };
  if (p.includes('/pulls?')) return { code: 0, stdout: httpOut(200, pr1.exists ? [body] : []) };
  if (p.endsWith('/pulls/1')) return { code: 0, stdout: httpOut(200, body) };
  if (p.includes('/check-runs')) return { code: 0, stdout: httpOut(200, { check_runs: [] }) };
  return { code: 1, stdout: httpOut(404, { message: 'Not Found' }) };
};

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-gh-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  pr1 = { exists: false, merged: false };
  ghCalls = [];
  const bare = path.join(tmp, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  const repo = path.join(tmp, 'site');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), '# site\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'init');
  g(repo, 'remote', 'add', 'origin', 'git@github.com:heysurfers/site.git');
  g(repo, 'remote', 'set-url', '--push', 'origin', bare);
  engine = new ScriptEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', gh: ghFake });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const settle = async () => {
  await app.orch.idle();
  await new Promise((r) => setTimeout(r, 150));
  await app.orch.idle();
};

/** A task whose turn commits on its own branch, pushes, runs `then` (its tools) and finishes with these steps. */
async function runTask(then: (req: TurnRequest) => Promise<unknown>, steps: unknown[]) {
  engine.script = async (req) => {
    engine.script = undefined;
    const c = path.join(req.cwd, 'site');
    g(c, 'checkout', '-q', '-b', BRANCH);
    fs.writeFileSync(path.join(c, 'next.md'), 'monorepo\n');
    g(c, 'add', '.');
    g(c, 'commit', '-q', '-m', 'Monorepo');
    await then(req);
    await req.tools.find((x) => x.name === 'finish')!.run({ summary: 'Moved to a Next.js monorepo.', next_steps: steps });
    return { sessionId: 's1' };
  };
}

async function project() {
  const r = await fetch(`http://127.0.0.1:${app.port}/api/projects`, { method: 'POST', headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Site', folders: [path.join(tmp, 'site')] }) });
  return r.json();
}

const STEPS = [
  { label: 'Merge PR #1', line: 'Merge the Next.js monorepo into main', action: 'merge' },
  { label: 'Deploy to Vercel', line: 'Connect the repo to Vercel' },
  { label: 'Fill in the download links' },
];

describe('pull requests through gh', { timeout: 20_000 }, () => {
  it('opens and checks the pull request with gh, and settles as merged once merged', async () => {
    const p = await project();
    await runTask(async (req) => {
      const c = path.join(req.cwd, 'site');
      g(c, 'push', '-q', '-u', 'origin', BRANCH);
      await req.tools.find((x) => x.name === 'open_pr')!.run(PR_DESC);
    }, STEPS);
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Monorepo', brief: 'Move to Next.js' });
    await app.orch.idle();
    expect(app.store.data.prs).toMatchObject([{ number: 1, state: 'open', taskId: t.id }]);
    expect(app.store.task(t.id).status).toBe('ready');
    expect(app.store.task(t.id).nextSteps?.[0]).toMatchObject({ label: 'Merge PR #1', recommended: true });
    expect(ghCalls).toContain('POST repos/heysurfers/site/pulls');
    pr1.merged = true;
    await app.orch.refreshPrs();
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
    expect(app.store.task(t.id).nextSteps?.map((x) => x.label)).toEqual(['Deploy to Vercel', 'Mark it done']);
  });

  it('settles as merged, with no Merge PR #1 step, when the agent merged it itself with gh before finishing', async () => {
    const p = await project();
    await runTask(async (req) => {
      const c = path.join(req.cwd, 'site');
      g(c, 'push', '-q', '-u', 'origin', BRANCH);
      // The agent's own `gh pr create` and `gh pr merge`, which the app doesn't see.
      pr1 = { exists: true, merged: true };
    }, STEPS);
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Monorepo', brief: 'Move to Next.js' });
    await settle();
    expect(app.store.data.prs).toMatchObject([{ number: 1, state: 'merged', taskId: t.id }]);
    const now = app.store.task(t.id);
    expect(now).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
    expect(now.nextSteps?.map((s) => s.label)).toEqual(['Deploy to Vercel', 'Mark it done']);
    expect(now.nextSteps?.[0].recommended).toBe(true);
  });

  it('finds a pull request the app could not open (no gh then) once the agent opened and merged it with gh', async () => {
    const p = await project();
    const gh = app.orch.gh;
    app.orch.gh = undefined;
    await runTask(async (req) => {
      g(path.join(req.cwd, 'site'), 'push', '-q', '-u', 'origin', BRANCH);
      await req.tools.find((x) => x.name === 'open_pr')!.run(PR_DESC);
    }, STEPS);
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Monorepo', brief: 'Move to Next.js' });
    await app.orch.idle();
    // Pushed, but no gh to open it with: tracked as not opened yet.
    expect(app.store.data.prs).toMatchObject([{ state: 'untracked', branch: BRANCH }]);
    expect(app.store.task(t.id).status).toBe('ready');
    // The agent then opened and merged it with gh; the app has gh again and looks on its next round.
    pr1 = { exists: true, merged: true };
    app.orch.gh = gh;
    await app.orch.refreshPrs();
    await settle();
    expect(app.store.data.prs).toMatchObject([{ number: 1, state: 'merged' }]);
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
    expect(app.store.task(t.id).nextSteps?.map((x) => x.label)).toEqual(['Deploy to Vercel', 'Mark it done']);
  });
});
