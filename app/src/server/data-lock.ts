/**
 * One server per data folder. A second one used to load the state, stop "left-over" agents and start due scheduled
 * prompts before it found its port taken, and with another port nothing stopped it at all. Now it stops first.
 *
 * `server.lock` in the data folder holds the server's process id. One whose process is gone (a crash, a force quit)
 * doesn't count, and neither does a number that belongs to another program by now.
 */
import fs from 'node:fs';
import path from 'node:path';
import { alive, processInfo } from './platform.js';

const LOCK = 'server.lock';
const isServer = (command: string) => /server[\\/]main\.[jt]s/.test(command);

function pidIn(file: string): number | undefined {
  try {
    const pid = JSON.parse(fs.readFileSync(file, 'utf8')).pid;
    return Number.isInteger(pid) && pid > 1 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function running(pid: number | undefined): boolean {
  if (!pid || pid === process.pid || !alive(pid)) return false;
  const info = processInfo(pid);
  // Can't tell what it is: assume it's the server, since two on one folder is the worse mistake.
  return !info || isServer(info.command);
}

/** The process id of the server that has this folder now. runtime.json is for servers from before the lock. */
export function serverOn(dir: string): number | undefined {
  return [LOCK, 'runtime.json'].map((f) => pidIn(path.join(dir, f))).find(running);
}

/** Takes the folder for this process. The id of the server that has it, when one does. */
export function claimDataDir(dir: string): number | undefined {
  const other = serverOn(dir);
  if (other) return other;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, LOCK);
  fs.rmSync(file, { force: true });
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    // Another server took it in between.
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return pidIn(file) ?? 0;
    throw e;
  }
  return undefined;
}

/** Gives the folder back, for the server a swap starts next. Only this process's own claim. */
export function releaseDataDir(dir: string): void {
  const file = path.join(dir, LOCK);
  if (pidIn(file) === process.pid) fs.rmSync(file, { force: true });
}
