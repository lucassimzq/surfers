import type { Folder, PullRequest } from '../shared/types.js';
import type { Secrets } from './secrets.js';
import { HostHints, RateLimited, isRateLimit } from './pr-poll.js';
import { type GhRun, ghFetch } from './gh-cli.js';

/**
 * Talks to GitHub (through the gh CLI's sign-in, see gh-cli.ts) and Bitbucket Cloud (with a pasted token).
 * Written from the public REST docs.
 */
export interface HostApi {
  whoami(): Promise<string>;
  openPr(f: Folder, head: string, base: string, title: string, body: string): Promise<{ number: number; url: string; headSha?: string }>;
  refresh(f: Folder, number: number): Promise<PrStatus>;
  /** A pull request from this branch, if one was opened some other way (by the agent, or by hand). Open ones first. */
  findPr(f: Folder, branch: string): Promise<FoundPr | undefined>;
  /** Merges an open pull request on the host. Throws with the host's reason when it can't (checks, conflicts, rules). */
  mergePr(f: Folder, number: number, method: MergeMethod): Promise<void>;
}
export type MergeMethod = 'squash' | 'merge' | 'rebase';
export type PrStatus = { state: PullRequest['state']; checks: PullRequest['checks']; headSha?: string; base?: string; draft?: boolean; mergeable?: PullRequest['mergeable'] };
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
  async refresh(fo: Folder, number: number) {
    const pr = await conditional(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls/${number}`, this.h(), this.hints);
    const state: PullRequest['state'] = pr.merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
    let checks: PullRequest['checks'] = 'none';
    try {
      const runs = await conditional(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/commits/${pr.head.sha}/check-runs`, this.h(), this.hints);
      const list: any[] = runs.check_runs || [];
      if (list.length) {
        if (list.some((c) => c.status !== 'completed')) checks = 'pending';
        else if (list.some((c) => ['failure', 'timed_out', 'cancelled', 'action_required'].includes(c.conclusion))) checks = 'fail';
        else checks = 'pass';
      }
    } catch (e) {
      if (e instanceof RateLimited) throw e;
    }
    return { state, checks, headSha: pr.head?.sha, base: pr.base?.ref, draft: !!pr.draft, mergeable: state === 'open' ? githubMergeable(pr) : undefined };
  }
  async findPr(fo: Folder, branch: string) {
    const q = new URLSearchParams({ head: `${fo.owner}:${branch}`, state: 'all', per_page: '10' });
    const list: any[] = await call(this.f, `${this.base}/repos/${fo.owner}/${fo.repo}/pulls?${q}`, { headers: this.h() });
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
  async findPr(fo: Folder, branch: string) {
    const q = new URLSearchParams({ q: `source.branch.name="${branch.replace(/"/g, '')}"`, sort: '-updated_on' });
    for (const st of ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED']) q.append('state', st);
    const r = await call(this.f, `${this.base}/repositories/${fo.owner}/${fo.repo}/pullrequests?${q}`, { headers: this.h() });
    const list: any[] = r.values || [];
    const pr = list.find((x) => x.state === 'OPEN') || list[0];
    if (!pr) return undefined;
    const state: PullRequest['state'] = pr.state === 'MERGED' ? 'merged' : pr.state === 'OPEN' ? 'open' : 'closed';
    return { number: pr.id, url: pr.links?.html?.href, title: pr.title, state, base: pr.destination?.branch?.name, draft: !!pr.draft, headSha: pr.source?.commit?.hash };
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
 * The host's API for a folder. GitHub goes through the gh CLI's sign-in (undefined without gh); Bitbucket through
 * its saved token. hints: ETags and rate limits for that host, kept between calls (refresh uses them).
 */
export async function hostFor(f: Folder, secrets: Secrets, fx: Fetch = fetch, hints?: HostHints, gh?: GhRun): Promise<HostApi | undefined> {
  if (f.host === 'github') return gh ? new GitHub('gh', ghFetch(gh), undefined, hints) : undefined;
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
