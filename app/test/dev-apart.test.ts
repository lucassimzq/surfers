// Surfers Dev and the Surfers you use share nothing (channel.ts), one data folder has one server (data-lock.ts), and
// no make target or script here can close, replace or write to the app you use.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chosenPort, devDataDir, homeApp, isInstalled, macLogDir, mayTakeOver, pickChannel, sawApp, scratchName, usualPort } from '../src/server/channel.js';
import { claimDataDir, releaseDataDir, serverOn } from '../src/server/data-lock.js';
import { FakeEngine } from '../src/server/engine.js';
import { startApp } from '../src/server/main.js';
import { defaultDataDir } from '../src/server/store.js';
import { FileSecrets } from '../src/server/secrets.js';

const APP = path.resolve(__dirname, '..');
const ROOT = path.resolve(APP, '..');
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
let root: string;
beforeEach(() => void (root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-apart-'))));
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Surfers Dev', () => {
  it('has its own folder, port, logs and scratch', () => {
    vi.stubEnv('SURFERS_DATA_DIR', '');
    vi.stubEnv('SURFERS_PORT', '');
    const all = () => [defaultDataDir(), usualPort(), chosenPort(), macLogDir(), scratchName()];
    vi.stubEnv('SURFERS_CHANNEL', '');
    const real = all();
    vi.stubEnv('SURFERS_CHANNEL', 'dev');
    const dev = all();
    for (const [i, v] of dev.entries()) expect(v).not.toBe(real[i]);
    expect(devDataDir('/Users/me', 'darwin')).toBe(path.join('/Users/me', 'Library', 'Application Support', 'Surfers Dev'));
  });

  it('is what a server started from a checkout is, but not the app, a test or the CLI', () => {
    const at = (rel: string) => path.join(root, rel);
    fs.mkdirSync(at('app/src-tauri'), { recursive: true });
    const pick = (dir: string, script: string, env: NodeJS.ProcessEnv = {}) => (pickChannel(env, script, dir), env.SURFERS_CHANNEL);
    expect(pick(at('app/dist/server'), at('app/dist/server/main.js'))).toBe('dev');
    expect(pick(at('app/src/server'), at('app/src/server/main.ts'))).toBe('dev');
    expect(pick(at('app/dist/server'), at('app/dist/server/main.js'), { SURFERS_DATA_DIR: '/x' })).toBeUndefined();
    expect(pick(at('app/dist/server'), at('app/dist/cli/index.js'))).toBeUndefined();
    expect(pick(at('Surfers.app/Contents/Resources/sidecar/server'), at('Surfers.app/Contents/Resources/sidecar/server/main.js'))).toBeUndefined();
  });

  it('starts with demo data, signed out, and never writes over a folder in use', () => {
    const script = path.join(APP, 'scripts', 'dev-data.mjs');
    const dir = path.join(root, 'Surfers Dev');
    execFileSync(process.execPath, [script, dir]);
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    expect(state.projects).toHaveLength(2);
    expect(state.settings.toolUpdates).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'relay.json'), 'utf8'))).toEqual({ local: true });
    fs.writeFileSync(path.join(dir, 'state.json'), '{"mine":1}');
    execFileSync(process.execPath, [script, dir]);
    expect(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).toBe('{"mine":1}');
    const real = path.join(root, 'Surfers');
    expect(spawnSync(process.execPath, [script, real]).status).toBe(1);
    expect(fs.existsSync(real)).toBe(false);
  });
});

describe('one server per data folder', () => {
  let kids: ChildProcess[] = [];
  afterEach(() => {
    for (const k of kids) k.kill('SIGKILL');
    kids = [];
  });

  it('takes a free folder, gives it back, and ignores what a crash or another program left', () => {
    expect(claimDataDir(root)).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(root, 'server.lock'), 'utf8')).pid).toBe(process.pid);
    releaseDataDir(root);
    expect(fs.existsSync(path.join(root, 'server.lock'))).toBe(false);
    // A process that is gone, and one that is alive but isn't a server (this test's parent).
    for (const pid of [2 ** 22 + 12345, process.ppid]) {
      fs.writeFileSync(path.join(root, 'server.lock'), JSON.stringify({ pid }));
      expect(serverOn(root), String(pid)).toBeUndefined();
    }
  });

  it('turns a second one away before it reads or writes anything, with a lock or from before there was one', { timeout: 60_000 }, async () => {
    fs.mkdirSync(path.join(root, 'server'));
    fs.writeFileSync(path.join(root, 'server', 'main.js'), 'setTimeout(() => {}, 60000); console.log("up")');
    const first = spawn(process.execPath, [path.join(root, 'server', 'main.js')], { stdio: ['ignore', 'pipe', 'ignore'] });
    kids.push(first);
    await new Promise((r) => first.stdout!.once('data', r));
    for (const file of ['server.lock', 'runtime.json']) {
      const data = path.join(root, 'data-' + file);
      fs.mkdirSync(data);
      fs.writeFileSync(path.join(data, 'state.json'), '{"projects":[],"tasks":[],"messages":[],"prs":[],"notes":[]}');
      fs.writeFileSync(path.join(data, 'agents.json'), '{"pids":[4242]}');
      fs.writeFileSync(path.join(data, file), JSON.stringify({ pid: first.pid }));
      const seen = () => fs.readdirSync(data).map((n) => [n, fs.readFileSync(path.join(data, n), 'utf8')]);
      const before = seen();
      // Another port: that alone never stopped the second one.
      const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/main.ts'], {
        cwd: APP, encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, HOME: root, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: data, SURFERS_PORT: '0', SURFERS_FILE_SECRETS: '1' },
      });
      expect(r.stderr).toContain(`process ${first.pid}`);
      expect(r.status).toBe(1);
      expect(seen()).toEqual(before);
    }
  });
});

describe('the server of the installed app', () => {
  it('knows an installed app from a build in a checkout, a mounted disk or the Trash', () => {
    for (const p of ['/Applications/Surfers.app', '/Users/me/Applications/Surfers.app']) expect(isInstalled(p, '/Users/me'), p).toBe(true);
    for (const p of [undefined, '', '/Applications', '/Users/me/code/surfers/app/src-tauri/target/release/Surfers.app', '/Volumes/Surfers/Surfers.app', '/Users/me/.Trash/Surfers.app', '/Applications/../tmp/Surfers.app'])
      expect(isInstalled(p, '/Users/me'), String(p)).toBe(false);
  });

  it.skipIf(!MAC)('stays on its build when any other copy opens', async () => {
    // Stands for the app in Applications: any one that is there on this Mac.
    const installed = ['/Applications', '/System/Applications'].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).map((n) => path.join(d, n)) : [])).find((p) => p.startsWith('/Applications/') && p.endsWith('.app'));
    if (!installed) return;
    const file = path.join(root, 'main.js');
    fs.writeFileSync(file, '');
    const swaps: string[] = [];
    const app = await startApp({ dataDir: path.join(root, 'data'), port: 0, engine: new FakeEngine(), secrets: new FileSecrets(root), noMcpCheck: true, signInRequired: false, buildId: 'release', persistent: true, onSwap: async (t) => void swaps.push(t.buildId) });
    const stop = new AbortController();
    try {
      const post = (p: string, body: object) => fetch(`http://127.0.0.1:${app.port}${p}`, { method: 'POST', headers: { 'x-surfers-token': app.token, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
      const attach = async (from: string) => void (await fetch(`http://127.0.0.1:${app.port}/api/shell/events?t=${app.token}&from=${encodeURIComponent(from)}`, { signal: stop.signal }));
      await attach('/Users/me/code/surfers/Surfers.app');
      expect(homeApp()).toBe('');
      expect(mayTakeOver(undefined)).toBe(true);
      await attach(installed);
      expect(homeApp()).toBe(installed);
      const build = { buildId: 'branch', nodePath: file, serverPath: file, force: true };
      expect(await post('/api/daemon/stage', build)).toBe(409); // an older build, which doesn't say what it is
      expect(await post('/api/daemon/stage', { ...build, from: '/Users/me/code/surfers/Surfers.app' })).toBe(409);
      expect(await post('/api/daemon/shutdown', {})).toBe(409); // an older checkout's `make app-stop`
      expect(swaps).toEqual([]);
      expect(await post('/api/daemon/stage', { ...build, buildId: 'update', from: installed })).toBe(200); // its own update
      await vi.waitFor(() => expect(swaps).toEqual(['update']));
      // Once it is gone from Applications, another copy may have the server.
      sawApp('/Applications/Not here (surfers test).app');
      expect(mayTakeOver(undefined)).toBe(true);
    } finally {
      stop.abort();
      await app.close();
    }
  });
});

describe.skipIf(WIN)('the scripts', () => {
  const make = fs.readFileSync(path.join(ROOT, 'Makefile'), 'utf8');

  it('refuse to quit anything but Surfers Dev', () => {
    const quit = (app: string, data: string) => spawnSync('sh', [path.join(ROOT, 'scripts/app-quit.sh'), app, data], { encoding: 'utf8', env: { ...process.env, STOP_DAEMON: '1' } });
    const dev = path.join(root, 'Surfers Dev.app');
    for (const [app, data] of [['', ''], ['/Applications/Surfers.app', root], [path.join(root, 'Surfers.app'), root], [dev, path.join(root, 'Surfers')], [dev, path.join(root, 'Agent Orchestrator')], [dev, '']]) {
      const r = quit(app, data);
      expect(r.status, `${app} ${data}`).toBe(1);
      expect(r.stdout).toMatch(/^Not /);
    }
    expect(quit(dev, path.join(root, 'Surfers Dev')).status).toBe(0);
    // Only by the app's own path, never by a name or id other copies have.
    const text = fs.readFileSync(path.join(ROOT, 'scripts/app-quit.sh'), 'utf8');
    expect(text).not.toMatch(/\bpkill\b|application id/);
  });

  it('never open, quit or point at the real app from make', () => {
    // A recipe line with $(MAKE) in it runs even under -n, so none of these may have one: this test would start the app.
    for (const t of ['app-open', 'app-stop', 'app-debug', 'start', 'demo', 'dev']) expect(make.split(`\n${t}:`)[1].split('\n\n')[0], t).not.toContain('$(MAKE)');
    // Both ways, wherever this runs: your checkout (Surfers Dev) and a task's copy (Surfers Task on a throwaway folder).
    const real = /\/Surfers\.app|Application Support\/Surfers(?! Dev\b)|SURFERS_BUILD_CHANNEL= /;
    for (const yours of ['open "x/Surfers.app"', '"/Users/me/Library/Application Support/Surfers"', '/Users/me/Library/Application Support/Surfers/state.json']) expect(yours).toMatch(real);
    for (const [copy, name] of [['', 'Surfers Dev'], ['/.surfers/worktrees/', 'Surfers Task']]) {
      for (const t of ['app-open', 'app-stop', 'app-debug', 'start', 'demo', 'dev']) {
        const out = execFileSync('make', ['-n', t, `TASK_COPY=${copy}`], { cwd: ROOT, encoding: 'utf8', timeout: 10_000 });
        expect(out, `${name}: ${t}`).not.toMatch(real);
        if (t.startsWith('app-')) expect(out, t).toContain(`${name}.app`);
      }
    }
    expect(make).toMatch(/^app-dev:.*\n(?:.*\n)*?\t\$\(MAKE\) --no-print-directory dev-app app-open/m);
  });
});
