import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CHECK_EVERY, ClaudeUpdateWatch, TICK, checkDue } from '../src/server/claude-update';
import { Store } from '../src/server/store';
import { claudeCardState, claudeUpdateDot, type ClaudeCardState, type ClaudeCodeUpdateView } from '../src/shared/types';
import { UpdateCard } from '../src/ui/claude-update-card';

const H = 3600_000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-ccu-'));
const view = (over: Partial<ClaudeCodeUpdateView> = {}): ClaudeCodeUpdateView => ({ current: '2.5.3', latest: '2.6.0', channel: 'latest', install: 'native', available: true, canUpdate: true, ...over });

describe('when the background check runs', () => {
  const t0 = 1_000_000_000_000;
  it('checks when it never has, then every 6 hours', () => {
    expect(checkDue(t0, 0, t0)).toBe(true);
    expect(checkDue(t0 + 5 * H, t0, t0 + 5 * H - TICK)).toBe(false);
    expect(checkDue(t0 + CHECK_EVERY, t0, t0 + CHECK_EVERY - TICK)).toBe(true);
  });
  it('checks after the Mac wakes, unless it checked in the last half hour', () => {
    // The clock jumped two hours since the last minute tick: the Mac slept.
    expect(checkDue(t0 + 3 * H, t0, t0 + H)).toBe(true);
    expect(checkDue(t0 + 20 * 60_000, t0, t0 + 60_000)).toBe(false);
    // No jump, three hours since the check: not yet.
    expect(checkDue(t0 + 3 * H, t0, t0 + 3 * H - TICK)).toBe(false);
  });
});

function watch(over: { check?: () => Promise<ClaudeCodeUpdateView>; update?: () => Promise<{ version?: string; error?: string }> } = {}) {
  const store = new Store(tmp());
  let now = 1_000_000_000_000;
  const calls = { check: 0, updated: [] as string[] };
  let answer = view();
  const w = new ClaudeUpdateWatch(store, {
    check: over.check || (async () => (calls.check++, answer)),
    update: over.update || (async () => ((answer = view({ current: '2.6.0', available: false })), { version: '2.6.0' })),
    onUpdated: (v) => calls.updated.push(v),
    now: () => now,
  });
  return { store, w, calls, set: (a: ClaudeCodeUpdateView) => (answer = a), advance: (ms: number) => (now += ms), now: () => now };
}

describe('ClaudeUpdateWatch', () => {
  it('keeps the answer in the snapshot and checks again on schedule', async () => {
    const { store, w, calls, advance } = watch();
    w.tick();
    await w.check();
    expect(calls.check).toBe(1);
    expect(store.data.claudeCode?.update).toMatchObject({ latest: '2.6.0', available: true });
    expect(claudeUpdateDot(store.data.claudeCode)).toBe(true);
    advance(TICK);
    w.tick();
    expect(calls.check).toBe(1);
    // Six hours of minute ticks later.
    for (let i = 0; i < 360; i++) (advance(TICK), w.tick());
    await w.check();
    expect(calls.check).toBe(2);
    store.close();
  });

  it('keeps the last good answer when a check fails', async () => {
    const { store, w, set } = watch();
    await w.check();
    set(view({ latest: undefined, available: false, error: "Couldn't check: offline" }));
    await w.check(true);
    expect(store.data.claudeCode?.update?.latest).toBe('2.6.0');
    store.close();
  });

  it('Later hides the dot until a newer version than the dismissed one is out', async () => {
    const { store, w, set } = watch();
    await w.check();
    w.dismiss('2.6.0');
    expect(store.data.claudeCode?.dismissed).toBe('2.6.0');
    expect(claudeUpdateDot(store.data.claudeCode)).toBe(false);
    // Remembered across launches: it's in state.json.
    store.flush();
    const again = new Store(store.dir);
    expect(again.data.claudeCode?.dismissed).toBe('2.6.0');
    again.close();
    set(view({ latest: '2.6.1' }));
    await w.check(true);
    expect(claudeUpdateDot(store.data.claudeCode)).toBe(true);
    store.close();
  });

  it('updates, says so, refreshes what follows the version, then checks again', async () => {
    const { store, w, calls } = watch();
    await w.check();
    const p = w.update();
    expect(store.data.claudeCode?.updating).toBe(true);
    expect(claudeUpdateDot(store.data.claudeCode)).toBe(false);
    expect(await p).toEqual({ version: '2.6.0' });
    expect(store.data.claudeCode).toMatchObject({ updating: false, result: { version: '2.6.0' }, update: { available: false, current: '2.6.0' } });
    expect(calls.updated).toEqual(['2.6.0']);
    expect(calls.check).toBe(2);
    store.close();
  });

  it('keeps an update error for the card, and the dot comes back', async () => {
    const { store, w, calls } = watch({ update: async () => ({ error: "The update didn't finish: no internet" }) });
    await w.check();
    await w.update();
    expect(store.data.claudeCode?.result?.error).toMatch(/no internet/);
    expect(calls.updated).toEqual([]);
    expect(claudeUpdateDot(store.data.claudeCode)).toBe(true);
    store.close();
  });

  it('forgets an update that was running when the app quit', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ projects: [], tasks: [], messages: [], prs: [], notes: [], claudeCode: { updating: true } }));
    const store = new Store(dir);
    new ClaudeUpdateWatch(store, { check: async () => view(), update: async () => ({}) });
    expect(store.data.claudeCode?.updating).toBe(false);
    store.close();
  });
});

describe('the gear card', () => {
  const opened = 5000;
  it('follows the shared state', () => {
    expect(claudeCardState({ update: view() }, opened)).toEqual({ kind: 'offer', latest: '2.6.0', current: '2.5.3', canUpdate: true });
    expect(claudeCardState({ update: view(), updating: true }, opened)).toMatchObject({ kind: 'updating' });
    expect(claudeCardState({ update: view({ available: false, current: '2.6.0' }), result: { at: opened + 1, version: '2.6.0' } }, opened)).toEqual({ kind: 'done', version: '2.6.0' });
    expect(claudeCardState({ update: view(), result: { at: opened + 1, error: 'No internet' } }, opened)).toEqual({ kind: 'error', error: 'No internet' });
    // A result from before the card opened is old news; nothing new to offer means no card.
    expect(claudeCardState({ update: view(), result: { at: opened - 1, error: 'Old' } }, opened)).toMatchObject({ kind: 'offer' });
    expect(claudeCardState({ update: view({ available: false }) }, opened)).toBeNull();
    expect(claudeCardState(undefined, opened)).toBeNull();
  });

  const card = (s: ClaudeCardState) => renderToStaticMarkup(createElement(UpdateCard, { s, onUpdate() {}, onLater() {}, onClose() {}, onSettings() {} })).replace(/&#x27;|&rsquo;/g, '’');
  it('says what the approved mock says in each state', () => {
    const offer = card({ kind: 'offer', latest: '2.6.0', current: '2.5.3', canUpdate: true });
    expect(offer).toContain('Claude Code 2.6.0 is out');
    expect(offer).toContain('You have 2.5.3. Running tasks keep going; their next turn uses the new version.');
    expect(offer).toMatch(/Later<\/button>.*Update<\/button>/);
    expect(offer).toContain('class="sdot"');
    const manual = card({ kind: 'offer', latest: '2.6.0', current: '2.5.3', canUpdate: false });
    expect(manual).not.toContain('>Update<');
    const busy = card({ kind: 'updating', latest: '2.6.0' });
    expect(busy).toContain('Updating Claude Code…');
    expect(busy).toContain('class="cc-bar"');
    expect(busy).toContain('Usually under a minute. You can keep working.');
    expect(card({ kind: 'done', version: '2.6.0' })).toMatch(/✓.*Claude Code 2\.6\.0 · Updated\. .*New turns use it\./);
    const err = card({ kind: 'error', error: "The update didn't finish: no internet" });
    expect(err).toContain('no internet');
    expect(err).toContain('Try again');
    expect(err).toContain('Open Settings');
  });
});
