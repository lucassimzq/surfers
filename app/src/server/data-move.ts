import fs from 'node:fs';
import { gitProgram, linkDir, renameOver } from './platform.js';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * The app was called Agent Orchestrator and kept its data in a folder of that name. On the first start of a build
 * that uses the Surfers folder, the old one is renamed (same disk, so it's one step and never half copied), before
 * anything else runs:
 * - absolute paths in the app's own JSON files point at the new folder,
 * - git copies inside it are reconnected (git worktree repair), since git keeps their paths on both sides,
 * - Claude Code's conversations are found again: it files them by the folder they ran in (~/.claude/projects/<path
 *   with every non-letter as ->), so those folders are renamed too,
 * - a link is left at the old path, so anything else that kept a path into it (Python envs, installed programs,
 *   your own scripts) still works.
 * If anything stops the rename, the app keeps using the old folder.
 */

/** The old and new data folders for this platform. */
export function dataFolders(home = os.homedir(), platform = process.platform): { from: string; to: string } {
  if (platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support');
    return { from: path.join(base, 'Agent Orchestrator'), to: path.join(base, 'Surfers') };
  }
  return { from: path.join(home, '.agent-orchestrator'), to: path.join(home, '.surfers') };
}

/** Claude Code's folder name for conversations run in a folder. */
export function claudeProjectName(dir: string): string {
  return dir.replace(/[^a-zA-Z0-9]/g, '-');
}

/** The data folder to use: the old one only while it is still a real folder (a move that hasn't happened or failed). */
export function pickDataDir(f = dataFolders()): string {
  try {
    const st = fs.lstatSync(f.from);
    if (st.isDirectory() && !st.isSymbolicLink()) return f.from;
  } catch {
    // no old folder
  }
  return f.to;
}

export interface MoveResult {
  /** The folder to use. */
  dir: string;
  moved: boolean;
  /** Why it stayed in the old folder, when it did. */
  problem?: string;
}

export interface MoveOptions {
  from: string;
  to: string;
  /** Where Claude Code keeps its conversations. Default ~/.claude/projects. */
  claudeProjects?: string;
  log?: (line: string) => void;
}

function isEmptyDir(p: string): boolean {
  try {
    return fs.readdirSync(p).length === 0;
  } catch {
    return false;
  }
}

export function moveDataFolder(o: MoveOptions): MoveResult {
  const log = o.log || (() => undefined);
  const { from, to } = o;
  let old: fs.Stats;
  try {
    old = fs.lstatSync(from);
  } catch {
    return { dir: to, moved: false }; // nothing to move: a new install, or moved before
  }
  if (old.isSymbolicLink() || !old.isDirectory()) return { dir: to, moved: false }; // the link left by a move
  if (fs.existsSync(to)) {
    if (!isEmptyDir(to)) {
      const problem = `Both ${from} and ${to} exist, so the app keeps using ${from}.`;
      log(problem);
      return { dir: from, moved: false, problem };
    }
    fs.rmdirSync(to);
  }
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    renameOver(from, to);
  } catch (e: any) {
    const problem = `Couldn't move ${from} to ${to} (${e?.code || e?.message}), so the app keeps using it.`;
    log(problem);
    return { dir: from, moved: false, problem };
  }
  log(`Moved the data folder from ${from} to ${to}.`);
  // Everything after the rename is best effort: the link below keeps old paths working whatever fails here.
  try {
    linkDir(to, from);
  } catch (e: any) {
    log(`Couldn't leave a link at ${from}: ${e?.code || e?.message}`);
  }
  rewriteJson(to, from, log);
  repairGitCopies(to, log);
  moveClaudeConversations(o.claudeProjects ?? path.join(os.homedir(), '.claude', 'projects'), from, to, log);
  return { dir: to, moved: true };
}

/** The old folder's path, wherever it is a whole path or the start of one, in a JSON text. */
export function swapPrefix(text: string, from: string, to: string): string {
  const a = JSON.stringify(from).slice(1, -1);
  const b = JSON.stringify(to).slice(1, -1);
  const esc = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(esc + '(?=["/\\\\])', 'g'), b);
}

/** The app's own files at the top of the folder (state.json, relay.json, …); never anything in projects or copies. */
function rewriteJson(dir: string, from: string, log: (s: string) => void): void {
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) continue;
      const was = fs.readFileSync(file, 'utf8');
      const now = swapPrefix(was, from, dir);
      if (now === was) continue;
      const tmp = file + '.moving';
      fs.writeFileSync(tmp, now, { mode: st.mode });
      renameOver(tmp, file);
    } catch (e: any) {
      log(`Couldn't update paths in ${name}: ${e?.code || e?.message}`);
    }
  }
}

/**
 * Git folders in the moved folder's worktrees and projects, a few levels down. Inside a repo only its
 * .ao/.surfers copies are looked at, never your files.
 */
export function gitFolders(root: string, depth = 5): string[] {
  const out: string[] = [];
  const walk = (dir: string, left: number) => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const repo = names.some((n) => n.name === '.git');
    if (repo) out.push(dir);
    if (left === 0) return;
    for (const n of names) {
      if (!n.isDirectory() || n.name === '.git' || n.name === 'node_modules') continue;
      if (repo && n.name !== '.ao' && n.name !== '.surfers') continue;
      walk(path.join(dir, n.name), left - 1);
    }
  };
  for (const top of ['worktrees', 'projects']) walk(path.join(root, top), depth);
  return out;
}

function repairGitCopies(root: string, log: (s: string) => void): void {
  for (const dir of gitFolders(root)) {
    try {
      execFileSync(gitProgram(), ['worktree', 'repair'], { cwd: dir, stdio: 'ignore', timeout: 15_000, windowsHide: true });
    } catch {
      log(`git worktree repair didn't finish in ${dir}`);
    }
  }
}

function moveClaudeConversations(projects: string, from: string, to: string, log: (s: string) => void): void {
  const a = claudeProjectName(from);
  const b = claudeProjectName(to);
  let names: string[];
  try {
    names = fs.readdirSync(projects);
  } catch {
    return;
  }
  for (const name of names) {
    if (name !== a && !name.startsWith(a + '-')) continue;
    const now = b + name.slice(a.length);
    if (fs.existsSync(path.join(projects, now))) continue;
    try {
      renameOver(path.join(projects, name), path.join(projects, now));
    } catch (e: any) {
      log(`Couldn't move Claude Code conversations ${name}: ${e?.code || e?.message}`);
    }
  }
}

/** Tasks' scratch folders were in <tmp>/agent-orchestrator/tasks; they are in <tmp>/surfers/tasks now. Moved once, if nothing is there yet. */
export function moveScratchRoot(tmp: string): boolean {
  const from = path.join(tmp, 'agent-orchestrator');
  const to = path.join(tmp, 'surfers');
  try {
    if (!fs.statSync(from).isDirectory() || fs.existsSync(to)) return false;
    renameOver(from, to);
    return true;
  } catch {
    return false;
  }
}
