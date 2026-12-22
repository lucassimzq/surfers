import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectUnread, rowTasksUnread, taskNew } from '../src/shared/unread';
import { pausedUntil } from '../src/shared/task-meta';
import { Store } from '../src/server/store';
import type { Message, Project, Task } from '../src/shared/types';

const msg = (id: string, role: Message['role'], at: number, extra: Partial<Message> = {}): Message => ({ id, projectId: 'p', taskId: 't', role, text: id, at, ...extra }) as Message;
const task = (extra: Partial<Task> = {}): Task => ({ id: 't', projectId: 'p', title: 't', status: 'working', seenAt: 10, updatedAt: 0, ...extra }) as Task;

describe('how much is new in a job', () => {
  it('counts each reply since you last looked once, even in several blocks, and never a progress note', () => {
    const msgs = [msg('old', 'assistant', 5), msg('u', 'user', 11), msg('a', 'assistant', 12), msg('b', 'assistant', 13), msg('u2', 'user', 14), msg('p', 'assistant', 15, { progress: true }), msg('c', 'assistant', 16)];
    expect(taskNew(task(), msgs)).toBe(2);
    expect(taskNew(task({ seenAt: 13 }), msgs)).toBe(1);
    expect(taskNew(task({ seenAt: 16 }), msgs)).toBe(0);
    // Two turns with nothing of yours between them (a background job reported back) are two replies.
    expect(taskNew(task(), [msg('a', 'assistant', 12), msg('r', 'run', 13, { run: { startedAt: 13, live: false } as never }), msg('b', 'assistant', 14)])).toBe(2);
  });

  it('waits for the turn to end before counting what it wrote in it', () => {
    const msgs = [msg('a', 'assistant', 12), msg('u', 'user', 13), msg('r', 'run', 14, { run: { startedAt: 14, live: true } as never }), msg('b', 'assistant', 15)];
    expect(taskNew(task({ busy: true }), msgs)).toBe(1);
    expect(taskNew(task({ busy: false }), msgs)).toBe(2);
  });

  it('counts an open form, and a question or Ready mark that no reply told', () => {
    expect(taskNew(task(), [msg('f', 'form', 12, { form: { status: 'open' } as never })])).toBe(1);
    expect(taskNew(task(), [msg('f', 'form', 12, { form: { status: 'answered' } as never })])).toBe(0);
    expect(taskNew(task({ status: 'needs', updatedAt: 20 }), [])).toBe(1);
    expect(taskNew(task({ status: 'ready', readyAt: 20 }), [])).toBe(1);
    // The reply that made it Ready is the same news: one, not two.
    expect(taskNew(task({ status: 'ready', readyAt: 20 }), [msg('a', 'assistant', 19)])).toBe(1);
    expect(taskNew(task({ status: 'ready', readyAt: 20, seenAt: 21 }), [msg('a', 'assistant', 19)])).toBe(0);
  });

  it('says nothing for a resolved job, a quiet routine run, or one you never opened', () => {
    const msgs = [msg('a', 'assistant', 12)];
    expect(taskNew(task({ status: 'done' }), msgs)).toBe(0);
    expect(taskNew(task({ quiet: true }), msgs)).toBe(0);
    expect(taskNew(task({ seenAt: undefined }), msgs)).toBe(0);
  });

  it('adds up on the project, for a crew with a repo only', () => {
    const folders = [{ path: '/r', name: 'r', isGit: true, host: 'none' }];
    const p = { id: 'p', seenAt: 100, folders } as never as Project;
    const tasks = [task(), task({ id: 't2' }), task({ id: 'th', threadId: 'g' })];
    const messages = [msg('a', 'assistant', 12), msg('b', 'assistant', 12, { taskId: 't2' }), msg('u', 'user', 13, { taskId: 't2' }), msg('c', 'assistant', 14, { taskId: 't2' }), msg('d', 'assistant', 12, { taskId: 'th' })];
    expect(projectUnread(p, { tasks, messages })).toBe(3);
    expect(rowTasksUnread({ ...p, folders: [] }, tasks, () => 5)).toBe(0);
  });

  it('starts counting from now on for jobs from before, but keeps a Ready mark you have not seen', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-unread-'));
    let s = new Store(dir);
    const at = Date.now() - 60_000;
    s.data.tasks.push(task({ id: 'read', status: 'needs', seenAt: at - 5000, updatedAt: at, steps: [], worktrees: [] }), task({ id: 'new', status: 'ready', readyAt: at, seenAt: at - 5000, updatedAt: at, steps: [], worktrees: [] }));
    s.data.migrated = (s.data.migrated || []).filter((x) => x !== 'job-counts');
    s.saveNow();
    s.close();
    s = new Store(dir);
    const find = (id: string) => s.data.tasks.find((t) => t.id === id)!;
    expect(taskNew(find('read'), [])).toBe(0);
    expect(taskNew(find('new'), [])).toBe(1);
    s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('a job that waits for its plan', () => {
  it('is paused only while it waits, until its own AI is back', () => {
    const usage = { antigravity: { limitedUntil: 500 } } as never;
    const t = task({ agent: 'antigravity', line: 'Paused by your Antigravity limit. Picks up at 23:05.' });
    expect(pausedUntil(t, usage, 100)).toBe(500);
    expect(pausedUntil(t, usage, 600)).toBeUndefined();
    expect(pausedUntil({ ...t, agent: 'codex' }, usage, 100)).toBeUndefined();
    expect(pausedUntil({ ...t, line: 'Edited views.tsx.' }, usage, 100)).toBeUndefined();
    expect(pausedUntil({ ...t, status: 'needs' }, usage, 100)).toBeUndefined();
  });
});
