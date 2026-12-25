import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeptPrograms, type KeptProgram } from '../src/server/kept-programs';

const MIN = 60_000;

/** A stand-in program: runs until it is stopped or ends by itself. */
function program() {
  let end!: () => void;
  const ended = new Promise<void>((r) => (end = r));
  const p = { ended, stopped: 0, gone: false, alive: () => !p.gone && !p.stopped, stop: () => void p.stopped++, end: () => ((p.gone = true), end()) };
  return p satisfies KeptProgram & Record<string, unknown>;
}

describe('agent programs kept open between messages', () => {
  const kept = (max = 4) => new KeptPrograms<ReturnType<typeof program>>({ max, idleMs: 10 * MIN });
  let network: ReturnType<typeof os.networkInterfaces>;
  beforeEach(() => {
    vi.useFakeTimers();
    network = { en0: [{ address: '192.168.1.20', internal: false } as os.NetworkInterfaceInfo] };
    vi.spyOn(os, 'networkInterfaces').mockImplementation(() => network);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('gives a program back to its own conversation, once', () => {
    const k = kept();
    const a = program();
    k.put('one', 'key', a);
    expect(k.take('two', 'key')).toBeUndefined();
    expect(k.take('one', 'key')).toBe(a);
    // Out for that turn: another at the same time gets its own.
    expect(k.take('one', 'key')).toBeUndefined();
    expect(a.stopped).toBe(0);
  });

  it('stops one that was started another way than this turn needs', () => {
    const k = kept();
    const a = program();
    k.put('one', 'key', a);
    expect(k.take('one', 'other')).toBeUndefined();
    expect([a.stopped, k.size]).toEqual([1, 0]);
  });

  it('stops one that waited ten minutes, counted from its last message', () => {
    const k = kept();
    const a = program();
    k.put('one', 'key', a);
    vi.advanceTimersByTime(9 * MIN);
    k.put('one', 'key', k.take('one', 'key')!);
    vi.advanceTimersByTime(9 * MIN);
    expect([a.stopped, k.size]).toEqual([0, 1]);
    vi.advanceTimersByTime(MIN);
    expect([a.stopped, k.size]).toEqual([1, 0]);
    // Nothing waits, so nothing is looked at any more.
    vi.advanceTimersByTime(MIN);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a few: the one used longest ago makes room', () => {
    const k = kept(2);
    const [a, b, c] = [program(), program(), program()];
    k.put('a', 'key', a);
    k.put('b', 'key', b);
    k.put('a', 'key', k.take('a', 'key')!);
    k.put('c', 'key', c);
    expect([a.stopped, b.stopped, c.stopped]).toEqual([0, 1, 0]);
  });

  it('forgets one that ended by itself, and never hands out a dead one', async () => {
    const k = kept();
    const [a, b] = [program(), program()];
    k.put('a', 'key', a);
    a.end();
    await a.ended;
    expect(k.size).toBe(0);
    k.put('b', 'key', b);
    b.gone = true;
    expect(k.take('b', 'key')).toBeUndefined();
  });

  it('stops them all once the computer slept: their connections are dead', () => {
    const k = kept();
    const [a, b] = [program(), program()];
    k.put('a', 'key', a);
    k.put('b', 'key', b);
    // Asleep for five minutes, so no timer ran, and a message is the first thing after.
    vi.setSystemTime(Date.now() + 5 * MIN);
    expect(k.take('a', 'key')).toBeUndefined();
    expect([a.stopped, b.stopped]).toEqual([1, 1]);
  });

  it('stops them all when the network changed, not when only a link-local address did', () => {
    const k = kept();
    const a = program();
    k.put('a', 'key', a);
    network = { ...network, awdl0: [{ address: 'fe80::1', internal: false } as os.NetworkInterfaceInfo] };
    vi.advanceTimersByTime(MIN);
    expect(a.stopped).toBe(0);
    network = { en0: [{ address: '172.20.10.2', internal: false } as os.NetworkInterfaceInfo] };
    expect(k.take('a', 'key')).toBeUndefined();
    expect(a.stopped).toBe(1);
  });
});
