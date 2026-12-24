import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DataStores, MAX_COLLECTIONS } from '../src/server/data-store';
import { MAX_HISTORY } from '../src/server/data-history';
import { framedPage, PAGE_POLICY } from '../src/shared/page-frame';
import { PHONE_ROUTES } from '../src/server/relay-link';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';

describe('DataStores (live bot data)', () => {
  let dir: string;
  let stores: DataStores;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-data-'));
    stores = new DataStores(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('supports upsert, patch, delete, set, remove and persistence across reloads', () => {
    expect(stores.get('p_1')).toEqual({ rev: 0, updatedAt: 0, collections: {} });

    // Upsert list rows (auto-assigns ids)
    const r1 = stores.mutate('p_1', {
      collection: 'expenses',
      op: 'upsert',
      items: [
        { title: 'Ramen lunch', amount: 14.5, category: 'Dining' },
        { id: 'ex_fixed', title: 'Transit pass', amount: 88, category: 'Transport' },
      ],
      summary: '+2 expenses',
    });
    expect(r1.snapshot.rev).toBe(1);
    const rows = r1.snapshot.collections.expenses as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    expect(rows.some((x) => x.id === 'ex_fixed' && x.amount === 88)).toBe(true);
    const autoRow = rows.find((x) => x.title === 'Ramen lunch')!;
    expect(typeof autoRow.id).toBe('string');

    // Patch one row in a list + delete a field with null
    const r2 = stores.mutate('p_1', {
      collection: 'expenses',
      op: 'patch',
      id: String(autoRow.id),
      patch: { amount: 16.0, category: null },
    });
    const patched = (r2.snapshot.collections.expenses as Record<string, unknown>[]).find((x) => x.id === autoRow.id)!;
    expect(patched.amount).toBe(16.0);
    expect('category' in patched).toBe(false);

    // Patch an object document (creates it on first write)
    stores.mutate('p_1', { collection: 'budgets', op: 'patch', patch: { Dining: 400, Groceries: 350 } });
    stores.mutate('p_1', { collection: 'budgets', op: 'patch', patch: { Dining: 500 } });
    expect(stores.get('p_1').collections.budgets).toEqual({ Dining: 500, Groceries: 350 });

    // Delete one row
    stores.mutate('p_1', { collection: 'expenses', op: 'delete', id: 'ex_fixed' });
    expect((stores.get('p_1').collections.expenses as unknown[]).length).toBe(1);

    // Reload from disk in a fresh DataStores instance
    const reloaded = new DataStores(dir);
    expect(reloaded.get('p_1').rev).toBe(5);
    expect(reloaded.get('p_1').collections.budgets).toEqual({ Dining: 500, Groceries: 350 });
    expect(reloaded.promptLines('p_1')).toContain('expenses: list (1 items');
    expect(reloaded.promptLines('p_1')).toContain('budgets: object (keys: Dining, Groceries)');

    // Remove entire collection
    reloaded.mutate('p_1', { collection: 'budgets', op: 'remove' });
    expect('budgets' in reloaded.get('p_1').collections).toBe(false);
  });

  it('deduplicates offline retries by idempotencyKey', () => {
    const first = stores.mutate('p_1', {
      collection: 'expenses',
      op: 'upsert',
      items: [{ title: 'Coffee', amount: 6 }],
      idempotencyKey: 'key-abc-1',
    });
    expect(first.deduped).toBeUndefined();
    expect((first.snapshot.collections.expenses as unknown[]).length).toBe(1);

    const retry = stores.mutate('p_1', {
      collection: 'expenses',
      op: 'upsert',
      items: [{ title: 'Coffee', amount: 6 }],
      idempotencyKey: 'key-abc-1',
    });
    expect(retry.deduped).toBe(true);
    expect(retry.snapshot.rev).toBe(first.snapshot.rev);
    expect((retry.snapshot.collections.expenses as unknown[]).length).toBe(1);
  });

  it('undoes a specific collection write and caps history at MAX_HISTORY', () => {
    const created = stores.mutate('p_1', { collection: 'budgets', op: 'set', value: { Dining: 400 } });
    const updated = stores.mutate('p_1', { collection: 'budgets', op: 'patch', patch: { Dining: 550 } });
    expect((stores.get('p_1').collections.budgets as Record<string, number>).Dining).toBe(550);

    stores.undo('p_1', updated.entryId);
    expect((stores.get('p_1').collections.budgets as Record<string, number>).Dining).toBe(400);

    stores.undo('p_1', created.entryId);
    expect('budgets' in stores.get('p_1').collections).toBe(false);

    // Bounded history
    for (let i = 0; i < MAX_HISTORY + 10; i++) {
      stores.mutate('p_1', { collection: 'settings', op: 'patch', patch: { n: i } });
    }
    expect(stores.readHistory('p_1')).toHaveLength(MAX_HISTORY);
  });

  it('enforces collection naming and collection count limits, and cleans up on dropProject', () => {
    expect(() => stores.mutate('p_1', { collection: '../evil', op: 'set', value: {} })).toThrow(/Collection name/);
    for (let i = 0; i < MAX_COLLECTIONS; i++) {
      stores.mutate('p_1', { collection: `col_${i}`, op: 'set', value: { i } });
    }
    expect(() => stores.mutate('p_1', { collection: 'col_overflow', op: 'set', value: {} })).toThrow(/at most/);

    const filtered = JSON.parse(
      stores.readForAgent('p_1', { collection: 'col_0' }),
    );
    expect(filtered.value).toEqual({ i: 0 });

    stores.dropProject('p_1');
    expect(stores.get('p_1').rev).toBe(0);
    expect(fs.existsSync(path.join(dir, 'stores', 'p_1'))).toBe(false);
  });

  it('injects window.surfers.data into framedPage while preserving strict CSP', () => {
    const html = framedPage('<!doctype html><html><head><title>App</title></head><body>Hi</body></html>');
    expect(html).toContain(PAGE_POLICY);
    expect(html).toContain('window.surfers');
    expect(html).toContain("req('data.get'");
    expect(html).toContain("req('data.mutate'");
    // Results are gone; older pages that still call it get an empty list instead of an error.
    expect(html).not.toContain("req('data.results'");
    expect(html).toContain('results: function () { return Promise.resolve([]); }');
    expect(html).toContain("req('prompt'");
  });

  it('exposes the live-data routes to paired phones through PHONE_ROUTES', () => {
    const allowed = (m: string, p: string) => PHONE_ROUTES.some(([method, re]) => method === m && re.test(p));
    expect(allowed('GET', '/api/projects/p_123/data')).toBe(true);
    expect(allowed('POST', '/api/projects/p_123/data/mutate')).toBe(true);
    expect(allowed('POST', '/api/messages/m_123/undo-data')).toBe(true);
  });
});

describe('live data HTTP routes and chat undo', () => {
  let dir: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  let headers: Record<string, string>;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-data-srv-'));
    app = await startApp({
      port: 0,
      token: 'tok',
      dataDir: dir,
      engine: new FakeEngine(),
      secrets: new FileSecrets(dir),
      relay: false,
    });
    headers = { 'x-surfers-token': 'tok', 'content-type': 'application/json' };
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads, mutates, notifies the bot, and undoes live data through the API', async () => {
    const base = new URL(app.url).origin;
    const made = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Spending Bot', kind: 'bot', job: 'Track spending', folders: [] }),
    }).then((r) => r.json());
    const pid = made.id as string;

    const empty = await fetch(`${base}/api/projects/${pid}/data`, { headers }).then((r) => r.json());
    expect(empty.rev).toBe(0);
    expect(empty.collections).toEqual({});

    const mutated = await fetch(`${base}/api/projects/${pid}/data/mutate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        collection: 'expenses',
        op: 'upsert',
        items: [{ id: 'ex_1', title: 'Ramen', amount: 14.5, category: 'Dining' }],
        summary: '+1 expense · Ramen ($14.50)',
        idempotencyKey: 'phone-edit-1',
      }),
    }).then((r) => r.json());
    expect(mutated.rev).toBe(1);
    expect(mutated.collections.expenses).toHaveLength(1);

    // Bot was told via project.pending and project.dataRev bumped
    const p = app.store.project(pid);
    expect(p.dataRev).toBe(1);
    expect(p.pending.some((line) => line.includes('expenses') && line.includes('Ramen'))).toBe(true);

    // Simulate an agent write message and undo via POST /api/messages/:id/undo-data
    const out = app.orch.dataStores.mutate(pid, {
      collection: 'budgets',
      op: 'set',
      value: { Dining: 500 },
      summary: 'Dining budget → $500',
    });
    const msgId = 'm_data_test';
    app.store.data.messages.push({
      id: msgId,
      projectId: pid,
      role: 'data',
      text: '',
      dataChange: { entryId: out.entryId, collection: out.collection, summary: out.summary, rev: out.snapshot.rev },
      at: Date.now(),
    });

    const undone = await fetch(`${base}/api/messages/${msgId}/undo-data`, { method: 'POST', headers }).then((r) => r.json());
    expect('budgets' in undone.collections).toBe(false);
    expect(app.store.data.messages.find((m) => m.id === msgId)?.dataChange?.undone).toBe(true);
  });
});
