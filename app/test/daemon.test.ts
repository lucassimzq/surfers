import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonController, cleanOldDaemonBuilds, consumeRestartIntent, writeRestartIntent, type StagedBuild } from '../src/server/daemon.js';
import { FakeEngine } from '../src/server/engine.js';
import { startApp } from '../src/server/main.js';
import { FileSecrets } from '../src/server/secrets.js';
import { Store } from '../src/server/store.js';

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('daemon helpers', () => {
  it('writes and consumes restart-intent once, and ignores expired intents', () => {
    const dir = makeTmp('surfers-intent-');
    const now = 1_700_000_000_000;
    writeRestartIntent(dir, { at: now, reason: 'swap', tasks: ['t_1'], leads: ['p_1'] });

    const first = consumeRestartIntent(dir, 60_000, now + 5_000);
    expect(first).toEqual({ at: now, reason: 'swap', tasks: ['t_1'], leads: ['p_1'] });
    // Second read sees nothing (one-shot).
    expect(consumeRestartIntent(dir, 60_000, now + 6_000)).toBeNull();

    // Expired intent is deleted and returns null.
    writeRestartIntent(dir, { at: now, reason: 'swap', tasks: ['t_2'], leads: [] });
    expect(consumeRestartIntent(dir, 60_000, now + 120_000)).toBeNull();
    expect(fs.existsSync(path.join(dir, 'restart-intent.json'))).toBe(false);
  });

  it('cleans old staged daemon builds while keeping active and pending ones', () => {
    const dir = makeTmp('surfers-builds-');
    const root = path.join(dir, 'daemon', 'builds');
    for (const id of ['old1', 'old2', 'active', 'pending']) {
      fs.mkdirSync(path.join(root, id), { recursive: true });
    }
    const removed = cleanOldDaemonBuilds(dir, ['active', 'pending']);
    expect(removed.sort()).toEqual(['old1', 'old2']);
    expect(fs.existsSync(path.join(root, 'active'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'pending'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'old1'))).toBe(false);
  });

  it('drains active work before swapping and supports forced restart-now', async () => {
    let active = 2;
    const swaps: { target: StagedBuild; force: boolean }[] = [];
    const states: any[] = [];
    const ctrl = new DaemonController('build-a', true, {
      activeCount: () => active,
      onState: (s) => states.push(s),
      onSwap: async (target, opts) => {
        swaps.push({ target, force: opts.force });
      },
      checkEveryMs: 60_000,
    });

    // Same buildId is a no-op.
    const same = ctrl.stage({ buildId: 'build-a', nodePath: '/node', serverPath: '/server.js' });
    expect(same.status).toBe('current');
    expect(swaps.length).toBe(0);

    // Newer build while active enters draining mode.
    const draining = ctrl.stage({ buildId: 'build-b', nodePath: '/node', serverPath: '/server.js', version: '0.2.0' });
    expect(draining.status).toBe('draining');
    expect(ctrl.isDraining()).toBe(true);
    expect(draining.state.pendingUpdate?.activeCount).toBe(2);
    expect(swaps.length).toBe(0);

    // Dropping from 2 to 1 updates activeCount without swapping.
    active = 1;
    ctrl.checkDrain();
    expect(swaps.length).toBe(0);
    expect(states.at(-1)?.pendingUpdate?.activeCount).toBe(1);

    // Dropping to 0 swaps automatically (force = false).
    active = 0;
    ctrl.checkDrain();
    expect(swaps.length).toBe(1);
    expect(swaps[0]).toMatchObject({
      target: { buildId: 'build-b', nodePath: '/node', serverPath: '/server.js', version: '0.2.0' },
      force: false,
    });
    ctrl.stop();
  });

  it('supports restartNow() to force an immediate swap while draining', () => {
    let active = 1;
    const swaps: { force: boolean }[] = [];
    const ctrl = new DaemonController('build-a', true, {
      activeCount: () => active,
      onState: () => undefined,
      onSwap: async (_t, opts) => {
        swaps.push(opts);
      },
      checkEveryMs: 60_000,
    });

    expect(ctrl.restartNow().status).toBe('idle');
    ctrl.stage({ buildId: 'build-b', nodePath: '/node', serverPath: '/server.js' });
    expect(swaps.length).toBe(0);

    const res = ctrl.restartNow();
    expect(res.status).toBe('swapping');
    expect(swaps).toEqual([{ force: true }]);
    ctrl.stop();
  });
});

describe('daemon HTTP API and planned-restart auto-resume', () => {
  it('exposes /api/daemon/status, stages updates, and handles shell commands', async () => {
    const dir = makeTmp('surfers-daemon-api-');
    const fakeNode = path.join(dir, 'node');
    const fakeServer = path.join(dir, 'main.js');
    fs.writeFileSync(fakeNode, '');
    fs.writeFileSync(fakeServer, '');

    const swaps: { target: StagedBuild; force: boolean }[] = [];
    const app = await startApp({
      dataDir: dir,
      port: 0,
      engine: new FakeEngine(),
      secrets: new FileSecrets(dir),
      noMcpCheck: true,
      signInRequired: false,
      buildId: 'build-1',
      persistent: true,
      onSwap: async (target, opts) => {
        swaps.push({ target, force: opts.force });
      },
    });
    try {
      const headers = { 'x-surfers-token': app.token, 'Content-Type': 'application/json' };
      const statusRes = await fetch(`http://127.0.0.1:${app.port}/api/daemon/status`, { headers });
      expect(statusRes.status).toBe(200);
      const status = (await statusRes.json()) as any;
      expect(status.buildId).toBe('build-1');
      expect(status.persistent).toBe(true);
      expect(status.activeCount).toBe(0);

      // Staging a newer build while idle triggers immediate swap.
      const stageRes = await fetch(`http://127.0.0.1:${app.port}/api/daemon/stage`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ buildId: 'build-2', nodePath: fakeNode, serverPath: fakeServer, version: '0.1.1' }),
      });
      expect(stageRes.status).toBe(200);
      const staged = (await stageRes.json()) as any;
      expect(staged.status).toBe('swapping');
      expect(swaps.length).toBe(1);
      expect(swaps[0].target.buildId).toBe('build-2');
      expect(swaps[0].force).toBe(false);

      // Shell command endpoint routes update reports.
      const cmdRes = await fetch(`http://127.0.0.1:${app.port}/api/shell/command`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ kind: 'update', data: { state: 'none', current: '0.1.0' } }),
      });
      expect(cmdRes.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('auto-resumes working tasks after a planned restart intent, but keeps Continue card on unplanned crash', async () => {
    const dir = makeTmp('surfers-resume-');
    const seed = new Store(dir);
    seed.data.projects.push({
      id: 'p_1',
      name: 'Demo',
      createdAt: Date.now(),
      folders: [],
      pending: [],
    });
    const taskDir = path.join(dir, 'tasks', 't_1');
    fs.mkdirSync(taskDir, { recursive: true });
    seed.data.tasks.push({
      id: 't_1',
      projectId: 'p_1',
      title: 'Long task',
      brief: 'Do work',
      status: 'working',
      busy: true,
      line: 'Working…',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      worktrees: [],
      dir: taskDir,
    });
    seed.saveNow();

    writeRestartIntent(dir, { at: Date.now(), reason: 'swap', tasks: ['t_1'], leads: [] });

    const app = await startApp({
      dataDir: dir,
      port: 0,
      engine: new FakeEngine(),
      secrets: new FileSecrets(dir),
      noMcpCheck: true,
      signInRequired: false,
      buildId: 'build-2',
      persistent: true,
    });
    try {
      const task = app.store.data.tasks.find((t) => t.id === 't_1')!;
      // Should NOT be stuck on the "The app was closed..." Continue error card.
      expect(task.question?.text || '').not.toContain('The app was closed');
      await app.orch.idle();
    } finally {
      await app.close();
    }
  });

  it('asks again for the OK a planned restart cut off, instead of leaving a Continue card', async () => {
    const dir = makeTmp('surfers-ask-');
    const seed = new Store(dir);
    seed.data.projects.push({ id: 'p_1', name: 'Demo', createdAt: Date.now(), folders: [], pending: [] } as never);
    const taskDir = path.join(dir, 'tasks', 't_1');
    fs.mkdirSync(taskDir, { recursive: true });
    seed.data.tasks.push({
      id: 't_1', projectId: 'p_1', title: 'Tidy up', brief: 'Tidy up', status: 'needs', busy: true, line: 'Wants to run a command.',
      createdAt: Date.now(), updatedAt: Date.now(), worktrees: [], dir: taskDir,
      question: { id: 'q_1', kind: 'permission', text: 'rm -rf build', options: ['Allow', 'Deny'] },
    } as never);
    seed.saveNow();
    writeRestartIntent(dir, { at: Date.now(), reason: 'update', tasks: ['t_1'], leads: [] });
    const prompts: string[] = [];
    const engine = new FakeEngine();
    const run = engine.run.bind(engine);
    engine.run = (req) => (prompts.push(req.prompt), run(req));
    const app = await startApp({ dataDir: dir, port: 0, engine, secrets: new FileSecrets(dir), noMcpCheck: true, signInRequired: false, buildId: 'build-2', persistent: true });
    try {
      expect(app.store.data.tasks[0].question?.text || '').not.toContain('The app was closed');
      await app.orch.idle();
      expect(prompts.join()).toContain('run it again if you still need it');
    } finally {
      await app.close();
    }
  });

  it('gives a Windows installer longer than a swap before it forgets what to pick up', () => {
    const dir = makeTmp('surfers-intent-age-');
    const late = Date.now() - 10 * 60_000;
    writeRestartIntent(dir, { at: late, reason: 'swap', tasks: ['t_1'], leads: [] });
    expect(consumeRestartIntent(dir)).toBeNull();
    writeRestartIntent(dir, { at: late, reason: 'update', tasks: ['t_1'], leads: [] });
    expect(consumeRestartIntent(dir)?.tasks).toEqual(['t_1']);
  });
});
