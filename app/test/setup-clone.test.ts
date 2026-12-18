import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { cloneMatchingDirs, cloneNodeModules, installedMatches } from '../src/server/worktree-setup';

/*
 * A new task copy that only needs npm ci gets node_modules cloned from your folder (APFS copy-on-write) when the
 * lock file is the same and your node_modules matches it. Anything else runs the setup command as before.
 */

const LOCK = {
  name: 'site',
  lockfileVersion: 3,
  requires: true,
  packages: {
    '': { name: 'site', dependencies: { 'left-pad': '1.3.0' } },
    'node_modules/left-pad': { version: '1.3.0', resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz' },
    'node_modules/fsevents': { version: '2.3.3', optional: true },
  },
};
const HIDDEN = { name: 'site', lockfileVersion: 3, requires: true, packages: { 'node_modules/left-pad': { version: '1.3.0' } } };
const PKG = { name: 'site', dependencies: { 'left-pad': '1.3.0' } };

/** A folder as npm ci leaves it: package.json, its lock, and node_modules with npm's record of what it installed. */
function npmFolder(dir: string, opts: { pkg?: object; hidden?: object } = {}) {
  fs.mkdirSync(path.join(dir, 'node_modules', 'left-pad'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(opts.pkg || PKG));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(LOCK));
  fs.writeFileSync(path.join(dir, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify(opts.hidden || HIDDEN));
}
/** The task copy: the tracked files only. */
function copyOf(from: string, to: string) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(from, f), path.join(to, f));
}

describe('installedMatches', () => {
  it('needs every package the lock asks for at its version, optional ones aside', () => {
    expect(installedMatches(LOCK, HIDDEN)).toBe(true);
    expect(installedMatches(LOCK, { packages: {} })).toBe(false);
    expect(installedMatches(LOCK, { packages: { 'node_modules/left-pad': { version: '1.2.0' } } })).toBe(false);
    expect(installedMatches(LOCK, { packages: { ...HIDDEN.packages, 'node_modules/extra': { version: '1.0.0' } } })).toBe(false);
    expect(installedMatches({ lockfileVersion: 1, dependencies: {} }, HIDDEN)).toBe(false);
    expect(installedMatches(LOCK, null)).toBe(false);
  });
});

describe.skipIf(process.platform !== 'darwin')('cloneNodeModules', () => {
  let tmp: string;
  let repo: string;
  let dest: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-clone-'));
    repo = path.join(tmp, 'repo');
    dest = path.join(tmp, 'copy');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('clones node_modules when the lock is the same and node_modules matches it', async () => {
    npmFolder(repo);
    copyOf(repo, dest);
    const r = await cloneNodeModules(repo, dest, 'npm ci');
    expect(r).toMatchObject({ dirs: [''] });
    expect(fs.readFileSync(path.join(dest, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1;\n');
    // A clone, not a link: changing the copy leaves your folder alone.
    fs.writeFileSync(path.join(dest, 'node_modules', 'left-pad', 'index.js'), 'changed');
    expect(fs.readFileSync(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1;\n');
  });

  it('clones each folder one down too, or none of them', async () => {
    npmFolder(path.join(repo, 'app'));
    npmFolder(path.join(repo, 'relay'));
    copyOf(path.join(repo, 'app'), path.join(dest, 'app'));
    copyOf(path.join(repo, 'relay'), path.join(dest, 'relay'));
    const cmd = '(cd app && npm ci) && (cd relay && npm ci)';
    expect((await cloneNodeModules(repo, dest, cmd))?.dirs.sort()).toEqual(['app', 'relay']);
    // relay's lock changed in the copy: nothing is cloned and the command runs.
    fs.rmSync(path.join(dest, 'app', 'node_modules'), { recursive: true });
    fs.rmSync(path.join(dest, 'relay', 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(dest, 'relay', 'package-lock.json'), '{}');
    expect(await cloneNodeModules(repo, dest, cmd)).toBeNull();
    expect(fs.existsSync(path.join(dest, 'app', 'node_modules'))).toBe(false);
    // Partial cloning clones matching sibling folders (app) and leaves only the changed folder (relay) for npm ci.
    const partial = await cloneMatchingDirs(repo, dest, cmd);
    expect(partial).toMatchObject({ cloned: ['app'], remainingCommand: '(cd relay && npm ci)' });
    expect(fs.existsSync(path.join(dest, 'app', 'node_modules', 'left-pad', 'index.js'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'relay', 'node_modules'))).toBe(false);
  });

  it('runs npm ci in an npm workspaces repo, whose packages have node_modules of their own (review)', async () => {
    const wsLock = { ...LOCK, packages: { ...LOCK.packages, 'packages/a': { name: 'a', version: '1.0.0' }, 'packages/a/node_modules/x': { version: '1.0.0' }, 'node_modules/a': { resolved: 'packages/a', link: true } } };
    // npm's own record lists the workspace and its nested install too, so installedMatches alone can't tell.
    const wsHidden = { ...HIDDEN, packages: { ...HIDDEN.packages, 'packages/a': { name: 'a', version: '1.0.0' }, 'packages/a/node_modules/x': { version: '1.0.0' }, 'node_modules/a': { link: true } } };
    // Declared as workspaces.
    npmFolder(repo, { pkg: { ...PKG, workspaces: ['packages/*'] }, hidden: wsHidden });
    fs.writeFileSync(path.join(repo, 'package-lock.json'), JSON.stringify(wsLock));
    copyOf(repo, dest);
    expect(await cloneNodeModules(repo, dest, 'npm ci')).toBeNull();
    // A lock with installs outside the root node_modules, even without the field.
    fs.rmSync(repo, { recursive: true });
    fs.rmSync(dest, { recursive: true });
    npmFolder(repo, { hidden: wsHidden });
    fs.writeFileSync(path.join(repo, 'package-lock.json'), JSON.stringify(wsLock));
    copyOf(repo, dest);
    expect(await cloneNodeModules(repo, dest, 'npm ci')).toBeNull();
    expect(fs.existsSync(path.join(dest, 'node_modules'))).toBe(false);
  });

  it('runs the real command otherwise', async () => {
    npmFolder(repo);
    copyOf(repo, dest);
    // Your own command, or not on a Mac.
    expect(await cloneNodeModules(repo, dest, 'npm ci && npm run build')).toBeNull();
    expect(await cloneNodeModules(repo, dest, 'npm ci', 'linux')).toBeNull();
    // The copy's lock differs (a branch with other packages).
    fs.writeFileSync(path.join(dest, 'package-lock.json'), JSON.stringify({ ...LOCK, name: 'other' }));
    expect(await cloneNodeModules(repo, dest, 'npm ci')).toBeNull();
    copyOf(repo, dest);
    // Your node_modules is behind its lock (pulled, not installed).
    fs.writeFileSync(path.join(repo, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: {} }));
    expect(await cloneNodeModules(repo, dest, 'npm ci')).toBeNull();
    // npm ci would run the project's own install scripts.
    fs.rmSync(repo, { recursive: true });
    npmFolder(repo, { pkg: { ...PKG, scripts: { postinstall: 'node setup.js' } } });
    copyOf(repo, dest);
    expect(await cloneNodeModules(repo, dest, 'npm ci')).toBeNull();
    // Another package manager.
    fs.rmSync(repo, { recursive: true });
    npmFolder(repo);
    copyOf(repo, dest);
    fs.rmSync(path.join(repo, 'package-lock.json'));
    fs.writeFileSync(path.join(repo, 'yarn.lock'), '');
    expect(await cloneNodeModules(repo, dest, 'yarn install --frozen-lockfile')).toBeNull();
    expect(fs.existsSync(path.join(dest, 'node_modules'))).toBe(false);
  });
});

class Spy extends FakeEngine {
  turns: TurnRequest[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    this.turns.push(req);
    return super.run(req);
  }
}

describe.skipIf(process.platform !== 'darwin')('a new task copy', { timeout: 30_000 }, () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  let spy: Spy;
  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-clone-task-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    spy = new Spy();
    app = await startApp({ dataDir: data, port: 0, engine: spy, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('gets node_modules cloned before its first turn, and the agent is told', async () => {
    const r = path.join(tmp, 'site');
    fs.mkdirSync(r);
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: r });
    g('init', '-q', '-b', 'main');
    npmFolder(r);
    fs.writeFileSync(path.join(r, '.gitignore'), 'node_modules/\n');
    g('add', '.');
    g('commit', '-qm', 'init');
    const p = await app.orch.createProject({ name: 'site', folders: [r] });
    const t = await app.orch.startTask(app.store.project(p.id), { brief: 'do it', title: 'Add search' } as any);
    const end = Date.now() + 20_000;
    while (!spy.turns.length && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
    const task = app.store.data.tasks.find((x) => x.id === t.id)!;
    const copy = task.worktrees[0].path;
    // Ready before the first turn: never a half-installed copy.
    expect(fs.existsSync(path.join(copy, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
    expect(task.setup).toEqual([expect.objectContaining({ command: 'npm ci', ok: true, cloned: true, running: false })]);
    const lines = app.store.data.messages.filter((m) => m.taskId === t.id && m.role === 'system').map((m) => m.text);
    expect(lines.some((l) => /^Set up site without running npm ci: copied node_modules from your folder/.test(l))).toBe(true);
    expect(spy.turns[0].system).toContain('packages are installed: the app copied node_modules');
  });
});
