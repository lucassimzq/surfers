// A task pane keeps its old Ctx only while what it shows is the same (M01). The Apps pill and an open App's
// "Data #N" read the crew member's Apps and live store version, so those must be in the task's scope.
import { describe, expect, it } from 'vitest';
import { sameScope, taskScope } from '../src/ui/scoped-ctx';
import type { Message, Project, Snapshot, Task } from '../src/shared/types';

const project = (over: Partial<Project> = {}) => ({ id: 'p1', name: 'Ada', ...over }) as Project;
const task = { id: 't1', projectId: 'p1', status: 'working', createdAt: 1 } as Task;
const other = { id: 't2', projectId: 'p1', status: 'done', createdAt: 2 } as Task;
const app = (id: string, over: Partial<Message> = {}) =>
  ({ id, role: 'artifact', projectId: 'p1', text: 'Budget', at: 1, artifact: { app: true }, attachments: [{ name: 'a.html' }], ...over }) as unknown as Message;
const appWide = { prs: [], settings: {}, usage: {}, groups: [], threads: [] };
const snap = (projects: Project[], messages: Message[]) => ({ ...appWide, projects, tasks: [task, other], messages }) as unknown as Snapshot;

describe('task scope', () => {
  it('changes when its crew member saves App data (Data #N)', () => {
    const msgs: Message[] = [];
    const a = taskScope(snap([project({ dataRev: 1 })], msgs), 't1');
    const b = taskScope(snap([project({ dataRev: 2 })], msgs), 't1');
    expect(sameScope(a, b)).toBe(false);
  });

  it('changes when another of its crew member\'s tasks makes a new App version (the Apps pill)', () => {
    const p = [project()];
    const first = app('m1', { taskId: 't2' });
    const a = taskScope(snap(p, [first]), 't1');
    const b = taskScope(snap(p, [first, app('m2', { taskId: 't2' })]), 't1');
    expect(sameScope(a, b)).toBe(false);
  });

  it('stays the same when only the lead works', () => {
    const msgs = [app('m1')];
    const a = taskScope(snap([project({ leadBusy: false })], msgs), 't1');
    const b = taskScope(snap([project({ leadBusy: true, lastLine: 'Reading' } as Partial<Project>)], msgs), 't1');
    expect(sameScope(a, b)).toBe(true);
  });
});
