import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { cleanCommitAs, commitBrief, noreplyOf, pushRefusedForEmail, resolveCommitAs } from '../src/server/commit-as';

const me = { login: 'octo', id: 42, name: 'Octo Cat', email: null };
const gitP = { name: 'Sam Doe', email: 'sam@example.com' };

describe('resolving who commits', () => {
  it('uses your git settings by default', () => {
    expect(resolveCommitAs(undefined, gitP, me).current).toEqual({ ...gitP, from: 'git' });
    expect(resolveCommitAs({ use: 'git' }, gitP, undefined).current).toEqual({ ...gitP, from: 'git' });
  });

  it('fills an empty git email from GitHub, then from the Mac with a warning', () => {
    expect(resolveCommitAs(undefined, { name: '', email: '' }, me).current).toEqual({ name: 'Octo Cat', email: '42+octo@users.noreply.github.com', from: 'github' });
    const r = resolveCommitAs(undefined, { name: '', email: '' }, undefined);
    expect(r.current.from).toBe('mac');
    expect(r.current.email).toMatch(/@localhost$/);
    expect(r.warn).toMatch(/no email/);
  });

  it('uses the GitHub private address, or falls back with a warning when not signed in', () => {
    expect(noreplyOf(me)).toBe('42+octo@users.noreply.github.com');
    expect(resolveCommitAs({ use: 'github' }, gitP, me).current).toEqual({ name: 'Octo Cat', email: '42+octo@users.noreply.github.com', from: 'github' });
    const r = resolveCommitAs({ use: 'github' }, gitP, undefined);
    expect(r.current).toEqual({ ...gitP, from: 'git' });
    expect(r.warn).toMatch(/Sign in to GitHub/);
  });

  it('uses a custom name and email', () => {
    expect(resolveCommitAs({ use: 'custom', name: 'Bot', email: 'bot@example.com' }, gitP, me).current).toEqual({ name: 'Bot', email: 'bot@example.com', from: 'custom' });
  });

  it('warns once GitHub refused the email, and hints only for GitHub projects with a non-public address', () => {
    expect(resolveCommitAs(undefined, gitP, me, { refused: 'SAM@example.com' }).warn).toMatch(/refused/);
    expect(resolveCommitAs(undefined, gitP, me, { refused: 'other@example.com' }).warn).toBeUndefined();
    expect(resolveCommitAs(undefined, gitP, me, { github: true }).hint).toMatch(/private/);
    expect(resolveCommitAs(undefined, gitP, me, { github: false }).hint).toBeUndefined();
    expect(resolveCommitAs(undefined, gitP, { ...me, email: 'sam@example.com' }, { github: true }).hint).toBeUndefined();
    expect(resolveCommitAs({ use: 'github' }, gitP, me, { github: true }).hint).toBeUndefined();
  });

  it('checks settings and spots GitHub refusing a private email', () => {
    expect(cleanCommitAs({ use: 'github', name: 'x' })).toEqual({ use: 'github' });
    expect(cleanCommitAs({ use: 'custom', name: ' Bot ', email: 'bot@example.com ' })).toEqual({ use: 'custom', name: 'Bot', email: 'bot@example.com' });
    expect(() => cleanCommitAs({ use: 'custom', name: 'Bot', email: 'nope' })).toThrow(/email/);
    expect(() => cleanCommitAs({ use: 'custom', email: 'bot@example.com' })).toThrow(/name/);
    expect(() => cleanCommitAs({ use: 'other' })).toThrow();
    expect(pushRefusedForEmail('remote: error: GH007: Your push would publish a private email address.')).toBe(true);
    expect(pushRefusedForEmail('rejected: non-fast-forward')).toBe(false);
    expect(commitBrief(gitP, 'git')).toContain('Sam Doe <sam@example.com>');
  });
});

/** The fake engine, keeping each turn's request so the test can see its environment, brief and tools. */
class SpyEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  override run(req: TurnRequest) {
    this.reqs.push(req);
    return super.run(req);
  }
}

function repo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Repo Person');
  g('config', 'user.email', 'repo@example.com');
  fs.writeFileSync(path.join(dir, 'README.md'), '# x\n');
  g('add', '.');
  g('commit', '-q', '-m', 'init');
  return dir;
}
const git = (dir: string, ...a: string[]) => execFileSync('git', a, { cwd: dir }).toString().trim();

let tmp: string;
let engine: SpyEngine;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-ca-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new SpyEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', gh: undefined } as any);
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

describe('a project commits as its Commits as', { timeout: 20_000 }, () => {
  it('uses the git settings by default, then a custom identity for app commits, agents and the brief', async () => {
    const a = repo(path.join(tmp, 'app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    const view = await api('GET', `/api/projects/${p.id}/commit-as`);
    expect(view.setting).toEqual({ use: 'git' });
    expect(view.current).toEqual({ name: 'Repo Person', email: 'repo@example.com', from: 'git' });

    let t = await app.orch.startTask(app.store.project(p.id), { title: 'Add search', brief: 'do it' });
    await app.orch.idle();
    const turn = engine.reqs.find((r) => r.role === 'task')!;
    expect(turn.env).toMatchObject({ GIT_AUTHOR_NAME: 'Repo Person', GIT_AUTHOR_EMAIL: 'repo@example.com', GIT_COMMITTER_EMAIL: 'repo@example.com' });
    expect(turn.system).toContain('Repo Person <repo@example.com>');
    expect(turn.tools.map((x) => x.name)).toContain('set_commit_identity');
    await api('POST', `/api/tasks/${t.id}/merge`);
    expect(git(a, 'log', '-1', '--format=%an <%ae> / %cn <%ce>', 'main')).toBe('Repo Person <repo@example.com> / Repo Person <repo@example.com>');
    expect(git(a, 'log', '--format=%an', 'main')).not.toMatch(/Surfers|Agent Orchestrator/);

    await expect(api('PUT', `/api/projects/${p.id}/commit-as`, { use: 'custom', name: 'Bot', email: 'bad' })).rejects.toThrow(/email/);
    const set = await api('PUT', `/api/projects/${p.id}/commit-as`, { use: 'custom', name: 'Kay Lee', email: 'kay@example.com' });
    expect(set.current).toEqual({ name: 'Kay Lee', email: 'kay@example.com', from: 'custom' });
    expect(app.store.project(p.id).commitAs).toEqual({ use: 'custom', name: 'Kay Lee', email: 'kay@example.com' });

    engine.reqs = [];
    t = await app.orch.startTask(app.store.project(p.id), { title: 'Add filters', brief: 'do it' });
    await app.orch.idle();
    expect(engine.reqs.find((r) => r.role === 'task')!.env).toMatchObject({ GIT_AUTHOR_NAME: 'Kay Lee', GIT_COMMITTER_EMAIL: 'kay@example.com' });
    await api('POST', `/api/tasks/${t.id}/merge`);
    expect(git(a, 'log', '-1', '--format=%an <%ae>', 'main')).toBe('Kay Lee <kay@example.com>');
    // The merge and the task's own commit (the merge's second parent, saved by the app).
    expect([git(a, 'log', '-1', '--format=%an', 'main'), git(a, 'log', '-1', '--format=%an', 'main^2')]).toEqual(['Kay Lee', 'Kay Lee']);

    // Back to git settings: the setting is cleared.
    await api('PUT', `/api/projects/${p.id}/commit-as`, { use: 'git' });
    expect(app.store.project(p.id).commitAs).toBeUndefined();
  });

  it('agents change it by chat with set_commit_identity', async () => {
    const a = repo(path.join(tmp, 'app'));
    const p = await api('POST', '/api/projects', { name: 'KL', folders: [a] });
    await app.orch.startTask(app.store.project(p.id), { title: 'Add search', brief: 'do it' });
    await app.orch.idle();
    const tool = engine.reqs.find((r) => r.role === 'task')!.tools.find((x) => x.name === 'set_commit_identity')!;
    expect(await tool.run({ use: 'custom', name: 'Kay Lee', email: 'kay@example.com' })).toContain('Kay Lee <kay@example.com>');
    expect(app.store.project(p.id).commitAs).toEqual({ use: 'custom', name: 'Kay Lee', email: 'kay@example.com' });
    expect(await tool.run({ use: 'custom', name: 'Kay Lee', email: 'nope' })).toMatch(/Could not/);
  });

  it('leaves projects without git folders alone', async () => {
    const d = path.join(tmp, 'notes');
    fs.mkdirSync(d);
    const p = await api('POST', '/api/projects', { name: 'Notes', folders: [d] });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'hello' });
    await app.orch.idle();
    expect(engine.reqs.length).toBeGreaterThan(0);
    for (const r of engine.reqs) expect(r.env?.GIT_AUTHOR_NAME).toBeUndefined();
  });
});
