/**
 * Each task's own scratch folder for temporary files (test output, screenshots, downloads, throwaway scripts).
 * Every command the task runs gets TMPDIR, TMP and TEMP set to it, so tools that make temporary files put them
 * here instead of /tmp. The app deletes it when the task is Done, and sweeps leftovers when it starts and once a day,
 * so agents never have to clean up (and never ask the owner to approve deleting temporary files). What a task's
 * commands left running in there (a test server, a browser) is stopped first.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scratchName } from './channel.js';
import { alive, clearTemp, isWin, killTree, realPath, RM_TREE } from './platform.js';

/** Folders of tasks this app doesn't know (another data folder, or a task deleted while the app was closed) go after this long. */
const STRANGER_AGE = 7 * 24 * 60 * 60 * 1000;

export const defaultScratchRoot = () => process.env.SURFERS_SCRATCH_DIR || path.join(os.tmpdir(), scratchName(), 'tasks');

/** What a program says, whatever it exits with: lsof counts a file it may not look at as a failure. */
const said = (cmd: string, args: string[]) => new Promise<string>((done) => execFile(cmd, args, { timeout: 15_000, maxBuffer: 32 * 1024 * 1024 }, (_e, out) => done(String(out || ''))));

/**
 * The programs whose working folder is inside `dir`: only what a task started stands in a scratch folder. One with a
 * terminal is somebody's (a window opened there to look around), so it is left out. Nothing on Windows, which doesn't
 * say what folder a program stands in, and won't remove that folder while one does (clearTemp tries again later).
 */
async function standingIn(dir: string): Promise<{ pid: number; at: string }[]> {
  if (isWin) return [];
  const lsof = fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';
  // -b and -w: never wait on a network disk that went away, and say nothing about it.
  const out = await said(lsof, ['-nPwb', '-a', '-u', String(process.getuid!()), '-d', 'cwd', '-Fpn']);
  const found: { pid: number; at: string }[] = [];
  let pid = 0;
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && (line.slice(1) === dir || line.startsWith(dir + path.sep, 1))) found.push({ pid, at: line.slice(1) });
  }
  const mine = found.filter((x) => x.pid > 1 && x.pid !== process.pid && x.pid !== process.ppid);
  if (!mine.length) return [];
  const loose = new Set<number>();
  for (const line of (await said('ps', ['-o', 'pid=,tty=', '-p', mine.map((x) => x.pid).join(',')])).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+\?/);
    if (m) loose.add(Number(m[1]));
  }
  return mine.filter((x) => loose.has(x.pid));
}

/** Asks the programs to stop, and ends the ones still there two seconds later. */
async function stopPrograms(pids: number[]): Promise<void> {
  for (const pid of pids) killTree(pid);
  for (let i = 0; i < 20 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 100));
  for (const pid of pids) if (alive(pid)) killTree(pid, 'SIGKILL');
}

/** What a folder is called while it is being removed. */
const GOING = '.going-';

/**
 * Removes a scratch folder in the background: one with a few test builds in it holds a hundred thousand files. It gets
 * another name first, so a task picked up again meanwhile gets a fresh folder, not this one half gone.
 */
async function clearAway(dir: string): Promise<void> {
  const going = dir + GOING + Date.now();
  try {
    fs.renameSync(dir, going);
  } catch {
    // A program still letting go of it (Windows): cleared a moment later.
    return clearTemp(dir);
  }
  await fs.promises.rm(going, RM_TREE);
}

export class Scratch {
  private real?: string;
  constructor(private root = defaultScratchRoot()) {}

  /** The root with symlinks resolved (/var/folders is /private/var/folders on macOS), so paths compare as the shell sees them. */
  private base(): string {
    if (this.real) return this.real;
    try {
      fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      this.real = realPath(this.root);
    } catch {
      return path.resolve(this.root);
    }
    return this.real;
  }

  /** Where a task's scratch folder is. It may not exist yet. */
  dir(taskId: string): string {
    return path.join(this.base(), taskId);
  }

  /** Makes the folder if it's missing (the first turn, after Done and reopening, or after macOS cleared it) and returns it. */
  make(taskId: string): string {
    const d = this.dir(taskId);
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    return d;
  }

  /**
   * Stops what the task left running in its folder and removes the folder. `still` is asked before each step: a task
   * picked up again meanwhile keeps what is left.
   */
  async remove(taskId: string, still: () => boolean = () => true): Promise<void> {
    const dir = this.dir(taskId);
    // Most tasks leave it empty, and then nothing was started in it.
    const names = await fs.promises.readdir(dir).catch(() => undefined);
    if (!names) return;
    const left = names.length ? await standingIn(dir) : [];
    if (left.length && still()) {
      console.log(`Stopped ${left.length} program(s) task ${taskId} left running.`);
      await stopPrograms(left.map((x) => x.pid));
    }
    if (still()) await clearAway(dir);
  }

  /** What a task's commands get, so temporary files land in its folder. */
  env(taskId: string): Record<string, string> {
    const d = this.make(taskId);
    return { TMPDIR: d, TMP: d, TEMP: d };
  }

  /**
   * On start and once a day: Done tasks' folders go, and so do ones of tasks this app doesn't know once they're a week old
   * (they may belong to another data folder that is still running).
   */
  sweep(tasks: { id: string; status: string }[], now = Date.now()): string[] {
    const gone: string[] = [];
    for (const full of this.toSweep(tasks, now)) {
      try {
        fs.rmSync(full, RM_TREE);
        gone.push(path.basename(full));
      } catch {}
    }
    return gone;
  }

  /**
   * sweep, removing the folders in the background, one after another, with what was left running in them. `tasks` is
   * asked again before each removal, so a task picked up again meanwhile keeps its folder.
   */
  async sweepLater(tasks: () => { id: string; status: string }[], now = Date.now()): Promise<string[]> {
    const gone: string[] = [];
    const go = this.toSweep(tasks(), now);
    const left = go.length ? await standingIn(this.base()) : [];
    for (const full of go) {
      const t = tasks().find((x) => x.id === path.basename(full));
      if (t && t.status !== 'done') continue;
      try {
        // Only what a task of this app left: a stranger's programs may be at work for another Surfers.
        const pids = t ? left.filter((x) => x.at === full || x.at.startsWith(full + path.sep)).map((x) => x.pid) : [];
        if (pids.length) await stopPrograms(pids);
        await clearAway(full);
        gone.push(path.basename(full));
      } catch {}
    }
    return gone;
  }

  /** The folders sweep removes. */
  private toSweep(tasks: { id: string; status: string }[], now: number): string[] {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.base());
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const name of names) {
      const t = byId.get(name);
      if (t && t.status !== 'done') continue;
      const full = path.join(this.base(), name);
      try {
        if (!t && !name.includes(GOING) && now - fs.statSync(full).mtimeMs < STRANGER_AGE) continue;
        out.push(full);
      } catch {}
    }
    return out;
  }
}
