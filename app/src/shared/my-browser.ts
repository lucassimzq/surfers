/**
 * My browser (experimental): a Chrome on the owner's Mac with its own Surfers profile, where the owner
 * signs in to the sites crew may use. Crew ask the first time they use each site.
 */

/** The project computer key for My browser. */
export const MY_BROWSER_KEY = 'mac:browser';

/** Ego Lite's bundle id: the one browser with "Use Ego's own tools". */
export const EGO_LITE_ID = 'com.citrolabs.ego.lite';

/** Second-level names that sit under a country code, so "seek.co.nz" counts as one site, not "co.nz". */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'nic', 'mil', 'ltd', 'plc', 'sch', 'nom', 'biz', 'info', 'gen', 'web', 'gr', 'lg', 'my']);

/**
 * The site an address belongs to, as the owner would name it: "linkedin.com" for www.linkedin.com/jobs,
 * "seek.co.nz" for www.seek.co.nz. Empty for pages that are no site (about:blank, a new tab, a file).
 */
export function siteOf(url: string): string {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    host = u.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
  if (!host) return '';
  // Local addresses and bare IPs are their own site.
  if (/^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')) return host;
  const parts = host.split('.');
  const n = parts.length >= 3 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-n).join('.');
}

/** Whether a site is on a list of allowed sites. */
export function siteAllowed(site: string, allowed: string[] | undefined): boolean {
  return !site || !!allowed?.includes(site);
}
