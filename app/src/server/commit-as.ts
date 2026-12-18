import os from 'node:os';
import type { CommitAs, CommitAsView, CommitPerson } from '../shared/types.js';
import { git } from './git.js';
import { MAC } from './platform.js';

/**
 * Who a project's commits are by. One identity per project (Project.commitAs), used by the app's own
 * commits (saving a task's work, merges) and handed to agents as GIT_AUTHOR_* / GIT_COMMITTER_*, so
 * nothing commits as "Surfers" or "Agent Orchestrator" any more.
 */

/** Your GitHub account, as GET /user gives it. email is your public email, null when you keep it private. */
export interface GitHubMe {
  login: string;
  id: number;
  name?: string | null;
  email?: string | null;
}

export const DEFAULT_COMMIT_AS: CommitAs = { use: 'git' };

/** GitHub's private address for an account, which GitHub always accepts in pushes. */
export function noreplyOf(me: GitHubMe): string {
  return `${me.id}+${me.login}@users.noreply.github.com`;
}

export function isNoreply(email: string): boolean {
  return /@users\.noreply\.github\.com$/i.test(email.trim());
}

const GIT_PERSON_TTL = 60_000;
const personCache = new Map<string, { at: number; val: CommitPerson }>();

/** Clears the cached git user.name/user.email lookup (all or for one folder). */
export function clearGitPersonCache(dir?: string): void {
  if (dir) personCache.delete(dir);
  else personCache.clear();
}

/** git config user.name and user.email as git sees them in a folder (its own settings, then your global ones). Cached 60s. */
export async function gitPerson(dir: string | undefined): Promise<CommitPerson> {
  const key = dir || os.homedir();
  const hit = personCache.get(key);
  if (hit && Date.now() - hit.at < GIT_PERSON_TTL) return hit.val;
  const get = (k: string) =>
    git(key, ['config', '--get', k]).then(
      (s) => s.trim(),
      () => '',
    );
  const [name, email] = await Promise.all([get('user.name'), get('user.email')]);
  const val = { name, email };
  personCache.set(key, { at: Date.now(), val });
  return val;
}

/** A simple email check: something@something.something, no spaces or angle brackets. */
export function validEmail(email: string): boolean {
  return /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email.trim());
}

/** Cleans a setting from the page or an agent. Throws a message for the owner when it can't be used. */
export function cleanCommitAs(v: unknown): CommitAs {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const use = o.use;
  if (use === 'git' || use === 'github') return { use };
  if (use !== 'custom') throw new Error('Pick git, github or custom');
  const name = String(o.name ?? '').trim().slice(0, 120);
  const email = String(o.email ?? '').trim().slice(0, 200);
  if (!name) throw new Error('Type a name');
  if (!validEmail(email)) throw new Error('Type an email like name@example.com');
  return { use, name, email };
}

/**
 * The identity a project commits as, from its setting, its git settings and your GitHub account.
 * Never empty: a missing piece comes from GitHub, then from your Mac's user name.
 */
export function resolveCommitAs(
  setting: CommitAs | undefined,
  gitP: CommitPerson,
  me: GitHubMe | undefined,
  opts: { github?: boolean; refused?: string } = {},
): Pick<CommitAsView, 'current' | 'warn' | 'hint' | 'github'> {
  const s = setting || DEFAULT_COMMIT_AS;
  const github = me ? { name: me.name || me.login, email: noreplyOf(me) } : undefined;
  let current: CommitAsView['current'];
  let warn = '';
  if (s.use === 'custom' && s.name && s.email) current = { name: s.name, email: s.email, from: 'custom' };
  else if (s.use === 'github' && github) current = { ...github, from: 'github' };
  else {
    const mac = os.userInfo().username || 'me';
    const name = gitP.name || github?.name || mac;
    // Windows account names can have spaces ("John Smith"), which an email address can't.
    const email = gitP.email || github?.email || `${mac.trim().replace(/\s+/g, '.') || 'me'}@localhost`;
    const from = gitP.name && gitP.email ? 'git' : !gitP.email && github ? 'github' : gitP.email ? 'git' : 'mac';
    current = { name, email, from };
    if (s.use === 'github') warn = 'Sign in to GitHub in Settings, Accounts to use your GitHub private address. Using your git settings until then.';
    else if (from === 'mac') warn = `Git has no email set on this ${MAC}. Type one here, or sign in to GitHub to use your private address.`;
  }
  if (opts.refused && opts.refused.toLowerCase() === current.email.toLowerCase()) {
    warn = 'GitHub refused a push with this email, because your account keeps it private. Use your GitHub private address instead.';
  }
  let hint = '';
  if (opts.github && me && !warn && !isNoreply(current.email) && (me.email || '').toLowerCase() !== current.email.toLowerCase()) {
    hint = "If your GitHub account keeps your email private, GitHub refuses pushes with this address. Your GitHub private address always works.";
  }
  return { current, github, ...(warn ? { warn } : {}), ...(hint ? { hint } : {}) };
}

/** The environment that makes git commit as this identity, whatever the folder's own settings say. */
export function commitEnv(p: CommitPerson): Record<string, string> {
  return { GIT_AUTHOR_NAME: p.name, GIT_AUTHOR_EMAIL: p.email, GIT_COMMITTER_NAME: p.name, GIT_COMMITTER_EMAIL: p.email };
}

/** True when a push failed because GitHub won't publish a private email (GH007). */
export function pushRefusedForEmail(message: string): boolean {
  return /GH007|push would publish a private email/i.test(message);
}

/** One line for the agent's brief: who it commits as and how to change it. */
export function commitBrief(p: CommitPerson, from: CommitAsView['current']['from']): string {
  const why = { git: 'from git settings', github: "the owner's GitHub private address", custom: 'set for this project', mac: 'a stand-in, since git has no email set' }[from];
  return `Commits in this project are by ${p.name} <${p.email}> (${why}); the app sets GIT_AUTHOR_* and GIT_COMMITTER_* for you, so don't pass other names or change git config. If the owner asks who you commit as, say so; to change it, use the set_commit_identity tool (git settings, GitHub private address, or a custom name and email). If GitHub refuses a push because of a private email (GH007), tell the owner and offer to switch to their GitHub private address, then amend the commits with git commit --amend --reset-author or a rebase.`;
}
