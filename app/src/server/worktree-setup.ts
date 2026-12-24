/**
 * Getting a new task copy ready: copy the git-ignored files it needs (like .env) and run the
 * project's setup command (like npm ci), since a fresh worktree has neither.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git, isOurFolder } from './git.js';
import { killTree, realPath, RM_TREE, spawnShell, gitBash, isWin } from './platform.js';

const LOCKS: [string, string][] = [
  ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile'],
  ['yarn.lock', 'yarn install --frozen-lockfile'],
  ['bun.lock', 'bun install --frozen-lockfile'],
  ['bun.lockb', 'bun install --frozen-lockfile'],
  ['package-lock.json', 'npm ci'],
];

/** A setup command guessed from the lock files at the repo root and one folder down. Empty when there's nothing to install. */
export function guessSetup(repo: string): string {
  // Windows without Git Bash runs it in cmd.exe, where ( ) is no subshell and ' ' quotes nothing: pushd, "…", popd.
  const cmdExe = isWin && !gitBash();
  return lockDirs(repo)
    .map(({ rel, cmd }) => (!rel ? cmd : cmdExe ? `pushd "${rel}" && ${cmd} && popd` : `(cd ${shellWord(rel)} && ${cmd})`))
    .join(' && ');
}

/** Each folder guessSetup installs in (the repo root and one folder down), with its lock file and command. */
function lockDirs(repo: string): { rel: string; lock: string; cmd: string }[] {
  const found: { rel: string; lock: string; cmd: string }[] = [];
  const look = (dir: string, rel: string) => {
    for (const [file, cmd] of LOCKS) {
      if (fs.existsSync(path.join(dir, file))) {
        found.push({ rel, lock: file, cmd });
        return true;
      }
    }
    return false;
  };
  look(repo, '');
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(repo, { withFileTypes: true });
  } catch {
    /* unreadable: no guess */
  }
  for (const d of entries) {
    if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'node_modules') continue;
    look(path.join(repo, d.name), d.name);
  }
  return found;
}

/** npm runs these of the repo's own package.json during npm ci; a clone wouldn't, so their presence means npm ci. */
const NPM_CI_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];

/**
 * Whether node_modules holds exactly what package-lock.json asks for, from npm's own record of what it installed
 * (node_modules/.package-lock.json): every installed package is in the lock at the same version, and every package
 * the lock needs is installed. Optional ones may be missing (not for this Mac). An old lock without packages: no.
 */
export function installedMatches(lock: unknown, hidden: unknown): boolean {
  type Pkgs = Record<string, { version?: string; link?: boolean; optional?: boolean; devOptional?: boolean }>;
  const want = (lock as { packages?: Pkgs })?.packages;
  const have = (hidden as { packages?: Pkgs })?.packages;
  if (!want || !have || typeof want !== 'object' || typeof have !== 'object') return false;
  for (const [k, h] of Object.entries(have)) {
    const w = want[k];
    if (!w || w.version !== h.version || !!w.link !== !!h.link) return false;
  }
  for (const [k, w] of Object.entries(want)) {
    if (k === '' || have[k] || w.optional || w.devOptional) continue;
    return false;
  }
  return true;
}

function sameFile(a: string, b: string): boolean {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

const exec = (cmd: string, args: string[], timeout: number) =>
  new Promise<boolean>((resolve) => execFile(cmd, args, { timeout }, (e) => resolve(!e)));

/**
 * Clones a folder on APFS without copying its bytes. First the whole tree in one clonefileat(2) call (well under a
 * second for a big node_modules), through the system Perl since Node has no binding for it; else file by file with
 * cp -c. False when neither works (another disk, not APFS); nothing is left behind then.
 */
async function cloneTree(from: string, to: string): Promise<boolean> {
  // clonefileat(AT_FDCWD, from, AT_FDCWD, to, 0); 462 is SYS_clonefileat on macOS.
  if (fs.existsSync('/usr/bin/perl') && (await exec('/usr/bin/perl', ['-e', 'exit(syscall(462, -2, $ARGV[0], -2, $ARGV[1], 0) == 0 ? 0 : 1)', from, to], 60_000))) return true;
  fs.rmSync(to, RM_TREE);
  if (await exec('/bin/cp', ['-cR', from, to], 10 * 60_000)) return true;
  fs.rmSync(to, RM_TREE);
  return false;
}

export interface CloneResult {
  seconds: number;
  /** The folders whose node_modules were cloned, relative to the repo ('' for its root). */
  dirs: string[];
}

/** Whether a folder's node_modules is all npm ci would make there: what its lock asks for, and no install steps of its own. */
function wholeInstall(dir: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (NPM_CI_SCRIPTS.some((k) => pkg?.scripts?.[k])) return false;
    // Workspaces: npm ci also installs into each package's own node_modules, which a clone of the root one misses.
    if (pkg?.workspaces) return false;
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
    if (Object.keys(lock?.packages || {}).some((k) => k !== '' && !k.startsWith('node_modules/'))) return false;
    return installedMatches(lock, JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', '.package-lock.json'), 'utf8')));
  } catch {
    return false;
  }
}

/** Whether a single npm folder's node_modules in `repo` can be APFS-cloned into `dest` instead of running `npm ci`. */
function canCloneDir(repo: string, dest: string, rel: string): boolean {
  const src = path.join(repo, rel);
  const out = path.join(dest, rel);
  if (!sameFile(path.join(src, 'package.json'), path.join(out, 'package.json'))) return false;
  if (!sameFile(path.join(src, 'package-lock.json'), path.join(out, 'package-lock.json'))) return false;
  return !fs.existsSync(path.join(out, 'node_modules')) && wholeInstall(src);
}

/**
 * The quick way to set up a task copy that only needs npm ci: when every folder the guessed command would install in
 * uses npm without workspaces (everything installs under its own node_modules), has the same package.json and
 * package-lock.json as your folder, runs no install scripts of its own,
 * and your folder's node_modules is exactly what that lock asks for, node_modules is cloned from your folder
 * (APFS copy-on-write) instead. The result is what npm ci would make, in well under a second. Anything else
 * (another package manager, your own setup command, a changed lock, a stale or missing node_modules, not a Mac,
 * a failed clone) answers null and the real command runs as before. It is all or nothing: a partial clone is undone.
 */
export async function cloneNodeModules(repo: string, dest: string, command: string, platform = process.platform): Promise<CloneResult | null> {
  if (platform !== 'darwin' || !command || command !== guessSetup(repo)) return null;
  const dirs = lockDirs(repo);
  if (!dirs.length || dirs.some((d) => d.lock !== 'package-lock.json')) return null;
  for (const { rel } of dirs) if (!canCloneDir(repo, dest, rel)) return null;
  const started = Date.now();
  const ok = await Promise.all(dirs.map(({ rel }) => cloneTree(path.join(repo, rel, 'node_modules'), path.join(dest, rel, 'node_modules'))));
  if (ok.some((x) => !x)) {
    for (let i = 0; i < dirs.length; i++) if (ok[i]) fs.rmSync(path.join(dest, dirs[i].rel, 'node_modules'), RM_TREE);
    return null;
  }
  return { seconds: Math.round((Date.now() - started) / 100) / 10, dirs: dirs.map((d) => d.rel) };
}

export interface PartialCloneResult {
  seconds: number;
  cloned: string[];
  remainingCommand: string;
}

/**
 * Per-folder APFS cloning for multi-folder guessed setup commands (like `(cd app && npm ci) && (cd relay && npm ci)`):
 * clones whichever npm folders match and returns a setup command for only the remaining folders, avoiding a full
 * reinstall of already-matching packages when one sibling folder's lock or node_modules differs.
 */
export async function cloneMatchingDirs(repo: string, dest: string, command: string, platform = process.platform): Promise<PartialCloneResult | null> {
  if (platform !== 'darwin' || !command || command !== guessSetup(repo)) return null;
  const dirs = lockDirs(repo);
  if (dirs.length < 2) return null;
  const eligible = dirs.filter((d) => d.lock === 'package-lock.json' && canCloneDir(repo, dest, d.rel));
  if (!eligible.length) return null;
  const started = Date.now();
  const ok = await Promise.all(eligible.map(({ rel }) => cloneTree(path.join(repo, rel, 'node_modules'), path.join(dest, rel, 'node_modules'))));
  const cloned = new Set<string>();
  for (let i = 0; i < eligible.length; i++) if (ok[i]) cloned.add(eligible[i].rel);
  if (!cloned.size) return null;
  const cmdExe = isWin && !gitBash();
  const remaining = dirs
    .filter((d) => !cloned.has(d.rel))
    .map(({ rel, cmd }) => (!rel ? cmd : cmdExe ? `pushd "${rel}" && ${cmd} && popd` : `(cd ${shellWord(rel)} && ${cmd})`))
    .join(' && ');
  return { seconds: Math.round((Date.now() - started) / 100) / 10, cloned: [...cloned], remainingCommand: remaining };
}

/**
 * How many kept installs stay for each repo: the lock files main has now, and one more (a branch that changes
 * packages, or main before its last change). Each takes real room once the copy it came from is gone, as much as one
 * node_modules, so one that no task used for two weeks goes too.
 */
const KEPT_MAX = 2;
const KEPT_UNUSED_MS = 14 * 86400_000;
/** A finished kept install's folder name (keptDir). One still being made has more after it. */
const KEPT_NAME = /^[0-9a-f]{24}$/;

/** Where the installs kept for a repo are. Each repo has its own folder, so a busy one never pushes out another's. */
export function keptRoot(dataDir: string, repo: string): string {
  return path.join(dataDir, 'setup-kept', crypto.createHash('sha256').update(repo).digest('hex').slice(0, 16));
}

/**
 * The folder a copy's install is kept in: named by the setup command and each installed folder's package.json and
 * package-lock.json, so the same files always mean the same folder. Null when the copy isn't an npm-only install.
 */
function keptDir(root: string, copy: string, command: string): string | null {
  if (!command || command !== guessSetup(copy)) return null;
  const dirs = lockDirs(copy);
  if (!dirs.length || dirs.some((d) => d.lock !== 'package-lock.json')) return null;
  const hash = crypto.createHash('sha256').update(command);
  try {
    for (const { rel } of dirs) {
      hash.update('\0' + rel + '\0');
      hash.update(fs.readFileSync(path.join(copy, rel, 'package.json')));
      hash.update('\0');
      hash.update(fs.readFileSync(path.join(copy, rel, 'package-lock.json')));
    }
  } catch {
    return null;
  }
  return path.join(root, hash.digest('hex').slice(0, 24));
}

/**
 * Keeps what a setup command just installed in a task copy, for the next copy with the same lock files: your own
 * folder is often a few commits behind the tasks (or its node_modules is), so cloning from it alone stopped working
 * the day a lock file changed and every task ran npm ci again. A clone (copy-on-write), taken before the task's agent
 * starts, so nothing the task does later reaches it. Mac only, npm only, and only what cloneKeptInstall would use.
 */
export async function keepInstall(root: string, copy: string, command: string, platform = process.platform): Promise<boolean> {
  if (platform !== 'darwin') return false;
  const dir = keptDir(root, copy, command);
  if (!dir) return false;
  if (fs.existsSync(dir)) return true;
  const dirs = lockDirs(copy);
  if (dirs.some(({ rel }) => !wholeInstall(path.join(copy, rel)))) return false;
  const making = `${dir}.making-${process.pid}-${Date.now()}`;
  try {
    for (const { rel } of dirs) {
      fs.mkdirSync(path.join(making, rel), { recursive: true });
      for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(copy, rel, f), path.join(making, rel, f));
      if (!(await cloneTree(path.join(copy, rel, 'node_modules'), path.join(making, rel, 'node_modules')))) throw new Error('no clone');
    }
    fs.renameSync(making, dir);
    return true;
  } catch {
    // No clone here, or another task with the same lock files kept its own a moment ago.
    await fs.promises.rm(making, RM_TREE).catch(() => undefined);
    return false;
  }
}

/**
 * Removes the kept installs no longer worth their room: past the newest KEPT_MAX of a repo, or not used for two weeks.
 * Tens of thousands of small files, so it goes on in the background, one after another. Returns how many went.
 */
export async function tidyKept(dataDir: string, now = Date.now()): Promise<number> {
  const top = path.join(dataDir, 'setup-kept');
  const inside = async (dir: string) => {
    const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
    const all = await Promise.all(names.map(async (name) => ({ name, dir: path.join(dir, name), at: (await fs.promises.stat(path.join(dir, name)).catch(() => undefined))?.mtimeMs ?? 0 })));
    return all.sort((a, b) => b.at - a.at);
  };
  let gone = 0;
  for (const repo of await inside(top)) {
    let newer = 0;
    for (const k of await inside(repo.dir)) {
      // One being made right now is left alone; one cut off by a quit is old by the next time.
      const spare = KEPT_NAME.test(k.name) ? ++newer > KEPT_MAX || now - k.at > KEPT_UNUSED_MS : now - k.at > 86400_000;
      if (!spare) continue;
      try {
        // A task took it up since: it stays. Else it's renamed first, so no task finds it half gone.
        if ((await fs.promises.stat(k.dir)).mtimeMs !== k.at) continue;
        const going = `${k.dir}.going`;
        await fs.promises.rename(k.dir, going);
        await fs.promises.rm(going, RM_TREE);
        gone++;
      } catch {
        /* the next time */
      }
    }
    // A repo with nothing kept any more: its empty folder goes (rmdir never removes one with something in it).
    await fs.promises.rmdir(repo.dir).catch(() => undefined);
  }
  return gone;
}

/**
 * Sets up a task copy from an install kept by keepInstall, when one has exactly these lock files. The same checks as
 * cloning from your folder (cloneNodeModules), so anything it wouldn't clone still runs the real command.
 */
export async function cloneKeptInstall(root: string, copy: string, command: string, platform = process.platform): Promise<CloneResult | null> {
  if (platform !== 'darwin') return null;
  const dir = keptDir(root, copy, command);
  if (!dir) return null;
  try {
    // Used just now: tidyKept counts it among the newest, and leaves it alone while it's cloned.
    fs.utimesSync(dir, new Date(), new Date());
  } catch {
    return null; // none kept
  }
  return cloneNodeModules(dir, copy, command, platform);
}

function shellWord(s: string): string {
  return /^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Git-ignored env files in your repo (like .env, app/.env.local), for copying into each task copy. node_modules and the like are skipped. */
export async function ignoredEnvFiles(repo: string): Promise<string[]> {
  const out = await git(repo, ['ls-files', '-o', '-i', '--exclude-standard', '--directory'], 10000).catch(() => '');
  return out
    .split('\n')
    .filter((p) => p && !p.endsWith('/') && /^\.env(\..+)?$/.test(path.basename(p)) && !isOurFolder(p))
    .slice(0, 50);
}

/**
 * Copies files from your repo into a task copy. Each entry is a path relative to the repo root;
 * a * in the last part matches any characters (like app/.env*). Returns what it copied.
 */
export function copyInto(repo: string, dest: string, patterns: string[]): string[] {
  const done: string[] = [];
  const rootReal = realPath(repo);
  for (const raw of patterns) {
    const rel = raw.trim().replace(/^\/+/, '');
    if (!rel || rel.split(/[\\/]/).includes('..')) continue;
    const dir = path.dirname(rel);
    const last = path.basename(rel);
    const re = new RegExp('^' + last.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    let names: string[] = [];
    try {
      names = last.includes('*') ? fs.readdirSync(path.join(repo, dir)).filter((n) => re.test(n)) : [last];
    } catch {
      continue;
    }
    for (const n of names) {
      const from = path.join(repo, dir, n);
      const st = fs.statSync(from, { throwIfNoEntry: false });
      if (!st?.isFile()) continue;
      // Never follow a link out of your repo.
      const real = realPath(from);
      if (!real.startsWith(rootReal + path.sep)) continue;
      const to = path.join(dest, dir, n);
      if (fs.existsSync(to)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      // Repo paths are written with / on every system, like git writes them.
      done.push(path.posix.join(dir.split(path.sep).join('/'), n).replace(/^\.\//, ''));
    }
  }
  return done;
}

export interface SetupResult {
  ok: boolean;
  seconds: number;
  /** The last lines it printed, when it failed. */
  output?: string;
}

/** Runs a setup command in a task copy through your login shell (apps opened from Finder don't get your PATH). 15 minutes at most. */
export function runSetup(command: string, cwd: string, signal?: AbortSignal): Promise<SetupResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let out = '';
    // Windows: Git Bash when it's installed (setup commands are written for bash), cmd.exe when it isn't.
    const child = spawnShell(command, { cwd, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'], signal });
    // Windows: stopping the shell alone leaves npm running; the whole tree goes.
    if (isWin) signal?.addEventListener('abort', () => void killTree(child), { once: true });
    const keep = (b: Buffer) => {
      out = (out + b.toString()).slice(-4000);
    };
    child.stdout!.on('data', keep);
    child.stderr!.on('data', keep);
    const timer = setTimeout(() => killTree(child), 15 * 60 * 1000);
    const end = (ok: boolean) => {
      clearTimeout(timer);
      const seconds = Math.round((Date.now() - started) / 1000);
      resolve(ok ? { ok, seconds } : { ok, seconds, output: out.trim().split('\n').slice(-12).join('\n') });
    };
    child.on('error', (e) => {
      out += '\n' + e.message;
      end(false);
    });
    child.on('close', (code) => end(code === 0));
  });
}
