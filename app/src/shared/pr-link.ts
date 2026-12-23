/*
 * Pull request links in chats: which links are one, what colour their icon has, and what their card says.
 * The iPhone keeps the same rules in ios/Sources/Model/PrLinks.swift: keep the two in step.
 */
import type { PullRequest } from './types.js';

/** Where a linked pull request stands, for its icon: open green, merged purple (final), closed and draft grey. */
export type PrLinkState = 'open' | 'draft' | 'closed' | 'merged';

export interface PrRef {
  host: 'github' | 'bitbucket';
  owner: string;
  repo: string;
  number: number;
  /** The same for every link to it, whatever comes after its number: "github:me/app#9". */
  key: string;
}

/** What a PR link's card shows, from the host. */
export interface PrCard {
  title: string;
  state: PrLinkState;
  author?: string;
  /** Their picture on the host (https). */
  avatar?: string;
  createdAt?: number;
  added?: number;
  removed?: number;
  files?: number;
}

/** Why there is no card: no sign-in for that host, a repo it can't see, asked to slow down, or no answer. */
export type PrCardError = 'signin' | 'access' | 'busy' | 'unreachable';
/** GET /api/pr-card. age: how long ago the host said it, in ms. */
export type PrCardAnswer = { card: PrCard; age: number } | { error: PrCardError };

/** How long a card is used without asking the host again. Merged is final, so it is never asked again. */
export const PR_CARD_MS = 5 * 60_000;

const NAME = /^(?!\.{1,2}$)[\w.-]+$/;

/** The pull request a link points at. Undefined for anything else, issues included. */
export function prRef(href: string): PrRef | undefined {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  const site = u.host.replace(/^www\./, '');
  const host = site === 'github.com' ? 'github' : site === 'bitbucket.org' ? 'bitbucket' : undefined;
  const [owner, repo, kind, no] = u.pathname.split('/').filter(Boolean);
  if (!host || !repo || kind !== (host === 'github' ? 'pull' : 'pull-requests') || !/^\d{1,9}$/.test(no || '') || !NAME.test(owner) || !NAME.test(repo)) return undefined;
  return { host, owner, repo, number: Number(no), key: `${host}:${owner}/${repo}#${Number(no)}`.toLowerCase() };
}

/** A tracked pull request's state as a link shows it. Undefined while nobody opened it yet. */
export function linkState(r: Pick<PullRequest, 'state' | 'draft'>): PrLinkState | undefined {
  if (r.state === 'untracked') return undefined;
  return r.state === 'open' && r.draft ? 'draft' : r.state;
}

/** Whether a card can be used as it is: merged ones always, others for 5 minutes and while Surfers knows no newer state. */
export function cardFresh(card: PrCard, age: number, tracked?: PrLinkState): boolean {
  if (card.state === 'merged') return true;
  return age < PR_CARD_MS && (!tracked || tracked === card.state);
}

/** "12 min ago", "yesterday", "last month": when it was opened. */
export function prAge(at: number, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return d === 1 ? 'yesterday' : `${d} days ago`;
  const mo = Math.floor(d / 30);
  if (d < 365) return mo === 1 ? 'last month' : `${mo} months ago`;
  const y = Math.floor(d / 365);
  return y === 1 ? 'last year' : `${y} years ago`;
}

/** Why the details are missing, in one line under "Couldn't load the details". */
export function cardWhy(error: PrCardError, host: PrRef['host']): string {
  const name = host === 'github' ? 'GitHub' : 'Bitbucket';
  if (error === 'signin') return `Surfers isn't signed in to ${name}. The link still opens.`;
  if (error === 'access') return `Your ${name} sign-in can't see this repo. The link still opens.`;
  if (error === 'busy') return `${name} asked us to slow down. Try again in a minute.`;
  return `Couldn't reach ${name}. Try again in a moment.`;
}
