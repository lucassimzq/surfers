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

/** True for http:// and https:// web URLs. */
export const isWebLink = (href: string): boolean => /^https?:\/\//i.test(href);

/** True for mailto: links. */
export const isMailtoLink = (href: string): boolean => /^mailto:/i.test(href);

/** True for same-page #anchor links. */
export const isAnchorLink = (href: string): boolean => href.startsWith('#');

/**
 * True for links that point at a local file or relative path rather than a web page:
 * `file://…`, Windows drive paths (`C:\…`, `C:/…`), POSIX absolute paths (`/Users/…`),
 * and relative paths (`002_member_presets.sql`, `src/foo.ts`, `./a.md`, `foo.ts:42`).
 */
export function isFileLink(href: string): boolean {
  const s = href.trim();
  if (!s || s.startsWith('#')) return false;
  if (/^file:/i.test(s)) return true;
  if (/^[a-z]:(?:[\\/]|%5c)/i.test(s)) return true;
  if (/^[^:/?#]+:\d+(?::\d+)?(?:[#?].*)?$/.test(s)) return true;
  if (/^[a-z][\w+.-]*:/i.test(s)) return false;
  return true;
}

const SAFE_SCHEMES = /^(https?|mailto|ircs?|xmpp|file):/i;

/**
 * URL sanitizer for react-markdown: keeps the standard safe web schemes plus `file:` and Windows drive paths
 * (so local file links are not stripped to `""`, which would resolve to the app's own URL and hit the auth gate),
 * while still stripping unsafe schemes like `javascript:` and `data:`.
 */
export function markdownUrlTransform(url: string): string {
  const s = url.trim();
  if (!s) return '';
  if (SAFE_SCHEMES.test(s) || /^[a-z]:(?:[\\/]|%5c)/i.test(s) || /^[^:/?#]+:\d+(?::\d+)?(?:[#?].*)?$/.test(s)) return s;
  const colon = s.indexOf(':');
  if (colon === -1) return s;
  const firstSep = Math.min(
    ...[s.indexOf('?'), s.indexOf('#'), s.indexOf('/')].filter((i) => i !== -1),
  );
  return firstSep < colon ? s : '';
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const defaultPort = (u: URL) => u.port || (u.protocol === 'https:' ? '443' : u.protocol === 'http:' ? '80' : '');

/**
 * True when `raw` points at Surfers' own local server origin without an auth token (`?t=`),
 * which would open the "Open the link from the app" error page in an external browser.
 * Dev servers on other ports (e.g. localhost:3000) return false.
 */
export function isOwnServerUrl(raw: string, ownOrigin: string): boolean {
  let u: URL;
  let own: URL;
  try {
    u = new URL(raw);
    own = new URL(ownOrigin);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.searchParams.has('t')) return false;
  if (defaultPort(u) !== defaultPort(own)) return false;
  if (u.hostname.toLowerCase() === own.hostname.toLowerCase()) return true;
  return LOOPBACK.has(u.hostname.toLowerCase()) && LOOPBACK.has(own.hostname.toLowerCase());
}



/** Pictures a document may carry inline. Only as an image's src: an <img> never runs what's inside, an SVG included. */
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i;

/** markdownUrlTransform for a document (a Markdown artifact): the same links, plus data: pictures. */
export function docUrlTransform(url: string, key: string): string {
  return key === 'src' && DATA_IMAGE.test(url.trim()) ? url.trim() : markdownUrlTransform(url);
}
