import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/server/store';
import { fakeUpdateTools, grokCheck, updateCommand, updateTools, type UpdateToolDeps } from '../src/server/update-tools';
import { AUTO_AGAIN, CHECK_EVERY, TICK, UpdateCenter, checkDue, type ToolCheck } from '../src/server/updates';
import { changelogLine, isTooOldError, releaseLine, toolLine, updateCard, type UpdateToolId } from '../src/shared/updates';
import { isSignInError } from '../src/server/sign-in-errors';

const codex = (inUse: { version?: string; bin?: string } | undefined, next: { version?: string; held?: string } = {}): UpdateToolDeps['codex'] => ({ inUse: () => inUse, next: () => next, recheck: async () => undefined, update: async () => ({}), back: () => undefined, forgive: () => undefined });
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
  it('checks when it never has, then every hour, and after a wake', () => {
    expect(checkDue(T0, 0, T0)).toBe(true);
    expect(checkDue(T0 + 50 * 60_000, T0, T0 + 50 * 60_000 - TICK)).toBe(false);
    expect(checkDue(T0 + CHECK_EVERY, T0, T0 + CHECK_EVERY - TICK)).toBe(true);
    // The clock jumped since the last minute tick: the computer slept.
    expect(checkDue(T0 + 40 * 60_000, T0, T0 + 60_000)).toBe(true);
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
    c.advance(AUTO_AGAIN);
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
    // Nothing to offer for Codex here, so its error shows as it is.
    expect(await c.u.needed('codex')).toBe(false);
    c.store.close();
  });
});

describe('a version that has to pass a test first (Codex)', () => {
  const codex = (kind: string, auto = false) => {
    process.env.SURFERS_FAKE_UPDATE_MS = '20';
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-upd-')));
    store.data.settings = { toolUpdates: auto };
    const u = new UpdateCenter(store, { tools: fakeUpdateTools(kind), jobs: () => 0, doneFor: 400 });
    const row = () => toolLine('codex', u.state);
    return { store, u, row };
  };

  it('says it is being tested, then uses it, and can go back', async () => {
    const c = codex('codex');
    await c.u.check();
    c.u.install('codex');
    expect(c.row()).toMatchObject({ state: 'updating', text: 'Updating to 0.180.0…' });
    await vi.waitFor(() => expect(c.row()?.text).toBe('Testing 0.180.0…'), { interval: 5 });
    expect(c.store.data.updateCard).toMatchObject({ title: 'Testing Codex 0.180.0…' });
    await idle(c.u);
    expect(c.store.data.updateCard).toMatchObject({ kind: 'done', title: 'Codex 0.180.0' });
    await vi.waitFor(() => expect(c.u.state.tools.codex).toMatchObject({ current: '0.180.0', back: '0.170.0' }));
    expect(await c.u.back('codex')).toEqual({ ok: true, to: '0.170.0' });
    expect(c.row()).toMatchObject({ text: 'Staying on 0.170.0', info: 'You went back from 0.180.0. The next version is tried when it’s out.' });
    // And again after all.
    expect(await c.u.again('codex')).toEqual({ ok: true });
    await idle(c.u);
    await vi.waitFor(() => expect(c.u.state.tools.codex?.current).toBe('0.180.0'));
    c.store.close();
  });

  it('tells you when you pressed Update and it didn’t pass', async () => {
    const c = codex('codex-held');
    await c.u.check();
    c.u.install('codex');
    await idle(c.u);
    expect(c.store.data.updateCard).toMatchObject({ kind: 'done', title: 'Codex stays on 0.170.0', note: expect.stringContaining('safety check'), close: 'OK' });
    expect(c.store.data.updateCard?.tone).toBeUndefined();
    expect(c.row()?.text).toBe('Staying on 0.170.0');
    c.u.close();
    expect(c.store.data.updateCard).toBeUndefined();
    c.store.close();
  });

  it('keeps quiet when it was tried by itself, and doesn’t try that version again', async () => {
    const c = codex('codex-held', true);
    await c.u.check();
    await c.u.auto();
    expect(c.row()?.text).toBe('Staying on 0.170.0');
    expect(c.store.data.updateCard).toBeUndefined();
    await c.u.auto();
    expect(c.u.state.run).toBeUndefined();
    c.store.close();
  });

  it('says once that it went back by itself', () => {
    const c = codex('codex');
    c.u.wentBack('codex', '0.180.0', '0.170.0');
    expect(c.store.data.updateCard).toMatchObject({ title: 'Codex is back on 0.170.0', note: '0.180.0 stopped working.', close: 'OK' });
    c.store.close();
  });

  it('knows Codex’s words for too old', () => {
    expect(isTooOldError("The 'gpt-6.3-astra' model requires a newer version of Codex. Please upgrade.")).toBe(true);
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
    expect(updateCard(i)).toMatchObject({ title: 'Surfers 0.4.0 is ready', note: 'Close the sidebar. Counts on your jobs.', act: 'Restart now', sub: 'Installs when you quit. 2 jobs keep working if you restart.' });
    // Windows installs nothing on quit, and asks about the jobs once you press.
    expect(updateCard({ ...i, win: true, stops: true })?.sub).toBeUndefined();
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

describe('a check that gets no answer', () => {
  const flaky = () => {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-upd-')));
    store.data.settings = { toolUpdates: false };
    store.data.updates = { tools: { claude: { current: '1.0.0', latest: '1.0.0', available: false, canUpdate: true } }, checkedAt: T0 - 3 * H };
    const s = { now: T0 - 3 * H, online: false, asked: 0 };
    const u = new UpdateCenter(store, {
      jobs: () => 0,
      now: () => s.now,
      tools: { claude: { check: async () => (s.asked++, s.online ? { current: '1.0.0', latest: '1.0.1', available: true, canUpdate: true } : { current: '1.0.0', available: false, canUpdate: true, error: 'offline' }), update: async () => ({}) } },
    });
    u.tick();
    return { store, u, s, settle: () => new Promise((r) => setTimeout(r, 5)) };
  };

  it('is tried again a minute after a wake, not an hour or six later', async () => {
    const { store, u, s, settle } = flaky();
    s.now = T0;
    u.tick();
    await settle();
    expect(s.asked).toBe(1);
    // Nobody answered, so it doesn't say it was checked now.
    expect(u.state.checkedAt).toBe(T0 - 3 * H);
    expect(toolLine('claude', u.state)).toMatchObject({ state: 'failed', text: 'Couldn’t check', info: 'offline' });
    s.online = true;
    let min = 0;
    for (; min < 60 && !u.state.tools.claude?.available; min++) {
      s.now += TICK;
      u.tick();
      await settle();
    }
    expect(min).toBe(1);
    expect(u.state.checkedAt).toBe(s.now);
    expect(toolLine('claude', u.state)).toMatchObject({ state: 'available', text: '1.0.1 available', act: 'update' });
    store.close();
  });

  it('stops hurrying after three tries and goes back to every hour', async () => {
    const { store, u, s, settle } = flaky();
    await u.check();
    for (let i = 0; i < 59; i++) {
      s.now += TICK;
      u.tick();
      await settle();
    }
    expect(s.asked).toBe(4);
    store.close();
  });
});

describe('Settings, AI', () => {
  it('asks again on every press, one tool or all, and says so while it does', async () => {
    const c = center({ tools: ['claude', 'grok'] });
    await c.u.check();
    expect(toolLine('claude', c.u.state)?.text).toBe('2.1.354 available');
    c.latest.claude = '2.1.355';
    c.latest.grok = '2.0.26';
    const p = c.u.check(['claude']);
    expect(c.u.state.checking).toEqual(['claude']);
    expect(toolLine('claude', c.u.state)).toEqual({ state: 'checking', text: 'Checking…' });
    await p;
    expect(c.u.state.checking).toBeUndefined();
    expect(c.u.state.tools.claude?.latest).toBe('2.1.355');
    expect(c.u.state.tools.grok?.latest).toBe('2.0.25');
    c.store.close();
  });

  const tools = (over: Partial<UpdateToolDeps>, answers: Record<string, unknown>) =>
    updateTools({
      fx: (async (u: string) => {
        const k = Object.keys(answers).find((x) => String(u).includes(x));
        return k ? new Response(JSON.stringify(answers[k])) : new Response('', { status: 503 });
      }) as typeof fetch,
      installs: { ownGeminiVersion: () => '0.70.0', ownAgyVersion: () => undefined } as never,
      find: async () => undefined,
      codex: codex(undefined),
      claudeCheck: async () => ({ channel: 'latest', install: 'unknown', available: false, canUpdate: false }),
      claudeUpdate: async () => ({}),
      verify: async () => undefined,
      changed: () => undefined,
      ...over,
    });
  const line = async (id: UpdateToolId, t: ReturnType<typeof tools>) => {
    const got = await t[id]!.check();
    return { got, line: toolLine(id, { tools: got ? { [id]: got } : {} }) };
  };

  it('offers a newer Codex, and says why when one is held back', async () => {
    const reg = { '@openai/codex': { version: '0.180.0' } };
    const { got, line: l } = await line('codex', tools({ codex: codex({ version: '0.170.0' }, { version: '0.180.0' }) }, reg));
    expect(got).toMatchObject({ current: '0.170.0', latest: '0.180.0', available: true, canUpdate: true });
    expect(l).toMatchObject({ state: 'available', text: '0.180.0 available', act: 'update' });
    const held = await line('codex', tools({ codex: codex({ version: '0.170.0' }, { held: '0.180.0 is out, but no.' }) }, reg));
    expect(held.got).toMatchObject({ available: false, newest: '0.180.0' });
    expect(held.line).toEqual({ state: 'ok', text: 'Staying on 0.170.0', info: '0.180.0 is out, but no. The next version is tried when it’s out.', act: 'check' });
  });

  it('leaves a Codex you installed yourself to you', async () => {
    const { got } = await line('codex', tools({ codex: codex({ bin: '/x/node_modules/@openai/codex/codex' }), run: async () => ({ code: 0, out: 'codex-cli 0.170.0' }) }, { '@openai/codex': { version: '0.180.0' } }));
    expect(got).toMatchObject({ how: 'self', canUpdate: false, command: 'npm install -g @openai/codex@latest' });
  });

  it('shows a Gemini CLI you installed yourself, with how to update it', async () => {
    const run = async () => ({ code: 0, out: '0.73.0\n' });
    const { got, line: l } = await line('gemini', tools({ find: async () => '/usr/local/lib/node_modules/@google/gemini-cli/gemini', run }, { 'gemini-cli': { version: '0.74.1' } }));
    expect(got).toMatchObject({ current: '0.73.0', latest: '0.74.1', available: true, canUpdate: false, how: 'self' });
    expect(l).toMatchObject({ state: 'available', act: 'check', info: expect.stringContaining('npm install -g @google/gemini-cli@latest') });
    expect(updateCommand('/opt/homebrew/Cellar/gemini-cli/0.73.0/bin/gemini', '@google/gemini-cli', 'gemini-cli')).toBe('brew upgrade gemini-cli');
  });

  it('says why Homebrew has nothing newer yet', () => {
    expect(toolLine('claude', { tools: { claude: { current: '2.1.352', latest: '2.1.352', newest: '2.1.358', how: 'homebrew', available: false, canUpdate: true } } })).toEqual({ state: 'ok', text: 'Up to date', act: 'check', info: '2.1.358 is out. You have the newest version Homebrew offers.' });
  });

  it('never installs what it only looks up', async () => {
    const c = center();
    c.store.data.updates = { tools: { codex: { current: '0.170.0', latest: '0.180.0', available: true, canUpdate: false, how: 'self' } } };
    expect(c.u.install('codex')).toEqual({ ok: false });
    c.store.close();
  });
});
