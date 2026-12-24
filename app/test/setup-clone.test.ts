import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { cloneKeptInstall, cloneMatchingDirs, cloneNodeModules, installedMatches, keepInstall, keptRoot, tidyKept } from '../src/server/worktree-setup';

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

/*
 * Your own folder is often behind the task copies (a lock file changed on main, or you pulled without installing),
 * so cloning from it alone stops working: 62 tasks in a row ran npm ci for about 9 s each. What a task copy's own
 * npm ci installed is kept, and the next copy with the same lock files is cloned from that.
 */
describe.skipIf(process.platform !== 'darwin')('keepInstall and cloneKeptInstall', () => {
  let tmp: string;
  let kept: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-kept-'));
    kept = path.join(tmp, 'kept');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('sets up the next copy with the same lock files from the first copy that ran npm ci', async () => {
    const first = path.join(tmp, 'first');
    npmFolder(first); // as the task copy looks after its own npm ci
    expect(await keepInstall(kept, first, 'npm ci')).toBe(true);
    // What the first task does to its packages afterwards never reaches the next one.
    fs.writeFileSync(path.join(first, 'node_modules', 'left-pad', 'index.js'), 'changed by the task');
    const next = path.join(tmp, 'next');
    copyOf(first, next);
    expect(await cloneKeptInstall(kept, next, 'npm ci')).toMatchObject({ dirs: [''] });
    expect(fs.readFileSync(path.join(next, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1;\n');
    expect(fs.existsSync(path.join(next, 'node_modules', '.package-lock.json'))).toBe(true);
  });

  it('covers each folder one down, like the setup command', async () => {
    const first = path.join(tmp, 'first');
    npmFolder(path.join(first, 'app'));
    npmFolder(path.join(first, 'relay'));
    const cmd = '(cd app && npm ci) && (cd relay && npm ci)';
    expect(await keepInstall(kept, first, cmd)).toBe(true);
    const next = path.join(tmp, 'next');
    copyOf(path.join(first, 'app'), path.join(next, 'app'));
    copyOf(path.join(first, 'relay'), path.join(next, 'relay'));
    expect((await cloneKeptInstall(kept, next, cmd))?.dirs.sort()).toEqual(['app', 'relay']);
    expect(fs.existsSync(path.join(next, 'relay', 'node_modules', 'left-pad', 'index.js'))).toBe(true);
  });

  it('runs the real command when the lock files differ, or it is not a plain npm ci', async () => {
    const first = path.join(tmp, 'first');
    npmFolder(first);
    await keepInstall(kept, first, 'npm ci');
    // A branch with other packages.
    const other = path.join(tmp, 'other');
    copyOf(first, other);
    fs.writeFileSync(path.join(other, 'package-lock.json'), JSON.stringify({ ...LOCK, name: 'other' }));
    expect(await cloneKeptInstall(kept, other, 'npm ci')).toBeNull();
    expect(fs.existsSync(path.join(other, 'node_modules'))).toBe(false);
    // The same lock with another package.json.
    const edited = path.join(tmp, 'edited');
    copyOf(first, edited);
    fs.writeFileSync(path.join(edited, 'package.json'), JSON.stringify({ ...PKG, scripts: { postinstall: 'node setup.js' } }));
    expect(await cloneKeptInstall(kept, edited, 'npm ci')).toBeNull();
    // Your own command, another system, nothing kept yet.
    const same = path.join(tmp, 'same');
    copyOf(first, same);
    expect(await cloneKeptInstall(kept, same, 'npm ci && npm run build')).toBeNull();
    expect(await cloneKeptInstall(kept, same, 'npm ci', 'linux')).toBeNull();
    expect(await cloneKeptInstall(path.join(tmp, 'none'), same, 'npm ci')).toBeNull();
    expect(await keepInstall(kept, first, 'npm ci && npm run build')).toBe(false);
    expect(await keepInstall(kept, first, 'npm ci', 'linux')).toBe(false);
    // A project whose own install scripts npm ci would run could never be cloned, so it takes no room either.
    const scripted = path.join(tmp, 'scripted');
    npmFolder(scripted, { pkg: { ...PKG, scripts: { postinstall: 'node setup.js' } } });
    expect(await keepInstall(kept, scripted, 'npm ci')).toBe(false);
    const scriptedNext = path.join(tmp, 'scripted-next');
    copyOf(scripted, scriptedNext);
    expect(await cloneKeptInstall(kept, scriptedNext, 'npm ci')).toBeNull();
    expect(fs.readdirSync(kept)).toHaveLength(1);
  });

  /** Keeps an install with its own package.json in a repo's folder, last used `daysAgo`. Answers its name there. */
  const keptOne = async (repo: string, version: string, daysAgo: number) => {
    const copy = path.join(tmp, 'copy-' + path.basename(repo) + version);
    npmFolder(copy, { pkg: { ...PKG, version } });
    const root = keptRoot(tmp, repo);
    const before = fs.existsSync(root) ? fs.readdirSync(root) : [];
    expect(await keepInstall(root, copy, 'npm ci')).toBe(true);
    const made = fs.readdirSync(root).find((n) => !before.includes(n))!;
    const at = new Date(Date.now() - daysAgo * 86400_000);
    fs.utimesSync(path.join(root, made), at, at);
    return { root, made, copy };
  };

  it('keeps the newest two of each repo', async () => {
    const mine = [await keptOne('/repo/a', '1.0.0', 3), await keptOne('/repo/a', '1.0.1', 2), await keptOne('/repo/a', '1.0.2', 1)];
    const other = await keptOne('/repo/b', '1.0.0', 4);
    expect(await tidyKept(tmp)).toBe(1);
    expect(fs.readdirSync(mine[0].root).sort()).toEqual([mine[1].made, mine[2].made].sort());
    // A busy repo never pushes out another's.
    expect(fs.readdirSync(other.root)).toEqual([other.made]);
  });

  it('drops one no task used for two weeks, and keeps one that was just used', async () => {
    const idle = await keptOne('/repo/a', '1.0.0', 15);
    const used = await keptOne('/repo/b', '1.0.0', 15);
    const next = path.join(tmp, 'next');
    copyOf(used.copy, next);
    expect(await cloneKeptInstall(used.root, next, 'npm ci')).not.toBeNull();
    // Cut off by a quit while it was made: gone after a day, like one from today isn't.
    const cut = path.join(used.root, used.made + '.making-1-1');
    const making = path.join(used.root, used.made + '.making-2-2');
    for (const d of [cut, making]) fs.mkdirSync(d);
    fs.utimesSync(cut, new Date(Date.now() - 2 * 86400_000), new Date(Date.now() - 2 * 86400_000));
    expect(await tidyKept(tmp)).toBe(2);
    expect(fs.existsSync(idle.root)).toBe(false);
    expect(fs.readdirSync(used.root).sort()).toEqual([used.made, path.basename(making)].sort());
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

  it('gets node_modules cloned before its first turn, and only the agent is told', async () => {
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
    // A setup that went fine says nothing in the job's talk (owner, 2026-12-21: technical noise).
    expect(app.store.data.messages.filter((m) => m.taskId === t.id && m.role === 'system')).toEqual([]);
    expect(spy.turns[0].system).toContain('packages are installed: the app copied node_modules');
  });

  it('is set up from an earlier copy when your folder has no packages installed', async () => {
    const r = path.join(tmp, 'site');
    fs.mkdirSync(path.join(r, 'package'), { recursive: true });
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: r });
    g('init', '-q', '-b', 'main');
    // One package that installs from a file in the repo, so npm ci needs no network.
    fs.writeFileSync(path.join(r, 'package', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
    fs.writeFileSync(path.join(r, 'package', 'index.js'), 'module.exports = 1;\n');
    execFileSync('tar', ['-czf', 'dep-1.0.0.tgz', 'package'], { cwd: r });
    fs.rmSync(path.join(r, 'package'), { recursive: true });
    const integrity = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(path.join(r, 'dep-1.0.0.tgz'))).digest('base64');
    fs.writeFileSync(path.join(r, 'package.json'), JSON.stringify({ name: 'site', version: '1.0.0', dependencies: { dep: 'file:dep-1.0.0.tgz' } }));
    fs.writeFileSync(
      path.join(r, 'package-lock.json'),
      JSON.stringify({ name: 'site', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'site', version: '1.0.0', dependencies: { dep: 'file:dep-1.0.0.tgz' } }, 'node_modules/dep': { version: '1.0.0', resolved: 'file:dep-1.0.0.tgz', integrity } } }),
    );
    fs.writeFileSync(path.join(r, '.gitignore'), 'node_modules/\n');
    g('add', '.');
    g('commit', '-qm', 'init');
    const p = await app.orch.createProject({ name: 'site', folders: [r] });
    const started = async (title: string, turns: number) => {
      const t = await app.orch.startTask(app.store.project(p.id), { brief: 'do it', title } as any);
      const end = Date.now() + 25_000;
      while (spy.turns.length < turns && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
      return app.store.data.tasks.find((x) => x.id === t.id)!;
    };
    // Your folder has no node_modules: the first copy runs the real command.
    const first = await started('Add search', 1);
    expect(first.setup).toEqual([expect.objectContaining({ command: 'npm ci', ok: true, running: false })]);
    expect(first.setup![0].cloned).toBeUndefined();
    expect(fs.existsSync(path.join(first.worktrees[0].path, 'node_modules', 'dep', 'index.js'))).toBe(true);
    // The next one doesn't: it gets the first copy's install, before its first turn.
    const next = await started('Add filters', 2);
    expect(next.setup).toEqual([expect.objectContaining({ command: 'npm ci', ok: true, cloned: true, running: false })]);
    expect(fs.readFileSync(path.join(next.worktrees[0].path, 'node_modules', 'dep', 'index.js'), 'utf8')).toBe('module.exports = 1;\n');
    expect(app.store.data.messages.filter((m) => m.taskId === next.id && m.role === 'system')).toEqual([]);
    expect(spy.turns[1].system).toContain('packages are installed: the app copied node_modules');
    await app.orch.idle();
  });
});
