import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeEngine } from '../src/server/engine';
import { startApp } from '../src/server/main';
import { FileSecrets } from '../src/server/secrets';
import { Store } from '../src/server/store';
import { ARCHIVE_AGE_MS, COMPACT_RUN_AGE_MS, archiveColdTasks, compactOldRuns, deleteTaskArchive, fileOlderNotes, pruneDoneTasks, restoreArchivedTask } from '../src/server/state-compact';
import { MemoryLibrary } from '../src/server/memory';
import { crewRules } from '../src/server/prompts';
import type { Message, Snapshot, Task } from '../src/shared/types';

function makeTask(id: string, over: Partial<Task> = {}): Task {
  const now = Date.now();
  return {
    id,
    projectId: 'p1',
    title: 'Task ' + id,
    brief: 'Do work',
    model: '',
    effort: 'medium',
    status: 'done',
    steps: [],
    dir: '/tmp/' + id,
    worktrees: [],
    allowShell: false,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

describe('state compaction & lazy archival', () => {
  const dirs: string[] = [];
  const mkDir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-compact-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('compacts finished runs older than 7 days while preserving stepCount, tokens, and recent or live runs', () => {
    const now = Date.now();
    const oldAt = now - COMPACT_RUN_AGE_MS - 60_000;
    const recentAt = now - 60_000;
    const data: Snapshot = {
      projects: [],
      tasks: [],
      prs: [],
      notes: [],
      messages: [
        {
          id: 'm_old',
          projectId: 'p1',
          taskId: 't1',
          role: 'run',
          text: '',
          at: oldAt,
          run: {
            startedAt: oldAt - 5000,
            endedAt: oldAt,
            live: false,
            tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 },
            phases: [{ title: 'Inspect', state: 'done', steps: ['Read a.ts', 'Read b.ts'], thinking: 'long thought', startedAt: oldAt - 5000, endedAt: oldAt }],
          },
        },
        {
          id: 'm_recent',
          projectId: 'p1',
          taskId: 't2',
          role: 'run',
          text: '',
          at: recentAt,
          run: {
            startedAt: recentAt - 1000,
            endedAt: recentAt,
            live: false,
            phases: [{ title: 'Build', state: 'done', steps: ['Edit c.ts'] }],
          },
        },
        {
          id: 'm_live',
          projectId: 'p1',
          taskId: 't3',
          role: 'run',
          text: '',
          at: oldAt,
          run: {
            startedAt: oldAt,
            live: true,
            phases: [{ title: 'Running', state: 'live', steps: ['Still going'] }],
          },
        },
      ],
    };

    expect(compactOldRuns(data, now)).toBe(1);
    expect(data.messages[0].run!.phases[0]).toMatchObject({ title: 'Inspect', state: 'done', steps: [], stepCount: 2 });
    expect(data.messages[0].run!.phases[0].thinking).toBeUndefined();
    expect(data.messages[0].run!.tokens?.input).toBe(100);
    // Recent and live runs are untouched.
    expect(data.messages[1].run!.phases[0].steps).toEqual(['Edit c.ts']);
    expect(data.messages[2].run!.phases[0].steps).toEqual(['Still going']);
    // Idempotent.
    expect(compactOldRuns(data, now)).toBe(0);
  });

  it('prunes stale worktree changed lists and setup output only on finished Done tasks', () => {
    const data: Snapshot = {
      projects: [],
      messages: [],
      prs: [],
      notes: [],
      tasks: [
        makeTask('t_done', {
          status: 'done',
          worktrees: [
            { folderName: 'repo', folderPath: '/r', path: '/wt', branch: 'b', removed: true, changed: ['a.ts', 'b.ts'] },
            { folderName: 'keep', folderPath: '/k', path: '/wtk', branch: 'b', changed: ['live.ts'] },
          ],
          setup: [{ folderName: 'repo', command: 'npm ci', ok: true, output: 'installed 500 packages...' }],
        }),
        makeTask('t_ready', {
          status: 'ready',
          worktrees: [{ folderName: 'repo', folderPath: '/r', path: '/wt2', branch: 'b2', removed: true, changed: ['x.ts'] }],
          setup: [{ folderName: 'repo', command: 'npm ci', ok: true, output: 'keep me' }],
        }),
      ],
    };

    expect(pruneDoneTasks(data)).toBe(1);
    expect(data.tasks[0].worktrees[0].changed).toBeUndefined();
    expect(data.tasks[0].worktrees[1].changed).toEqual(['live.ts']);
    expect(data.tasks[0].setup![0].output).toBeUndefined();
    expect(data.tasks[1].worktrees[0].changed).toEqual(['x.ts']);
    expect(data.tasks[1].setup![0].output).toBe('keep me');
  });

  it('archives >14d non-thread Done task messages while keeping bot Apps hot, restores on demand, and cleans up on delete', () => {
    const dir = mkDir();
    const now = Date.now();
    const oldAt = now - ARCHIVE_AGE_MS - 3600_000;
    const oldMsgs: Message[] = [
      { id: 'm1', projectId: 'p1', taskId: 't_old', role: 'user', text: 'do work', at: oldAt - 2000 },
      { id: 'm2', projectId: 'p1', taskId: 't_old', role: 'assistant', text: 'all done', at: oldAt - 1000 },
      { id: 'm_app', projectId: 'p1', taskId: 't_old', role: 'artifact', text: 'Tracker App', at: oldAt - 500, artifact: { kind: 'html', app: true, icon: '📊' } as any },
      { id: 'm_thread', projectId: 'p1', taskId: 't_thread', role: 'assistant', text: 'in thread', at: oldAt - 500 },
      { id: 'm_fresh', projectId: 'p1', taskId: 't_fresh', role: 'assistant', text: 'recent', at: now - 1000 },
    ];
    const data: Snapshot = {
      projects: [],
      prs: [],
      notes: [],
      tasks: [
        makeTask('t_old', { status: 'done', updatedAt: oldAt }),
        makeTask('t_thread', { status: 'done', updatedAt: oldAt, threadId: 'th_1' }),
        makeTask('t_fresh', { status: 'done', updatedAt: now - 1000 }),
      ],
      messages: [...oldMsgs],
    };

    expect(archiveColdTasks(dir, data, now)).toBe(1);
    expect(data.tasks[0].archived).toBe(true);
    expect(data.tasks[1].archived).toBeUndefined();
    expect(data.tasks[2].archived).toBeUndefined();
    // Archived messages moved out of hot state; bot App, thread task, and fresh task stay hot.
    expect(data.messages.map((m) => m.id)).toEqual(['m_app', 'm_thread', 'm_fresh']);
    expect(fs.existsSync(path.join(dir, 'archive', 't_old.json'))).toBe(true);

    // Restoring puts messages back in chronological order and deletes the archive file.
    expect(restoreArchivedTask(dir, data, 't_old')).toBe(true);
    expect(data.tasks[0].archived).toBeUndefined();
    expect(data.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm_app', 'm_thread', 'm_fresh']);
    expect(fs.existsSync(path.join(dir, 'archive', 't_old.json'))).toBe(false);

    // Re-archive and test deleteTaskArchive cleanup.
    expect(archiveColdTasks(dir, data, now)).toBe(1);
    expect(fs.existsSync(path.join(dir, 'archive', 't_old.json'))).toBe(true);
    deleteTaskArchive(dir, 't_old');
    expect(fs.existsSync(path.join(dir, 'archive', 't_old.json'))).toBe(false);
  });

  it('Store compacts & archives cold data automatically on startup and restores on restoreArchived()', () => {
    const dir = mkDir();
    const now = Date.now();
    const oldAt = now - ARCHIVE_AGE_MS - 3600_000;
    const initial: Snapshot = {
      projects: [{ id: 'p1', name: 'P', folders: [], agent: 'claude', model: '', effort: 'medium', createdAt: oldAt } as any],
      tasks: [makeTask('t_cold', { status: 'done', updatedAt: oldAt, seenAt: oldAt })],
      messages: [
        { id: 'm1', projectId: 'p1', taskId: 't_cold', role: 'assistant', text: 'archived reply', at: oldAt },
      ],
      prs: [],
      notes: [],
      migrated: ['job-counts'],
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(initial));

    const store = new Store(dir);
    expect(store.task('t_cold').archived).toBe(true);
    expect(store.data.messages.some((m) => m.id === 'm1')).toBe(false);
    expect(store.restoreArchived('t_cold')).toBe(true);
    expect(store.task('t_cold').archived).toBeUndefined();
    expect(store.data.messages.some((m) => m.id === 'm1')).toBe(true);
    store.close();
  });

  it('does the same once a day while it runs, telling the window, and opening a task brings its chat back for two weeks', async () => {
    const dir = mkDir();
    const now = Date.now();
    const app = await startApp({ dataDir: dir, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(dir), token: 'tok', noMcpCheck: true });
    try {
      const { store, orch } = app;
      const p = await orch.createProject({ name: 'P' });
      const oldAt = now - ARCHIVE_AGE_MS - 3600_000;
      const say = (id: string, taskId: string, at: number): Message => ({ id, projectId: p.id, taskId, role: 'assistant', text: 'reply ' + id, at });
      store.data.tasks.push(makeTask('t_cold', { projectId: p.id, updatedAt: oldAt, seenAt: oldAt }), makeTask('t_now', { projectId: p.id, status: 'ready', updatedAt: oldAt }));
      store.data.messages.push(say('m1', 't_cold', oldAt), say('m2', 't_now', oldAt), {
        id: 'm_run', projectId: p.id, taskId: 't_now', role: 'run', text: '', at: oldAt,
        run: { startedAt: oldAt, endedAt: oldAt, live: false, phases: [{ title: 'Look', state: 'done', steps: ['Read a.ts'] }] },
      });
      store.changed();
      // A window that has everything so far.
      const get = async (path: string, init?: RequestInit) => (await fetch(`http://127.0.0.1:${app.port}${path}`, { ...init, headers: { 'x-surfers-token': 'tok' } })).json();
      const first = await get('/api/state/window');
      expect(first.state.messages.map((m: Message) => m.id)).toEqual(expect.arrayContaining(['m1', 'm2', 'm_run']));

      await orch.tidyDaily();
      expect(store.task('t_cold').archived).toBe(true);
      expect(store.data.messages.find((m) => m.id === 'm_run')!.run!.phases[0]).toMatchObject({ steps: [], stepCount: 1 });
      const next = await get('/api/state/window?since=' + encodeURIComponent(first.cursor));
      expect(next.collections.messages.remove).toEqual(['m1']);

      // You open it (the window asks on any archived task): its chat is back, and the next days leave it.
      await get('/api/tasks/t_cold/seen', { method: 'POST' });
      expect(store.task('t_cold').archived).toBeUndefined();
      expect(store.data.messages.some((m) => m.id === 'm1')).toBe(true);
      const seq = store.seq;
      await orch.tidyDaily();
      expect(store.task('t_cold').archived).toBeUndefined();
      // Nothing to tidy: nobody is told of a change.
      expect(store.seq).toBe(seq);
    } finally {
      await app.close();
    }
  });

  it('migrates large piles of pre-library unsorted notes (>10) into older-notes.md, deduplicating repeats, while keeping small sets untouched', () => {
    const now = Date.now();
    const notes = [
      ...Array.from({ length: 12 }, (_, i) => ({ id: `n_${i}`, projectId: 'p1', text: i === 11 ? 'Note 0.' : `Note ${i}`, source: 'old', status: 'kept' as const, at: now + i })),
      { id: 'n_small', projectId: 'p2', text: 'Only one note', source: 'old', status: 'kept' as const, at: now },
    ];
    const data: Snapshot = { projects: [], tasks: [], messages: [], prs: [], notes };
    expect(fileOlderNotes(data)).toBe(12);
    // p1's 12 notes (1 duplicate of Note 0) moved into older-notes.md (11 kept, 1 dupe dropped).
    const file = data.memoryFiles!.find((f) => f.projectId === 'p1' && f.path === 'older-notes.md');
    expect(file).toBeTruthy();
    const p1Notes = data.notes.filter((n) => n.projectId === 'p1');
    expect(p1Notes).toHaveLength(11);
    expect(p1Notes.every((n) => n.fileId === file!.id)).toBe(true);
    // p2's single unsorted note is untouched.
    expect(data.notes.find((n) => n.id === 'n_small')?.fileId).toBeUndefined();
  });

  it('caps inline unsorted notes in MemoryLibrary.prompt and keeps crewRules to one short line per bot', () => {
    const now = Date.now();
    const data: Snapshot = {
      projects: [],
      tasks: [],
      messages: [],
      prs: [],
      notes: Array.from({ length: 15 }, (_, i) => ({ id: `n_${i}`, projectId: 'p1', text: `Fact ${i}`, source: 'old', status: 'kept' as const, at: now + i })),
    };
    const mem = new MemoryLibrary(() => data, () => {});
    const p = mem.prompt('p1');
    expect(p).toContain('Fact 14');
    expect(p).not.toContain('Fact 0\n');
    expect(p).toContain('5 more older notes omitted');

    const self = { id: 'p1', name: 'Dev', folders: [] } as any;
    const verbose = { id: 'p2', name: 'Helper', folders: [], job: 'Line one\nLine two ' + 'x'.repeat(140) } as any;
    const rules = crewRules(self, [self, verbose]);
    const line = rules.split('\n').find((l) => l.startsWith('- Helper:'))!;
    expect(line.length).toBeLessThanOrEqual(115);
    expect(line).toContain('…');
  });
});
