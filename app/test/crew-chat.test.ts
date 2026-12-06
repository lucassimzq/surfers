import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { botThreads } from '../src/shared/bot-threads';
import { crewChat, crewHeads, digestLine, hushed, stillAsks, stripBlocks } from '../src/shared/crew-chat';
import { leadUnread } from '../src/shared/unread';
import type { Message, Task } from '../src/shared/types';

const msg = (id: string, role: Message['role'], text = '', extra: Partial<Message> = {}): Message => ({ id, projectId: 'p', role, text, at: 0, ...extra }) as Message;
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, projectId: 'p', title: id, status: 'working', ...extra }) as Task;
const layout = (msgs: Message[], tasks: Task[], dayOf?: (at: number) => string) => crewChat(msgs, tasks, botThreads(msgs, tasks), dayOf);

describe('a crew chat that talks like a friend', () => {
  it('puts the work in the reply that answered you, not under your message', () => {
    const msgs = [msg('u1', 'user', 'apply to these'), msg('r1', 'run'), msg('c1', 'card', '', { cardTaskId: 't1' }), msg('a1', 'assistant', 'On it, applying to all 9.', { quiet: true })];
    const out = layout(msgs, [task('t1', { fromMessageId: 'u1' })]);
    expect(out.rows.get('a1')?.map((t) => t.id)).toEqual(['t1']);
    expect(out.loose.size).toBe(0);
  });

  it('gives work with no reply a bubble of its own after your message', () => {
    const msgs = [msg('u1', 'user', 'go'), msg('c1', 'card', '', { cardTaskId: 't1' }), msg('u2', 'user', 'and this'), msg('a2', 'assistant', 'Sure.')];
    const out = layout(msgs, [task('t1', { fromMessageId: 'u1' })]);
    expect(out.loose.get('u1')?.map((t) => t.id)).toEqual(['t1']);
    expect(out.rows.size).toBe(0);
  });

  it('does not count news or a reply to a task request as the reply to you', () => {
    const msgs = [msg('u1', 'user', 'go'), msg('c1', 'card', '', { cardTaskId: 't1' }), msg('n1', 'assistant', 'Done.', { news: { kind: 'done' }, fromTask: { id: 't1', title: 't1' } })];
    expect(layout(msgs, [task('t1', { fromMessageId: 'u1' })]).loose.has('u1')).toBe(true);
  });

  it('folds quiet routine runs into one digest a day, where the last one is', () => {
    const day = (at: number) => (at < 100 ? 'mon' : 'tue');
    const msgs = [msg('c1', 'card', '', { cardTaskId: 'q1', at: 10 }), msg('c2', 'card', '', { cardTaskId: 'news', at: 20 }), msg('c3', 'card', '', { cardTaskId: 'q2', at: 30 }), msg('c4', 'card', '', { cardTaskId: 'q3', at: 200 })];
    const tasks = [task('q1', { routineId: 'r', quiet: true, status: 'done' }), task('news', { routineId: 'r', status: 'done' }), task('q2', { routineId: 'r', quiet: true, status: 'done' }), task('q3', { routineId: 'r', quiet: true, status: 'done' })];
    const out = layout(msgs, tasks, day);
    expect([...out.folded]).toEqual(['c1', 'c3', 'c4']);
    expect(out.digest.get('c3')?.map((t) => t.id)).toEqual(['q1', 'q2']);
    expect(out.digest.get('c4')?.map((t) => t.id)).toEqual(['q3']);
    // A run that found something speaks for itself.
    expect(out.folded.has('c2')).toBe(false);
  });

  it('keeps an ask live only while its task still waits on that question', () => {
    const ask = msg('n1', 'assistant', 'Keep them?', { news: { kind: 'ask', ask: 'q1' }, fromTask: { id: 't1', title: 't1' } });
    expect(stillAsks(ask, task('t1', { status: 'needs', question: { id: 'q1', kind: 'question', text: '', options: [] } }))).toBe(true);
    expect(stillAsks(ask, task('t1', { status: 'needs', question: { id: 'q2', kind: 'question', text: '', options: [] } }))).toBe(false);
    expect(stillAsks(ask, task('t1', { status: 'working' }))).toBe(false);
    const pick = msg('n2', 'assistant', 'Which one?', { news: { kind: 'ask', ask: 'pick' }, fromTask: { id: 't1', title: 't1' } });
    expect(stillAsks(pick, task('t1', { status: 'needs' }))).toBe(true);
    // Only the newest ask of a task can be live.
    const out = layout([msg('u1', 'user'), ask, pick], [task('t1', { status: 'needs', fromMessageId: 'u1' })]);
    expect(out.asking.get('t1')).toBe('n2');
  });

  it('shows the face on the first thing the crew says after you or after a break', () => {
    const msgs = [msg('u1', 'user'), msg('r1', 'run'), msg('a1', 'assistant', 'one'), msg('a2', 'assistant', 'two'), msg('m1', 'memory'), msg('a3', 'assistant', 'three'), msg('u2', 'user'), msg('c1', 'card', '', { cardTaskId: 't1' }), msg('a4', 'assistant', 'later')];
    const tasks = [task('t1', { fromMessageId: 'u2' })];
    const threads = botThreads(msgs, tasks);
    const crew = crewChat(msgs, tasks, threads);
    const heads = crewHeads(msgs, crew, tasks, threads.hidden, (m) => m.id === 'a3');
    expect([...heads]).toEqual(['a1', 'a3', 'a4']);
  });

  it('keeps a quiet turn reply but not its run row or notes', () => {
    expect(hushed(msg('a', 'assistant', 'On it', { quiet: true }))).toBe(false);
    expect(hushed(msg('r', 'run', '', { quiet: true }))).toBe(true);
    expect(hushed(msg('n', 'assistant', 'Now…', { quiet: true, progress: true }))).toBe(true);
  });

  it('says a digest like a friend would', () => {
    const name = () => 'Daily email check';
    expect(digestLine([task('a', { routineId: 'r' })], name)).toBe('Daily email check: nothing new.');
    expect(digestLine([task('a', { routineId: 'r' }), task('b', { routineId: 'r' })], name)).toBe('Daily email check ran 2 times, nothing new.');
    expect(digestLine([task('a', { routineId: 'r' }), task('b', { routineId: 's' })], name)).toBe('2 routine runs, nothing new.');
  });

  it('drops choice and next-step blocks from a summary', () => {
    expect(stripBlocks('Applied to 4.\n\n> [!NEXT]\n> - Merge it\n\nThanks').trim()).toBe('Applied to 4.\n\nThanks');
  });

  it("doesn't count the crew's news as unread: the task's own state does", () => {
    const p = { id: 'p', seenAt: 0 } as never;
    const msgs = [msg('u', 'user', 'go', { at: 1 }), msg('n', 'assistant', 'Done.', { at: 2, news: { kind: 'done' }, fromTask: { id: 't', title: 't' } })];
    expect(leadUnread(p, msgs)).toBe(0);
  });
});

describe('crew news on the server', () => {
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

  it('tells you in the crew chat when work you asked for is done', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it' });
    await app.orch.idle();
    const st = await api('GET', '/api/state');
    const t = st.tasks.find((x: any) => x.projectId === p.id);
    expect(['ready', 'done']).toContain(t.status);
    const news = st.messages.filter((m: any) => m.projectId === p.id && !m.taskId && m.news);
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ role: 'assistant', news: { kind: 'done' }, fromTask: { id: t.id } });
    expect(news[0].text.trim().length).toBeGreaterThan(0);
  });

  it('asks in the crew chat when that work waits on you, and only for real questions', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    const orch = app.orch as any;
    const you = orch.addMessage({ projectId: p.id, role: 'user', text: 'clean the tracker' });
    const t = { id: 't_x', projectId: p.id, title: 'Tracker cleanup', status: 'working', steps: [], worktrees: [], fromMessageId: you.id, createdAt: Date.now(), updatedAt: Date.now() };
    orch.data.tasks.push(t);
    orch.setQuestion(t, { kind: 'permission', text: 'Run this command?', options: ['Allow', 'Deny'] });
    const q = orch.setQuestion(t, { kind: 'question', text: 'Delete the 3 starred rows too?', options: ['Yes', 'No'] });
    const news = orch.data.messages.filter((m: Message) => m.news);
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ text: 'Delete the 3 starred rows too?', news: { kind: 'ask', ask: q.id }, fromTask: { id: 't_x' } });
  });

  it('stays out of routine runs and group work', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    const orch = app.orch as any;
    const run = { id: 't_r', projectId: p.id, title: 'Daily check', status: 'working', steps: [], worktrees: [], routineId: 'rt', createdAt: Date.now(), updatedAt: Date.now() };
    orch.data.tasks.push(run);
    orch.setQuestion(run, { kind: 'question', text: 'Sign in?', options: [] });
    expect(orch.data.messages.some((m: Message) => m.news)).toBe(false);
  });
});
