/**
 * The few things Windows does differently from a Mac, in one place: finding a program, starting it, stopping it
 * with everything it started, running a command line through a shell, and linking one folder to another.
 * Everything else in the server stays the same on both.
 */
import { execFile, execFileSync, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeEnv } from './take-env.js';

export const isWin = process.platform === 'win32';

/**
 * The endings a program file can have, most direct first. On Windows a real program (.exe) beats a script
 * wrapper (.cmd, what npm installs): a wrapper runs through cmd.exe, which allows a much shorter command line.
 */
const WIN_ENDINGS = ['.exe', '.cmd', '.bat', '.com'];

/** Scripts Node runs. A Mac starts them by their first line (#!/usr/bin/env node); Windows needs Node named. */
const NODE_ENDINGS = ['.mjs', '.cjs', '.js'];

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    // Windows' "app execution aliases" (programs from the Microsoft Store) can't be followed, but they are there and they start.
    if (!isWin) return false;
    try {
      return !fs.lstatSync(p).isDirectory();
    } catch {
      return false;
    }
  }
}

function canRun(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return isFile(p);
  } catch {
    return false;
  }
}

/**
 * The program file for a path given without an ending: `…/bin/claude` is itself on a Mac, and `…\bin\claude.exe`
 * or `…\bin\claude.cmd` on Windows. A path that already names a program file is kept.
 */
export function programFile(base: string): string | undefined {
  if (!isWin) return canRun(base) ? base : undefined;
  if ([...WIN_ENDINGS, ...NODE_ENDINGS].includes(path.extname(base).toLowerCase())) return isFile(base) ? base : undefined;
  for (const e of WIN_ENDINGS) if (isFile(base + e)) return base + e;
  return undefined;
}

/** The folders on PATH, in order. */
export function pathDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  // Windows spells it Path; Node reads it under any casing from process.env, but not from a copied object.
  const value = env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  return value.split(path.delimiter).filter(Boolean);
}

/**
 * Where programs get installed outside PATH. An app opened from Finder doesn't get your shell's PATH, and on
 * Windows an app that was open during an install keeps the PATH from before it.
 */
export function installDirs(): string[] {
  const home = os.homedir();
  if (!isWin) return [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const env = process.env;
  const dirs = [path.join(home, '.local', 'bin')];
  if (env.APPDATA) dirs.push(path.join(env.APPDATA, 'npm'));
  // %LOCALAPPDATA%\agy\bin is where Google's installer puts Antigravity CLI; ~\.grok\bin is xAI's.
  if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'agy', 'bin'), path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'), path.join(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd'));
  dirs.push(path.join(home, '.grok', 'bin'));
  for (const pf of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (pf) dirs.push(path.join(pf, 'Git', 'cmd'), path.join(pf, 'GitHub CLI'), path.join(pf, 'nodejs'));
  // Last, the PATH as Windows has it now: an installer that ran while the app was open added its folder there.
  return [...dirs, ...savedPathDirs()];
}

/** A Windows value with its %NAME% parts filled in from the environment (unknown names are left as they are). */
export function expandWinVars(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const byUpper = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  return value.replace(/%([^%]+)%/g, (all, name: string) => byUpper.get(name.toUpperCase()) ?? all);
}

/** The folders in `reg query … /v Path` output, with their %NAME% parts filled in. */
export function pathFromReg(out: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const m = out.match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im);
  if (!m) return [];
  return m[1]
    .split(';')
    .map((d) => expandWinVars(d.trim().replace(/^"|"$/g, ''), env))
    .filter(Boolean);
}

let savedPath: { at: number; dirs: string[] } | undefined;

/**
 * The PATH Windows keeps for you and for the computer, read from where Windows saves it. A running app keeps the
 * PATH from when it started, so a program installed since then (its installer adds a folder to PATH) is only
 * found this way. Nothing on a Mac. Read at most every 30 seconds.
 */
export function savedPathDirs(): string[] {
  if (!isWin) return [];
  if (savedPath && Date.now() - savedPath.at < 30_000) return savedPath.dirs;
  const dirs: string[] = [];
  const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  for (const key of ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']) {
    try {
      dirs.push(...pathFromReg(execFileSync(reg, ['query', key, '/v', 'Path'], { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })));
    } catch {
      // No Path saved there, or reg.exe is blocked: the other places still count.
    }
  }
  savedPath = { at: Date.now(), dirs };
  return dirs;
}

/** Finds a program by name: the given folders first, then PATH, then the usual install places. */
export function findProgramFile(name: string, first: string[] = []): string | undefined {
  for (const dir of [...first, ...pathDirs(), ...installDirs()]) {
    const p = programFile(path.join(dir, name));
    if (p) return p;
  }
  return undefined;
}

// --- Starting programs ---

/** A Windows script wrapper (.cmd or .bat). Node refuses to start these directly; they go through cmd.exe. */
export function isCmdScript(file: string): boolean {
  return isWin && /\.(cmd|bat)$/i.test(file);
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** One argument, quoted so cmd.exe passes it on unchanged (the same rules the cross-spawn package uses). */
export function cmdQuote(arg: string, twice = false): string {
  // Backslashes before a quote, and at the end, are doubled so the quote stays a quote.
  let a = String(arg).replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1');
  a = `"${a}"`.replace(CMD_META, '^$1');
  // npm's wrappers in node_modules/.bin hand the line to cmd.exe a second time.
  return twice ? a.replace(CMD_META, '^$1') : a;
}

/** What to really start for a program and its arguments: itself, or on Windows cmd.exe for a script wrapper and Node for a Node script. */
export function startLine(file: string, args: string[]): { file: string; args: string[]; verbatim: boolean } {
  if (isWin && NODE_ENDINGS.includes(path.extname(file).toLowerCase())) return { file: process.execPath, args: [file, ...args], verbatim: false };
  if (!isCmdScript(file)) return { file, args, verbatim: false };
  const twice = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file);
  const line = [path.normalize(file).replace(CMD_META, '^$1'), ...args.map((a) => cmdQuote(a, twice))].join(' ');
  return { file: process.env.comspec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

/** spawn() that also starts Windows script wrappers, and never flashes a console window. */
export function spawnProgram(file: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  const s = startLine(file, args);
  return spawn(s.file, s.args, { windowsHide: true, ...opts, ...(s.verbatim ? { windowsVerbatimArguments: true } : {}) });
}

// --- Stopping programs ---

/**
 * Stops a process and everything it started. On a Mac the signal goes to the process (its own children follow
 * when it shuts down cleanly). Windows has no such signal: stopping a process there leaves what it started
 * running, so the whole tree is ended with taskkill.
 */
export function killTree(target: ChildProcess | number | undefined, sig: NodeJS.Signals = 'SIGTERM'): boolean {
  const pid = typeof target === 'number' ? target : target?.pid;
  if (!pid) return false;
  if (isWin) {
    try {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
      return true;
    } catch {
      // No taskkill (never seen): fall through to stopping just the one process.
    }
  }
  try {
    return typeof target === 'object' ? target.kill(sig) : process.kill(pid, sig);
  } catch {
    return false;
  }
}

/** Whether a process with this id is running. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A running process's parent and command line, or undefined when it can't be read. `orphan` is true when the
 * process that started it is gone: a Mac hands such a process to launchd (parent 1); Windows keeps the old
 * parent's number, which then belongs to nobody.
 */
export function processInfo(pid: number): { command: string; orphan: boolean } | undefined {
  try {
    if (!isWin) {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'ppid=,command='], { encoding: 'utf8', timeout: 3000 }).trim();
      const m = out.match(/^(\d+)\s+(.*)$/s);
      return m ? { command: m[2], orphan: m[1] === '1' } : undefined;
    }
    const ask = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { "$($p.ParentProcessId) $($p.CommandLine)" }`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ask], { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim();
    const m = out.match(/^(\d+)\s+(.*)$/s);
    return m ? { command: m[2], orphan: !alive(Number(m[1])) } : undefined;
  } catch {
    return undefined;
  }
}

// --- Running a command line ---

let bashFound: string | undefined | null = null;

/**
 * Git for Windows' bash, which agents and setup commands are written for (`npm ci && cp .env.example .env`).
 * Never Windows' own bash.exe in System32: that one opens WSL, a different computer as far as paths go.
 */
export function gitBash(): string | undefined {
  if (!isWin) return undefined;
  if (bashFound !== null) return bashFound;
  const env = process.env;
  const tries = [env.SURFERS_BASH, env.CLAUDE_CODE_GIT_BASH_PATH];
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]) if (root) tries.push(path.join(root, 'Git', 'bin', 'bash.exe'));
  // Installed somewhere else: git.exe sits in <Git>\cmd or <Git>\bin (or <Git>\mingw64\bin).
  const git = findProgramFile('git');
  if (git) for (const up of ['..', path.join('..', '..')]) tries.push(path.join(path.dirname(git), up, 'bin', 'bash.exe'));
  bashFound = tries.find((p): p is string => !!p && isFile(p));
  return bashFound;
}

/**
 * How to run a command line the way you would in your own terminal. On a Mac that's your login shell, which
 * brings your PATH (apps opened from Finder don't get it). On Windows it's Git Bash when it's installed, since
 * the commands agents and projects write are bash, and cmd.exe when it isn't.
 */
export function shellLine(command: string, opts: { login?: boolean } = {}): { file: string; args: string[]; verbatim: boolean } {
  if (!isWin) {
    const mine = process.env.SHELL || '/bin/zsh';
    const shell = fs.existsSync(mine) ? mine : '/bin/sh';
    return { file: opts.login === false ? '/bin/sh' : shell, args: [opts.login === false ? '-c' : '-lc', command], verbatim: false };
  }
  const bash = gitBash();
  if (bash) return { file: bash, args: [opts.login === false ? '-c' : '-lc', command], verbatim: false };
  return { file: process.env.comspec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true };
}

/** spawn() for a command line (see shellLine). */
export function spawnShell(command: string, opts: SpawnOptions & { login?: boolean } = {}): ChildProcess {
  const { login, ...rest } = opts;
  const s = shellLine(command, { login });
  return spawn(s.file, s.args, { windowsHide: true, ...rest, ...(s.verbatim ? { windowsVerbatimArguments: true } : {}) });
}

/**
 * The tar that unpacks downloads. Windows ships one in System32; the tar that comes with Git Bash can sit earlier
 * on PATH and reads "C:" in a file's path as the name of another computer, so the system one is named in full.
 */
export function tarProgram(): string {
  if (!isWin) return 'tar';
  const own = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return isFile(own) ? own : 'tar';
}

// --- Folders ---

/**
 * A path with its links followed. On Windows it also comes back in one spelling: the long names (never
 * RUNNER~1 for runneradmin) and the drive letter as Windows keeps it, so two paths to one folder compare equal.
 */
export function realPath(p: string): string {
  return isWin ? fs.realpathSync.native(p) : fs.realpathSync(p);
}

/** A path as git printed it. Git for Windows writes C:/Users/me/repo; the rest of the app uses backslashes. */
export function fromGit(p: string): string {
  return isWin ? path.normalize(p) : p;
}

/**
 * How big a folder is, in MB, or undefined when it can't be read in 20 seconds. `du` on a Mac; Windows has no
 * such program, so the files are added up here.
 */
export async function folderSizeMB(dir: string, deadline = Date.now() + 20_000): Promise<number | undefined> {
  let bytes = 0;
  const todo = [dir];
  while (todo.length) {
    if (Date.now() > deadline) return undefined;
    const cur = todo.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) todo.push(p);
      else if (e.isFile()) bytes += (await fs.promises.stat(p).catch(() => undefined))?.size ?? 0;
    }
  }
  return Math.round(bytes / 1024 / 1024);
}

/**
 * Makes `link` a folder that shows what's in `target`. Windows only lets administrators make symlinks, so it
 * gets a junction there: the same thing for folders on one computer, with no special rights needed.
 */
export function linkDir(target: string, link: string) {
  fs.symlinkSync(target, link, isWin ? 'junction' : 'dir');
}

/**
 * The other ways a Windows path gets written in a command: with forward slashes (C:/Users/me), and the way
 * Git Bash shows it (/c/Users/me). For a path that isn't a drive path, nothing.
 */
export function winSpellings(p: string): string[] {
  const m = p.match(/^([A-Za-z]):[\\/](.*)$/);
  if (!m) return [];
  const rest = m[2].replace(/\\/g, '/');
  return [...new Set([`${m[1]}:/${rest}`, `/${m[1].toLowerCase()}/${rest}`, `${m[1]}:\\${rest.replace(/\//g, '\\')}`])].filter((x) => x !== p);
}

/**
 * How to remove a folder and everything in it. Windows won't remove a folder while a program that was just
 * stopped is still letting go of it (EBUSY), so there the removal is tried again a few times, a moment apart.
 */
export const RM_TREE: fs.RmOptions = { recursive: true, force: true, ...(isWin ? { maxRetries: 5, retryDelay: 100 } : {}) };

/**
 * Names Windows keeps for devices: a file called CON, NUL or COM1 (with any ending) opens the device, not a file.
 */
const WIN_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** A file name that is a file on Windows too: device names get a _ in front, and no dot or space at the end. */
export function fileNameAnywhere(name: string): string {
  const n = name.replace(/[. ]+$/, '') || 'file';
  return WIN_DEVICE.test(n) ? '_' + n : n;
}

/**
 * Marks a file as one from the internet, the way a browser does, so macOS (Gatekeeper) and Windows check it the first
 * time you open it. For files a sandbox's browser downloaded. Best effort: the file is yours either way.
 */
export async function markDownloaded(file: string): Promise<void> {
  if (isWin) return void (await fs.promises.writeFile(file + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => undefined));
  if (process.platform !== 'darwin') return;
  const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Surfers;`;
  await new Promise<void>((done) => execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', mark, file], { timeout: 5000 }, () => done()));
}

/**
 * Puts a finished file or folder in its place (rename over what was there). Windows refuses for a moment while an
 * antivirus, the search index or a backup tool has the old or the new one open (EPERM, EBUSY, EACCES), so there it
 * is tried again a few times, a moment apart, before giving up.
 */
export function renameOver(from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (!isWin || i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(code || '')) throw e;
      // A short wait that doesn't need the caller to be async: saves are small and rare.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
    }
  }
}

/**
 * Git settings for the agents' own git commands, through the environment so no repo's settings change. Windows:
 * long paths, as for the app's own git calls (a task copy sits deeper than the repo it was made from).
 */
export function agentGitEnv(): Record<string, string> {
  return isWin ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.longpaths', GIT_CONFIG_VALUE_0: 'true' } : {};
}

/** Which shell a command line runs in here, said to agents so they write it that way. Nothing to say on a Mac. */
export function shellNote(): string {
  if (!isWin) return '';
  return gitBash() ? ' On this Windows PC it runs in Git Bash, so write it as a bash command.' : ' This Windows PC has no Git Bash, so it runs in cmd.exe: write it as a cmd command (no bash syntax).';
}

let gitFound: string | undefined;

/**
 * The git to start. On Windows by its full path, looked for in the usual install places and the PATH Windows has
 * saved too, so a Git installed while the app was open works without a restart. Just `git` on a Mac.
 */
export function gitProgram(): string {
  if (!isWin) return 'git';
  return (gitFound ||= findProgramFile('git')) || 'git';
}

/**
 * Clears away a throwaway folder a program just ran in, without ever failing what the folder was for. Windows keeps
 * a folder locked while a program that was told to stop is still closing (EBUSY), sometimes for seconds, so there a
 * removal that didn't work is tried again later, in the background. A folder that never lets go stays in the temp
 * folder, which Windows clears itself.
 */
export function clearTemp(dir: string, waits: number[] = [1000, 3000, 10_000, 30_000]) {
  try {
    fs.rmSync(dir, RM_TREE);
  } catch {
    // Still held: tried again below.
  }
  // Looked at, not taken on trust: Windows can say a held folder went while it is still there.
  if (!fs.existsSync(dir)) return;
  const [next, ...later] = waits;
  if (next !== undefined) setTimeout(() => clearTemp(dir, later), next).unref();
}

/** Takes such a link away, leaving what it pointed at alone. */
export function unlinkDir(link: string) {
  try {
    fs.unlinkSync(link);
  } catch (e) {
    // A Windows junction counts as a folder: it goes with rmdir, which never removes what's behind it.
    if (!isWin) throw e;
    fs.rmdirSync(link);
  }
}

/** What this computer is called in a sentence the owner reads: "this Mac", "this PC". */
export const MAC = isWin ? 'PC' : 'Mac';

/** Where a sign-in that needs typing happens, as a sentence names it: "Finish signing in, in Terminal". */
export const TERMINAL = isWin ? 'the console window' : 'Terminal';

/** The word the window wants on our "Launch:" lines (win.rs). Taken out of the environment, so nothing we start has it. */
const shellKey = takeEnv('SURFERS_SHELL_KEY');

/** What to start apart from the app: a program with its arguments, or a console window in a folder running a line. */
export type Apart = { file: string; args?: string[]; dir?: string; quiet?: boolean } | { console: true; dir?: string; line?: string };

/**
 * Windows: asks the app's window to start something you keep using after Surfers quits (a console window, Docker
 * Desktop, your editor). Everything the server starts itself is ended with the app there (the shell's job, win.rs);
 * what the window starts is not. False when there is no window to ask (the browser version, a Mac): start it yourself.
 */
export function launchApart(what: Apart, say: (line: string) => void = (l) => console.log(l), key = shellKey): boolean {
  if (!isWin || process.env.SURFERS_PARENT_PIPE !== '1' || !key) return false;
  say('Launch: ' + JSON.stringify({ key, ...what }));
  return true;
}

/**
 * Windows: opens a console window you can see, in a folder, running a command line, or both. Windows Terminal when
 * it's installed and only a folder is asked for, else the classic console. A Mac opens Terminal its own way.
 */
export function openConsole(o: { dir?: string; command?: string }, done: (e: Error | null) => void = () => {}) {
  const wt = !o.command && o.dir ? findProgramFile('wt') : undefined;
  if (wt && launchApart({ file: wt, args: ['-d', o.dir!] })) return done(null);
  if (launchApart({ console: true, dir: o.dir, line: o.command })) return done(null);
  // Never windowsHide here: the window is the point.
  if (wt) return void execFile(wt, ['-d', o.dir!], (e) => done(e));
  // start "<title>" [/d "<folder>"] cmd.exe [/k <command>]
  const line = ['start', '"Surfers"', ...(o.dir ? ['/d', cmdQuote(o.dir)] : []), 'cmd.exe', ...(o.command ? ['/k', o.command] : [])];
  execFile(process.env.comspec || 'cmd.exe', ['/d', '/c', ...line], { windowsVerbatimArguments: true }, (e) => done(e));
}
