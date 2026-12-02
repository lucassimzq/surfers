// The Mac window's small changes (M01): the server's /api/state/window answers, applied with state-apply.ts, give
// exactly the server's state, and everything that did not change keeps the very same object.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/server/store';
import { DELTA_COLLECTIONS, StateDeltaTracker } from '../src/server/state-delta';
import { applyDelta, applyCollection, shareSnapshot, DeltaMismatch, same, type StateDelta } from '../src/ui/state-apply';
import type { Message, Project, Snapshot, Task } from '../src/shared/types';

const snap = (): Snapshot => ({ projects: [], tasks: [], messages: [], prs: [], notes: [] });
const project = (id: string): Project => ({ id, name: id, face: 'k', leadBusy: false, lastActivity: 1, lastLine: '', folders: [] });
const msg = (id: string, text = 't'): Message => ({ id, projectId: 'p1', role: 'assistant', text, at: 1 });
const task = (id: string): Task => ({ id, projectId: 'p1', title: id, status: 'working', createdAt: 1 }) as unknown as Task;
/** What the window gets over HTTP: a copy, never the server's own objects. */
const wire = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
/** A list that is missing and an empty one are the same to the window (the delta does not say which). */
const lists = (s: Snapshot) => {
  const o = { ...s } as Record<string, unknown>;
  for (const k of DELTA_COLLECTIONS) if (Array.isArray(o[k]) && !(o[k] as unknown[]).length) delete o[k];
  return o;
};

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

describe('applyCollection', () => {
  it('keeps the same array when nothing in it changed, and the same objects for items not upserted', () => {
    const a = [msg('a'), msg('b'), msg('c')];
    expect(applyCollection(a, {})).toBe(a);
    // An upsert equal to what we have changes nothing either.
    expect(applyCollection(a, { upsert: [wire(a[1])] })).toBe(a);
    const out = applyCollection(a, { upsert: [msg('b', 'new'), msg('d')], remove: ['a'] });
    expect(out.map((m) => m.id)).toEqual(['b', 'c', 'd']);
    expect(out[1]).toBe(a[2]);
    expect(out[0]).not.toBe(a[1]);
  });

  it('moves to the end and reorders, and refuses ids it does not have', () => {
    const a = [msg('a'), msg('b'), msg('c')];
    expect(applyCollection(a, { moveToEnd: ['a'] }).map((m) => m.id)).toEqual(['b', 'c', 'a']);
    expect(applyCollection(a, { order: ['c', 'a', 'b'] }).map((m) => m.id)).toEqual(['c', 'a', 'b']);
    expect(() => applyCollection(a, { moveToEnd: ['x'] })).toThrow(DeltaMismatch);
    expect(() => applyCollection(a, { order: ['a', 'b'] })).toThrow(DeltaMismatch);
    expect(() => applyCollection(a, { order: ['a', 'b', 'x'] })).toThrow(DeltaMismatch);
  });
});

describe('applyDelta', () => {
  it('needs a snapshot for a change, checks list sizes, and returns the same snapshot when nothing changed', () => {
    const s = snap();
    s.messages.push(msg('a'));
    expect(() => applyDelta(null, { full: false, cursor: 'e:2', collections: {} })).toThrow(DeltaMismatch);
    expect(applyDelta(s, { full: false, cursor: 'e:2', unchanged: true })).toBe(s);
    expect(applyDelta(s, { full: false, cursor: 'e:2', collections: { messages: { upsert: [wire(s.messages[0])] } } })).toBe(s);
    expect(() => applyDelta(s, { full: false, cursor: 'e:2', collections: {}, sizes: { messages: 2 } })).toThrow(DeltaMismatch);
  });

  it('sets and removes top-level parts, keeping equal ones', () => {
    const s = { ...snap(), settings: { tipsSeen: ['a'] }, routines: [] } as unknown as Snapshot;
    const next = applyDelta(s, { full: false, cursor: 'e:2', settings: wire(s.settings) ?? null, values: { routines: null, claudeCode: { latest: '1' } } });
    expect(next.settings).toBe(s.settings);
    expect('routines' in next).toBe(false);
    expect(next.claudeCode).toEqual({ latest: '1' });
    expect(next.projects).toBe(s.projects);
  });

  it('a full copy keeps every object equal to the one before (reconnect, server restart)', () => {
    const s = snap();
    s.projects.push(project('p1'), project('p2'));
    s.messages.push(msg('a'), msg('b'));
    const again = wire(s);
    expect(shareSnapshot(s, again)).toBe(s);
    again.messages[1].text = 'changed';
    const out = applyDelta(s, { full: true, cursor: 'f:1', state: again });
    expect(out.projects).toBe(s.projects);
    expect(out.messages[0]).toBe(s.messages[0]);
    expect(out.messages[1]).not.toBe(s.messages[1]);
    expect(out).toEqual(again);
  });
});

describe('the window following the server', () => {
  it('over random changes: equals the server state after every answer, and untouched items keep their identity', () => {
    let identityChecks = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const r = rng(seed);
      const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
      const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-window-')));
      const data = snap();
      data.projects.push(project('p1'), project('p2'));
      for (let i = 0; i < 40; i++) data.messages.push(msg('m' + i, 'text ' + i));
      data.tasks.push(task('t1'));
      store.data = data;
      const tracker = new StateDeltaTracker('ep_w', { window: true });
      let client: Snapshot | null = null;
      let cursor: string | null = null;
      let n = 40;
      for (let step = 0; step < 300; step++) {
        const what = r();
        if (what < 0.3) {
          const m = pick(data.messages);
          if (m) (m.text += '+'), store.changed({ messages: [m.id] });
        } else if (what < 0.38) {
          const p = pick(data.projects);
          p.lastLine = 'line ' + step;
          store.changed({ projects: [p.id] });
        } else if (what < 0.48) {
          data.messages.push(msg('m' + n++, 'new'));
          store.changed();
        } else if (what < 0.54 && data.messages.length) {
          data.messages.splice(Math.floor(r() * data.messages.length), 1);
          store.changed();
        } else if (what < 0.62 && data.messages.length > 1) {
          const [m] = data.messages.splice(Math.floor(r() * data.messages.length), 1);
          data.messages.push(m);
          store.changed({ messages: [m.id] });
        } else if (what < 0.65) {
          data.messages.reverse();
          store.changed();
        } else if (what < 0.68) {
          data.settings = { ...(data.settings || {}), tipsSeen: ['t' + step] } as Snapshot['settings'];
          store.changed();
        } else if (what < 0.72) {
          // A part only the window gets (values).
          if (r() < 0.5) data.claudeCode = { latest: String(step) } as Snapshot['claudeCode'];
          else delete data.claudeCode;
          store.changed();
        } else if (what < 0.74) {
          data.groups = r() < 0.5 ? [{ id: 'g' + step, name: 'G' } as never] : [];
          store.changed();
        } else {
          // The window asks, now and then from an unknown cursor (another launch).
          const since = r() < 0.05 ? 'ep_old:4' : cursor;
          const res: StateDelta = wire(tracker.response(store.data, store.seq, since, () => store.takeDirty('window')));
          const before: Snapshot | null = client;
          client = applyDelta(client, res);
          cursor = res.cursor;
          expect(lists(client)).toEqual(lists(wire(store.data)));
          if (before && client !== before) {
            const old = new Map(before.messages.map((m) => [m.id, m]));
            for (const m of client.messages) {
              const o = old.get(m.id);
              if (o && same(o, m)) expect(m).toBe(o), identityChecks++;
            }
            for (const k of ['projects', 'tasks', 'messages', 'prs', 'notes'] as const) {
              if (same(before[k], client[k])) expect(client[k]).toBe(before[k]);
            }
          }
        }
      }
      store.close();
      fs.rmSync(store.dir, { recursive: true, force: true });
    }
    expect(identityChecks).toBeGreaterThan(1000);
  });

  it('one changed message changes one object; the rest of the snapshot is shared', () => {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-window-')));
    store.data = snap();
    store.data.projects.push(project('p1'));
    for (let i = 0; i < 500; i++) store.data.messages.push(msg('m' + i));
    const tracker = new StateDeltaTracker('ep_w', { window: true });
    const first = wire(tracker.response(store.data, store.seq, null, () => store.takeDirty('window')));
    const a = applyDelta(null, first);
    store.data.messages[499].text = 'more';
    store.changed({ messages: ['m499'] });
    const res = wire(tracker.response(store.data, store.seq, first.cursor, () => store.takeDirty('window')));
    expect(JSON.stringify(res).length).toBeLessThan(600);
    const b = applyDelta(a, res);
    expect(b.messages.filter((m, i) => m !== a.messages[i])).toHaveLength(1);
    expect(b.projects).toBe(a.projects);
    expect(b.tasks).toBe(a.tasks);
    store.close();
    fs.rmSync(store.dir, { recursive: true, force: true });
  });

  it("does not move the phone's cursor on: the phone gets the same answers with the window asking in between", () => {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-window-')));
    store.data = snap();
    for (let i = 0; i < 10; i++) store.data.messages.push(msg('m' + i));
    const phone = new StateDeltaTracker('ep_p');
    const alone = new StateDeltaTracker('ep_p');
    const window = new StateDeltaTracker('ep_w', { window: true });
    let pc: string | null = null;
    let wc: string | null = null;
    for (let step = 0; step < 50; step++) {
      store.data.messages[step % 10].text += '+';
      store.changed({ messages: ['m' + (step % 10)] });
      wc = window.response(store.data, store.seq, wc, () => store.takeDirty('window')).cursor;
      if (step % 7 === 0) {
        const a = phone.response(store.data, store.seq, pc, () => store.takeDirty());
        const b = alone.response(store.data, store.seq, pc);
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
        expect(a.values).toBeUndefined();
        expect(a.sizes).toBeUndefined();
        pc = a.cursor;
      }
    }
    store.close();
    fs.rmSync(store.dir, { recursive: true, force: true });
  });
});

describe('a merged answer for a client several steps behind', () => {
  it('puts an item taken out and back in at the end, where the server has it', () => {
    const t = new StateDeltaTracker('ep_m');
    const data = snap();
    data.messages.push(msg('a'), msg('b'), msg('c'));
    const first = t.response(data, 1);
    let client: Snapshot = wire(first.state!);
    const [a] = data.messages.splice(0, 1);
    t.response(data, 2, first.cursor);
    data.messages.push(a);
    t.response(data, 3, first.cursor);
    client = applyDelta(client, wire(t.response(data, 3, first.cursor)));
    expect(client.messages.map((m) => m.id)).toEqual(['b', 'c', 'a']);
  });
});
