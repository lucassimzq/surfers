import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHANGED_MAX, Store, capChanged } from '../src/server/store';

/*
 * History nobody is shown leaves the state: a resolved task's step list (its runs hold every step) and file lists
 * past CHANGED_MAX names, once, when the app starts.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const names = (n: number) => Array.from({ length: n }, (_, i) => `src/file-${i}.ts`);
const task = (id: string, status: string, o: object = {}) => ({ id, projectId: 'p', title: id, brief: '', model: 'm', effort: 'medium', status, busy: false, line: '', steps: ['Read a.ts', 'Edited b.ts'], branch: 'b', dir: '/x', folders: [], worktrees: [{ path: '/x/a', folderPath: '/a', folderName: 'a', changed: names(400) }], allowShell: false, createdAt: 1, updatedAt: 1, ...o });
const run = (taskId: string) => ({ id: 'm_' + taskId, projectId: 'p', taskId, role: 'run', text: '', at: 1, run: { live: false, startedAt: 1, phases: [] } });

describe('trimming history', () => {
  it('caps a file list, with no count nobody reads (review)', () => {
    const w: { changed?: string[] } = {};
    capChanged(w, names(CHANGED_MAX + 5));
    expect(w).toEqual({ changed: names(CHANGED_MAX) });
    capChanged(w, names(3));
    expect(w).toEqual({ changed: names(3) });
  });

  it('trims resolved tasks once, and leaves open ones and ones without runs alone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-trim-'));
    dirs.push(dir);
    const state = {
      projects: [],
      tasks: [task('t_done', 'done'), task('t_old', 'done'), task('t_ready', 'ready')],
      messages: [run('t_done'), run('t_ready')],
      prs: [],
      notes: [],
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
    let s = new Store(dir);
    const byId = (id: string) => s.data.tasks.find((t) => t.id === id)!;
    expect(byId('t_done').steps).toEqual([]);
    expect(byId('t_done').worktrees[0].changed).toHaveLength(CHANGED_MAX);
    expect(byId('t_done').worktrees[0]).not.toHaveProperty('changedMore');
    // Made before runs: its steps are all it shows, so they stay.
    expect(byId('t_old').steps).toEqual(['Read a.ts', 'Edited b.ts']);
    // Not resolved: untouched.
    expect(byId('t_ready').steps).toHaveLength(2);
    expect(byId('t_ready').worktrees[0].changed).toHaveLength(400);
    expect(s.data.migrated).toContain('trim-resolved');
    s.close();
    // Once only: a later start changes nothing, even for a task resolved since.
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    saved.tasks.find((t: { id: string }) => t.id === 't_ready').status = 'done';
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(saved));
    s = new Store(dir);
    expect(byId('t_ready').steps).toHaveLength(2);
    expect(s.data.migrated!.filter((m) => m === 'trim-resolved')).toHaveLength(1);
    s.close();
  });
});
