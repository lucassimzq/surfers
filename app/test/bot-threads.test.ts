import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { askedBy, botThreads, markOldQuiet, quietTurn, sentKey, threadBrief } from '../src/shared/bot-threads';
import { leadUnread } from '../src/shared/unread';
import type { Message, Task } from '../src/shared/types';

const msg = (id: string, role: Message['role'], text = '', extra: Partial<Message> = {}): Message => ({ id, projectId: 'p', role, text, at: 0, ...extra }) as Message;
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, projectId: 'p', title: id, status: 'working', ...extra }) as Task;

describe('bot chat threads', () => {
  it('hangs work under the message that asked for it', () => {
    const msgs = [msg('u1', 'user', 'hi'), msg('a1', 'assistant', 'hello'), msg('u2', 'user', 'fix it'), msg('a2', 'assistant', 'On it'), msg('c1', 'card', '', { cardTaskId: 't1' }), msg('c2', 'card', '', { cardTaskId: 't2' })];
    // t1 says where it came from; t2 is older and falls back to your message before its card.
    const out = botThreads(msgs, [task('t1', { fromMessageId: 'u1' }), task('t2')]);
    expect(out.under.get('u1')?.map((t) => t.id)).toEqual(['t1']);
    expect(out.under.get('u2')?.map((t) => t.id)).toEqual(['t2']);
    expect([...out.hidden]).toEqual(['c1', 'c2']);
  });

  it('keeps the card for work nobody in the chat asked for', () => {
    const msgs = [msg('u1', 'user', 'hi'), msg('c1', 'card', '', { cardTaskId: 'r' }), msg('c2', 'card', '', { cardTaskId: 'h' }), msg('c3', 'card', '', { cardTaskId: 'g' }), msg('c4', 'card', '', { cardTaskId: 'gone' })];
    const out = botThreads(msgs, [task('r', { routineId: 'x' }), task('h', { handedFrom: 'y' }), task('g', { fromMessageId: 'not-here' })]);
    expect(out.under.size).toBe(0);
    expect(out.hidden.size).toBe(0);
  });

  it('hangs a task the lead sent a message to under your message too, tagged', () => {
    const msgs = [
      msg('u1', 'user', 'start it'), msg('c1', 'card', '', { cardTaskId: 't1' }),
      msg('u2', 'user', 'more on that'), msg('c2', 'card', '', { cardTaskId: 't1', cardSent: 'reopened', cardFrom: 'u2' }),
      // Already under u1 (started there): no second row.
      msg('c3', 'card', '', { cardTaskId: 't1', cardSent: 'sent', cardFrom: 'u1' }),
      // No message of yours to hang under (a hand-off): keeps its card.
      msg('c4', 'card', '', { cardTaskId: 't1', cardSent: 'sent' }),
    ];
    const out = botThreads(msgs, [task('t1', { fromMessageId: 'u1' })]);
    expect(out.under.get('u1')?.map((t) => t.id)).toEqual(['t1']);
    expect(out.under.get('u2')?.map((t) => t.id)).toEqual(['t1']);
    expect(out.host.get('t1')).toBe('u1');
    expect(out.sent.get(sentKey('u2', 't1'))).toBe('reopened');
    expect(out.sent.has(sentKey('u1', 't1'))).toBe(false);
    expect([...out.hidden]).toEqual(['c1', 'c2', 'c3']);
  });

  it('finds the message a reply answered and briefs the thread with it', () => {
    const msgs = [msg('u1', 'user', 'Rename Ready to Done', { attachments: [{ id: 'f', name: 'shot.png', size: 1, mime: 'image/png' }] }), msg('a1', 'assistant', 'That touches both apps.'), msg('a2', 'assistant', 'note', { progress: true }), msg('u2', 'user', 'ok')];
    expect(askedBy(msgs, 'a1')?.id).toBe('u1');
    expect(askedBy(msgs, 'u2')?.id).toBe('u2');
    expect(askedBy(msgs, 'nope')).toBeUndefined();
    const brief = threadBrief(msgs, msgs[0]);
    expect(brief).toContain('Rename Ready to Done');
    expect(brief).toContain('shot.png');
    expect(brief).toContain('That touches both apps.');
    expect(brief).not.toContain('note');
  });
});

describe('a lead turn that only started tasks', () => {
  const under = [task('t1', { fromMessageId: 'u1' })];
  const run = msg('r', 'run');
  const card = msg('c', 'card', '', { cardTaskId: 't1' });

  it('goes quiet when it only reports', () => {
    expect(quietTurn([run, msg('n', 'assistant', 'Let me start it.', { progress: true }), card, msg('a', 'assistant', 'I started a task to mock it. It will show you the mocks in its chat.')], under)).toBe(true);
    expect(quietTurn([run, card], under)).toBe(true);
  });

  it('keeps a turn that says more or did more', () => {
    expect(quietTurn([run, card, msg('a', 'assistant', 'Started it. Should it cover the phone too?')], under)).toBe(false);
    expect(quietTurn([run, card, msg('a', 'assistant', '> [!WARNING] Heads up\n> It touches the relay.')], under)).toBe(false);
    expect(quietTurn([run, card, msg('a', 'assistant', 'Started.\n\n> [!NEXT]\n> - Add a test')], under)).toBe(false);
    expect(quietTurn([run, card, msg('f', 'artifact', 'Mock')], under)).toBe(false);
    expect(quietTurn([run, card, msg('a', 'assistant', 'Started.', { fromTask: { id: 'x', title: 'x' } })], under)).toBe(false);
  });

  it('keeps a turn whose task has a card of its own', () => {
    expect(quietTurn([run, card, msg('a', 'assistant', 'Started it.')], [task('t1', { routineId: 'r' })])).toBe(false);
    expect(quietTurn([run, card], [])).toBe(false);
  });

  it('quiets old turns once, and leaves later news and questions alone', () => {
    const at = (m: Message, t: number) => ({ ...m, at: t });
    const msgs = [
      at(msg('u1', 'user', 'mock it'), 1),
      at(msg('r1', 'run', '', { run: { endedAt: 4 } as any }), 2),
      at(msg('c1', 'card', '', { cardTaskId: 't1' }), 3),
      at(msg('a1', 'assistant', 'I started a task to mock it.'), 4),
      at(msg('n1', 'assistant', 'The mock task is ready.'), 9),
      at(msg('u2', 'user', 'plan it'), 10),
      at(msg('r2', 'run', '', { run: { endedAt: 13 } as any }), 11),
      at(msg('c2', 'card', '', { cardTaskId: 't2' }), 12),
      at(msg('a2', 'assistant', 'Started. Should it cover the phone too?'), 13),
    ];
    expect(markOldQuiet(msgs, [task('t1', { fromMessageId: 'u1' }), task('t2', { fromMessageId: 'u2' })])).toBe(2);
    expect(msgs.filter((m) => m.quiet).map((m) => m.id)).toEqual(['r1', 'a1']);
  });

  it('does not count quiet replies as unread', () => {
    const p = { id: 'p', seenAt: 0 } as any;
    const at = (m: Message) => ({ ...m, at: 5 });
    expect(leadUnread(p, [at(msg('a', 'assistant', 'I started a task.', { quiet: true }))])).toBe(0);
    expect(leadUnread(p, [at(msg('a', 'assistant', 'Here is the answer.'))])).toBe(1);
  });
});

describe('bot chat threads on the server', () => {
  let tmp: string;
  let app: Awaited<ReturnType<typeof startApp>>;
  const api = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('marks a task the lead starts with the message it answers', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it' });
    await app.orch.idle();
    const st = await api('GET', '/api/state');
    const mine = st.messages.find((m: any) => m.projectId === p.id && m.role === 'user');
    const t = st.tasks.find((x: any) => x.projectId === p.id);
    expect(t.fromMessageId).toBe(mine.id);
    // The turn is marked quiet (no unread, no ping); the chat still shows its reply with the work inside
    // (shared/crew-chat.ts). The crew's later "done" line (Message.news) is its own news, not part of the turn.
    const said = st.messages.filter((m: any) => m.projectId === p.id && !m.taskId && !m.news && (m.role === 'assistant' || m.role === 'run'));
    expect(said.length).toBeGreaterThan(0);
    expect(said.every((m: any) => m.quiet)).toBe(true);
  });

  it('keeps the lead reply when it did not start a task', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'hello there' });
    await app.orch.idle();
    const st = await api('GET', '/api/state');
    const said = st.messages.filter((m: any) => m.projectId === p.id && m.role === 'assistant');
    expect(said.length).toBe(1);
    expect(said[0].quiet).toBeUndefined();
  });

  it('starts a thread from a message once, and from a reply on the message it answered', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    const orch = app.orch as any;
    const you = orch.addMessage({ projectId: p.id, role: 'user', text: 'Can we rename Ready to Done?' });
    const reply = orch.addMessage({ projectId: p.id, role: 'assistant', text: 'That touches both apps.' });
    const t = await api('POST', `/api/messages/${reply.id}/thread`);
    expect(t.fromMessageId).toBe(you.id);
    expect(t.title).toBe('Can we rename Ready to Done');
    expect(t.brief).toContain('That touches both apps.');
    // The message has its thread now: asking again opens the same one.
    const again = await api('POST', `/api/messages/${you.id}/thread`);
    expect(again.id).toBe(t.id);
    expect(app.store.project(p.id).pending.join('\n')).toContain(t.id);
    await app.orch.idle();
  });
});
