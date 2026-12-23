import type { Folder, PullRequest, Snapshot } from '../shared/types.js';
import { cardFresh, linkState, prRef, type PrCard, type PrCardAnswer, type PrRef } from '../shared/pr-link.js';
import { HostError, type HostApi } from './hosts.js';
import { RateLimited, type HostHints } from './pr-poll.js';
import { HttpError } from './store.js';

const KEEP_CARDS = 300;
const KEEP_MERGED = 500;

export interface PrCardsHost {
  readonly data: Snapshot;
  readonly hints: Record<string, HostHints>;
  host(folder: Folder, hints?: HostHints): Promise<HostApi | undefined>;
  changed(): void;
  /** A tracked pull request moved on without us knowing: look at it again now. */
  recheck(pr: PullRequest): void;
}

/**
 * The cards behind pull request links in chats (GET /api/pr-card). Any pull request your sign-in can see, tracked or
 * not. Each is asked for once, then kept 5 minutes for the Mac and the phone; a failed answer isn't kept. Merged ones
 * are remembered in settings.mergedPrs, so their links are purple everywhere, after a restart too.
 */
export class PrCards {
  private cards = new Map<string, { card: PrCard; at: number }>();
  private asking = new Map<string, Promise<PrCardAnswer>>();

  constructor(private h: PrCardsHost, private now: () => number = Date.now) {}

  async get(url: string): Promise<PrCardAnswer> {
    const ref = prRef(url);
    if (!ref) throw new HttpError(400, 'Not a pull request link');
    const pr = this.h.data.prs.find((r) => prRef(r.url)?.key === ref.key);
    const had = this.cards.get(ref.key);
    if (had && cardFresh(had.card, this.now() - had.at, pr && linkState(pr))) return { card: had.card, age: this.now() - had.at };
    let going = this.asking.get(ref.key);
    if (!going) {
      going = this.ask(ref, pr).finally(() => this.asking.delete(ref.key));
      this.asking.set(ref.key, going);
    }
    return going;
  }

  private async ask(ref: PrRef, pr?: PullRequest): Promise<PrCardAnswer> {
    const folder: Folder = { path: '', name: ref.repo, isGit: true, host: ref.host, owner: ref.owner, repo: ref.repo };
    try {
      const api = await this.h.host(folder, this.h.hints[ref.host]);
      if (!api?.card) return { error: 'signin' };
      const card = await api.card(folder, ref.number);
      this.cards.delete(ref.key);
      this.cards.set(ref.key, { card, at: this.now() });
      if (this.cards.size > KEEP_CARDS) this.cards.delete(this.cards.keys().next().value!);
      if (card.state === 'merged') this.rememberMerged(ref.key);
      if (pr && pr.state !== 'merged' && linkState(pr) !== card.state) this.h.recheck(pr);
      return { card, age: 0 };
    } catch (e) {
      if (e instanceof RateLimited) return { error: 'busy' };
      if (e instanceof HostError) return { error: e.status === 401 ? 'signin' : e.status === 403 || e.status === 404 ? 'access' : 'unreachable' };
      return { error: 'unreachable' };
    }
  }

  private rememberMerged(key: string) {
    const had = this.h.data.settings?.mergedPrs || [];
    if (had.includes(key)) return;
    this.h.data.settings = { ...this.h.data.settings, mergedPrs: [...had, key].slice(-KEEP_MERGED) };
    this.h.changed();
  }
}
