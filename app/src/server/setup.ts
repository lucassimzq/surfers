/**
 * Finds the git repos you worked on lately, for the setup screen's project row (shared/setup.ts). It looks only in
 * the folders right under your home folder, a few levels down, and never in the ones macOS guards (Desktop,
 * Documents, Downloads and the rest), so it never brings up a privacy prompt. Task copies (a .git file, not a
 * folder) and dependency folders are skipped. Bounded by a folder budget and a time limit, so it stays quick.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RecentRepo } from '../shared/setup.js';

/** macOS privacy-guarded folders, Windows' profile folders, and big ones that never hold your own repos. */
const SKIP_TOP = new Set([
  'Library', 'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music', 'Public', 'Applications',
  'AppData', 'Videos', 'Contacts', 'Favorites', 'Links', 'Searches', 'Saved Games', '3D Objects', 'OneDrive',
  'iCloud Drive', 'Dropbox', 'Google Drive', 'go', 'miniconda3', 'anaconda3', 'opt',
]);
const SKIP_ANY = new Set(['node_modules', 'vendor', 'Pods', 'build', 'dist', 'target', 'DerivedData', 'venv', '__pycache__']);

export interface RepoScanOptions {
  /** Levels below each folder in home (home/code/org/repo is 2). */
  depth?: number;
  /** At most this many folders read. */
  budget?: number;
  /** Stop looking after this long, ms. */
  timeMs?: number;
  limit?: number;
}

export async function recentRepos(home: string, o: RepoScanOptions = {}): Promise<RecentRepo[]> {
  const depth = o.depth ?? 3;
  let budget = o.budget ?? 1500;
  const until = Date.now() + (o.timeMs ?? 1500);
  const found: RecentRepo[] = [];

  const kids = async (dir: string): Promise<string[]> => {
    if (budget-- <= 0 || Date.now() > until) return [];
    try {
      const all = await fs.readdir(dir, { withFileTypes: true });
      return all.filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP_ANY.has(d.name)).map((d) => path.join(dir, d.name));
    } catch {
      return [];
    }
  };

  // Is dir a repo of its own (a .git folder)? Its newest git time when it is.
  const repoAt = async (dir: string): Promise<RecentRepo | null> => {
    const git = path.join(dir, '.git');
    try {
      if (!(await fs.stat(git)).isDirectory()) return null;
    } catch {
      return null;
    }
    let changedAt = 0;
    for (const f of ['index', 'HEAD', 'FETCH_HEAD']) {
      try {
        changedAt = Math.max(changedAt, (await fs.stat(path.join(git, f))).mtimeMs);
      } catch {
        /* not every repo has every file */
      }
    }
    let branch: string | undefined;
    try {
      branch = /^ref: refs\/heads\/(.+)$/m.exec(await fs.readFile(path.join(git, 'HEAD'), 'utf8'))?.[1]?.trim();
    } catch {
      /* no HEAD: no branch to show */
    }
    return { path: dir, name: path.basename(dir), changedAt: Math.round(changedAt), ...(branch ? { branch } : {}) };
  };

  const walk = async (dir: string, level: number): Promise<void> => {
    const repo = await repoAt(dir);
    if (repo) {
      found.push(repo);
      return;
    }
    if (level >= depth) return;
    const sub = await kids(dir);
    await Promise.all(sub.map((d) => walk(d, level + 1)));
  };

  const top = (await kids(home)).filter((d) => !SKIP_TOP.has(path.basename(d)));
  await Promise.all(top.map((d) => walk(d, 1)));
  return found.sort((a, b) => b.changedAt - a.changedAt).slice(0, o.limit ?? 8);
}
