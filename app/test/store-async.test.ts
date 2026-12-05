import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/server/store.js';

const dirs: string[] = [];
function tempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-store-async-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Store async persistence', () => {
  it('coalesces rapid mutations and writes state.json asynchronously', async () => {
    const dir = tempDir();
    const store = new Store(dir);
    expect(store.saveEvery).toBe(5000);
    store.saveEvery = 120;
    for (let i = 0; i < 5; i++) {
      store.data.projects.push({
        id: `p_${i}`,
        name: `P${i}`,
        kind: 'bot',
        folders: [],
        lastActivity: i,
        createdAt: i,
      } as never);
      store.changed();
    }
    // Debounce hasn't fired yet
    expect(fs.existsSync(path.join(dir, 'state.json'))).toBe(false);
    // Wait for the debounced async save
    await new Promise((r) => setTimeout(r, 250));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    expect(saved.projects).toHaveLength(5);
    expect(fs.existsSync(path.join(dir, 'state.json.tmp'))).toBe(false);
    store.close();
  });

  it('close() flushes synchronously and prevents later async overwrites', async () => {
    const dir = tempDir();
    const store = new Store(dir);
    store.saveEvery = 80;
    store.data.projects.push({ id: 'p_1', name: 'First', kind: 'bot', folders: [], lastActivity: 1, createdAt: 1 } as never);
    store.changed();
    await new Promise((r) => setTimeout(r, store.saveEvery + 25));
    // Immediately mutate and close synchronously
    store.data.projects.push({ id: 'p_2', name: 'Final', kind: 'bot', folders: [], lastActivity: 2, createdAt: 2 } as never);
    store.close();
    await new Promise((r) => setTimeout(r, 120));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    expect(saved.projects.map((p: { id: string }) => p.id)).toEqual(['p_1', 'p_2']);
  });

  it('saves at most about once a second while changes keep coming', async () => {
    const dir = tempDir();
    const store = new Store(dir);
    store.saveEvery = 200;
    const writes = vi.spyOn(fs.promises, 'writeFile');
    try {
      const end = Date.now() + 1000;
      let i = 0;
      while (Date.now() < end) {
        store.data.notes.push({ id: 'n_' + i++ } as never);
        store.changed();
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 400));
      // About 1000 / 200 saves for ~80 changes, never one per change.
      expect(writes.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(writes.mock.calls.length).toBeLessThanOrEqual(7);
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).notes).toHaveLength(i);
    } finally {
      writes.mockRestore();
      store.close();
    }
  });

  it('saves your message at once (saveNow), even while a save is under way', async () => {
    const dir = tempDir();
    const store = new Store(dir);
    store.data.notes.push({ id: 'n_1' } as never);
    store.changed();
    store.saveNow();
    // On disk before anything else runs: nothing to lose if the app dies now.
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).notes).toHaveLength(1);
    // During a background save (held mid-write here): still on disk before saveNow returns (review), and the
    // older background save that finishes after it never overwrites it.
    const notes = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).notes.length;
    const realWrite = fs.promises.writeFile;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const spy = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...a: Parameters<typeof realWrite>) => {
      await held;
      return realWrite(...a);
    });
    try {
      store.saveEvery = 10;
      store.data.notes.push({ id: 'n_2' } as never);
      store.changed();
      await new Promise((r) => setTimeout(r, 30));
      expect(spy).toHaveBeenCalled();
      store.saveEvery = 60_000;
      store.data.notes.push({ id: 'n_3' } as never);
      store.changed();
      store.saveNow();
      expect(notes()).toBe(3);
      release();
      await new Promise((r) => setTimeout(r, 50));
      expect(notes()).toBe(3);
    } finally {
      spy.mockRestore();
      store.close();
    }
  });
});
