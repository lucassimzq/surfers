import { afterEach, describe, expect, it } from 'vitest';
import type { Message, Snapshot, Thread } from '../src/shared/types';
import { SEND_STALE_MS, clearPendingSends, pendingIn, sendShown, settleSends, withPending, yoursIn } from '../src/ui/pending-send';

type Snap = Pick<Snapshot, 'messages' | 'threads'>;
const user = (id: string, o: Partial<Message> = {}): Message => ({ id, projectId: 'p1', role: 'user', text: id, at: 1, ...o }) as Message;
const snap = (messages: Message[], threads: Thread[] = []): Snap => ({ messages, threads });
const texts = (chat: string) => pendingIn(chat).map((p) => p.text);

afterEach(clearPendingSends);

describe('your message shows while it is sent', () => {
  it('counts your messages per chat, and posts as threads in a group', () => {
    const s = snap([user('a'), user('b', { taskId: 't1' }), { ...user('c'), role: 'assistant' } as Message], [{ id: 'th1', groupId: 'g1' } as Thread]);
    expect(yoursIn(s, 'lead:p1')).toBe(1);
    expect(yoursIn(s, 'task:t1')).toBe(1);
    expect(yoursIn(s, 'group:g1')).toBe(1);
  });

  it('shows at once and stays until a snapshot has the saved copy, then goes', async () => {
    const before = snap([user('a')]);
    const sent = sendShown(before, 'lead:p1', 'hello', undefined, async () => true);
    expect(texts('lead:p1')).toEqual(['hello']);
    expect(withPending(before.messages, pendingIn('lead:p1'), 'p1').map((m) => m.text)).toEqual(['a', 'hello']);
    await sent;
    settleSends(before);
    expect(texts('lead:p1')).toEqual(['hello']);
    settleSends(snap([user('a'), user('hello, reworded by the server')]));
    expect(texts('lead:p1')).toEqual([]);
  });

  it('goes at once when the send fails, so the box can have the draft back', async () => {
    await sendShown(snap([]), 'task:t1', 'x', undefined, async () => false);
    expect(texts('task:t1')).toEqual([]);
    await expect(sendShown(snap([]), 'task:t1', 'y', undefined, () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(texts('task:t1')).toEqual([]);
  });

  it('two quick sends wait for two saved copies', async () => {
    const s0 = snap([]);
    await sendShown(s0, 'thread:th1', 'one', undefined, async () => true);
    await sendShown(s0, 'thread:th1', 'two', undefined, async () => true);
    settleSends(snap([user('one', { threadId: 'th1' })]));
    expect(texts('thread:th1')).toEqual(['two']);
  });

  it('a group post goes once its thread is there', async () => {
    await sendShown(snap([]), 'group:g1', 'plan the launch', undefined, async () => ({ id: 'th9' }));
    settleSends(snap([], [{ id: 'th9', groupId: 'g1' } as Thread]));
    expect(texts('group:g1')).toEqual([]);
  });

  it('goes once it is in the queue instead (the crew member was busy after all)', async () => {
    await sendShown(snap([]), 'lead:p1', 'and the footer', undefined, async () => true);
    settleSends({ ...snap([]), queued: [{ id: 'q1', projectId: 'p1', text: 'and the footer', kind: 'next', createdAt: Date.now() }] } as never);
    expect(texts('lead:p1')).toEqual([]);
  });

  it('gives up on one that never shows up', async () => {
    await sendShown(snap([]), 'lead:p2', 'queued after all', undefined, async () => true);
    settleSends(snap([]), Date.now() + SEND_STALE_MS + 1);
    expect(texts('lead:p2')).toEqual([]);
  });
});
