import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/server/store';
import type { Message, Project, Snapshot } from '../src/shared/types';
import { StateDeltaTracker, firstState, type CollectionDelta, type StateDeltaResponse } from '../src/server/state-delta';

function emptySnap(): Snapshot {
  return { projects: [], tasks: [], messages: [], prs: [], notes: [] };
}

function makeProject(id: string, name: string): Project {
  return {
    id,
    name,
    face: 'k',
    leadBusy: false,
    lastActivity: 1000,
    lastLine: '',
    folders: [],
  };
}

function makeMsg(id: string, text: string, role: Message['role'] = 'assistant'): Message {
  return { id, projectId: 'p1', role, text, at: 1000 };
}

function applyDeltaToArray<T extends { id: string }>(arr: T[], delta?: CollectionDelta): T[] {
  if (!delta) return arr;
  let out = arr.slice();
  if (delta.remove?.length) {
    const rm = new Set(delta.remove);
    out = out.filter((x) => !rm.has(x.id));
  }
  if (delta.upsert?.length) {
    const idx = new Map(out.map((x, i) => [x.id, i]));
    for (const item of delta.upsert as T[]) {
      const i = idx.get(item.id);
      if (i !== undefined) {
        out[i] = item;
      } else {
        idx.set(item.id, out.length);
        out.push(item);
      }
    }
  }
  if (delta.moveToEnd?.length) {
    const moveSet = new Set(delta.moveToEnd);
    const byId = new Map(out.map((x) => [x.id, x]));
    out = out.filter((x) => !moveSet.has(x.id));
    for (const id of delta.moveToEnd) {
      const item = byId.get(id);
      if (item) out.push(item);
    }
  }
  if (delta.order?.length) {
    const byId = new Map(out.map((x) => [x.id, x]));
    out = delta.order.map((id) => byId.get(id)!).filter(Boolean);
  }
  return out;
}

function applyResponse(current: Snapshot, res: StateDeltaResponse): Snapshot {
  if (res.full && res.state) return structuredClone(res.state);
  if (res.unchanged) return current;
  const next = structuredClone(current);
  if (res.collections?.projects) next.projects = applyDeltaToArray(next.projects, res.collections.projects);
  if (res.collections?.messages) next.messages = applyDeltaToArray(next.messages, res.collections.messages);
  if ('settings' in res) next.settings = res.settings ?? undefined;
  if ('usage' in res) next.usage = res.usage ?? undefined;
  if ('sideOrder' in res) next.sideOrder = res.sideOrder ?? undefined;
  return next;
}

describe('StateDeltaTracker', () => {
  it('returns full snapshot initially and unchanged when seq has not moved', () => {
    const tracker = new StateDeltaTracker('ep_test');
    const data = emptySnap();
    data.projects.push(makeProject('p1', 'One'));
    data.messages.push(makeMsg('m1', 'Hello'));

    const first = tracker.response(data, 1);
    expect(first.full).toBe(true);
    expect(first.cursor).toBe('ep_test:1');
    expect(first.state?.messages).toHaveLength(1);

    const same = tracker.response(data, 1, first.cursor);
    expect(same).toEqual({ full: false, cursor: 'ep_test:1', unchanged: true });
  });

  it('sends only appended, updated, and removed items on incremental sync', () => {
    const tracker = new StateDeltaTracker('ep_test');
    const data = emptySnap();
    data.projects.push(makeProject('p1', 'One'));
    data.messages.push(makeMsg('m1', 'First'), makeMsg('m2', 'Second'));

    const r1 = tracker.response(data, 1);
    let client = applyResponse(emptySnap(), r1);

    // Append m3, mutate m1, delete m2.
    data.messages[0].text = 'First edited';
    data.messages.splice(1, 1);
    data.messages.push(makeMsg('m3', 'Third'));

    const r2 = tracker.response(data, 2, r1.cursor);
    expect(r2.full).toBe(false);
    expect(r2.cursor).toBe('ep_test:2');
    expect(r2.collections?.projects).toBeUndefined();
    expect(r2.collections?.messages?.remove).toEqual(['m2']);
    expect((r2.collections?.messages?.upsert as Message[]).map((m) => m.id)).toEqual(['m1', 'm3']);
    expect(r2.collections?.messages?.order).toBeUndefined();

    client = applyResponse(client, r2);
    expect(client.messages).toEqual(data.messages);
  });

  it('uses moveToEnd when a live run message moves to the end after new messages', () => {
    const tracker = new StateDeltaTracker('ep_test');
    const data = emptySnap();
    data.messages.push(makeMsg('m1', 'Ask', 'user'), makeMsg('run1', '', 'run'));

    const r1 = tracker.response(data, 1);
    let client = applyResponse(emptySnap(), r1);

    // Move run1 to the end after appending a new assistant progress note.
    const run = data.messages.pop()!;
    data.messages.push(makeMsg('m2', 'Working...'), run);

    const r2 = tracker.response(data, 2, r1.cursor);
    expect(r2.full).toBe(false);
    expect(r2.collections?.messages?.moveToEnd).toEqual(['run1']);
    expect(r2.collections?.messages?.order).toBeUndefined();

    client = applyResponse(client, r2);
    expect(client.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'run1']);
  });

  it('merges multiple steps for a client behind by several cursors and falls back to full on wrong epoch', () => {
    const tracker = new StateDeltaTracker('ep_test');
    const data = emptySnap();
    data.projects.push(makeProject('p1', 'Alpha'), makeProject('p2', 'Beta'));

    const r1 = tracker.response(data, 1);
    let slowClient = applyResponse(emptySnap(), r1);

    // Step 2: add m1, change sideOrder
    data.messages.push(makeMsg('m1', 'Hi'));
    data.sideOrder = ['p2', 'p1'];
    const r2 = tracker.response(data, 2, r1.cursor);
    expect(r2.sideOrder).toEqual(['p2', 'p1']);

    // Step 3: reorder projects array, add m2, clear sideOrder
    data.projects.reverse();
    data.messages.push(makeMsg('m2', 'There'));
    delete data.sideOrder;
    tracker.response(data, 3, r2.cursor);

    // Slow client asks since r1.cursor -> gets merged delta
    const merged = tracker.response(data, 3, r1.cursor);
    expect(merged.full).toBe(false);
    expect(merged.sideOrder).toBeNull();
    slowClient = applyResponse(slowClient, merged);
    expect(slowClient.projects.map((p) => p.id)).toEqual(['p2', 'p1']);
    expect(slowClient.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(slowClient.sideOrder).toBeUndefined();

    // Wrong epoch -> full snapshot
    const wrong = tracker.response(data, 3, 'ep_other:1');
    expect(wrong.full).toBe(true);
    expect(wrong.cursor).toBe('ep_test:3');
  });
});

/** A tiny seeded random, so a failure can be replayed. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

describe('StateDeltaTracker with change hints', () => {
  it('gives exactly the deltas of the full compare, over random changes and random cursors', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed);
      const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
      const data = emptySnap();
      data.projects.push(makeProject('p1', 'One'), makeProject('p2', 'Two'));
      for (let i = 0; i < 30; i++) data.messages.push(makeMsg('m' + i, 'text ' + i));
      const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-delta-')));
      store.data = data;
      const full = new StateDeltaTracker('ep_x');
      const hinted = new StateDeltaTracker('ep_x');
      const cursors: string[] = [];
      let n = 30;
      for (let step = 0; step < 300; step++) {
        const what = r();
        if (what < 0.35 && data.messages.length) {
          // A change in place, hinted (a step in a run).
          const m = pick(data.messages);
          m.text += '+';
          store.changed({ messages: [m.id] });
        } else if (what < 0.45) {
          const p = pick(data.projects);
          p.lastLine = 'line ' + step;
          store.changed({ projects: [p.id] });
        } else if (what < 0.55) {
          data.messages.push(makeMsg('m' + n++, 'new'));
          store.changed(r() < 0.5 ? { messages: [] } : undefined);
        } else if (what < 0.62 && data.messages.length) {
          data.messages.splice(Math.floor(r() * data.messages.length), 1);
          store.changed();
        } else if (what < 0.72 && data.messages.length > 1) {
          // keepRunLast: an item moves to the end, with a hinted change to it.
          const [m] = data.messages.splice(Math.floor(r() * data.messages.length), 1);
          data.messages.push(m);
          m.text += '!';
          store.changed({ messages: [m.id] });
        } else if (what < 0.76) {
          data.messages.reverse();
          store.changed();
        } else if (what < 0.8) {
          data.settings = { ...(data.settings || {}), tipsSeen: ['t' + step] } as Snapshot['settings'];
          store.changed();
        } else if (what < 0.86) {
          // Unhinted change in place: the next look checks everything.
          const m = pick(data.messages);
          if (m) m.text = 'unhinted ' + step;
          store.changed();
        } else {
          const since = r() < 0.2 ? null : r() < 0.1 ? 'ep_old:3' : cursors.length ? pick(cursors) : null;
          const a = full.response(data, store.seq, since);
          const b = hinted.response(data, store.seq, since, () => store.takeDirty());
          expect(JSON.stringify(b)).toBe(JSON.stringify(a));
          cursors.push(a.cursor);
        }
      }
      store.close();
      fs.rmSync(store.dir, { recursive: true, force: true });
    }
  });

  it('a hint for one item looks at that item only', () => {
    const data = emptySnap();
    for (let i = 0; i < 5; i++) data.messages.push(makeMsg('m' + i, 't'));
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-delta-')));
    store.data = data;
    const tracker = new StateDeltaTracker('ep_h');
    const first = tracker.response(data, store.seq, null, () => store.takeDirty());
    data.messages[2].text = 'changed';
    store.changed({ messages: ['m2'] });
    const spy = vi.spyOn(JSON, 'stringify');
    const res = tracker.response(data, store.seq, first.cursor, () => store.takeDirty());
    const items = spy.mock.calls.filter(([v]) => v && typeof v === 'object' && 'role' in (v as object)).length;
    spy.mockRestore();
    expect(items).toBe(1);
    expect(res.collections?.messages?.upsert?.map((m: any) => m.id)).toEqual(['m2']);
    store.close();
    fs.rmSync(store.dir, { recursive: true, force: true });
  });
});

describe('the phone cursor across a restart', () => {
  it('carries on after a restart, and starts over when the state file is not the one it saved with', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-cursor-'));
    const cursorFile = path.join(dir, 'phone-cursor.json');
    const stateFile = path.join(dir, 'state.json');
    let store = new Store(dir);
    store.data.projects.push(makeProject('p1', 'One'));
    store.changed();
    let tracker = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
    const phone = tracker.response(store.data, store.seq, null, () => store.takeDirty());
    store.data.messages.push(makeMsg('m1', 'before quit'));
    store.changed();
    store.close();
    tracker.save(cursorFile, store.data, store.seq, stateFile);

    // Next launch: the phone's cursor from before still works and gets only what it missed.
    store = new Store(dir);
    tracker = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
    expect(tracker.epoch).toBe(phone.cursor.split(':')[0]);
    const after = tracker.response(store.data, store.seq, phone.cursor, () => store.takeDirty());
    expect(after.full).toBe(false);
    expect(after.collections?.messages?.upsert?.map((m: any) => m.id)).toEqual(['m1']);
    // A phone that was already up to date before the quit hears only the start-up fixes, or nothing.
    store.data.messages.push(makeMsg('m2', 'after start'));
    store.changed({ messages: ['m2'] });
    const next = tracker.response(store.data, store.seq, after.cursor, () => store.takeDirty());
    expect(next.collections?.messages?.upsert?.map((m: any) => m.id)).toEqual(['m2']);
    store.close();
    tracker.save(cursorFile, store.data, store.seq, stateFile);

    // The state file changed after the save (a crash and a later write, say): everything again, as before.
    fs.appendFileSync(stateFile, ' ');
    store = new Store(dir);
    tracker = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
    expect(tracker.epoch).not.toBe(phone.cursor.split(':')[0]);
    expect(tracker.response(store.data, store.seq, next.cursor, () => store.takeDirty()).full).toBe(true);
    expect(fs.existsSync(cursorFile)).toBe(false);
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('a restored cursor that nobody used in time (review)', () => {
  it('never hands an old cursor a partial delta once the restored baseline is gone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-cursor-drop-'));
    const cursorFile = path.join(dir, 'phone-cursor.json');
    const stateFile = path.join(dir, 'state.json');
    let store = new Store(dir);
    let tracker = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
    store.data.messages.push(makeMsg('m0', 'zero'));
    store.changed();
    const first = tracker.response(store.data, store.seq, null, () => store.takeDirty());
    store.data.messages.push(makeMsg('m1', 'one'));
    store.changed();
    const phone = tracker.response(store.data, store.seq, first.cursor, () => store.takeDirty());
    store.data.messages.push(makeMsg('m2', 'two, before quit'));
    store.changed();
    tracker.response(store.data, store.seq, null, () => store.takeDirty());
    store.close();
    tracker.save(cursorFile, store.data, store.seq, stateFile);

    // Next launch; two minutes pass with no phone asking, so the restored baseline is dropped.
    const real = globalThis.setTimeout;
    let drop: (() => void) | undefined;
    (globalThis as any).setTimeout = (fn: () => void, ms: number, ...a: unknown[]) => (ms === 120_000 ? ((drop = fn), { unref() {} }) : real(fn, ms, ...(a as [])));
    try {
      store = new Store(dir);
      tracker = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
    } finally {
      globalThis.setTimeout = real;
    }
    store.data.messages.push(makeMsg('m3', 'three, after the restart'));
    store.changed();
    drop!();
    // A full copy (lost on the way), then the same old cursor again: full again, never the old steps alone.
    expect(tracker.response(store.data, store.seq, phone.cursor, () => store.takeDirty()).full).toBe(true);
    const again = tracker.response(store.data, store.seq, phone.cursor, () => store.takeDirty());
    expect(again.full).toBe(true);
    expect(again.state!.messages.map((m) => m.id)).toContain('m3');
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('an unreadable restored state file also starts the history over', () => {
    const t = new StateDeltaTracker('ep_u') as any;
    t.pendingRaw = '{not json';
    t.lastSeq = 5;
    t.history = [{ fromSeq: 4, toSeq: 5, collections: {} }];
    const data = emptySnap();
    expect(t.response(data, 7, null).full).toBe(true);
    expect(t.response(data, 7, 'ep_u:4').full).toBe(true);
  });
});

describe('saving the cursor on quit (review)', () => {
  it('compares everything first, so a change a hinted look passed over still reaches the phone after the restart', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-cursor-save-'));
    const cursorFile = path.join(dir, 'phone-cursor.json');
    const stateFile = path.join(dir, 'state.json');
    let store = new Store(dir);
    store.data.messages.push(makeMsg('m1', 'one'), makeMsg('m2', 'two'));
    store.changed();
    let tracker = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
    const first = tracker.response(store.data, store.seq, null, () => store.takeDirty());
    // Changed in place without changed(), then a hinted change elsewhere: the next look passes over m1.
    store.data.messages[0].text = 'one, edited quietly';
    store.data.messages[1].text = 'two, hinted';
    store.changed({ messages: ['m2'] });
    const phone = tracker.response(store.data, store.seq, first.cursor, () => store.takeDirty());
    expect(phone.collections?.messages?.upsert?.map((m: any) => m.id)).toEqual(['m2']);
    store.close();
    tracker.save(cursorFile, store.data, store.seq, stateFile);
    store = new Store(dir);
    tracker = StateDeltaTracker.restore(cursorFile, stateFile, store.seq);
    const after = tracker.response(store.data, store.seq, phone.cursor, () => store.takeDirty());
    expect(after.full).toBe(false);
    expect(after.collections?.messages?.upsert?.map((m: any) => [m.id, m.text])).toEqual([['m1', 'one, edited quietly']]);
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('a window that looks in from another computer (switching profiles)', () => {
  it('still gets only what changed after a long time away, where the phone starts over', () => {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-away-')));
    for (let i = 0; i < 200; i++) store.data.messages.push(makeMsg('m' + i, 'text ' + i));
    store.changed();
    const trackers = [new StateDeltaTracker('ep_w', { window: true }), new StateDeltaTracker('ep_p')];
    const [win, phone] = trackers.map((t) => t.response(store.data, store.seq, null).cursor);
    // Another window follows along meanwhile, so every change is a step of its own.
    for (let i = 0; i < 500; i++) {
      store.data.messages[i % 5].text += '+';
      store.changed();
      for (const t of trackers) t.response(store.data, store.seq, null);
    }
    store.data.messages.push(makeMsg('new', 'while you were away'));
    store.changed();
    const back = trackers[0].response(store.data, store.seq, win);
    expect(back.full).toBe(false);
    expect(back.collections!.messages!.upsert!.map((m: any) => m.id).sort()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'new']);
    expect(trackers[1].response(store.data, store.seq, phone).full).toBe(true);
    store.close();
    fs.rmSync(store.dir, { recursive: true, force: true });
  });

  it('gets the first screen first: the crew, the newest of each chat, the open tasks and those the chats show', () => {
    const data = emptySnap();
    data.projects.push(makeProject('p1', 'One'), makeProject('p2', 'Two'));
    const task = (id: string, status: string) => ({ id, projectId: 'p1', title: id, status }) as any;
    data.tasks.push(task('t_open', 'ready'), task('t_shown', 'done'), task('t_old', 'done'));
    data.prs.push({ id: 'pr1', taskId: 't_open' } as any, { id: 'pr2', taskId: 't_old' } as any);
    data.notes.push({ id: 'n1' } as any);
    for (let i = 0; i < 100; i++) {
      for (const p of ['p1', 'p2']) data.messages.push({ ...makeMsg(`${p}_${i}`, 'x'), projectId: p });
      for (const t of ['t_open', 't_shown', 't_old']) data.messages.push({ ...makeMsg(`${t}_${i}`, 'x'), taskId: t });
      data.messages.push({ ...makeMsg('th_' + i, 'x'), threadId: 'th1' });
    }
    data.messages.push({ ...makeMsg('card', 'x'), cardTaskId: 't_shown' });
    const first = firstState(data);
    const of = (prefix: string) => first.messages.filter((m) => m.id.startsWith(prefix)).map((m) => m.id);
    expect(first.projects).toEqual(data.projects);
    expect(of('p2_')).toEqual(Array.from({ length: 30 }, (_, i) => `p2_${70 + i}`));
    expect(of('p1_')).toHaveLength(29);
    expect(of('th_')).toHaveLength(30);
    expect(of('t_open_')).toEqual(Array.from({ length: 8 }, (_, i) => `t_open_${92 + i}`));
    expect([...of('t_shown_'), ...of('t_old_')]).toEqual([]);
    expect(first.tasks.map((t) => t.id)).toEqual(['t_open', 't_shown']);
    expect(first.prs.map((p) => p.id)).toEqual(['pr1']);
    expect(first.notes).toEqual([]);
    // Nothing of the real state is touched.
    expect(data.tasks).toHaveLength(3);
    expect(data.messages).toHaveLength(601);
  });
});
