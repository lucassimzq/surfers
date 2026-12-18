import { describe, expect, it } from 'vitest';
import type { Message } from '../src/shared/types';
import { appMessages, leadMessages, msgIndex, taskMessages, threadMsgs } from '../src/ui/msg-index';

const msg = (id: string, o: Partial<Message> = {}): Message => ({ id, projectId: 'p1', role: 'assistant', text: id, at: 1, ...o }) as Message;

describe('message index', () => {
  const all = [
    msg('a'),
    msg('b', { taskId: 't1' }),
    msg('c', { projectId: 'p2' }),
    msg('d', { taskId: 't1', threadId: 'th1' }),
    msg('e'),
    msg('f', { threadId: 'th1', projectId: 'g1' }),
  ];

  it('gives each chat its messages in stored order, the same as filtering them all', () => {
    expect(leadMessages(all, 'p1').map((m) => m.id)).toEqual(all.filter((m) => m.projectId === 'p1' && !m.taskId).map((m) => m.id));
    expect(taskMessages(all, 't1').map((m) => m.id)).toEqual(['b', 'd']);
    expect(threadMsgs(all, 'th1').map((m) => m.id)).toEqual(['d', 'f']);
    expect(leadMessages(all, 'nobody')).toEqual([]);
  });

  it('builds once per snapshot and again for a new one', () => {
    expect(msgIndex(all)).toBe(msgIndex(all));
    const next = [...all, msg('g', { taskId: 't1' })];
    expect(msgIndex(next)).not.toBe(msgIndex(all));
    expect(taskMessages(next, 't1').map((m) => m.id)).toEqual(['b', 'd', 'g']);
  });

  it('keeps the same list for a chat whose messages did not change (M01)', () => {
    const before = msgIndex(all);
    const next = [...all.slice(0, 4), msg('e', { text: 'edited' }), all[5]];
    const after = msgIndex(next);
    expect(after.task.get('t1')).toBe(before.task.get('t1'));
    expect(after.thread.get('th1')).toBe(before.thread.get('th1'));
    expect(after.lead.get('p2')).toBe(before.lead.get('p2'));
    expect(after.lead.get('p1')).not.toBe(before.lead.get('p1'));
    expect(leadMessages(next, 'p1').map((m) => m.text)).toEqual(['a', 'edited']);
  });

  it('indexes App artifact messages once per snapshot and preserves identity across non-App edits', () => {
    const appMsg = msg('app1', { role: 'artifact', artifact: { file: 'a.html', format: 'html', app: true } as any });
    const withApp = [...all, appMsg];
    expect(appMessages(withApp)).toEqual([appMsg]);
    const next = [...withApp, msg('h')];
    expect(appMessages(next)).toBe(appMessages(withApp));
  });
});
