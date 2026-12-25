import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backOf, MAX_HISTORY, stepBack } from '../src/server/data-history';
import { DataStores } from '../src/server/data-store';
import type { DataMutation } from '../src/shared/types';

/*
 * The undo log of an App's data keeps only what each write changed, and works a change's old value back from the store
 * as it is now. What undo gives must be exactly what it was, row order and field order included.
 */
describe('the undo log of live data', () => {
  let dir: string;
  let stores: DataStores;
  const file = (name: string) => path.join(dir, 'stores', 'p_1', name);
  const lines = () => fs.readFileSync(file('changes.jsonl'), 'utf8').split('\n').filter(Boolean);
  /** A collection as text: the same rows, in the same order, with their fields in the same order. */
  const now = (c: string) => JSON.stringify(stores.get('p_1').collections[c]);
  const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: 'r' + (from + i), title: 'Row ' + (from + i), notes: 'x'.repeat(500) }));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-undo-'));
    stores = new DataStores(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds only the row that changed, however long the list is', () => {
    stores.mutate('p_1', { collection: 'jobs', op: 'set', value: rows(1000) });
    const before = fs.statSync(file('changes.jsonl')).size;
    const out = stores.mutate('p_1', { collection: 'jobs', op: 'patch', id: 'r500', patch: { title: 'Changed' } });
    stores.mutate('p_1', { collection: 'jobs', op: 'upsert', items: [{ id: 'new', title: 'On top' }] });
    expect(fs.statSync(file('changes.jsonl')).size - before).toBeLessThan(2000);
    // The same list put in again whole, one row different: still only that row.
    const again = rows(1000).map((r) => (r.id === 'r7' ? { ...r, title: 'Seven' } : r));
    stores.mutate('p_1', { collection: 'other', op: 'set', value: rows(1000) });
    const size = fs.statSync(file('changes.jsonl')).size;
    stores.mutate('p_1', { collection: 'other', op: 'set', value: again });
    expect(fs.statSync(file('changes.jsonl')).size - size).toBeLessThan(2000);
    stores.undo('p_1', out.entryId);
    expect((stores.get('p_1').collections.jobs as { title: string }[]).map((r) => r.title)).toEqual(rows(1000).map((r) => r.title));
  });

  it('gives back exactly what was there before any change, after other changes, undos and restarts', () => {
    // Made-up writes from a fixed list of numbers, so a failure is the same every time.
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const id = () => 'r' + pick(12);
    const write = (): DataMutation => {
      const list = pick(2) ? 'jobs' : 'films';
      const key = ['b', 'a', '10', '2', 'c'][pick(5)];
      return [
        { collection: list, op: 'upsert', items: Array.from({ length: 1 + pick(3) }, () => ({ id: id(), n: pick(100), tags: ['x', pick(3)] })) },
        { collection: list, op: 'patch', id: id(), patch: { n: pick(100), extra: pick(2) ? { deep: [1, pick(9)] } : null } },
        { collection: list, op: 'delete', id: id() },
        { collection: list, op: 'set', value: Array.from({ length: pick(6) }, (_, i) => ({ id: 'r' + ((i * 5 + pick(2)) % 12), n: i })) },
        { collection: list, op: 'remove' },
        { collection: 'budget', op: 'patch', patch: { [key]: pick(3) ? { amount: pick(50) } : null } },
        { collection: 'budget', op: 'set', value: { z: 1, [key]: pick(9), a: [pick(4)] } },
        { collection: 'budget', op: 'delete', id: key },
        // A list becomes an object, and back.
        { collection: list, op: 'set', value: { was: 'a list' } },
      ][pick(9)] as DataMutation;
    };
    const was: { id: string; collection: string; value: string | undefined }[] = [];
    let undone = 0;
    for (let i = 0; i < 1500; i++) {
      if (pick(25) === 0) stores = new DataStores(dir);
      if (was.length && pick(4) === 0) {
        const w = was[Math.max(0, was.length - 1 - pick(20))];
        stores.undo('p_1', w.id);
        expect(now(w.collection)).toBe(w.value);
        undone++;
        continue;
      }
      const m = write();
      const value = now(m.collection);
      let out;
      try {
        out = stores.mutate('p_1', m);
      } catch {
        continue; // no such row, or a list where an object is
      }
      was.push({ id: out.entryId, collection: m.collection, value });
    }
    expect(undone).toBeGreaterThan(200);
    // What is on disk says the same as what is in memory.
    const mine = JSON.stringify(stores.get('p_1'));
    expect(JSON.stringify(new DataStores(dir).get('p_1'))).toBe(mine);
  });

  it('keeps the last fifty changes, letting the older ones go fifty at a time', () => {
    const ids: string[] = [];
    let longest = 0;
    for (let i = 0; i < 3 * MAX_HISTORY; i++) {
      ids.push(stores.mutate('p_1', { collection: 'settings', op: 'patch', patch: { n: i } }).entryId);
      longest = Math.max(longest, lines().length);
    }
    expect(longest).toBe(2 * MAX_HISTORY);
    expect(stores.readHistory('p_1').map((e) => e.id)).toEqual(ids.slice(-MAX_HISTORY));
    stores.undo('p_1', ids[ids.length - MAX_HISTORY]);
    expect(stores.get('p_1').collections.settings).toEqual({ n: ids.length - MAX_HISTORY - 1 });
    expect(() => stores.undo('p_1', ids[0])).toThrow(/too old to undo/);
  });

  it('still undoes a change made before the log changed, until fifty newer ones are there', () => {
    stores.mutate('p_1', { collection: 'jobs', op: 'set', value: rows(2) });
    // As an older Surfers wrote it: the whole value from before the write.
    fs.rmSync(file('changes.jsonl'));
    const old = [
      { id: 'dh_old1', rev: 0, at: 1, collection: 'jobs', summary: 'Saved 1 item in jobs', hadBefore: true, before: rows(1) },
      { id: 'dh_old2', rev: 1, at: 2, collection: 'gone', summary: 'Updated gone', hadBefore: false },
    ];
    fs.writeFileSync(file('history.jsonl'), old.map((e) => JSON.stringify(e)).join('\n') + '\n');
    stores = new DataStores(dir);
    const newer = stores.mutate('p_1', { collection: 'jobs', op: 'upsert', items: rows(1, 5) });
    expect(stores.readHistory('p_1').map((e) => e.id)).toEqual(['dh_old1', 'dh_old2', newer.entryId]);
    stores.undo('p_1', 'dh_old1');
    expect(stores.get('p_1').collections.jobs).toEqual(rows(1));
    // The newer change still knows what was there before it, past that undo.
    stores.undo('p_1', newer.entryId);
    expect(stores.get('p_1').collections.jobs).toEqual(rows(2));
    for (let i = 0; i < 2 * MAX_HISTORY; i++) stores.mutate('p_1', { collection: 'n', op: 'set', value: { i } });
    expect(fs.existsSync(file('history.jsonl'))).toBe(false);
    expect(stores.readHistory('p_1')).toHaveLength(MAX_HISTORY);
  });

  it('is right after a crash at any point of a write, and never guesses', () => {
    const first = stores.mutate('p_1', { collection: 'jobs', op: 'set', value: rows(3) });
    // The line was written and the data wasn't.
    fs.appendFileSync(file('changes.jsonl'), JSON.stringify({ id: 'dh_lost', rev: 2, at: 1, collection: 'jobs', summary: '', back: { list: [] } }) + '\n');
    // The next line was cut off half way.
    fs.appendFileSync(file('changes.jsonl'), '{"id":"dh_half","rev":2,"at"');
    stores = new DataStores(dir);
    const next = stores.mutate('p_1', { collection: 'jobs', op: 'patch', id: 'r1', patch: { title: 'Changed' } });
    expect(stores.readHistory('p_1').map((e) => e.id)).toContain(next.entryId);
    stores.undo('p_1', next.entryId);
    expect(stores.get('p_1').collections.jobs).toEqual(rows(3));
    stores.undo('p_1', first.entryId);
    expect('jobs' in stores.get('p_1').collections).toBe(false);
    // A line is missing: what was there before it can't be known, so older changes can't be undone. Newer ones can.
    const a = stores.mutate('p_1', { collection: 'jobs', op: 'set', value: rows(1) });
    stores.mutate('p_1', { collection: 'jobs', op: 'patch', id: 'r0', patch: { title: 'Lost' } });
    fs.writeFileSync(file('changes.jsonl'), lines().slice(0, -1).join('\n') + '\n');
    const b = stores.mutate('p_1', { collection: 'jobs', op: 'patch', id: 'r0', patch: { title: 'Newest' } });
    expect(() => stores.undo('p_1', a.entryId)).toThrow(/too old to undo/);
    expect((stores.get('p_1').collections.jobs as { title: string }[])[0].title).toBe('Newest');
    stores.undo('p_1', b.entryId);
    expect((stores.get('p_1').collections.jobs as { title: string }[])[0].title).toBe('Lost');
  });

  it('never changes a snapshot it already gave out', () => {
    stores.mutate('p_1', { collection: 'jobs', op: 'set', value: rows(3) });
    stores.mutate('p_1', { collection: 'budget', op: 'set', value: { a: 1, b: 2 } });
    const given = stores.get('p_1');
    const text = JSON.stringify(given);
    stores.mutate('p_1', { collection: 'jobs', op: 'patch', id: 'r1', patch: { title: 'Changed' } });
    stores.mutate('p_1', { collection: 'jobs', op: 'upsert', items: [{ id: 'r0', title: 'Changed' }, { title: 'New' }] });
    stores.mutate('p_1', { collection: 'jobs', op: 'delete', id: 'r2' });
    stores.mutate('p_1', { collection: 'budget', op: 'delete', id: 'a' });
    stores.mutate('p_1', { collection: 'budget', op: 'patch', patch: { b: 3 } });
    stores.mutate('p_1', { collection: 'jobs', op: 'remove' });
    expect(JSON.stringify(given)).toBe(text);
  });

  it('steps back over lists and objects of any shape', () => {
    const cases: [unknown, unknown][] = [
      [[1, 2, 2, 3], [2, 1, 2]],
      [[], [1]],
      [[{ a: 1 }, 'x', null], [null, { a: 1 }, [1, [2]]]],
      [{ a: 1, b: 2 }, { b: 2, a: 1 }],
      [{ 1: 'a', b: 'c' }, { b: 'c', 1: 'z' }],
      [undefined, [1]],
      [[1], undefined],
      [[1], { a: 1 }],
    ];
    for (const [after, before] of cases) {
      const kept = JSON.parse(JSON.stringify(backOf(after, before)));
      expect(JSON.stringify(stepBack(after, kept))).toBe(JSON.stringify(before));
    }
  });
});
