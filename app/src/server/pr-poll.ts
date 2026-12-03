import type { PullRequest } from '../shared/types.js';

/**
 * How often open pull requests are checked, and what the hosts asked us to slow down to.
 * Smart adaptive polling: checks faster when CI is running or auto-merge is armed, slows down for
 * drafts or PRs waiting on review, and uses ETags so unchanged PRs return 304 without spending quota.
 */
export const GITHUB_ACTIVE_EVERY = 20_000;
export const GITHUB_EVERY = 45_000;
export const GITHUB_QUIET_EVERY = 120_000;
/** Safety-net reconciliation interval when a GitHub repo is covered by live GitHub App webhooks via Relay. */
export const GITHUB_WEBHOOK_EVERY = 10 * 60_000;
export const GITHUB_WEBHOOK_AUTOMERGE_EVERY = 60_000;
export const BITBUCKET_ACTIVE_EVERY = 60_000;
export const BITBUCKET_EVERY = 120_000;
/** With nothing open there is nothing to ask; this only keeps the loop alive. Opening a pull request checks at once. */
export const IDLE_EVERY = 5 * 60_000;
/** At most this many pull requests are asked about at once (each is one or two requests in a row). */
export const IN_FLIGHT = 3;
/** First wait after a rate limit that didn't say how long; doubles each time, up to MAX_BACKOFF. */
const FIRST_BACKOFF = 60_000;
const MAX_BACKOFF = 15 * 60_000;
const MAX_ETAGS = 500;

/** What one host told us, kept in memory while the app runs. */
export class HostHints {
  /** Last answer per URL: its ETag and body, so a 304 can use the body again. */
  readonly etags = new Map<string, { etag: string; body: any }>();
  /** Don't ask before this time (rate limited). */
  until = 0;
  /** The host's x-poll-interval, in ms. */
  pollMs = 0;
  private strikes = 0;

  constructor(readonly now: () => number = Date.now) {}

  /** A rate limit answer: waits as long as the host says, else a minute, doubling each time. */
  limited(res: Response): number {
    const at = waitFrom(res, this.now());
    const wait = at ?? this.now() + Math.min(MAX_BACKOFF, FIRST_BACKOFF * 2 ** this.strikes);
    this.strikes++;
    this.until = Math.max(this.until, wait);
    return this.until;
  }

  /** Any answer that wasn't a rate limit. */
  answered(res: Response) {
    this.strikes = 0;
    const p = Number(res.headers.get('x-poll-interval'));
    if (p > 0) this.pollMs = p * 1000;
  }

  remember(url: string, res: Response, body: any) {
    const etag = res.headers.get('etag');
    if (!etag) return;
    // Newest last, so the oldest (check runs of old commits) go first when there are too many.
    this.etags.delete(url);
    this.etags.set(url, { etag, body });
    if (this.etags.size > MAX_ETAGS) this.etags.delete(this.etags.keys().next().value!);
  }
}

/** The host asked us to wait. until is when we may ask again. */
export class RateLimited extends Error {
  constructor(readonly until: number) {
    super('Rate limited until ' + new Date(until).toISOString());
  }
}

/** A 403 or 429 that is about rate limits (a plain 403 is a permission problem, not a reason to wait). */
export function isRateLimit(res: Response): boolean {
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  return res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after');
}

/** When the host says we may ask again: retry-after (seconds) first, then x-ratelimit-reset (epoch seconds) when none are left. */
export function waitFrom(res: Response, now: number): number | undefined {
  const after = Number(res.headers.get('retry-after'));
  if (res.headers.has('retry-after') && after >= 0) return now + after * 1000;
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (res.headers.get('x-ratelimit-remaining') === '0' && reset > 0) return Math.max(now, reset * 1000);
  return undefined;
}

/** How often one pull request is checked: 10-min safety net when covered by live GitHub webhooks, else faster when CI/auto-merge is active and slower for drafts/blocked. */
export function everyFor(
  target: PullRequest['host'] | Pick<PullRequest, 'host' | 'checks' | 'draft' | 'mergeable' | 'autoMerge'>,
  hints?: HostHints,
  opts?: { webhook?: boolean },
): number {
  const host = typeof target === 'string' ? target : target.host;
  const active = typeof target !== 'string' && (target.checks === 'pending' || (!!target.autoMerge && !target.autoMerge.paused));
  const quiet = typeof target !== 'string' && !active && (!!target.draft || target.mergeable === 'blocked');
  if (host === 'bitbucket') return Math.max(active ? BITBUCKET_ACTIVE_EVERY : BITBUCKET_EVERY, hints?.pollMs || 0);
  if (opts?.webhook) {
    const appAutoMerge = typeof target !== 'string' && target.autoMerge?.mode === 'app' && !target.autoMerge.paused;
    return Math.max(appAutoMerge ? GITHUB_WEBHOOK_AUTOMERGE_EVERY : GITHUB_WEBHOOK_EVERY, hints?.pollMs || 0);
  }
  const base = active ? GITHUB_ACTIVE_EVERY : quiet ? GITHUB_QUIET_EVERY : GITHUB_EVERY;
  return Math.max(base, hints?.pollMs || 0);
}

/** When a pull request may next be asked about: its own schedule, or later if its host is rate limiting us. */
export function dueAt(pr: PullRequest, last: number | undefined, hints?: HostHints, webhook = false): number {
  const own = last === undefined ? 0 : last + everyFor(pr, hints, { webhook });
  return Math.max(own, hints?.until || 0);
}

/** How long to wait before the next round: until the first open pull request is due, else IDLE_EVERY. */
export function nextDelay(
  open: PullRequest[],
  last: Map<string, number>,
  hintsOf: (h: PullRequest['host']) => HostHints | undefined,
  now: number,
  isWebhook?: (pr: PullRequest) => boolean,
): number {
  if (!open.length) return IDLE_EVERY;
  const first = Math.min(...open.map((pr) => dueAt(pr, last.get(pr.id), hintsOf(pr.host), isWebhook ? isWebhook(pr) : false)));
  return Math.min(IDLE_EVERY, Math.max(1000, first - now));
}

/** Runs fn over items with at most n running at once. */
export async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x);
  };
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, worker));
}
