import { beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ghVia } from './fake-gh';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import type { Task } from '../src/shared/types';

/*
 * What the task lifecycle tests share: an app on a script-able fake engine, a repo with a pretend GitHub, and one pull
 * request, #7. The tests sit in four files (lifecycle-done, -merge, -steps and -reopen) so vitest runs them side by
 * side: in one file they took as long as all the other tests together.
 */

/** The fake engine, keeping every turn. A test can hand task turns to its own script instead. */
export class ScriptEngine extends FakeEngine {
  /** The main chat's turns, when a test scripts them. */
  leadScript?: (req: TurnRequest) => Promise<TurnResult>;
  reqs: TurnRequest[] = [];
  /** Conversations whose program had to stop, as their task's copy was going. */
  released: string[] = [];
  release(sessionId: string) {
    this.released.push(sessionId);
  }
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

export const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();

export function repo(dir: string, remote?: string) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  g(dir, 'add', '.');
  g(dir, 'commit', '-q', '-m', 'init');
  if (remote) g(dir, 'remote', 'add', 'origin', remote);
  return dir;
}

export const text = async (p: Promise<string | { text: string }>) => {
  const r = await p;
  return typeof r === 'string' ? r : r.text;
};

export let tmp: string;
export let engine: ScriptEngine;
export let pr7: { merged: boolean; state: 'open' | 'closed' };
/** Pull requests the fake host finds by branch, as if the agent opened them itself with gh. */
export let listed: Record<string, object>;
export let app: Awaited<ReturnType<typeof startApp>>;
export let api: (method: string, p: string, body?: unknown) => Promise<any>;
export let bare: string;

/** Merges, closes or reopens #7 on the pretend GitHub. (A file can't assign to what it imports.) */
export const setPr7 = (v: typeof pr7) => {
  pr7 = v;
};

/** A fresh app before each test, closed after it. Call once at the top of a test file. */
export function useLifecycleApp() {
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
}

/** A project on a repo with a GitHub remote (pushes go to a bare repo), or with no remote at all. */
export async function project(kind: 'github' | 'local' | 'none' = 'github') {
  if (kind === 'none') return api('POST', '/api/projects', { name: 'Research' });
  const a = repo(path.join(tmp, 'app'), kind === 'github' ? 'git@github.com:me/app.git' : undefined);
  if (kind === 'github') g(a, 'remote', 'set-url', '--push', 'origin', bare);
  return api('POST', '/api/projects', { name: 'P', folders: [a] });
}

export async function task(projectId: string, brief = 'Fix the login button'): Promise<Task> {
  const t = await app.orch.startTask(app.store.project(projectId), { title: 'Fix the login button', brief });
  await app.orch.idle();
  return app.store.task(t.id);
}

export const state = () => api('GET', '/api/state');
export const taskTurns = () => engine.reqs.filter((r) => r.role === 'task');
export const toolOf = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name)!;
// Copies are removed just after Done, and a busy machine (the whole suite at once) can take a while: a few rounds.
export const settle = async () => {
  await app.orch.idle();
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 150));
    await app.orch.idle();
  }
};
