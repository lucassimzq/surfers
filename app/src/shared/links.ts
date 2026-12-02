import type { PullRequest } from './types.js';

/**
 * A short name for a pull request, merge request or issue link: "repo #12" (GitLab merge requests "repo !12").
 * Undefined for any other link, which keeps its address.
 */
export function shortLink(href: string): string | undefined {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return undefined;
  }
  const parts = u.pathname.split('/').filter(Boolean);
  const host = u.host.replace(/^www\./, '');
  if (host === 'github.com' && parts.length >= 4 && (parts[2] === 'pull' || parts[2] === 'issues') && /^\d+$/.test(parts[3])) return `${parts[1]} #${parts[3]}`;
  if (host === 'bitbucket.org' && parts.length >= 4 && (parts[2] === 'pull-requests' || parts[2] === 'issues') && /^\d+$/.test(parts[3])) return `${parts[1]} #${parts[3]}`;
  const dash = parts.indexOf('-');
  if (dash >= 1 && /^\d+$/.test(parts[dash + 2] || '') && (parts[dash + 1] === 'merge_requests' || parts[dash + 1] === 'issues')) return `${parts[dash - 1]} ${parts[dash + 1] === 'issues' ? '#' : '!'}${parts[dash + 2]}`;
  return undefined;
}

/** Same pull request, whatever the link has after its number (/files, #discussion, a trailing slash). */
export function prOfLink(href: string, prs: PullRequest[] | undefined): PullRequest | undefined {
  const clean = (x: string) => x.replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
  const h = clean(href);
  return prs?.find((p) => p.url && (h === clean(p.url) || h.startsWith(clean(p.url) + '/')));
}

