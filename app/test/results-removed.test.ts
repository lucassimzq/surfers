import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../src/server/store';

describe('Results removed', () => {
  it('drops old saved lists, items and "Saved 10 to Jobs" cards when the state loads', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-results-'));
    const state = {
      projects: [],
      messages: [
        { id: 'a', projectId: 'p', role: 'assistant', text: 'Found 10 jobs.', at: 1 },
        { id: 's', projectId: 'p', role: 'saved', text: '', at: 2, saved: { listId: 'l', added: 10, updated: 0, titles: [] } },
      ],
      lists: [{ id: 'l', projectId: 'p', name: 'Jobs', key: 'link', columns: [], statuses: ['New'], createdAt: 0, updatedAt: 0 }],
      items: [{ id: 'i', listId: 'l', projectId: 'p', title: 'Role', fields: {}, status: 'New', unseen: true, addedAt: 0, updatedAt: 0 }],
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
    const s = new Store(dir);
    const d = s.data as unknown as Record<string, unknown>;
    expect(d.lists).toBeUndefined();
    expect(d.items).toBeUndefined();
    expect(s.data.messages.map((m) => m.id)).toEqual(['a']);
  });
});
