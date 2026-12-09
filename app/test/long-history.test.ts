import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COLD_MIN, HOT_TAIL, Store } from '../src/server/store.js';
import { StateDeltaTracker, recentState } from '../src/server/state-delta.js';
import type { Message, Snapshot } from '../src/shared/types.js';

/*
 * A long history costs the server no more than a short one (the speed and security audit): a change without a hint
 * looks at the likely items only, a pass in the background finds anything else, saving never stops the server, and
 * what you typed is kept at once in a small file of its own.
 */

const dirs: string[] = [];
function tempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-long-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const msg = (i: number, o: Partial<Message> = {}): Message => ({ id: 'm' + i, projectId: 'p1', role: i % 2 ? 'assistant' : 'user', text: 'text ' + i, at: 1000 + i, ...o });
const many = (n: number) => Array.from({ length: n }, (_, i) => msg(i));
const upserts = (d: { collections?: Partial<Record<string, { upsert?: unknown[] }>> }) => ((d.collections?.messages?.upsert || []) as Message[]).map((m) => m.id);

function longStore(n = COLD_MIN * 5) {
  const store = new Store(tempDir());
  store.data.messages = many(n);
  const tracker = new StateDeltaTracker('ep_t');
  const first = tracker.response(store.data, store.seq, null, () => store.takeDirty());
  return { store, tracker, cursor: first.cursor, n };
}

describe('a change without a hint, in a long history', () => {
  it('finds a change among the newest messages at once', () => {
    const { store, tracker, cursor, n } = longStore();
    store.data.messages[n - 3].text = 'changed';
    store.changed();
    const d = tracker.response(store.data, store.seq, cursor, () => store.takeDirty());
    expect(d.full).toBe(false);
    expect(upserts(d)).toEqual(['m' + (n - 3)]);
  });

  it('finds a change in an old message at once when nothing else changed', () => {
    const { store, tracker, cursor } = longStore();
    store.data.messages[5].text = 'an old one, changed';
    store.changed();
    const d = tracker.response(store.data, store.seq, cursor, () => store.takeDirty());
    expect(upserts(d)).toEqual(['m5']);
  });

  it('finds an old message that changed together with a new one once the pass has run', async () => {
    const { store, tracker, cursor, n } = longStore();
    // The pass has seen everything once (as it has a moment after the first change of a launch).
    await store.sweep();
    store.data.messages[5].text = 'an old one, changed';
    store.data.messages[n - 1].text = 'the newest, changed';
    store.changed();
    const d1 = tracker.response(store.data, store.seq, cursor, () => store.takeDirty());
    expect(upserts(d1)).toEqual(['m' + (n - 1)]);
    let told = 0;
    store.onChange(() => told++);
    await store.sweep();
    expect(told).toBe(1);
    const d2 = tracker.response(store.data, store.seq, d1.cursor, () => store.takeDirty());
    expect(upserts(d2)).toEqual(['m5']);
  });

  it('keeps looking at a message that changed lately, however old', () => {
    const { store, tracker, cursor, n } = longStore();
    expect(n - HOT_TAIL).toBeGreaterThan(10);
    store.data.messages[7].text = 'once';
    store.changed({ messages: ['m7'] });
    const d1 = tracker.response(store.data, store.seq, cursor, () => store.takeDirty());
    expect(upserts(d1)).toEqual(['m7']);
    store.data.messages[7].text = 'twice';
    store.data.messages[n - 1].text = 'and the newest';
    store.changed();
    const d2 = tracker.response(store.data, store.seq, d1.cursor, () => store.takeDirty());
    expect(upserts(d2)).toEqual(['m7', 'm' + (n - 1)]);
  });

  it('sees new, removed and moved messages whatever the hint says', () => {
    const { store, tracker, cursor, n } = longStore();
    store.data.messages.push(msg(n));
    store.changed({ projects: ['p1'] });
    const d1 = tracker.response(store.data, store.seq, cursor, () => store.takeDirty());
    expect(upserts(d1)).toEqual(['m' + n]);
    store.data.messages.splice(3, 1);
    store.changed({ projects: ['p1'] });
    const d2 = tracker.response(store.data, store.seq, d1.cursor, () => store.takeDirty());
    expect(d2.collections?.messages?.remove).toEqual(['m3']);
  });

  it('tells a reader that was away about every change the pass found', async () => {
    const { store, tracker, cursor, n } = longStore();
    await store.sweep();
    store.data.messages[n - 2].text = 'changed while the phone was away';
    store.changed();
    await store.sweep();
    // Hundreds of messages later, that one is no longer among the newest.
    for (let i = 0; i < HOT_TAIL + 50; i++) store.data.messages.push(msg(n + i));
    store.changed({ messages: [] });
    const d = tracker.response(store.data, store.seq, cursor, () => store.takeDirty());
    expect(upserts(d)).toContain('m' + (n - 2));
  });
});

describe('saving a long history', () => {
  it('writes the same state in parts as in one go', async () => {
    const dir = tempDir();
    const store = new Store(dir);
    store.saveEvery = 5;
    store.data.messages = many(2500);
    store.data.projects = [{ id: 'p1', name: 'P' } as Snapshot['projects'][number]];
    store.changed();
    await new Promise((r) => setTimeout(r, 200));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    expect(saved).toEqual(JSON.parse(JSON.stringify(store.data)));
    store.close();
  });

  it('keeps what you typed at once, and reads it back after a crash', () => {
    const dir = tempDir();
    const a = new Store(dir);
    a.data.messages = many(4);
    a.flush();
    const typed = msg(99, { role: 'user', text: 'typed a moment before the crash' });
    a.data.messages.push(typed);
    a.changed();
    a.keepNow('messages', typed);
    // The state file doesn't have it yet; the app dies here.
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).messages).toHaveLength(4);
    const b = new Store(dir);
    expect(b.data.messages.map((m) => m.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm99']);
    // Once the state file has it, the small file goes; a message already saved isn't added twice.
    b.flush();
    expect(fs.existsSync(path.join(dir, 'state.json.urgent'))).toBe(false);
    const c = new Store(dir);
    expect(c.data.messages.filter((m) => m.id === 'm99')).toHaveLength(1);
    a.close();
    b.close();
    c.close();
  });

  it('keeps a line cut short by the crash from spoiling the others', () => {
    const dir = tempDir();
    const a = new Store(dir);
    a.flush();
    a.keepNow('messages', msg(1, { role: 'user' }));
    fs.appendFileSync(path.join(dir, 'state.json.urgent'), '{"list":"messages","item":{"id":"m2","pro');
    const b = new Store(dir);
    expect(b.data.messages.map((m) => m.id)).toEqual(['m1']);
    a.close();
    b.close();
  });
});

describe('the window\'s first small copy', () => {
  it('keeps each chat\'s newest messages, in order', () => {
    const data = { projects: [], tasks: [], prs: [], notes: [], messages: [] as Message[] } as unknown as Snapshot;
    for (let i = 0; i < 10; i++) data.messages.push(msg(i), msg(100 + i, { taskId: 't1' }), msg(200 + i, { projectId: 'g1', groupId: 'g1', threadId: 'th1' }));
    const out = recentState(data, 3);
    expect(out.messages.map((m) => m.id)).toEqual(['m7', 'm107', 'm207', 'm8', 'm108', 'm208', 'm9', 'm109', 'm209']);
    expect(data.messages).toHaveLength(30);
  });
});
