import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { recentRepos } from '../src/server/setup';
import { crewJob, crewName, firstJobs, pickAgent, setupCount, setupItems, showSetupRing, showSetupScreen } from '../src/shared/setup';
import type { AgentView, Project, RelayView } from '../src/shared/types';

const agent = (id: AgentView['id'], ready: boolean): AgentView =>
  ({ id, installed: true, plan: ready, key: false, ready, line: ready ? 'Connected' : 'Not connected', tone: ready ? 'ok' : '', canPlan: true, canKey: true, models: [], modelsFrom: 'none' }) as AgentView;

describe('setup rules', () => {
  it('shows the screen only on a Mac with no crew or groups, until Start or Skip', () => {
    expect(showSetupScreen(undefined, 0, 0)).toBe(true);
    expect(showSetupScreen({ setup: { shownAt: 1 } }, 0, 0)).toBe(true);
    expect(showSetupScreen({ setup: { doneAt: 2 } }, 0, 0)).toBe(false);
    expect(showSetupScreen(undefined, 1, 0)).toBe(false);
    expect(showSetupScreen(undefined, 0, 1)).toBe(false);
  });

  it('picks the default AI when connected, else the first connected, else a signed-in Claude Code', () => {
    expect(pickAgent([agent('claude', true), agent('codex', true)], 'codex', false)).toEqual({ agent: 'codex' });
    expect(pickAgent([agent('claude', false), agent('codex', true)], 'claude', false)).toEqual({ agent: 'codex' });
    expect(pickAgent([agent('claude', false), agent('codex', false)], 'claude', true)).toEqual({ agent: 'claude', via: 'claude-code' });
    expect(pickAgent([agent('claude', false), agent('codex', false)], 'claude', false)).toBeNull();
  });

  it('names the crew member and its job from the repo', () => {
    expect(crewName('surfers')).toBe('Surfers Dev');
    expect(crewName('kioskuno-wallet-api')).toBe('Kioskuno Wallet Api Dev');
    expect(crewName(undefined)).toBe('Helper');
    expect(crewJob('surfers')).toMatch(/^Works on surfers: /);
    expect(crewJob(undefined)).toBe('');
    // First jobs only read and explain.
    for (const j of [...firstJobs('surfers'), ...firstJobs(undefined)]) expect(j).not.toMatch(/\b(delete|push|merge|deploy)\b/i);
  });

  it('lists what is left and counts done or skipped', () => {
    const crew = { id: 'p1', name: 'Surfers Dev', kind: 'bot', folders: [{ path: '/r', name: 'r', isGit: true }] } as unknown as Project;
    const relay = { signedIn: true, connected: true, devices: [{ id: 'm', name: 'Mac', kind: 'mac', me: true, online: true, lastSeenAt: 1 }] } as RelayView;
    const base = { agents: [agent('claude', true)], projects: [crew], relay, github: false };
    let items = setupItems({ ...base, settings: { setup: { shownAt: 1, doneAt: 2 } } });
    expect(items.map((i) => i.id)).toEqual(['ai', 'crew', 'iphone', 'notify', 'github']);
    expect(items.find((i) => i.id === 'notify')?.waits).toBe(true);
    expect(setupCount(items)).toEqual({ done: 2, of: 5 });
    expect(showSetupRing({ setup: { shownAt: 1, doneAt: 2 } }, items)).toBe(true);

    // The phone joins with notifications on, GitHub is signed in, the rest skipped: the ring goes.
    const phone = { id: 'i', name: 'My iPhone', kind: 'iphone' as const, me: false, online: true, lastSeenAt: 1, push: true };
    const commit = { setting: { use: 'git' as const }, git: { name: 'A', email: 'a@b.c' }, current: { name: 'A', email: 'a@b.c', from: 'git' as const }, warn: 'GitHub refuses this email' };
    items = setupItems({ ...base, relay: { ...relay, devices: [...relay.devices, phone] }, github: true, commit, settings: { setup: { shownAt: 1, doneAt: 2, skipped: ['commit'] } } });
    expect(items.find((i) => i.id === 'iphone')).toMatchObject({ done: true, line: 'My iPhone' });
    expect(items.find((i) => i.id === 'commit')).toMatchObject({ done: false, skipped: true });
    expect(showSetupRing({ setup: { shownAt: 1, doneAt: 2, skipped: ['commit'] } }, items)).toBe(false);

    // A Mac that never saw the screen never gets the ring.
    expect(showSetupRing(undefined, items.map((i) => ({ ...i, done: false, skipped: false })))).toBe(false);
  });
});

describe('recent repos', () => {
  let tmp = '';
  afterEach(() => tmp && fs.rmSync(tmp, { recursive: true, force: true }));

  const repo = (dir: string, mtime: number, branch = 'main') => {
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
    const t = new Date(mtime);
    fs.utimesSync(path.join(dir, '.git', 'HEAD'), t, t);
  };

  it('finds repos under home, newest first, and skips guarded folders, copies and dependencies', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-setup-'));
    repo(path.join(tmp, 'code', 'old'), Date.parse('2026-01-01'));
    repo(path.join(tmp, 'own-project', 'surfers'), Date.parse('2026-12-01'), 'feature/x');
    repo(path.join(tmp, 'Developer', 'org', 'deep'), Date.parse('2026-06-01'));
    repo(path.join(tmp, 'Documents', 'secret'), Date.now());
    repo(path.join(tmp, 'code', 'old', 'node_modules', 'dep'), Date.now());
    repo(path.join(tmp, 'code', 'app', 'node_modules', 'dep'), Date.now());
    // A task copy: .git is a file, not a folder.
    fs.mkdirSync(path.join(tmp, 'code', 'copy'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'code', 'copy', '.git'), 'gitdir: /elsewhere\n');
    // Too deep (home/a/b/c/d).
    repo(path.join(tmp, 'a', 'b', 'c', 'd'), Date.now());

    const found = await recentRepos(tmp);
    expect(found.map((r) => r.name)).toEqual(['surfers', 'deep', 'old']);
    expect(found[0]).toMatchObject({ path: path.join(tmp, 'own-project', 'surfers'), branch: 'feature/x' });
  });

  it('finds nothing in an empty home', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-setup-'));
    expect(await recentRepos(tmp)).toEqual([]);
  });
});

describe('setup routes', { timeout: 20_000 }, () => {
  let tmp = '';
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('keeps where setup stands, and lists repos from the home it is given', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-setup-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    const home = path.join(tmp, 'home');
    fs.mkdirSync(path.join(home, 'code', 'site', '.git'), { recursive: true });
    process.env.SURFERS_SETUP_HOME = home;
    try {
      app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true, githubSignIn: { cancel() {} } as any });
      const call = async (method: string, p: string, body?: unknown) => {
        const r = await fetch(`http://127.0.0.1:${app!.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return r.json();
      };
      expect((await call('GET', '/api/setup/repos')).map((r: { name: string }) => r.name)).toEqual(['site']);
      const shown = await call('PUT', '/api/setup', { shown: true });
      expect(shown.shownAt).toBeGreaterThan(0);
      // Shown again keeps the first time.
      expect((await call('PUT', '/api/setup', { shown: true })).shownAt).toBe(shown.shownAt);
      await call('PUT', '/api/setup', { skip: 'github' });
      await call('PUT', '/api/setup', { skip: 'nonsense' });
      const done = await call('PUT', '/api/setup', { done: true });
      expect(done).toMatchObject({ shownAt: shown.shownAt, skipped: ['github'] });
      expect(done.doneAt).toBeGreaterThan(0);
      expect((await call('GET', '/api/state')).settings.setup.doneAt).toBe(done.doneAt);
    } finally {
      delete process.env.SURFERS_SETUP_HOME;
    }
  });
});
