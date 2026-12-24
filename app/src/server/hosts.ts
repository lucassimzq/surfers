import type { Folder, HostFile, PrCheck, PrComment, PrDetails, PrReview, PullRequest } from '../shared/types.js';
import type { PrCard } from '../shared/pr-link.js';
import type { Secrets } from './secrets.js';
import { HostHints, RateLimited, isRateLimit } from './pr-poll.js';
import { type GhRun, ghFetch, ghPooledFetch, isRealGh } from './gh-cli.js';

/**
 * Talks to GitHub (through the gh CLI's sign-in, see gh-cli.ts) and Bitbucket Cloud (with a pasted token).
 * Written from the public REST docs.
 */
export interface HostApi {
  whoami(): Promise<string>;
  openPr(f: Folder, head: string, base: string, title: string, body: string): Promise<{ number: number; url: string; headSha?: string }>;
  /** Changes an open pull request's description (and title, when given). */
  updatePr?(f: Folder, number: number, body: string, title?: string): Promise<void>;
  refresh(f: Folder, number: number): Promise<PrStatus>;
  /** A pull request from this branch, if one was opened some other way (by the agent, or by hand). Open ones first. */
  findPr(f: Folder, branch: string): Promise<FoundPr | undefined>;
  /** Merges an open pull request on the host. Throws with the host's reason when it can't (checks, conflicts, rules). */
  mergePr(f: Folder, number: number, method: MergeMethod): Promise<void>;
  /** Enables the host's native auto-merge when supported (e.g. GitHub GraphQL). Returns { enabled: false, reason } when the repo disallows it so callers can fall back cleanly. */
  enableAutoMerge?(f: Folder, number: number, method: MergeMethod): Promise<{ enabled: boolean; reason?: string }>;
  /** Disables the host's native auto-merge. */
  disableAutoMerge?(f: Folder, number: number): Promise<void>;
  /** For the PR workspace: checks, reviews and comments. Pieces the host refuses are left empty. */
  details?(f: Folder, number: number): Promise<HostDetails>;
  /** What a link to a pull request shows when you point at it: one or two requests, any repo the sign-in can see. */
  card?(f: Folder, number: number): Promise<PrCard>;
  /** Lighter CI-only refresh for active workspace polling (only checks & commit statuses, skipping reviews/comments/compare). */
  checksOnly?(f: Folder, number: number, headSha?: string): Promise<{ checks: PrCheck[]; headSha?: string }>;
  /** The pull request's changed files with their patches, for one with no copy on this Mac. */
  files?(f: Folder, number: number): Promise<HostFile[]>;
  /** The end of a CI job's log, around its first error. */
  jobLog?(f: Folder, job: number): Promise<string>;
  /** Runs a CI job again. */
  rerunJob?(f: Folder, job: number): Promise<void>;
}
export type HostDetails = Omit<PrDetails, 'prId' | 'at' | 'error'>;
export type MergeMethod = 'squash' | 'merge' | 'rebase';
export type PrStatus = {
  state: PullRequest['state'];
  checks: PullRequest['checks'];
  headSha?: string;
  base?: string;
  draft?: boolean;
  mergeable?: PullRequest['mergeable'];
  /** Native auto-merge method reported by the host (null when explicitly off, undefined when unsupported). */
  hostAutoMerge?: MergeMethod | null;
};
export type FoundPr = { number: number; url: string; title: string; state: PullRequest['state']; base: string; draft: boolean; headSha?: string };

type Fetch = typeof fetch;

async function call(f: Fetch, url: string, init: RequestInit): Promise<any> {
  return body(await f(url, init));
}

async function body(res: Response): Promise<any> {
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      msg = JSON.parse(text).message || JSON.parse(text).error?.message || text;
    } catch {}
    throw new HostError(res.status, res.status + ' ' + String(msg).slice(0, 300));
  }
  return text ? JSON.parse(text) : {};
}

/** A host's answer that wasn't OK, with its HTTP status. */
export class HostError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * A GET that sends the last ETag for this URL (If-None-Match), so an unchanged answer is a 304 and its old body is
 * used again. Rate limit answers throw RateLimited and make the host wait. Without hints it is a plain GET.
 */
async function conditional(f: Fetch, url: string, headers: Record<string, string>, hints?: HostHints): Promise<any> {
  if (!hints) return call(f, url, { headers });
  if (hints.until > hints.now()) throw new RateLimited(hints.until);
  const old = hints.etags.get(url);
  const res = await f(url, { headers: old ? { ...headers, 'If-None-Match': old.etag } : headers });
  if (isRateLimit(res)) {
    await res.text().catch(() => '');
    throw new RateLimited(hints.limited(res));
  }
  hints.answered(res);
  if (res.status === 304 && old) return old.body;
  const b = await body(res);
  hints.remember(url, res, b);
  return b;
}

/**
 * GitHub's mergeable_state in the app's words. Behind and unstable (failing checks that aren't required) can still
 * merge, so they count as clean. Unknown or missing means GitHub is still working it out.
 */
export function githubMergeable(pr: { mergeable_state?: string }): PullRequest['mergeable'] {
  switch (pr.mergeable_state) {
    case 'clean':
    case 'unstable':
    case 'has_hooks':
    case 'behind':
      return 'clean';
    case 'dirty':
      return 'conflicts';
    case 'blocked':
    case 'draft':
      return 'blocked';
  }
  return 'unknown';
}

const httpsOnly = (url: unknown): { avatar?: string } => (typeof url === 'string' && url.startsWith('https://') ? { avatar: url } : {});

export class GitHub implements HostApi {
  constructor(private token: string, private f: Fetch = fetch, private base = 'https://api.github.com', private hints?: HostHints) {}
  private h() {
    return { Authorization: 'Bearer ' + this.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Surfers' };
  }
  async whoami() {
    return (await this.me()).login;
  }
  /** Your account: login, numeric id (for the noreply address), display name, and public email (null when private). */
  async me(): Promise<{ login: string; id: number; name: string | null; email: string | null }> {
    const u = await call(this.f, this.base + '/user', { headers: this.h() });
    return { login: u.login, id: u.id, name: u.name || null, email: u.email || null };
  }
  async openPr(fo: Folder, head: string, base: string, title: string, body: string) {
    const r = await call(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls`, {
      method: 'POST',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, head, base, body }),
    });
    return { number: r.number, url: r.html_url, headSha: r.head?.sha };
  }
  async updatePr(fo: Folder, number: number, body: string, title?: string) {
    await call(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls/${number}`, {
      method: 'PATCH',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title, body } : { body }),
    });
  }
  async refresh(fo: Folder, number: number): Promise<PrStatus> {
    const repo = `${this.base}/repos/${fo.owner}/${fo.repo}`;
    const pr = await conditional(this.f, `${repo}/pulls/${number}`, this.h(), this.hints);
    const state: PullRequest['state'] = pr.merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
    let checks: PullRequest['checks'] = 'none';
    const sha = pr.head?.sha;
    if (sha) {
      const [runs, status] = await Promise.allSettled([
        conditional(this.f, `${repo}/commits/${sha}/check-runs`, this.h(), this.hints),
        conditional(this.f, `${repo}/commits/${sha}/status`, this.h(), this.hints),
      ]);
      for (const r of [runs, status]) if (r.status === 'rejected' && r.reason instanceof RateLimited) throw r.reason;
      const list = [
        ...githubChecks(await this.markNoRunner(repo, runs.status === 'fulfilled' ? runs.value?.check_runs || [] : [])),
        ...githubStatuses(status.status === 'fulfilled' ? status.value?.statuses || [] : []),
      ];
      checks = rollupChecks(list);
    }
    const am = pr.auto_merge;
    const hostAutoMerge: MergeMethod | null | undefined =
      am && (am.merge_method === 'squash' || am.merge_method === 'merge' || am.merge_method === 'rebase')
        ? am.merge_method
        : am === null
          ? null
          : undefined;
    return {
      state,
      checks,
      headSha: sha,
      base: pr.base?.ref,
      draft: !!pr.draft,
      mergeable: state === 'open' ? githubMergeable(pr) : undefined,
      ...(hostAutoMerge !== undefined ? { hostAutoMerge } : {}),
    };
  }
  async card(fo: Folder, number: number): Promise<PrCard> {
    const pr = await conditional(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls/${number}`, this.h(), this.hints);
    return {
      title: String(pr.title || ''),
      state: pr.merged ? 'merged' : pr.state === 'closed' ? 'closed' : pr.draft ? 'draft' : 'open',
      ...(pr.user?.login ? { author: pr.user.login } : {}),
      ...httpsOnly(pr.user?.avatar_url),
      ...(time(pr.created_at) ? { createdAt: time(pr.created_at) } : {}),
      ...(typeof pr.additions === 'number' ? { added: pr.additions, removed: pr.deletions || 0 } : {}),
      ...(typeof pr.changed_files === 'number' ? { files: pr.changed_files } : {}),
    };
  }
  async findPr(fo: Folder, branch: string) {
    const q = new URLSearchParams({ head: `${fo.owner}:${branch}`, state: 'all', per_page: '10' });
    const list: any[] = await conditional(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls?${q}`, this.h(), this.hints);
    const pr = list.find((x) => x.state === 'open') || list[0];
    if (!pr) return undefined;
    const state: PullRequest['state'] = pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
    return { number: pr.number, url: pr.html_url, title: pr.title, state, base: pr.base?.ref, draft: !!pr.draft, headSha: pr.head?.sha };
  }
  async mergePr(fo: Folder, number: number, method: MergeMethod) {
    await call(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls/${number}/merge`, {
      method: 'PUT',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ merge_method: method }),
    });
  }
  private async graphql(query: string, variables: Record<string, unknown>): Promise<{ data?: any; errors?: { message?: string }[] }> {
    return call(this.f, `${this.base}/graphql`, {
      method: 'POST',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
  }
  async enableAutoMerge(fo: Folder, number: number, method: MergeMethod): Promise<{ enabled: boolean; reason?: string }> {
    try {
      const pr = await conditional(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls/${number}`, this.h(), this.hints);
      if (!pr?.node_id) return { enabled: false, reason: 'GitHub did not return a pull request node_id.' };
      const gqlMethod = method === 'rebase' ? 'REBASE' : method === 'merge' ? 'MERGE' : 'SQUASH';
      const r = await this.graphql(
        'mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { pullRequest { autoMergeRequest { mergeMethod } } } }',
        { id: pr.node_id, method: gqlMethod },
      );
      if (r.errors?.length) return { enabled: false, reason: r.errors.map((e) => e.message).filter(Boolean).join('; ') || 'GitHub declined auto-merge.' };
      if (!r.data?.enablePullRequestAutoMerge?.pullRequest?.autoMergeRequest) return { enabled: false, reason: 'GitHub did not confirm auto-merge.' };
      return { enabled: true };
    } catch (e) {
      if (e instanceof RateLimited) throw e;
      return { enabled: false, reason: (e as Error).message };
    }
  }
  async disableAutoMerge(fo: Folder, number: number): Promise<void> {
    const pr = await conditional(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls/${number}`, this.h(), this.hints);
    if (!pr?.node_id) return;
    await this.graphql(
      'mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { id } } }',
      { id: pr.node_id },
    );
  }
  /**
   * GitHub cancels a job it finds no free machine for, which says nothing about the code. Only the job's notes tell it
   * apart from one a person cancelled, so those are read for cancelled jobs.
   */
  private async markNoRunner(repo: string, runs: any[]): Promise<any[]> {
    return Promise.all(runs.map(async (c) => {
      if (c.conclusion !== 'cancelled' || c.app?.slug !== 'github-actions' || !c.output?.annotations_count) return c;
      try {
        const notes: any[] = await conditional(this.f, `${repo}/check-runs/${c.id}/annotations`, this.h(), this.hints);
        return notes.some((n) => /not acquired by Runner/i.test(n.message || '')) ? { ...c, noRunner: true } : c;
      } catch (e) {
        if (e instanceof RateLimited) throw e;
        return c;
      }
    }));
  }
  /** Lighter CI-only refresh for active PR workspace polling: 2 calls (check-runs + status) instead of 7. */
  async checksOnly(fo: Folder, number: number, headSha?: string): Promise<{ checks: PrCheck[]; headSha?: string }> {
    const repo = `${this.base}/repos/${fo.owner}/${fo.repo}`;
    const get = (url: string) => conditional(this.f, url, this.h(), this.hints);
    const sha = headSha || (await get(`${repo}/pulls/${number}`)).head?.sha;
    if (!sha) return { checks: [] };
    const [runs, status] = await Promise.allSettled([
      get(`${repo}/commits/${sha}/check-runs?per_page=100`),
      get(`${repo}/commits/${sha}/status`),
    ]);
    for (const r of [runs, status]) if (r.status === 'rejected' && r.reason instanceof RateLimited) throw r.reason;
    const checks = [
      ...githubChecks(await this.markNoRunner(repo, runs.status === 'fulfilled' ? runs.value?.check_runs || [] : [])),
      ...githubStatuses(status.status === 'fulfilled' ? status.value?.statuses || [] : []),
    ];
    return { checks, headSha: sha };
  }
  /**
   * Everything the PR workspace shows from GitHub, asked at once: the pull request, its latest commit's check runs and
   * statuses, reviews, line comments, conversation comments, and how far behind its base it is. A piece GitHub
   * refuses is left empty; a rate limit throws, like refresh.
   */
  async details(fo: Folder, number: number): Promise<HostDetails> {
    const repo = `${this.base}/repos/${fo.owner}/${fo.repo}`;
    const get = (url: string) => conditional(this.f, url, this.h(), this.hints);
    const pr = await get(`${repo}/pulls/${number}`);
    const sha = pr.head?.sha;
    const [runs, status, reviews, lineNotes, talk, compare] = await Promise.allSettled([
      sha ? get(`${repo}/commits/${sha}/check-runs?per_page=100`) : Promise.resolve({}),
      sha ? get(`${repo}/commits/${sha}/status`) : Promise.resolve({}),
      get(`${repo}/pulls/${number}/reviews?per_page=100`),
      get(`${repo}/pulls/${number}/comments?per_page=100`),
      get(`${repo}/issues/${number}/comments?per_page=100`),
      sha && pr.base?.ref && pr.state === 'open' ? get(`${repo}/compare/${encodeURIComponent(pr.base.ref)}...${sha}`) : Promise.resolve({}),
    ]);
    for (const r of [runs, status, reviews, lineNotes, talk, compare]) if (r.status === 'rejected' && r.reason instanceof RateLimited) throw r.reason;
    const ok = <T>(r: PromiseSettledResult<T>): T | undefined => (r.status === 'fulfilled' ? r.value : undefined);
    const checks = [...githubChecks(await this.markNoRunner(repo, ok(runs)?.check_runs || [])), ...githubStatuses(ok(status)?.statuses || [])];
    const comments = [...githubLineComments(ok(lineNotes) || []), ...githubTalk(ok(talk) || [])].sort((a, b) => a.at - b.at);
    return {
      body: pr.body || undefined,
      author: pr.user?.login,
      createdAt: time(pr.created_at),
      additions: pr.additions,
      deletions: pr.deletions,
      changedFiles: pr.changed_files,
      commits: pr.commits,
      ...(typeof ok(compare)?.behind_by === 'number' ? { behindBy: ok(compare).behind_by } : {}),
      checks,
      reviews: githubReviews(ok(reviews) || []),
      comments,
    };
  }
  async files(fo: Folder, number: number): Promise<HostFile[]> {
    const list: any[] = await conditional(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls/${number}/files?per_page=100`, this.h(), this.hints);
    const st: Record<string, HostFile['status']> = { added: 'A', removed: 'D', renamed: 'R', modified: 'M', changed: 'M', copied: 'A' };
    return list.map((x) => ({
      path: x.filename,
      added: x.additions || 0,
      removed: x.deletions || 0,
      status: st[x.status] || 'M',
      ...(x.previous_filename ? { from: x.previous_filename } : {}),
      ...(x.patch ? { patch: x.patch } : {}),
    }));
  }
  async jobLog(fo: Folder, job: number): Promise<string> {
    // GitHub answers with a redirect to the raw log, which gh follows.
    const res = await this.f(`${this.base}/repos/${fo.owner}/${fo.repo}/actions/jobs/${job}/logs`, { headers: this.h() });
    const text = await res.text();
    if (!res.ok) throw new HostError(res.status, res.status === 410 || res.status === 404 ? 'GitHub no longer has this log.' : `${res.status} ${text.slice(0, 200)}`);
    return logTail(text);
  }
  async rerunJob(fo: Folder, job: number): Promise<void> {
    await call(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/actions/jobs/${job}/rerun`, {
      method: 'POST',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: '{}',
    });
  }
}

/** Collapses detailed checks (check runs + legacy commit statuses) into one summary state. */
export function rollupChecks(checks: PrCheck[]): PullRequest['checks'] {
  if (!checks.length) return 'none';
  if (checks.some((c) => c.state === 'fail')) return 'fail';
  if (checks.some((c) => c.state === 'running' || c.state === 'queued')) return 'pending';
  return 'pass';
}

const time = (s: unknown): number | undefined => {
  const n = typeof s === 'string' ? Date.parse(s) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** The first line or two of what a check said about itself. */
const short = (s: unknown): string | undefined => {
  const t = String(s || '').replace(/<[^>]+>/g, '').trim();
  return t ? t.split('\n').filter((l) => l.trim()).slice(0, 2).join(' ').slice(0, 200) : undefined;
};

/**
 * GitHub check runs as checks. A re-run makes a new run with the same name, so only the newest of each name counts.
 * A GitHub Actions run's id is its job's id, so its log can be read and the job re-run.
 */
export function githubChecks(runs: any[]): PrCheck[] {
  const newest = new Map<string, any>();
  for (const c of runs) {
    const key = (c.app?.slug || '') + '/' + c.name;
    const had = newest.get(key);
    if (!had || (time(c.started_at) || 0) > (time(had.started_at) || 0)) newest.set(key, c);
  }
  return [...newest.values()].map((c) => {
    const state: PrCheck['state'] =
      c.status !== 'completed'
        ? c.status === 'queued' || c.status === 'waiting' || c.status === 'pending' || c.status === 'requested'
          ? 'queued'
          : 'running'
        : c.conclusion === 'success'
          ? 'pass'
          : c.conclusion === 'skipped'
            ? 'skipped'
            : c.conclusion === 'neutral' || c.conclusion === 'stale' || c.noRunner
              ? 'neutral'
              : 'fail';
    return {
      id: String(c.id),
      name: c.name,
      ...(c.app?.name ? { app: c.app.name } : {}),
      state,
      ...(time(c.started_at) ? { startedAt: time(c.started_at) } : {}),
      ...(c.status === 'completed' && time(c.completed_at) ? { finishedAt: time(c.completed_at) } : {}),
      ...(c.html_url || c.details_url ? { url: c.html_url || c.details_url } : {}),
      ...(c.noRunner ? { summary: 'Didn’t run: GitHub had no free machine' } : c.conclusion === 'cancelled' ? { summary: 'Cancelled' } : short(c.output?.title || c.output?.summary) ? { summary: short(c.output?.title || c.output?.summary) } : {}),
      ...(c.app?.slug === 'github-actions' ? { job: Number(c.id) } : {}),
    };
  });
}

/** Older commit statuses (CI services that don't use check runs) as checks. */
export function githubStatuses(list: any[]): PrCheck[] {
  const seen = new Set<string>();
  const out: PrCheck[] = [];
  for (const s of list) {
    // Newest first already; one per context.
    if (seen.has(s.context)) continue;
    seen.add(s.context);
    const state: PrCheck['state'] = s.state === 'success' ? 'pass' : s.state === 'pending' ? 'running' : 'fail';
    out.push({
      id: 'status:' + s.context,
      name: s.context,
      state,
      ...(time(s.created_at) ? { startedAt: time(s.created_at) } : {}),
      ...(state !== 'running' && time(s.updated_at) ? { finishedAt: time(s.updated_at) } : {}),
      ...(s.target_url ? { url: s.target_url } : {}),
      ...(short(s.description) ? { summary: short(s.description) } : {}),
    });
  }
  return out;
}

const REVIEW_STATE: Record<string, PrReview['state']> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented', DISMISSED: 'dismissed' };

/** Reviews, newest last. Pending ones (not sent yet) and empty "commented" ones (only line comments) are left out. */
export function githubReviews(list: any[]): PrReview[] {
  return list
    .filter((r) => REVIEW_STATE[r.state] && !(r.state === 'COMMENTED' && !String(r.body || '').trim()))
    .map((r) => ({
      id: String(r.id),
      user: r.user?.login || 'someone',
      state: REVIEW_STATE[r.state],
      at: time(r.submitted_at) || 0,
      ...(String(r.body || '').trim() ? { body: String(r.body).trim() } : {}),
      ...(r.html_url ? { url: r.html_url } : {}),
    }));
}

export function githubLineComments(list: any[]): PrComment[] {
  return list.map((c) => ({
    id: String(c.id),
    user: c.user?.login || 'someone',
    body: String(c.body || ''),
    at: time(c.created_at) || 0,
    path: c.path,
    ...((c.line ?? c.original_line) ? { line: c.line ?? c.original_line } : {}),
    side: c.side === 'LEFT' ? ('old' as const) : ('new' as const),
    ...(c.html_url ? { url: c.html_url } : {}),
    ...(c.line == null ? { outdated: true } : {}),
  }));
}

function githubTalk(list: any[]): PrComment[] {
  return list.map((c) => ({ id: 'talk:' + c.id, user: c.user?.login || 'someone', body: String(c.body || ''), at: time(c.created_at) || 0, ...(c.html_url ? { url: c.html_url } : {}) }));
}

const LOG_MAX = 8000;

/**
 * The part of a CI log worth showing: up to its first error (the 30 lines before, a few after), else its last 40 lines.
 * Timestamps and GitHub's ##[group] markers come off.
 */
export function logTail(raw: string): string {
  const lines = raw
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ''))
    .filter((l) => !/^##\[(end)?group\]/.test(l) || /^##\[group\]Run /.test(l))
    .map((l) => l.replace(/^##\[group\]/, ''));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const err = lines.findIndex((l) => /^##\[error\]/.test(l));
  const part = err >= 0 ? lines.slice(Math.max(0, err - 30), err + 6) : lines.slice(-40);
  const text = part.map((l) => l.replace(/^##\[(error|warning|notice)\]/, '$1: ')).join('\n');
  return text.length > LOG_MAX ? text.slice(-LOG_MAX) : text;
}

export class Bitbucket implements HostApi {
  constructor(private user: string, private token: string, private f: Fetch = fetch, private base = 'https://api.bitbucket.org/2.0', private hints?: HostHints) {}
  private h() {
    return { Authorization: 'Basic ' + Buffer.from(this.user + ':' + this.token).toString('base64'), Accept: 'application/json' };
  }
  async whoami() {
    const u = await call(this.f, this.base + '/user', { headers: this.h() });
    return (u.username || u.display_name) as string;
  }
  async openPr(fo: Folder, head: string, base: string, title: string, body: string) {
    const r = await call(this.f, `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests`, {
      method: 'POST',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description: body, source: { branch: { name: head } }, destination: { branch: { name: base } } }),
    });
    return { number: r.id, url: r.links?.html?.href, headSha: r.source?.commit?.hash };
  }
  async updatePr(fo: Folder, number: number, body: string, title?: string) {
    await call(this.f, `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests/${number}`, {
      method: 'PUT',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title, description: body } : { description: body }),
    });
  }
  async refresh(fo: Folder, number: number) {
    // Sends If-None-Match too, in case Bitbucket answers with ETags; it is checked less often either way.
    const pr = await conditional(this.f, `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests/${number}`, this.h(), this.hints);
    const state: PullRequest['state'] = pr.state === 'MERGED' ? 'merged' : pr.state === 'OPEN' ? 'open' : 'closed';
    let checks: PullRequest['checks'] = 'none';
    try {
      const st = await conditional(this.f, `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests/${number}/statuses`, this.h(), this.hints);
      const list: any[] = st.values || [];
      if (list.length) {
        if (list.some((s) => s.state === 'FAILED' || s.state === 'STOPPED')) checks = 'fail';
        else if (list.some((s) => s.state === 'INPROGRESS')) checks = 'pending';
        else checks = 'pass';
      }
    } catch (e) {
      if (e instanceof RateLimited) throw e;
    }
    // Bitbucket's pull request has no mergeable field, so mergeable stays unknown (undefined) there.
    return { state, checks, headSha: pr.source?.commit?.hash, base: pr.destination?.branch?.name, draft: !!pr.draft };
  }
  async card(fo: Folder, number: number): Promise<PrCard> {
    const at = `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests/${number}`;
    const pr = await conditional(this.f, at, this.h(), this.hints);
    // The line counts are a second question there. Without them the card still says the rest.
    const diff = await conditional(this.f, `${at}/diffstat?pagelen=100`, this.h(), this.hints).catch(() => undefined);
    const rows: any[] | undefined = Array.isArray(diff?.values) ? diff.values : undefined;
    const sum = (k: string) => rows!.reduce((n, r) => n + (Number(r[k]) || 0), 0);
    return {
      title: String(pr.title || ''),
      state: pr.state === 'MERGED' ? 'merged' : pr.state !== 'OPEN' ? 'closed' : pr.draft ? 'draft' : 'open',
      ...(pr.author?.display_name ? { author: pr.author.display_name } : {}),
      ...httpsOnly(pr.author?.links?.avatar?.href),
      ...(time(pr.created_on) ? { createdAt: time(pr.created_on) } : {}),
      // More than one page: the counts of the first would be wrong, so they are left out.
      ...(rows && !diff.next ? { added: sum('lines_added'), removed: sum('lines_removed'), files: rows.length } : {}),
    };
  }
  async findPr(fo: Folder, branch: string) {
    const q = new URLSearchParams({ q: `source.branch.name="${branch.replace(/"/g, '')}"`, sort: '-updated_on' });
    for (const st of ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED']) q.append('state', st);
    const r = await conditional(this.f, `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests?${q}`, this.h(), this.hints);
    const list: any[] = r.values || [];
    const pr = list.find((x) => x.state === 'OPEN') || list[0];
    if (!pr) return undefined;
    const state: PullRequest['state'] = pr.state === 'MERGED' ? 'merged' : pr.state === 'OPEN' ? 'open' : 'closed';
    return { number: pr.id, url: pr.links?.html?.href, title: pr.title, state, base: pr.destination?.branch?.name, draft: !!pr.draft, headSha: pr.source?.commit?.hash };
  }
  async checksOnly(fo: Folder, number: number): Promise<{ checks: PrCheck[] }> {
    const repo = `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests/${number}`;
    const st = await conditional(this.f, `${repo}/statuses`, this.h(), this.hints);
    const checks: PrCheck[] = (st.values || []).map((s: any) => ({
      id: 'status:' + (s.key || s.name),
      name: s.name || s.key,
      state: s.state === 'SUCCESSFUL' ? 'pass' : s.state === 'INPROGRESS' ? 'running' : 'fail',
      ...(time(s.created_on) ? { startedAt: time(s.created_on) } : {}),
      ...(s.state !== 'INPROGRESS' && time(s.updated_on) ? { finishedAt: time(s.updated_on) } : {}),
      ...(s.url ? { url: s.url } : {}),
      ...(short(s.description) ? { summary: short(s.description) } : {}),
    }));
    return { checks };
  }
  /** Bitbucket's builds (statuses) and who approved or asked for changes. Comments stay on Bitbucket. */
  async details(fo: Folder, number: number): Promise<HostDetails> {
    const repo = `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests/${number}`;
    const pr = await conditional(this.f, repo, this.h(), this.hints);
    const st = await conditional(this.f, `${repo}/statuses`, this.h(), this.hints).catch((e) => {
      if (e instanceof RateLimited) throw e;
      return { values: [] };
    });
    const checks: PrCheck[] = (st.values || []).map((s: any) => ({
      id: 'status:' + (s.key || s.name),
      name: s.name || s.key,
      state: s.state === 'SUCCESSFUL' ? 'pass' : s.state === 'INPROGRESS' ? 'running' : 'fail',
      ...(time(s.created_on) ? { startedAt: time(s.created_on) } : {}),
      ...(s.state !== 'INPROGRESS' && time(s.updated_on) ? { finishedAt: time(s.updated_on) } : {}),
      ...(s.url ? { url: s.url } : {}),
      ...(short(s.description) ? { summary: short(s.description) } : {}),
    }));
    const reviews: PrReview[] = (pr.participants || [])
      .filter((x: any) => x.approved || x.state === 'changes_requested')
      .map((x: any) => ({ id: x.user?.uuid || x.user?.display_name, user: x.user?.display_name || 'someone', state: x.approved ? 'approved' : 'changes', at: time(x.participated_on) || 0 }));
    return { body: pr.description || undefined, author: pr.author?.display_name, createdAt: time(pr.created_on), checks, reviews, comments: [] };
  }
  async mergePr(fo: Folder, number: number, method: MergeMethod) {
    const strategy = method === 'squash' ? 'squash' : method === 'rebase' ? 'rebase_merge' : 'merge_commit';
    await call(this.f, `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests/${number}/merge`, {
      method: 'POST',
      headers: { ...this.h(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'pullrequest', merge_strategy: strategy }),
    });
  }
}

/**
 * The host's API for a folder. GitHub goes through the gh CLI's sign-in (undefined without gh; uses pooled HTTP
 * keep-alive with cached `gh auth token` for the real CLI runner, avoiding subprocess spawns on every poll);
 * Bitbucket goes through its saved token. hints: ETags and rate limits for that host, kept between calls.
 */
export async function hostFor(f: Folder, secrets: Secrets, fx: Fetch = fetch, hints?: HostHints, gh?: GhRun): Promise<HostApi | undefined> {
  if (f.host === 'github') return gh ? new GitHub('gh', isRealGh(gh) ? ghPooledFetch(gh, fx) : ghFetch(gh), undefined, hints) : undefined;
  if (f.host === 'bitbucket') {
    const [u, t] = [await secrets.get('bitbucket-user'), await secrets.get('bitbucket')];
    return u && t ? new Bitbucket(u, t, fx, undefined, hints) : undefined;
  }
  return undefined;
}

/** Where to open a review by hand when the app cannot (no gh or token, or another host). */
export function compareUrl(f: Folder, branch: string, base: string): string {
  if (f.host === 'github') return `https://github.com/${f.owner}/${f.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1`;
  if (f.host === 'bitbucket') return `https://bitbucket.org/${f.owner}/${f.repo}/pull-requests/new?source=${encodeURIComponent(branch)}&dest=${encodeURIComponent(base)}`;
  return '';
}
