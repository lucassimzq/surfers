import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChangeFile, DiffText, DiffTexts, Folder, FolderList, Host, ReviewFile } from '../shared/types.js';
import { generatedFile } from '../shared/pr-view.js';
import { pathHit } from './mac-privacy.js';
import { folderSizeMB, fromGit, isWin, realPath, RM_TREE, MAC, gitProgram } from './platform.js';

/**
 * Windows: Git's file watcher (core.fsmonitor, a choice in Git for Windows' installer) starts a helper that stays
 * in a folder and holds it open, so a task copy could never be removed. The app's own git calls go without it.
 */
// core.longpaths: a task copy sits deeper than the repo, and Git for Windows stops at 260 characters without it.
/** What to say when git itself isn't on this computer. */
export const NO_GIT = isWin ? 'Git isn’t installed on this PC. Install Git for Windows from git-scm.com, then try again.' : 'Git isn’t installed on this Mac. Run xcode-select --install in Terminal, then try again.';

const GIT_FIRST = isWin ? ['-c', 'core.fsmonitor=false', '-c', 'core.longpaths=true'] : [];

/**
 * Whether a folder is a repo or a copy of one itself: it has its own .git. A copy's folder that was left behind
 * half removed has none, and git run there would quietly act on the repo around it (yours), so nothing is read
 * from or saved in such a folder.
 */
export function ownsGit(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git'));
}

/**
 * Git for a task's copy, and only for it. A copy sits inside your repo (<repo>/.surfers/worktrees/…), so when its
 * folder is being removed, or was left half removed, plain git there finds the repo around it and acts on that:
 * a branch check would answer "main", and a commit would land in your own folder. Here git may not look above
 * the copy's folder, so it fails instead (callers treat that as "no copy").
 */
export function gitIn(copy: string, args: string[], timeout = 0): Promise<string> {
  return git(copy, args, timeout, { GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(copy)) });
}

export function git(cwd: string, args: string[], timeout = 0, env: NodeJS.ProcessEnv = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    // GCM_INTERACTIVE: Git Credential Manager (Windows) would otherwise pop a sign-in window from a background fetch.
    execFile(gitProgram(), [...GIT_FIRST, ...args], { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env } }, (err, stdout, stderr) => {
      // No git at all: say what to install, not "spawn git ENOENT".
      if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT' && !fs.existsSync(cwd)) reject(new Error(`That folder is gone: ${cwd}`));
      else if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') reject(new Error(NO_GIT));
      else if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

/** Reads owner and repo from the remote URL forms GitHub and Bitbucket use. */
export function parseRemote(url: string): { host: Host; owner?: string; repo?: string } {
  const m = url.trim().match(/^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/]+@)?([^/:]+)[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  if (!m) return { host: 'other' };
  const domain = m[1].toLowerCase().replace(/:\d+$/, '');
  const host: Host = domain === 'github.com' ? 'github' : domain === 'bitbucket.org' ? 'bitbucket' : 'other';
  return { host, owner: m[2], repo: m[3] };
}

/**
 * The folders inside one folder of your home, for picking a project's folders from the phone.
 * Names only, hidden ones left out. Nothing outside your home folder is listed, links out of it included.
 */
/** A folder macOS guards with its own prompt (Downloads, Documents, Desktop, iCloud Drive…), or one inside it. */
function guardedByMac(p: string, home: string): boolean {
  return !!pathHit(p, 'read', { allowed: [], cwd: home, home });
}

export function listFolders(p: string): FolderList {
  const home = realPath(os.homedir());
  let abs: string;
  try {
    abs = realPath(path.resolve((p || home).replace(/^~(?=$|[\\/])/, home)));
  } catch {
    throw new Error('No such folder');
  }
  if (abs !== home && !abs.startsWith(home + path.sep)) throw new Error('Only folders inside your home folder can be listed');
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    throw new Error(`This ${MAC} won't let the app read that folder`);
  }
  const openedGuarded = guardedByMac(abs, home);
  const folders = entries
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    // Looking inside Downloads, Documents or Desktop makes macOS ask, so those are only opened when you tap them.
    .map((d) => ({ name: d.name, path: path.join(abs, d.name), isGit: (openedGuarded || !guardedByMac(path.join(abs, d.name), home)) && fs.existsSync(path.join(abs, d.name, '.git')) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .slice(0, 500);
  return { path: abs, name: abs === home ? 'Home' : path.basename(abs), parent: abs === home ? null : path.dirname(abs), isGit: fs.existsSync(path.join(abs, '.git')), folders };
}

export async function describeFolder(p: string): Promise<Folder> {
  const abs = path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir()));
  const st = fs.statSync(abs, { throwIfNoEntry: false });
  if (!st || !st.isDirectory()) throw new Error('Not a folder: ' + abs);
  const name = path.basename(abs);
  let top = '';
  try {
    top = fromGit((await git(abs, ['rev-parse', '--show-toplevel'])).trim());
  } catch {
    return { path: abs, name, isGit: false, host: 'none' };
  }
  if (realPath(top) !== realPath(abs)) {
    // A folder inside a repo is treated as a plain folder: worktrees work per repo root.
    return { path: abs, name, isGit: false, host: 'none' };
  }
  let remote = '';
  try {
    remote = (await git(abs, ['remote', 'get-url', 'origin'])).trim();
  } catch {
    return { path: abs, name, isGit: true, host: 'none' };
  }
  return { path: abs, name, isGit: true, ...parseRemote(remote) };
}

export async function currentBranch(repo: string): Promise<string> {
  return (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

export async function addWorktree(repo: string, dest: string, branch: string): Promise<{ baseBranch: string; baseCommit: string }> {
  const baseBranch = await currentBranch(repo);
  const baseCommit = (await git(repo, ['rev-parse', 'HEAD'])).trim();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await git(repo, ['worktree', 'add', '-b', branch, dest, baseCommit]);
  return { baseBranch, baseCommit };
}

/** A worktree on a branch that already exists, for a reopened task whose branch wasn't merged. */
export async function addWorktreeOn(repo: string, dest: string, branch: string): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await git(repo, ['worktree', 'add', dest, branch]);
}

/**
 * A worktree on a new branch from the latest base: the remote's base when it can be fetched (a pull request merged
 * on the host isn't in your local base yet), else your local base. For a reopened task whose earlier work was merged.
 */
export async function addWorktreeFrom(repo: string, dest: string, branch: string, base: string): Promise<{ baseBranch: string; baseCommit: string }> {
  let start = '';
  if (base && base !== 'HEAD') {
    const fetched = await git(repo, ['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], 15000).then(() => true, () => false);
    if (fetched) start = (await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + base]).catch(() => '')).trim();
    if (!start) start = (await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + base]).catch(() => '')).trim();
  }
  if (!start) start = (await git(repo, ['rev-parse', 'HEAD'])).trim();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await git(repo, ['worktree', 'add', '-b', branch, dest, start]);
  return { baseBranch: base || (await currentBranch(repo)), baseCommit: start };
}

/** True when branch is fully contained in base (git merge-base --is-ancestor). */
export async function isAncestor(repo: string, branch: string, base: string): Promise<boolean> {
  if (!base || base === 'HEAD') return false;
  return git(repo, ['merge-base', '--is-ancestor', 'refs/heads/' + branch, 'refs/heads/' + base]).then(() => true, () => false);
}

/** Commits whatever the task left uncommitted, so Review and merge see it. */
/** The commit and uncommitted changes of a worktree, to tell whether a turn touched it. */
export async function snapshot(worktree: string): Promise<string> {
  const [head, status] = await Promise.all([git(worktree, ['rev-parse', 'HEAD']).catch(() => ''), git(worktree, ['status', '--porcelain']).catch(() => '')]);
  return head.trim() + '\n' + status;
}

/** What a check ran on: a commit, and every file that differs from it with its size and time. */
export interface CodeState {
  base: string;
  files: Map<string, string>;
}

/** Compared to `base` (an earlier state's), a commit in between that left the files as they were changes nothing. */
export async function codeState(worktree: string, base?: string): Promise<CodeState> {
  const from = base ?? (await gitIn(worktree, ['rev-parse', 'HEAD']).catch(() => '')).trim();
  const lists = await Promise.all([from ? gitIn(worktree, ['diff', '--name-only', '-z', from]).catch(() => '') : '', gitIn(worktree, ['ls-files', '-o', '--exclude-standard', '-z']).catch(() => '')]);
  const files = new Map<string, string>();
  for (const file of lists.join('\0').split('\0').filter(Boolean)) {
    const s = await fs.promises.stat(path.join(worktree, file)).catch(() => undefined);
    files.set(file, s ? s.size + ':' + s.mtimeMs : 'gone');
  }
  return { base: from, files };
}

/** The files changed since that state. */
export async function filesSince(worktree: string, then: CodeState): Promise<string[]> {
  const now = await codeState(worktree, then.base);
  return [...new Set([...then.files.keys(), ...now.files.keys()])].filter((f) => then.files.get(f) !== now.files.get(f));
}

/** -c arguments that make one git command commit as this person (the project's Commits as). None: git's own settings. */
function by(who?: { name: string; email: string }): string[] {
  return who ? ['-c', 'user.name=' + who.name, '-c', 'user.email=' + who.email] : [];
}

/** Commits everything in the worktree. who can be a function, so the identity is only looked up when there is something to commit. */
export async function commitAll(worktree: string, message: string, who?: { name: string; email: string } | (() => Promise<{ name: string; email: string }>)): Promise<boolean> {
  await gitIn(worktree, ['add', '-A']);
  const staged = (await gitIn(worktree, ['diff', '--cached', '--name-only'])).trim();
  if (!staged) return false;
  await gitIn(worktree, [...by(typeof who === 'function' ? await who() : who), 'commit', '-q', '-m', message]);
  return true;
}

/**
 * Takes AI attribution ("Co-Authored-By: Claude …", "🤖 Generated with …") out of the messages of the branch's commits
 * that are on no remote and no other local branch yet, right before the app pushes them. Files, authors and dates stay
 * the same; commits already pushed (or shared with your own branches) are never rewritten. Returns how many changed.
 */
export async function cleanUnpushedMessages(worktree: string, branch: string, clean: (msg: string) => string): Promise<number> {
  const ref = 'refs/heads/' + branch;
  const head = (await gitIn(worktree, ['rev-parse', '--verify', '--quiet', ref]).catch(() => '')).trim();
  if (!head) return 0;
  const SEP = '\x1e';
  const out = await gitIn(worktree, ['log', '--topo-order', '--reverse', '--date=raw', `--format=%H%x00%P%x00%T%x00%an%x00%ae%x00%ad%x00%cn%x00%ce%x00%cd%x00%B${SEP}`, head, '--not', `--exclude=${branch}`, '--branches', '--remotes=origin']).catch(() => '');
  const commits = out
    .split(SEP)
    .map((s) => s.replace(/^\n/, ''))
    .filter((s) => s.includes('\0'))
    .map((s) => {
      const [sha, parents, tree, an, ae, ad, cn, ce, cd, ...body] = s.split('\0');
      return { sha, parents: parents.split(' ').filter(Boolean), tree, an, ae, ad, cn, ce, cd, msg: body.join('\0') };
    });
  if (!commits.some((c) => clean(c.msg).trim() !== c.msg.trim())) return 0;
  const moved = new Map<string, string>();
  let changed = 0;
  for (const c of commits) {
    const parents = c.parents.map((p) => moved.get(p) || p);
    const msg = clean(c.msg);
    if (msg.trim() === c.msg.trim() && parents.every((p, i) => p === c.parents[i])) continue;
    if (msg.trim() !== c.msg.trim()) changed++;
    const made = await gitWithInput(worktree, ['commit-tree', c.tree, ...parents.flatMap((p) => ['-p', p])], msg, {
      GIT_AUTHOR_NAME: c.an, GIT_AUTHOR_EMAIL: c.ae, GIT_AUTHOR_DATE: c.ad, GIT_COMMITTER_NAME: c.cn, GIT_COMMITTER_EMAIL: c.ce, GIT_COMMITTER_DATE: c.cd,
    });
    moved.set(c.sha, made.trim());
  }
  const top = moved.get(head);
  if (top) await gitIn(worktree, ['update-ref', '-m', 'surfers: clean commit messages', ref, top, head]);
  return changed;
}

/** git with text on its standard input (commit-tree reads the message there). */
function gitWithInput(cwd: string, args: string[], input: string, env: NodeJS.ProcessEnv = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(gitProgram(), [...GIT_FIRST, ...args], { cwd, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)), ...env } }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
    child.stdin?.end(input);
  });
}

/**
 * Where the task's own work starts: the point where its branch left the branch it was made from.
 * Usually that is the commit the task started at. It differs when the agent rebased or reset the
 * task branch in its worktree; then diffing against the start commit would show the base
 * branch's own commits as the task's changes (or as deletions). Same idea as GitHub's base...head.
 */
export async function forkPoint(worktree: string, baseBranch: string, baseCommit: string, head = 'HEAD'): Promise<string> {
  const refs = baseBranch && baseBranch !== 'HEAD' ? ['refs/heads/' + baseBranch, 'refs/remotes/origin/' + baseBranch, baseCommit] : [baseCommit];
  // The newest of the candidates wins. Your local base can be behind the remote one the task started from
  // (a reopened task starts from origin's base), and then everything merged since would count as the task's work.
  const bases = await Promise.all(refs.map((ref) => git(worktree, ['merge-base', ref, head]).then((s) => s.trim(), () => '')));
  let best = '';
  for (const mb of bases) {
    if (!mb || mb === best) continue;
    if (!best || (await git(worktree, ['merge-base', '--is-ancestor', best, mb]).then(() => true, () => false))) best = mb;
  }
  return best || baseCommit;
}

/** The branch a worktree is on now. The agent may have made its own; null when detached. */
export async function headBranch(worktree: string): Promise<string | null> {
  if (!ownsGit(worktree)) return null;
  const b = (await gitIn(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => 'HEAD')).trim();
  return b && b !== 'HEAD' ? b : null;
}

/** Branch names a task's work may have been pushed under: its upstream, then the local branch. */
export async function pushedBranches(worktree: string): Promise<string[]> {
  const up = (await git(worktree, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '')).trim();
  const local = await headBranch(worktree);
  return [...new Set([up.replace(/^[^/]+\//, ''), local].filter((b): b is string => !!b))];
}

/**
 * Every branch this worktree has been on that was pushed, from its own HEAD log (each worktree keeps one),
 * plus the branch it is on now. A task that switches branches to open a second pull request still has the first one found.
 * Pass `prePushed` if the caller already fetched `pushedBranches(worktree)` to avoid duplicate git spawns.
 */
export async function worktreeBranches(worktree: string, extra: string[] = [], prePushed?: string[]): Promise<string[]> {
  const [logText, now] = await Promise.all([
    git(worktree, ['reflog', '--format=%gs', 'HEAD']).catch(() => ''),
    prePushed ? Promise.resolve(prePushed) : pushedBranches(worktree),
  ]);
  const log = logText.split('\n');
  const seen = log.map((l) => /^checkout: moving from .+ to (.+)$/.exec(l.trim())?.[1]).filter((b): b is string => !!b && !/^[0-9a-f]{7,40}$/.test(b));
  const candidates = [...new Set([...seen, ...extra])].filter((b) => !now.includes(b));
  // Only branches that reached the remote can have a pull request, so the host isn't asked about the rest.
  const checks = await Promise.all(
    candidates.map((b) => git(worktree, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + b]).then(() => b, () => null)),
  );
  return [...now, ...checks.filter((b): b is string => !!b)];
}

/**
 * Where the work starts when it is compared with a pull request's base branch: fetches that
 * branch first (best effort, 15s) so the comparison matches what the host shows.
 */
export async function prForkPoint(worktree: string, base: string): Promise<string | null> {
  await git(worktree, ['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], 15000).catch(() => undefined);
  for (const ref of ['refs/remotes/origin/' + base, 'refs/heads/' + base]) {
    try {
      return (await git(worktree, ['merge-base', ref, 'HEAD'])).trim();
    } catch {
      /* not there: try the next */
    }
  }
  return null;
}

export async function changedFiles(worktree: string, baseCommit: string, head = 'HEAD'): Promise<ReviewFile[]> {
  const out = await git(worktree, ['diff', '--numstat', baseCommit, head]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [a, r, ...rest] = l.split('\t');
      return { path: rest.join('\t'), added: a === '-' ? 0 : Number(a), removed: r === '-' ? 0 : Number(r) };
    });
}

/** Changes in a folder since a commit, uncommitted ones included (for a task working straight in your folder). New files count as added. */
export async function workingChanges(repo: string, base: string): Promise<ReviewFile[]> {
  const files = (await git(repo, ['diff', '--numstat', base])).split('\n').filter(Boolean).map((l) => {
    const [a, r, ...rest] = l.split('\t');
    return { path: rest.join('\t'), added: a === '-' ? 0 : Number(a), removed: r === '-' ? 0 : Number(r) };
  });
  const added = (await git(repo, ['ls-files', '-o', '--exclude-standard']).catch(() => '')).split('\n').filter((f) => f && !isOurFolder(f));
  for (const f of added) {
    let n = 0;
    try {
      n = fs.readFileSync(path.join(repo, f), 'utf8').split('\n').length;
    } catch {}
    files.push({ path: f, added: n, removed: 0 });
  }
  return files;
}

/** Your folder right now: its branch and how many tracked files you changed and haven't committed. New files don't block a merge; git itself refuses if one would be overwritten. */
export async function folderState(repo: string): Promise<{ branch: string; changes: number }> {
  const [branch, status] = await Promise.all([currentBranch(repo).catch(() => ''), git(repo, ['status', '--porcelain', '--untracked-files=no']).catch(() => '')]);
  return { branch, changes: status.split('\n').filter((l) => l.trim() && !isOurFolder(l.slice(3))).length };
}

/**
 * The app's own folder inside your repo, which git is told to ignore: .surfers/, where task copies go
 * (<repo>/.surfers/worktrees). Copies made before the rename stay in .ao/ until their tasks end.
 */
export const OUR_FOLDER = '.surfers';
const OUR_FOLDERS = [OUR_FOLDER, '.ao'];

/** Whether a path in your repo (relative, / separated) is inside the app's own folder, new or old. */
export function isOurFolder(p: string): boolean {
  return OUR_FOLDERS.some((f) => p === f || p.startsWith(f + '/'));
}

/** The folders task copies of a repo can be in: the current one first. */
export function copyFolders(repo: string): string[] {
  return OUR_FOLDERS.map((f) => path.join(repo, f, 'worktrees'));
}

/**
 * Merges a task's branch into the base branch.
 * - Your folder is on the base branch with no changes: merged there, so its files update.
 * - Your folder is on another branch: merged in a short-lived copy of the base branch, so your folder stays as it is.
 * - Your folder is on the base branch with changes: refused, since the merge could mix with them.
 */
export async function mergeInto(repo: string, branch: string, baseBranch: string, message: string, who?: { name: string; email: string }): Promise<'here' | 'aside'> {
  const st = await folderState(repo);
  if (st.branch === baseBranch) {
    if (st.changes) throw new Error(`Your ${path.basename(repo)} folder is on ${baseBranch} with ${st.changes} ${st.changes === 1 ? 'file' : 'files'} you haven't committed. Commit or stash them, then merge again, or open a pull request instead.`);
    try {
      await git(repo, [...by(who), 'merge', '--no-ff', '-q', '-m', message, branch]);
    } catch (e) {
      await git(repo, ['merge', '--abort']).catch(() => undefined);
      throw new Error(conflictText(baseBranch, e));
    }
    return 'here';
  }
  const aside = path.join(repo, OUR_FOLDER, 'worktrees', '.merge-' + Date.now().toString(36));
  await ensureExcluded(repo);
  fs.mkdirSync(path.dirname(aside), { recursive: true });
  try {
    await git(repo, ['worktree', 'add', '-q', aside, baseBranch]);
  } catch (e) {
    throw new Error(`Could not merge into ${baseBranch}: ${(e as Error).message}`);
  }
  try {
    await git(aside, [...by(who), 'merge', '--no-ff', '-q', '-m', message, branch]);
  } catch (e) {
    await git(aside, ['merge', '--abort']).catch(() => undefined);
    throw new Error(conflictText(baseBranch, e));
  } finally {
    await git(repo, ['worktree', 'remove', '--force', aside]).catch(() => undefined);
  }
  return 'aside';
}

function conflictText(base: string, e: unknown): string {
  const m = (e as Error).message;
  return /conflict/i.test(m) ? `This task's changes clash with newer changes on ${base}. Use Update from ${base} first, then merge.` : m;
}

export async function removeWorktree(repo: string, wt: string): Promise<void> {
  // A file watcher someone's own git started there (see GIT_FIRST) is told to stop first.
  if (isWin && ownsGit(wt)) await git(wt, ['fsmonitor--daemon', 'stop'], 5000).catch(() => undefined);
  await git(repo, ['worktree', 'remove', '--force', wt]).catch(() => undefined);
  // Windows won't remove a folder while any program stands in it, and the app's own git calls (a status check
  // for the changes list) stand in a copy for a moment each. So there the removal is tried again a few times,
  // and what is still left goes with the folder itself; the prune below then drops git's record of it.
  for (let i = 0; isWin && i < 5 && fs.existsSync(wt); i++) {
    await new Promise((r) => setTimeout(r, 200));
    await git(repo, ['worktree', 'remove', '--force', wt]).catch(() => undefined);
  }
  if (isWin && fs.existsSync(wt)) {
    try {
      fs.rmSync(wt, RM_TREE);
    } catch {
      // Still held: it stays on disk, listed under leftover copies, and can be cleared from there later.
    }
  }
  await git(repo, ['worktree', 'prune']).catch(() => undefined);
}

/** Tells git in your repo to ignore the app's .surfers/ folder, without changing any file you commit (.git/info/exclude). An older .ao/ line stays. */
export async function ensureExcluded(repo: string): Promise<void> {
  const common = (await git(repo, ['rev-parse', '--git-common-dir'])).trim();
  const file = path.join(path.resolve(repo, common), 'info', 'exclude');
  const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (/^\/?\.surfers\/?$/m.test(now)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, now + (now && !now.endsWith('\n') ? '\n' : '') + '# Surfers task copies\n/.surfers/\n');
}

export async function branchExists(repo: string, name: string): Promise<boolean> {
  return git(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/' + name]).then(() => true, () => false);
}

/** Files a task changed since it started, committed or not, new files included. */
export async function changedNames(worktree: string, base: string): Promise<string[]> {
  const [diff, added] = await Promise.all([git(worktree, ['diff', '--name-only', base]).catch(() => ''), git(worktree, ['ls-files', '-o', '--exclude-standard']).catch(() => '')]);
  return [...new Set([...diff.split('\n'), ...added.split('\n')].filter(Boolean))].sort();
}

/** How far the base branch moved since this branch left it, and which files those new commits touch. */
export async function behindBase(worktree: string, baseBranch: string): Promise<{ commits: number; files: string[] }> {
  if (!baseBranch || baseBranch === 'HEAD') return { commits: 0, files: [] };
  const ref = 'refs/heads/' + baseBranch;
  const n = Number((await git(worktree, ['rev-list', '--count', 'HEAD..' + ref]).catch(() => '0')).trim()) || 0;
  if (!n) return { commits: 0, files: [] };
  const files = (await git(worktree, ['diff', '--name-only', 'HEAD...' + ref]).catch(() => '')).split('\n').filter(Boolean);
  return { commits: n, files };
}

/**
 * Brings the base branch's newer commits into the task's branch (a merge, so history isn't rewritten).
 * On a clash it backs out and returns the clashing files, so the task can be asked to sort them out.
 */
export async function mergeBaseIn(worktree: string, baseBranch: string, who?: { name: string; email: string }): Promise<{ ok: true } | { ok: false; files: string[] }> {
  try {
    await git(worktree, [...by(who), 'merge', '--no-edit', '-q', 'refs/heads/' + baseBranch]);
    return { ok: true };
  } catch {
    const files = (await git(worktree, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
    await git(worktree, ['merge', '--abort']).catch(() => undefined);
    return { ok: false, files };
  }
}

/** Files you have changed and not committed in your folder, for "not in this copy". Top-level names, at most 5. */
export async function uncommittedTop(repo: string): Promise<string[]> {
  const out = await git(repo, ['status', '--porcelain']).catch(() => '');
  const tops = out
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop()!)
    .filter((p) => !isOurFolder(p))
    .map((p) => (p.includes('/') ? p.split('/')[0] + '/' : p));
  return [...new Set(tops)].slice(0, 5);
}

/** The worktrees git knows for a repo, its own folder left out. */
export async function listWorktrees(repo: string): Promise<{ path: string; branch: string | null }[]> {
  const out = await git(repo, ['worktree', 'list', '--porcelain']).catch(() => '');
  const list: { path: string; branch: string | null }[] = [];
  for (const block of out.split('\n\n')) {
    const p = block.match(/^worktree (.+)$/m)?.[1];
    if (!p) continue;
    const b = block.match(/^branch refs\/heads\/(.+)$/m)?.[1] || null;
    list.push({ path: fromGit(p), branch: b });
  }
  return list.slice(1);
}

/** Size of a folder in MB (du), or undefined when it can't be read in 20 seconds. */
export function folderMB(dir: string): Promise<number | undefined> {
  if (isWin) return folderSizeMB(dir);
  return new Promise((resolve) => {
    execFile('du', ['-sk', dir], { timeout: 20000 }, (err, out) => {
      const kb = Number(String(out).split(/\s/)[0]);
      resolve(err && !kb ? undefined : Math.round(kb / 1024));
    });
  });
}

/** What a file's diff depends on besides its old side: the new side's blob, or the file itself while it is in a copy. */
async function fileStamp(abs: string): Promise<string> {
  const st = await fs.promises.lstat(abs).catch(() => undefined);
  return st ? `${st.mtimeMs}:${st.size}` : 'gone';
}

/** Longer than this (added and removed lines), a file is read when it's opened instead of with all the others. */
const BIG_LINES = 5000;
/** A new file this large isn't read to count its lines. */
const BIG_BYTES = 4_000_000;

/**
 * What changed since base, for the PR workspace: with head, between two commits (a removed copy's branch); without,
 * the copy as it is now, uncommitted and new files included, so nothing has to be committed first. Local only:
 * two quick git commands, no fetch. Paths come NUL-separated so odd names stay whole.
 */
export async function copyChanges(cwd: string, base: string, head?: string): Promise<{ files: ChangeFile[]; uncommitted: number }> {
  const range = head ? [base, head] : [base];
  const [out, status] = await Promise.all([
    git(cwd, ['diff', '--raw', '--numstat', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', ...range, '--']),
    head ? Promise.resolve('') : git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all']).catch(() => ''),
  ]);
  const files = new Map<string, ChangeFile>();
  const sides = new Map<string, { status: string; old: string; now: string }>();
  // First every file's ":mode mode old new status" with its path, then every file's "added removed path".
  const recs = out.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const raw = /^\n?:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*$/.exec(recs[i]);
    if (raw) {
      sides.set(recs[++i], { old: raw[1], now: raw[2], status: raw[3] });
      continue;
    }
    const m = /^\n?(-|\d+)\t(-|\d+)\t(.+)$/s.exec(recs[i]);
    if (!m) continue;
    const f: ChangeFile = { path: m[3], added: m[1] === '-' ? 0 : Number(m[1]), removed: m[2] === '-' ? 0 : Number(m[2]) };
    const side = sides.get(f.path);
    if (side && /[AMDT]/.test(side.status)) f.status = side.status === 'T' ? 'M' : (side.status as 'A' | 'M' | 'D');
    if (m[1] === '-') f.binary = true;
    else if (f.added + f.removed > BIG_LINES || generatedFile(f.path)) f.big = true;
    files.set(f.path, f);
  }
  let uncommitted = 0;
  const stats = status.split('\0');
  for (let i = 0; i < stats.length; i++) {
    const r = stats[i];
    if (r.length < 4) continue;
    const p = r.slice(3);
    if (r[0] === 'R' || r[0] === 'C') i++; // its old path comes next
    if (isOurFolder(p)) continue;
    uncommitted++;
    if (r.startsWith('??') && !files.has(p)) files.set(p, { path: p, removed: 0, status: 'A', ...newFileSize(path.join(cwd, p)), ...(generatedFile(p) ? { big: true } : {}) });
  }
  await Promise.all(
    [...files.values()].map(async (f) => {
      const side = sides.get(f.path);
      f.v = `${side?.old.slice(0, 12) || 'new'}:${head ? side?.now.slice(0, 12) : await fileStamp(path.join(cwd, f.path))}`;
    }),
  );
  return { files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)), uncommitted };
}

/** A new file git doesn't know yet: its lines, or that it's binary or too large to count. */
function newFileSize(abs: string): Pick<ChangeFile, 'added' | 'binary' | 'big'> {
  try {
    if (fs.statSync(abs).size > BIG_BYTES) return { added: 0, big: true };
    const buf = fs.readFileSync(abs);
    return buf.includes(0) ? { added: 0, binary: true } : { added: buf.toString('utf8').split('\n').length };
  } catch {
    return { added: 0 };
  }
}

const MAX_DIFF_CHARS = 160_000;
/** All the diffs of one pull request together: past this the rest come when they're opened. */
const MAX_ALL_CHARS = 8_000_000;
const MAX_ALL_BYTES = 24 * 1024 * 1024;

/** A diff as the viewer gets it: cut when it's long, or just the word that it's binary. */
function diffText(out: string): DiffText {
  if (/^Binary files .* differ$/m.test(out) || /^GIT binary patch$/m.test(out)) return { diff: '', binary: true };
  if (out.length > MAX_DIFF_CHARS) return { diff: out.slice(0, MAX_DIFF_CHARS), truncated: true };
  return { diff: out };
}

/** The diff of a new file git doesn't know yet: all of it added. Undefined when there is no such file. */
function newFileDiff(cwd: string, relPath: string): DiffText | undefined {
  const abs = path.join(cwd, relPath);
  const st = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!st?.isFile()) return undefined;
  const fd = fs.openSync(abs, 'r');
  let buf = Buffer.alloc(Math.min(st.size, MAX_DIFF_CHARS + 1));
  try {
    buf = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0));
  } finally {
    fs.closeSync(fd);
  }
  if (buf.includes(0)) return { diff: '', binary: true };
  const truncated = buf.length > MAX_DIFF_CHARS;
  const lines = buf.subarray(0, MAX_DIFF_CHARS).toString('utf8').split('\n');
  const header = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n`;
  return { diff: header + lines.map((l) => '+' + l).join('\n'), ...(truncated ? { truncated: true } : {}) };
}

/** Only files inside the copy: the path comes from a request. */
function insideCopy(cwd: string, relPath: string) {
  const inside = path.resolve(cwd, relPath);
  if (!relPath || path.isAbsolute(relPath) || (inside !== path.resolve(cwd) && !inside.startsWith(path.resolve(cwd) + path.sep))) throw new Error('That file is outside the copy.');
}

/** Options every diff text is made with, so your own git settings (another diff tool, prefixes) never change its shape. */
const PLAIN_DIFF = ['--no-color', '--no-ext-diff', '--no-renames', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/', '-U3'];

/**
 * Unified diff for one file in a worktree or repo (the PR workspace, and the in-app Diff Quick Look sheet).
 * Falls back to synthesizing a unified diff for brand-new untracked files when diffing against working tree.
 */
export async function fileDiff(cwd: string, baseCommit: string, relPath: string, head?: string): Promise<DiffText> {
  insideCopy(cwd, relPath);
  const out = await git(cwd, ['diff', ...PLAIN_DIFF, baseCommit, ...(head ? [head] : []), '--', `:(literal)${relPath}`], 15_000).catch(() => '');
  return (!out.trim() && !head && newFileDiff(cwd, relPath)) || diffText(out);
}

/**
 * Every changed file's diff from one git command, which takes about as long as asking for a single file. files: from
 * copyChanges; its binary and big ones are left out. maxChars: the most text to answer with.
 */
export async function allDiffs(cwd: string, base: string, files: ChangeFile[], head?: string, maxChars = MAX_ALL_CHARS): Promise<DiffTexts['files']> {
  const want = files.filter((f) => !f.binary && !f.big);
  if (!want.length) return [];
  const skip = files.filter((f) => f.binary || f.big).map((f) => `:(exclude,literal)${f.path}`);
  const args = ['-c', 'core.quotePath=false', 'diff', '--raw', '-z', '-p', ...PLAIN_DIFF, base, ...(head ? [head] : []), '--', '.', ...skip];
  const { out, cut } = await gitUpTo(cwd, args, MAX_ALL_BYTES);
  const at = out.search(/(?:^|\0|\n)diff --git /);
  const recs = (at < 0 ? out : out.slice(0, at)).split('\0');
  const paths = recs.flatMap((r, i) => (/^\n?:\d+ \d+ /.test(r) ? [recs[i + 1]] : []));
  // A line of a file's own text never starts with "diff --git": inside a patch each has a sign or a space first.
  const texts = at < 0 ? [] : out.slice(out.indexOf('diff --git ', at)).split(/\n(?=diff --git )/);
  if (cut) texts.pop(); // the last one stops halfway
  const got = new Map<string, string>();
  let next = 0;
  for (const text of texts) {
    // The patches come in the order of the list before them. A file with nothing to show may have none, so look on
    // by name; one with a name git writes in quotes is taken in its turn.
    const named = paths.findIndex((p, i) => i >= next && text.startsWith(`diff --git a/${p} b/${p}\n`));
    const i = named >= 0 ? named : next;
    if (i >= paths.length) break;
    got.set(paths[i], text + '\n');
    next = i + 1;
  }
  const all: DiffTexts['files'] = [];
  let chars = 0;
  for (const f of want) {
    const text = got.get(f.path);
    const d = text !== undefined ? diffText(text) : head || cut ? undefined : newFileDiff(cwd, f.path);
    if (!d) continue;
    if ((chars += d.diff.length) > maxChars) break;
    all.push({ path: f.path, ...d });
  }
  return all;
}

/** Git's answer up to a size: past it git is stopped and what came so far is used. */
function gitUpTo(cwd: string, args: string[], maxBytes: number): Promise<{ out: string; cut: boolean }> {
  return new Promise((resolve, reject) => {
    execFile(gitProgram(), [...GIT_FIRST, ...args], { cwd, timeout: 30_000, maxBuffer: maxBytes, windowsHide: true, encoding: 'buffer', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }, (err, stdout, stderr) => {
      const cut = (err as NodeJS.ErrnoException | null)?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      if (err && !cut) reject(new Error((stderr?.toString('utf8') || err.message).trim()));
      else resolve({ out: stdout.toString('utf8'), cut });
    });
  });
}

const SAFE_GIT_URL = /^(?:https?:\/\/|ssh:\/\/|git@[\w.-]+:)[^\s]+$/;

/**
 * Clones a remote git repository into a folder inside your home directory (default ~/code/<repo>)
 * and returns its Folder record. If the folder already exists as a git repo, returns it directly.
 */
export async function cloneRepo(rawUrl: string, parentDir?: string): Promise<Folder> {
  const url = rawUrl.trim();
  if (!url || url.startsWith('-') || !SAFE_GIT_URL.test(url)) {
    throw new Error('Enter a valid git URL (https://, ssh://, or git@…).');
  }
  const parsed = parseRemote(url);
  const rawName = parsed.repo || url.replace(/\/+$/, '').split(/[/:]/).pop()?.replace(/\.git$/, '') || '';
  const name = rawName.replace(/[^A-Za-z0-9._-]/g, '');
  if (!name || name === '.' || name === '..') throw new Error("Couldn't read a repository name from that URL.");
  const home = realPath(os.homedir());
  const baseRaw = (parentDir || '~/code').trim().replace(/^~(?=$|[\\/])/, home);
  const base = path.resolve(baseRaw);
  if (base !== home && !base.startsWith(home + path.sep)) {
    throw new Error('Clone destination must be inside your home folder.');
  }
  fs.mkdirSync(base, { recursive: true });
  const dest = path.join(base, name);
  if (fs.existsSync(dest)) {
    if (fs.existsSync(path.join(dest, '.git'))) return describeFolder(dest);
    throw new Error(`A non-git folder already exists at ${dest}. Pick a different destination.`);
  }
  await new Promise<void>((resolve, reject) => {
    execFile(gitProgram(), [...GIT_FIRST, 'clone', '--', url, dest], { cwd: base, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, _out, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim() || 'git clone failed'));
      else resolve();
    });
  });
  return describeFolder(dest);
}
