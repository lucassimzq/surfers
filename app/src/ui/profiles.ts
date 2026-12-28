import type { RemoteAccountView, Snapshot } from '../shared/types';
import { forgetProfile, type ProfileId } from './active-remote';
import type { Feed } from './api';

/*
 * The profiles this window keeps ready: this computer's own and each other account you added (remote-accounts.tsx).
 * Each has its own copy of its state and the place you left it at, in memory only, so switching draws at once what was
 * there and then asks for what is new. Nothing of another account is ever written to this computer's disk; after a
 * restart it is loaded again.
 *
 * The one on screen is followed as it changes. The others are caught up quietly: only when their server says something
 * changed, at most every EVERY_MS (less often once you haven't opened one for a while), one at a time, and never while
 * the window is hidden. An account you haven't opened yet is loaded a few seconds after the window opened.
 */

/** A profile you aren't in asks for what changed at most this often. */
export const EVERY_MS = 30_000;
/** And this often once you haven't been in it for AWHILE_MS. */
export const RARELY_MS = 5 * 60_000;
export const AWHILE_MS = 30 * 60_000;
/** How long after this computer's own chats are up the other accounts are loaded. */
export const LOAD_AFTER_MS = 3000;

export interface Kept<P> {
  id: ProfileId;
  feed: Feed;
  snap: Snapshot | null;
  /** Only the first, small copy is here yet; the rest is on its way. */
  partial: boolean;
  /** Where you left it: what was open, how far you had scrolled. */
  place?: P;
  /** The computer the copy is of: an account can move to another one. */
  host?: string;
  /** Something changed since it was last asked. */
  stale: boolean;
  /** When it may be asked again. */
  next: number;
  /** When you were last in it. */
  used: number;
}

export interface KeeperOptions {
  /** Follows one profile's state (api.ts followState). */
  follow: (id: ProfileId, onSnap: (s: Snapshot, partial: boolean) => void, onError: (e: Error) => void, onAnswer: () => void) => Feed;
  onSnap: (id: ProfileId, s: Snapshot) => void;
  onError: (id: ProfileId, e: Error) => void;
  /** It answered, also when nothing had changed. */
  onAnswer: (id: ProfileId) => void;
  /** What was kept of this account is gone: it was signed out, or it now runs on another computer. */
  onDropped: (id: string) => void;
  /** The window is in view. */
  visible: () => boolean;
  now?: () => number;
}

/** An account whose computer can be asked for its state now. */
const ready = (a: RemoteAccountView) => !a.waiting && !a.refused && !!a.host?.online && !a.host.tooOld;

export class ProfileKeeper<P> {
  private kept = new Map<ProfileId, Kept<P>>();
  private active: ProfileId = null;
  private accounts: RemoteAccountView[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private asking = false;
  private stopped = false;
  /** This computer's own state is all here: the others may load. */
  private settled = 0;
  private now: () => number;

  constructor(private o: KeeperOptions) {
    this.now = o.now || Date.now;
  }

  /** What is kept of a profile, if anything. */
  peek(id: ProfileId): Kept<P> | undefined {
    return this.kept.get(id);
  }

  get(id: ProfileId): Kept<P> {
    let k = this.kept.get(id);
    if (k) return k;
    const feed = this.o.follow(
      id,
      (s, partial) => {
        const mine = this.kept.get(id);
        if (!mine || mine.feed !== feed) return;
        mine.snap = s;
        mine.partial = partial;
        if (!id && !partial && !this.settled) (this.settled = this.now()), this.schedule();
        this.o.onSnap(id, s);
      },
      (e) => {
        const mine = this.kept.get(id);
        if (!mine || mine.feed !== feed) return;
        // Not answered: still behind, and left alone for longer.
        mine.stale = true;
        mine.next = this.now() + RARELY_MS;
        this.o.onError(id, e);
      },
      () => this.kept.get(id)?.feed === feed && this.o.onAnswer(id),
    );
    feed.start();
    k = { id, feed, snap: null, partial: false, stale: true, next: 0, used: 0 };
    this.kept.set(id, k);
    return k;
  }

  /** The feed of what is on screen. */
  get feed(): Feed {
    return this.get(this.active).feed;
  }

  /** You switched: `left` is how the one you leave stands, when it was on screen at all. */
  activate(id: ProfileId, left?: P): Kept<P> {
    const from = this.kept.get(this.active);
    if (from) {
      from.used = this.now();
      if (left !== undefined) from.place = left;
      // What came in just before you left is in; anything after that is caught up later.
      from.next = this.now() + EVERY_MS;
    }
    this.active = id;
    const k = this.get(id);
    k.used = this.now();
    k.stale = false;
    this.schedule();
    return k;
  }

  /** Something changed in a profile: asked for now when it's on screen, else kept for its turn. */
  changed(id: ProfileId): void {
    if (id === this.active) return this.get(id).feed.poke();
    const k = this.kept.get(id);
    if (!k) return;
    k.stale = true;
    this.schedule();
  }

  /** Up to date now, for what is on screen. */
  refresh = (): Promise<void> => this.feed.now();

  /** Drops the copy and starts over (another computer of the same account, or Try again). */
  restart(id: ProfileId): void {
    const k = this.kept.get(id);
    if (!k) return;
    k.snap = null;
    k.partial = false;
    k.place = undefined;
    k.host = undefined;
    k.stale = true;
    k.next = 0;
    k.feed.reset();
    if (id === this.active) k.feed.poke();
    else this.schedule();
  }

  /** The accounts as they are now. One that was removed, signed out or refused loses everything kept of it at once. */
  setAccounts(list: RemoteAccountView[]): void {
    const could = new Set(this.accounts.filter(ready).map((a) => a.id));
    this.accounts = list;
    for (const k of [...this.kept.values()]) {
      if (!k.id) continue;
      const a = list.find((x) => x.id === k.id);
      if (!a || a.refused || a.waiting) {
        this.forget(k.id);
        continue;
      }
      if (!a.host?.online) continue;
      // Back after it was offline: caught up soon, not after the long wait that not answering gave it.
      if (ready(a) && !could.has(a.id)) k.next = Math.min(k.next, this.now() + LOAD_AFTER_MS);
      if (!k.host) k.host = a.host.id;
      else if (k.host !== a.host.id) {
        this.restart(k.id);
        k.host = a.host.id;
        this.o.onDropped(k.id);
      }
    }
    this.schedule();
  }

  /** The window came into view, or went out of it. */
  looked(): void {
    this.schedule();
  }

  start(): void {
    this.stopped = false;
    for (const k of this.kept.values()) k.feed.start();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const k of this.kept.values()) k.feed.stop();
  }

  private forget(id: string): void {
    const k = this.kept.get(id);
    if (!k) return;
    k.feed.reset();
    k.feed.stop();
    this.kept.delete(id);
    forgetProfile(id);
    this.o.onDropped(id);
  }

  /** Profiles that aren't on screen and have something to ask, soonest first. */
  private waiting(): { id: ProfileId; at: number }[] {
    const out: { id: ProfileId; at: number }[] = [];
    if (this.active !== null) {
      const k = this.kept.get(null);
      if (k?.stale) out.push({ id: null, at: k.next });
    }
    for (const a of this.accounts) {
      if (a.id === this.active || !ready(a)) continue;
      const k = this.kept.get(a.id);
      // Not opened yet: once this computer's own chats are up.
      if (!k) this.settled && out.push({ id: a.id, at: this.settled + LOAD_AFTER_MS });
      else if (k.stale) out.push({ id: a.id, at: Math.max(k.next, k.snap ? 0 : this.settled + LOAD_AFTER_MS) });
    }
    return out.sort((a, b) => a.at - b.at);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped || this.asking || !this.o.visible()) return;
    const [first] = this.waiting();
    if (first) this.timer = setTimeout(() => void this.catchUp(first.id), Math.max(0, first.at - this.now()));
  }

  /** One at a time, so a computer that doesn't answer never holds up more than one connection. */
  private async catchUp(id: ProfileId): Promise<void> {
    if (this.stopped || this.asking || id === this.active || !this.o.visible()) return this.schedule();
    const k = this.get(id);
    if (id && !k.host) k.host = this.accounts.find((a) => a.id === id)?.host?.id;
    this.asking = true;
    k.stale = false;
    k.next = this.now() + (this.now() - Math.max(k.used, this.settled) > AWHILE_MS ? RARELY_MS : EVERY_MS);
    try {
      await k.feed.now();
    } finally {
      this.asking = false;
      this.schedule();
    }
  }
}
