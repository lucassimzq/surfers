// The profiles a window keeps ready (ui/profiles.ts): what was there stays, what is new is fetched quietly and seldom,
// and what belongs to an account that is gone goes with it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteAccountView, Snapshot } from '../src/shared/types';
import { onForgetProfile, type ProfileId } from '../src/ui/active-remote';
import { AWHILE_MS, EVERY_MS, LOAD_AFTER_MS, ProfileKeeper, RARELY_MS } from '../src/ui/profiles';

const snap = (name: string) => ({ projects: [{ id: 'p1', name }], tasks: [], messages: [], prs: [], notes: [] }) as unknown as Snapshot;
const account = (id: string, o: Partial<RemoteAccountView> = {}): RemoteAccountView => ({ id, label: id, host: { id: 'dev_' + id, name: id, online: true }, ...o }) as unknown as RemoteAccountView;

/** One profile's feed, without a server: what was asked of it, and a way to answer. */
class FakeFeed {
  asked = 0;
  resets = 0;
  running = false;
  private waiting: (() => void)[] = [];
  constructor(private onSnap: (s: Snapshot, partial: boolean) => void, private onError: (e: Error) => void) {}
  poke = () => void this.asked++;
  now = () => (this.asked++, new Promise<void>((r) => this.waiting.push(r)));
  reset = () => void this.resets++;
  start = () => void (this.running = true);
  stop = () => void (this.running = false);
  answer(s: Snapshot, partial = false) {
    this.onSnap(s, partial);
    this.done();
  }
  fail(e = new Error('offline')) {
    this.onError(e);
    this.done();
  }
  private done() {
    this.waiting.splice(0).forEach((r) => r());
  }
}

describe('the profiles a window keeps', () => {
  let feeds: Map<ProfileId, FakeFeed>;
  let shown: [ProfileId, Snapshot][];
  let dropped: string[];
  let visible: boolean;
  let keeper: ProfileKeeper<{ chat: string }>;
  const forgotten: string[] = [];
  onForgetProfile((id) => forgotten.push(id));
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const feed = (id: ProfileId) => feeds.get(id)!;

  beforeEach(() => {
    vi.useFakeTimers();
    feeds = new Map();
    shown = [];
    dropped = [];
    visible = true;
    forgotten.length = 0;
    keeper = new ProfileKeeper({
      follow: (id, onSnap, onError) => {
        const f = new FakeFeed(onSnap, onError);
        feeds.set(id, f);
        return f;
      },
      onSnap: (id, s) => shown.push([id, s]),
      onError: () => {},
      onAnswer: () => {},
      onDropped: (id) => dropped.push(id),
      visible: () => visible,
    });
    keeper.start();
  });
  afterEach(() => {
    keeper.stop();
    vi.useRealTimers();
  });

  /** This computer's own chats are up, and the other account's have loaded in the background. */
  const bothLoaded = async () => {
    keeper.setAccounts([account('ra_1')]);
    keeper.refresh();
    feed(null).answer(snap('Work'));
    await wait(LOAD_AFTER_MS);
    feed('ra_1').answer(snap('Home'));
    await wait(0);
  };

  it('loads another account a few seconds after this computer’s own chats are up, not before', async () => {
    keeper.setAccounts([account('ra_1')]);
    keeper.refresh();
    feed(null).answer(snap('Work'), true);
    await wait(LOAD_AFTER_MS * 3);
    expect(feeds.has('ra_1')).toBe(false);
    feed(null).answer(snap('Work'));
    await wait(LOAD_AFTER_MS - 1);
    expect(feeds.has('ra_1')).toBe(false);
    await wait(1);
    expect(feed('ra_1').asked).toBe(1);
  });

  it('gives back the copy and the place each was left at', async () => {
    await bothLoaded();
    const home = keeper.activate('ra_1', { chat: 'work chat' });
    expect(home.snap).toEqual(snap('Home'));
    expect(home.place).toBeUndefined();
    const work = keeper.activate(null, { chat: 'home chat' });
    expect(work.snap).toEqual(snap('Work'));
    expect(work.place).toEqual({ chat: 'work chat' });
    expect(keeper.activate('ra_1', { chat: 'another work chat' }).place).toEqual({ chat: 'home chat' });
    expect(keeper.activate(null).place).toEqual({ chat: 'another work chat' });
  });

  it('keeps each one’s place and copy through many quick switches', async () => {
    await bothLoaded();
    for (let i = 0; i < 20; i++) {
      const home = keeper.activate('ra_1', { chat: 'work ' + i });
      expect(home.snap!.projects[0].name).toBe('Home');
      if (i) expect(home.place).toEqual({ chat: 'home ' + (i - 1) });
      const work = keeper.activate(null, { chat: 'home ' + i });
      expect(work.snap!.projects[0].name).toBe('Work');
      expect(work.place).toEqual({ chat: 'work ' + i });
    }
    // An account's late answer lands in its own copy, whichever is on screen.
    feed('ra_1').answer(snap('Home, newer'));
    expect(keeper.peek(null)!.snap).toEqual(snap('Work'));
    expect(keeper.peek('ra_1')!.snap).toEqual(snap('Home, newer'));
    expect(shown.at(-1)).toEqual(['ra_1', snap('Home, newer')]);
  });

  it('asks what is on screen at once, and what isn’t at most every 30 seconds and only when something changed', async () => {
    await bothLoaded();
    const { asked } = feed('ra_1');
    await wait(EVERY_MS * 10);
    expect(feed('ra_1').asked).toBe(asked);
    keeper.changed('ra_1');
    await wait(0);
    expect(feed('ra_1').asked).toBe(asked + 1);
    feed('ra_1').answer(snap('Home 2'));
    await wait(0);
    for (let i = 0; i < 20; i++) keeper.changed('ra_1'), await wait(1000);
    expect(feed('ra_1').asked).toBe(asked + 1);
    await wait(EVERY_MS - 20_000);
    expect(feed('ra_1').asked).toBe(asked + 2);
    // The one on screen is followed as it changes.
    const own = feed(null).asked;
    keeper.changed(null), keeper.changed(null);
    expect(feed(null).asked).toBe(own + 2);
  });

  it('keeps this computer’s own chats up to date while you are in another account', async () => {
    await bothLoaded();
    keeper.activate('ra_1', { chat: 'w' });
    const own = feed(null).asked;
    keeper.changed(null);
    await wait(EVERY_MS);
    expect(feed(null).asked).toBe(own + 1);
  });

  it('asks less often once you haven’t been in one for a while', async () => {
    await bothLoaded();
    await wait(AWHILE_MS + 1000);
    keeper.changed('ra_1');
    await wait(0);
    const { asked } = feed('ra_1');
    feed('ra_1').answer(snap('Home 2'));
    await wait(0);
    keeper.changed('ra_1');
    await wait(RARELY_MS - 1000);
    expect(feed('ra_1').asked).toBe(asked);
    await wait(1000);
    expect(feed('ra_1').asked).toBe(asked + 1);
  });

  it('asks nothing while the window is hidden, and catches up when it is back', async () => {
    await bothLoaded();
    await wait(EVERY_MS);
    const { asked } = feed('ra_1');
    visible = false;
    keeper.looked();
    keeper.changed('ra_1');
    await wait(EVERY_MS * 4);
    expect(feed('ra_1').asked).toBe(asked);
    visible = true;
    keeper.looked();
    await wait(0);
    expect(feed('ra_1').asked).toBe(asked + 1);
  });

  it('asks one account at a time, and lets one that doesn’t answer be for longer', async () => {
    keeper.setAccounts([account('ra_1'), account('ra_2')]);
    keeper.refresh();
    feed(null).answer(snap('Work'));
    await wait(LOAD_AFTER_MS);
    expect(feed('ra_1').asked).toBe(1);
    expect(feeds.has('ra_2')).toBe(false);
    feed('ra_1').fail();
    await wait(0);
    expect(feed('ra_2').asked).toBe(1);
    feed('ra_2').answer(snap('Second'));
    await wait(EVERY_MS);
    expect(feed('ra_1').asked).toBe(1);
    await wait(RARELY_MS);
    expect(feed('ra_1').asked).toBe(2);
  });

  it.each([
    ['removed', () => [] as RemoteAccountView[]],
    ['signed out on the other computer', () => [account('ra_1', { refused: true } as Partial<RemoteAccountView>)]],
    ['waiting to be allowed again', () => [account('ra_1', { waiting: { number: '12' } } as Partial<RemoteAccountView>)]],
  ])('drops everything of an account that was %s, at once', async (_, list) => {
    await bothLoaded();
    keeper.activate('ra_1', { chat: 'w' });
    keeper.activate(null, { chat: 'home chat' });
    const old = feed('ra_1');
    keeper.setAccounts(list());
    expect(keeper.peek('ra_1')).toBeUndefined();
    expect(old.resets).toBe(1);
    expect(old.running).toBe(false);
    expect(forgotten).toEqual(['ra_1']);
    expect(dropped).toEqual(['ra_1']);
    // An answer that was still on its way changes nothing, and nothing is asked again.
    const n = shown.length;
    old.answer(snap('Home, too late'));
    await wait(RARELY_MS);
    expect(shown.length).toBe(n);
    expect(keeper.peek('ra_1')).toBeUndefined();
  });

  it('keeps the copy of a computer that is offline for a while, and starts over when the account moved to another', async () => {
    await bothLoaded();
    keeper.activate('ra_1', { chat: 'w' });
    keeper.activate(null, { chat: 'home chat' });
    keeper.setAccounts([account('ra_1', { host: { id: 'dev_ra_1', name: 'Home', online: false } } as Partial<RemoteAccountView>)]);
    expect(keeper.peek('ra_1')!.place).toEqual({ chat: 'home chat' });
    expect(dropped).toEqual([]);
    keeper.setAccounts([account('ra_1', { host: { id: 'dev_new', name: 'New Mac', online: true } } as Partial<RemoteAccountView>)]);
    expect(keeper.peek('ra_1')).toMatchObject({ snap: null, place: undefined });
    expect(feed('ra_1').resets).toBe(1);
    expect(dropped).toEqual(['ra_1']);
  });

  it('catches up soon with a computer that comes back online', async () => {
    const host = (online: boolean) => [account('ra_1', { host: { id: 'dev_ra_1', name: 'Home', online } } as Partial<RemoteAccountView>)];
    keeper.setAccounts(host(true));
    keeper.refresh();
    feed(null).answer(snap('Work'));
    await wait(LOAD_AFTER_MS);
    keeper.setAccounts(host(false));
    feed('ra_1').fail();
    await wait(60_000);
    expect(feed('ra_1').asked).toBe(1);
    keeper.setAccounts(host(true));
    await wait(LOAD_AFTER_MS);
    expect(feed('ra_1').asked).toBe(2);
  });

  it('asks nothing of a computer that is offline or too old', async () => {
    const off = [account('ra_1', { host: { id: 'd', name: 'x', online: false } } as Partial<RemoteAccountView>), account('ra_2', { host: { id: 'e', name: 'y', online: true, tooOld: true } } as Partial<RemoteAccountView>)];
    keeper.setAccounts(off);
    keeper.refresh();
    feed(null).answer(snap('Work'));
    await wait(RARELY_MS);
    expect([...feeds.keys()]).toEqual([null]);
  });
});
