import { describe, expect, it } from 'vitest';
import { artifactLayout, chatArtifacts } from '../src/shared/chat-artifacts';
import type { Message } from '../src/shared/types';

const art = (id: string, title: string, at: number, extra: Partial<Message> = {}): Message =>
  ({ id, projectId: 'p', role: 'artifact', text: title, at, attachments: [{ id: 'f' + id, name: 'x.html', size: 1, type: 'text/html' }], artifact: {}, ...extra }) as Message;

describe('chatArtifacts', () => {
  it('lists each artifact once, newest first, at its newest version', () => {
    const msgs: Message[] = [
      art('a1', 'Mock', 1),
      { id: 'r', projectId: 'p', role: 'assistant', text: 'Here.', at: 2 } as Message,
      art('b1', 'Plan', 3),
      art('a2', 'Mock', 4),
    ];
    const list = chatArtifacts(msgs);
    expect(list.map((x) => [x.m.id, x.version])).toEqual([['a2', 2], ['b1', 1]]);
  });
  it('sorts ascending (oldest first, latest at bottom) when requested', () => {
    const msgs: Message[] = [
      art('a1', 'Mock', 1),
      art('b1', 'Plan', 3),
      art('a2', 'Mock', 4),
    ];
    const list = chatArtifacts(msgs, 'asc');
    expect(list.map((x) => [x.m.id, x.version])).toEqual([['b1', 1], ['a2', 2]]);
  });
  it('is empty without artifacts and skips ones with no file', () => {
    expect(chatArtifacts([{ id: 'r', projectId: 'p', role: 'assistant', text: 'Hi', at: 1 } as Message])).toEqual([]);
    expect(chatArtifacts([art('a', 'Mock', 1, { attachments: [] })])).toEqual([]);
  });
});

const msg = (id: string, role: Message['role'], at: number): Message => ({ id, projectId: 'p', role, text: id, at }) as Message;

describe('artifactLayout', () => {
  it('moves an artifact made mid-turn after the turn\'s last reply, and leaves the stored order alone', () => {
    const msgs = [msg('u1', 'user', 1), msg('r1', 'assistant', 2), art('a1', 'Mock', 3), msg('r2', 'assistant', 4), msg('run', 'run', 5), msg('r3', 'assistant', 6), msg('u2', 'user', 7), msg('r4', 'assistant', 8)];
    const ids = msgs.map((m) => m.id);
    expect(artifactLayout(msgs).order.map((m) => m.id)).toEqual(['u1', 'r1', 'r2', 'run', 'r3', 'a1', 'u2', 'r4']);
    expect(msgs.map((m) => m.id)).toEqual(ids);
  });
  it('keeps an artifact in place when no reply follows it yet', () => {
    const msgs = [msg('u1', 'user', 1), art('a1', 'Mock', 2), msg('run', 'run', 3)];
    expect(artifactLayout(msgs).order.map((m) => m.id)).toEqual(['u1', 'a1', 'run']);
  });
  it('treats a second steps block as a new turn', () => {
    const msgs = [msg('run1', 'run', 1), art('a1', 'Mock', 2), msg('r1', 'assistant', 3), msg('run2', 'run', 4), msg('r2', 'assistant', 5)];
    expect(artifactLayout(msgs).order.map((m) => m.id)).toEqual(['run1', 'r1', 'a1', 'run2', 'r2']);
  });
  it('counts versions, marks older ones, and hides an older one updated in the same turn', () => {
    const msgs = [msg('u1', 'user', 1), art('a1', 'Mock', 2), msg('r1', 'assistant', 3), msg('u2', 'user', 4), art('a2', 'Mock', 5), art('a3', 'Mock', 6), msg('r2', 'assistant', 7)];
    const l = artifactLayout(msgs);
    expect([...l.version]).toEqual([['a1', 1], ['a2', 2], ['a3', 3]]);
    expect([...l.older]).toEqual(['a1', 'a2']);
    expect([...l.hidden]).toEqual(['a2']);
    expect(l.order.map((m) => m.id)).toEqual(['u1', 'r1', 'a1', 'u2', 'r2', 'a2', 'a3']);
  });
});
