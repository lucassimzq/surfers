import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The window parts load as in a browser: they read the page's address as they start.
vi.hoisted(() => void ((globalThis as any).location ??= { search: '', origin: 'http://localhost', pathname: '/', href: 'http://localhost/' }));
import type { Message, Snapshot } from '../src/shared/types';
import { tapKey } from '../src/shared/next-steps';
import { clearPendingSends, settleSends, tapPending } from '../src/ui/pending-send';
import { HOLD_MS, claimTap, flushTaps, heldAt, pressTap, releaseTap, undoTap, type Tap } from '../src/ui/tap';

const snap = (messages: Partial<Message>[] = [], queued: unknown[] = []) => ({ messages, threads: [], queued }) as unknown as Snapshot;
const tap = (label: string, run: () => Promise<unknown>, more: Partial<Tap> = {}): Tap => ({ chat: 'lead:p1', key: tapKey.idea('m1', label), label, text: label, run, ...more });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  undoTap('lead:p1');
  clearPendingSends();
  vi.useRealTimers();
});

describe('tapping an offer', () => {
  it('waits, then goes once, however often it is pressed', async () => {
    const run = vi.fn(async () => true);
    for (let i = 0; i < 5; i++) pressTap(tap('Merge', run));
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    // On its way, or sent and not in the state yet: more presses still do nothing.
    for (let i = 0; i < 5; i++) pressTap(tap('Merge', run));
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect(run).toHaveBeenCalledTimes(1);
    settleSends(snap([{ id: 'm2', role: 'user', projectId: 'p1', text: 'Merge', idempotencyKey: tapKey.idea('m1', 'Merge') }]));
    expect(tapPending('lead:p1')).toBeUndefined();
  });

  it('sends nothing after Undo, and only the last one pressed after a switch', async () => {
    const a = vi.fn(async () => true); const b = vi.fn(async () => true);
    pressTap(tap('A', a));
    undoTap('lead:p1');
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect(a).not.toHaveBeenCalled();
    pressTap(tap('A', a));
    pressTap(tap('B', b));
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([0, 1]);
  });

  it('fills only the button pressed when two offer the same, and Undo takes back that one', async () => {
    const run = vi.fn(async () => true);
    const offer = tap('Merge', run);
    const at = (by: number) => heldAt(by, 'lead:p1', offer);
    pressTap(offer, false, 1);
    claimTap(2, 'lead:p1', offer);
    pressTap(offer, false, 2);
    expect([at(1) !== undefined, at(2)]).toEqual([true, undefined]);
    undoTap('lead:p1');
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect(run).not.toHaveBeenCalled();
    expect([at(1), at(2)]).toEqual([undefined, undefined]);
    // The pressed one leaves the screen: the other takes the wait over, with the time already waited, and it goes once.
    pressTap(offer, false, 1);
    const since = at(1);
    await vi.advanceTimersByTimeAsync(500);
    releaseTap(1);
    claimTap(2, 'lead:p1', offer);
    expect([at(1), at(2)]).toEqual([undefined, since]);
    pressTap(offer, false, 1);
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps another chat’s wait when one is undone', async () => {
    const a = vi.fn(async () => true); const b = vi.fn(async () => true);
    pressTap(tap('Merge', a), false, 1);
    pressTap(tap('Merge', b, { chat: 'task:t1' }), false, 2);
    undoTap('lead:p1');
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([0, 1]);
  });

  it('keeps one that failed, and pressing it again tries it again', async () => {
    let up = false;
    const run = vi.fn(async () => { if (!up) throw new Error('no server'); });
    pressTap(tap('A', run));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(tapPending('lead:p1')?.failed).toBe('no server');
    settleSends(snap(), Date.now() + 60_000);
    expect(tapPending('lead:p1')).toBeDefined();
    up = true;
    pressTap(tap('A', run));
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    expect(tapPending('lead:p1')?.failed).toBeUndefined();
  });

  it('drops one that went out of date while it waited, and sends at once when the window closes', async () => {
    const run = vi.fn(async () => true);
    pressTap(tap('Merge', run, { stale: () => true }));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(run).not.toHaveBeenCalled();
    pressTap(tap('Merge', run));
    flushTaps();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
