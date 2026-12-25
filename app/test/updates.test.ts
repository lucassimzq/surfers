import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/server/store';
import { grokCheck } from '../src/server/update-tools';
import { CHECK_EVERY, TICK, UpdateCenter, checkDue, type ToolCheck } from '../src/server/updates';
import { changelogLine, isTooOldError, releaseLine, updateCard } from '../src/shared/updates';
import { isSignInError } from '../src/server/sign-in-errors';

const H = 3600_000;
const DAY = 24 * H;
const T0 = 1_000_000_000_000;

function center(over: { auto?: boolean; tools?: ('claude' | 'grok')[]; replaces?: boolean; fails?: number; verify?: string } = {}) {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-upd-')));
  store.data.settings = { toolUpdates: over.auto ?? false };
  let now = T0;
  let fails = over.fails || 0;
  const jobs = { claude: 0, grok: 0, gemini: 0, antigravity: 0 };
  const latest = { claude: '2.1.354', grok: '2.0.25' };
  const have = { claude: '2.1.353', grok: '2.0.13' };
  const ran: string[] = [];
  const updated: [string, boolean][] = [];
  let hold: Promise<void> = Promise.resolve();
  const tool = (id: 'claude' | 'grok') => ({
    check: async (): Promise<ToolCheck> => ({ current: have[id], latest: latest[id], available: have[id] !== latest[id], canUpdate: true, notes: 'Bug fixes.', replaces: over.replaces }),
    update: async () => {
      ran.push(id);
      await hold;
      if (fails-- > 0) return { error: 'No internet.' };
      return { version: (have[id] = latest[id]) };
    },
    verify: async () => over.verify,
  });
  const u = new UpdateCenter(store, {
    tools: Object.fromEntries((over.tools || ['claude']).map((id) => [id, tool(id)])),
    jobs: (id) => (id ? jobs[id] : jobs.claude + jobs.grok),
    onUpdated: (id, needed) => updated.push([id, needed]),
    now: () => now,
    doneFor: 400,
  });
  return { store, u, jobs, latest, have, ran, updated, card: () => store.data.updateCard, advance: (ms: number) => (now += ms), hold: (p: Promise<void>) => (hold = p) };
}
const idle = (u: UpdateCenter) => vi.waitFor(() => expect(u.state.run).toBeUndefined());

describe('when the background check runs', () => {
  it('checks when it never has, then every 6 hours, and after a wake', () => {
    expect(checkDue(T0, 0, T0)).toBe(true);
    expect(checkDue(T0 + 5 * H, T0, T0 + 5 * H - TICK)).toBe(false);
    expect(checkDue(T0 + CHECK_EVERY, T0, T0 + CHECK_EVERY - TICK)).toBe(true);
    // The clock jumped two hours since the last minute tick: the computer slept.
    expect(checkDue(T0 + 3 * H, T0, T0 + H)).toBe(true);
    expect(checkDue(T0 + 20 * 60_000, T0, T0 + 60_000)).toBe(false);
  });
});

describe('asking first (automatic updates off)', () => {
  it('offers it, updates in one click, says so and goes away', async () => {
    const c = center();
    await c.u.check();
    expect(c.card()).toMatchObject({ kind: 'offer', title: 'Claude Code 2.1.354', note: 'Bug fixes.', act: 'Update', later: true, short: 'Update' });
    expect(c.card()?.tone).toBeUndefined();
    c.u.install();
    expect(c.card()).toMatchObject({ kind: 'updating', title: 'Updating Claude Code…' });
    await idle(c.u);
    expect(c.card()).toMatchObject({ kind: 'done', title: 'Claude Code 2.1.354', tone: 'ok' });
    await vi.waitFor(() => expect(c.card()).toBeUndefined());
    expect(c.updated).toEqual([['claude', false]]);
    c.store.close();
  });

  it('Later is quiet for a week, also when a newer version comes out, and Undo brings it back', async () => {
    const c = center();
    await c.u.check();
    c.u.later();
    expect(c.card()).toBeUndefined();
    c.u.undoLater();
    expect(c.card()?.kind).toBe('offer');
    c.u.later();
    c.latest.claude = '2.1.360';
    c.advance(3 * DAY);
    await c.u.check();
    expect(c.card()).toBeUndefined();
    c.advance(5 * DAY);
    c.u.refresh();
    expect(c.card()?.title).toBe('Claude Code 2.1.360');
    c.store.close();
  });

  it('updates several one after the other, and keeps the ones that failed for Try again', async () => {
    const c = center({ tools: ['claude', 'grok'], fails: 1 });
    await c.u.check();
    expect(c.card()).toMatchObject({ title: '2 updates', act: 'Update all', short: 'Update 2' });
    c.u.install();
    expect(c.card()).toMatchObject({ title: 'Updating 1 of 2…', items: [{ id: 'claude', state: 'now' }, { id: 'grok' }] });
    await idle(c.u);
    expect(c.have.grok).toBe('2.0.25');
    expect(c.card()).toMatchObject({ kind: 'failed', title: 'Couldn’t update Claude Code', note: 'No internet. You’re still on 2.1.353.', act: 'Try again' });
    c.u.install();
    await idle(c.u);
    expect(c.ran).toEqual(['claude', 'grok', 'claude']);
    expect(c.have.claude).toBe('2.1.354');
    c.store.close();
  });

  it('closing a failure doesn’t put the offer straight back', async () => {
    const c = center({ fails: 1 });
    await c.u.check();
    c.u.install();
    await idle(c.u);
    c.u.close();
    expect(c.card()).toBeUndefined();
    c.store.close();
  });

  it('says when the new version is in but doesn’t answer', async () => {
    const c = center({ verify: 'it listed no models' });
    await c.u.check();
    c.u.install();
    await idle(c.u);
    expect(c.card()).toMatchObject({ kind: 'failed', note: expect.stringContaining('2.1.354 is in, but it doesn’t answer: it listed no models') });
    c.store.close();
  });
});

describe('while turns run', () => {
  it('goes ahead when the old files stay, and says the jobs keep working', async () => {
    const c = center();
    c.jobs.claude = 2;
    await c.u.check();
    expect(c.card()?.sub).toBe('2 jobs keep working, and use it from the next turn.');
    c.u.install();
    await idle(c.u);
    expect(c.card()?.sub).toBe('Updated. 2 jobs switch on their next turn.');
    c.store.close();
  });

  it('waits for the turns when the old files go away, and holds new turns while it replaces them', async () => {
    const c = center({ replaces: true });
    c.jobs.claude = 1;
    await c.u.check();
    c.u.install();
    expect(c.card()).toMatchObject({ kind: 'waiting', sub: 'It goes in when 1 job finishes its turn, so nothing is cut off.', close: 'Cancel' });
    expect(c.ran).toEqual([]);
    let done = () => {};
    c.hold(new Promise((r) => (done = r)));
    c.jobs.claude = 0;
    c.u.turned('claude');
    await vi.waitFor(() => expect(c.ran).toEqual(['claude']));
    let started = false;
    const turn = c.u.ready('claude').then(() => (started = true));
    await c.u.ready('codex');
    expect(started).toBe(false);
    done();
    await turn;
    await idle(c.u);
    expect(c.have.claude).toBe('2.1.354');
    c.store.close();
  });

  it('Cancel stops waiting', async () => {
    const c = center({ replaces: true });
    c.jobs.claude = 1;
    await c.u.check();
    c.u.install();
    c.u.close();
    await idle(c.u);
    expect(c.ran).toEqual([]);
    expect(c.card()?.kind).toBe('offer');
    c.store.close();
  });
});

describe('updating by themselves', () => {
  it('waits for a quiet minute, shows nothing meanwhile, says so once, and at most once a day', async () => {
    const c = center({ auto: true });
    await c.u.check();
    expect(c.card()).toBeUndefined();
    c.jobs.claude = 1;
    c.u.turned('claude');
    c.advance(5 * TICK);
    await c.u.auto();
    c.jobs.claude = 0;
    c.u.turned('claude');
    await c.u.auto();
    expect(c.ran).toEqual([]);
    c.advance(2 * TICK);
    await c.u.auto();
    expect(c.ran).toEqual(['claude']);
    expect(c.card()).toMatchObject({ title: 'Claude Code updated itself', note: '2.1.354 · Bug fixes.', close: 'OK' });
    c.u.close();
    expect(c.card()).toBeUndefined();
    c.latest.claude = '2.1.355';
    c.advance(6 * H);
    await c.u.check();
    await c.u.auto();
    expect(c.ran).toEqual(['claude']);
    c.advance(DAY);
    await c.u.auto();
    expect(c.ran).toEqual(['claude', 'claude']);
    c.store.close();
  });

  it('asks after a day with no quiet moment', async () => {
    const c = center({ auto: true });
    c.jobs.claude = 1;
    await c.u.check();
    c.advance(DAY + 1);
    await c.u.auto();
    c.u.refresh();
    expect(c.ran).toEqual([]);
    expect(c.card()).toMatchObject({ kind: 'offer', title: 'Claude Code 2.1.354' });
    c.store.close();
  });

  it('a failure by itself says nothing and is tried again later', async () => {
    const c = center({ auto: true, fails: 1 });
    await c.u.check();
    await c.u.auto();
    expect(c.card()).toBeUndefined();
    await c.u.auto();
    expect(c.ran).toHaveLength(1);
    c.advance(CHECK_EVERY);
    await c.u.auto();
    expect(c.have.claude).toBe('2.1.354');
    c.store.close();
  });

  it('starts at once when work waits for it', async () => {
    const c = center({ auto: true });
    c.jobs.claude = 1;
    expect(await c.u.needed('claude')).toBe(true);
    await idle(c.u);
    expect(c.updated).toEqual([['claude', true]]);
    // Codex comes with Surfers: nothing to offer, so its error shows as it is.
    expect(await c.u.needed('codex')).toBe(false);
    c.store.close();
  });
});

describe('an update something waits on', () => {
  it('is the only yellow one, and has no Later', async () => {
    const c = center();
    await c.u.needed('claude');
    expect(c.card()).toMatchObject({ title: 'Claude Code needs an update', tone: 'need', agent: 'claude', act: 'Update' });
    expect(c.card()?.later).toBeUndefined();
    c.store.close();
  });

  it('knows Claude Code’s words for too old, and nothing else', () => {
    const msg = 'It looks like your version of Claude Code (2.1.1) needs an update.\nA newer version (2.1.9 or higher) is required to continue.';
    expect(isTooOldError(msg)).toBe(true);
    expect(isSignInError(msg)).toBe(false);
    for (const t of ['The model is no longer supported', 'npm ERR! a newer version of node is required', 'Your plan needs an update', undefined]) expect(isTooOldError(t)).toBe(false);
  });
});

describe('Surfers on the same card', () => {
  const app = { shell: true, current: '0.3.1', state: 'ready' as const, version: '0.4.0', notes: 'Hi.\n\n## New\n- **Close the sidebar.** The button…\n- **Counts on your jobs.** Every…' };
  it('offers a restart, and says what happens to the jobs', () => {
    const i = { app, settings: {}, now: T0, jobs: () => 2 };
    expect(updateCard(i)).toMatchObject({ title: 'Surfers 0.4.0 is ready', note: 'Close the sidebar. Counts on your jobs.', act: 'Restart', sub: 'The window is back in a few seconds. 2 jobs keep working.' });
    expect(updateCard({ ...i, win: true })?.sub).toBe('Restarting stops 2 jobs.');
  });
  it('is one of several with the AI tools', () => {
    const updates = { tools: { claude: { current: '1', latest: '2', available: true, canUpdate: true } } };
    expect(updateCard({ app, updates, settings: { toolUpdates: false }, now: T0, jobs: () => 0 })).toMatchObject({ title: '2 updates', items: [{ id: 'claude' }, { id: 'surfers', version: '0.4.0' }] });
  });
  it('says the last part waits for the jobs', () => {
    expect(updateCard({ daemon: { pendingUpdate: { buildId: 'x', version: '0.4.0', stagedAt: 1, activeCount: 1 } }, now: T0, jobs: () => 1 })).toMatchObject({ kind: 'finishing', sub: 'The last part goes in when 1 job finishes. Nothing to do.' });
  });
});

describe('what’s new, in a line', () => {
  const md = '# Changelog\n\n## 2.1.355\n\n- Bug fixes and reliability improvements\n\n## 2.1.354\n\n- Fixed a thing\n- Added Claude Opus 5.6 (`claude-opus-5-6`), now the default Opus model on most plans and providers — 1M context\n\n## 2.1.353\n- Added old news\n';
  it('picks what was added since yours', () => {
    expect(changelogLine(md, (v) => v !== '2.1.353')).toBe('Added Claude Opus 5.6, now the default Opus model on most plans and providers.');
    expect(changelogLine(md, (v) => v === '2.1.355')).toBe('Bug fixes and reliability improvements.');
    expect(changelogLine(md, () => false)).toBeUndefined();
  });
  it('falls back to a release’s first sentence', () => {
    expect(releaseLine('A small update. More words.')).toBe('A small update.');
    expect(releaseLine('')).toBeUndefined();
  });
});

describe('Grok Build’s own check', () => {
  it('reads its JSON', () => {
    expect(grokCheck('note\n{"currentVersion":"2.0.13","installedVersion":"2.0.13","latestVersion":"2.0.25","updateAvailable":true}\n')).toEqual({ current: '2.0.13', latest: '2.0.25', available: true, canUpdate: true });
    expect(grokCheck('boom')).toMatchObject({ available: false, error: expect.any(String) });
  });
});
