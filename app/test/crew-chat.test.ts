import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { botThreads } from '../src/shared/bot-threads';
import { chatShape, crewChat, crewHeads, digestLine, hushed, lastSaid, plainExtras, plainSaid, plainSteps, plainTask, stillAsks, stripBlocks, withExtras } from '../src/shared/crew-chat';
import { chatSeesTasks, leadUnread, projectUnread, rowTasksUnread, taskNew } from '../src/shared/unread';
import { thingsOf } from '../src/server/notify';
import type { Message, Project, Task } from '../src/shared/types';
import { leadSystem, plainTaskRules } from '../src/server/prompts';
import { cliArgs } from '../src/server/cli-engine';
import type { Engine, TurnRequest } from '../src/server/engine';

const msg = (id: string, role: Message['role'], text = '', extra: Partial<Message> = {}): Message => ({ id, projectId: 'p', role, text, at: 0, ...extra }) as Message;
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, projectId: 'p', title: id, status: 'working', ...extra }) as Task;
const REPO = { path: '/r', name: 'r', isGit: true, host: 'none' as const };
const layout = (msgs: Message[], tasks: Task[]) => crewChat(msgs, tasks, botThreads(msgs, tasks));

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

  it('folds quiet routine runs in a row into one digest, whatever the day, where the last one is', () => {
    const msgs = [msg('c1', 'card', '', { cardTaskId: 'q1', at: 10 }), msg('c2', 'card', '', { cardTaskId: 'news', at: 20 }), msg('c3', 'card', '', { cardTaskId: 'q2', at: 30 }), msg('h', 'run', '', { quiet: true, at: 100 }), msg('c4', 'card', '', { cardTaskId: 'q3', at: 200 })];
    const tasks = [task('q1', { routineId: 'r', quiet: true, status: 'done' }), task('news', { routineId: 'r', status: 'done' }), task('q2', { routineId: 'r', quiet: true, status: 'done' }), task('q3', { routineId: 'r', quiet: true, status: 'done' })];
    const out = layout(msgs, tasks);
    expect([...out.folded]).toEqual(['c1', 'c3', 'c4']);
    // A run that found something speaks for itself, and ends the row before it.
    expect(out.digest.get('c1')?.map((t) => t.id)).toEqual(['q1']);
    // Days of nothing new are one digest; the app's own quiet rows don't break it.
    expect(out.digest.get('c4')?.map((t) => t.id)).toEqual(['q2', 'q3']);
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

  it('leaves a job off the updates card when its own card is right above, under the message that began the burst', () => {
    const news = (id: string, t: string, at: number, kind: 'done' | 'ask' = 'done') => msg(id, 'assistant', 'Words of ' + t, { at, news: { kind, ...(kind === 'ask' ? { ask: 'pick' } : {}) }, fromTask: { id: t, title: t } } as never);
    const jobs = [task('t1', { status: 'ready', fromMessageId: 'u1' }), task('t2', { status: 'ready', fromMessageId: 'u0' })];
    const msgs = [msg('u0', 'user', 'first', { at: 1 }), msg('c2', 'card', '', { at: 1, cardTaskId: 't2' }), msg('a0', 'assistant', 'On it.', { at: 2 }), msg('u1', 'user', 'second', { at: 3 }), msg('c1', 'card', '', { at: 3, cardTaskId: 't1' }), msg('a1', 'assistant', 'On it.', { at: 4 }), news('n1', 't1', 5)];
    // Only its own work: no second card at all, and the message still folds away.
    const alone = layout(msgs, jobs);
    expect(alone.updates.size).toBe(0);
    expect(alone.newsFolded.has('n1')).toBe(true);
    // Older work finished too: the card says that one only.
    const both = layout([...msgs, news('n2', 't2', 6), news('n3', 't1', 7)], jobs);
    expect(both.updates.get('n3')!.map((l) => l.task.id)).toEqual(['t2']);
    // You wrote again since: the job's card is further up now, so the card says it.
    const later = layout([...msgs, msg('u2', 'user', 'and?', { at: 8 }), news('n4', 't1', 9)], jobs);
    expect(later.updates.get('n4')!.map((l) => l.task.id)).toEqual(['t1']);
  });

  it('folds a work chat\'s news between your messages into one updates card, one line per job at its latest state', () => {
    const news = (id: string, t: string, kind: 'ask' | 'done', at: number, ask?: string) => msg(id, 'assistant', `${id} text`, { at, news: { kind, ...(ask ? { ask } : {}) }, fromTask: { id: t, title: t } });
    const msgs = [
      msg('u1', 'user', 'go', { at: 1 }), msg('a1', 'assistant', 'On it.', { at: 2 }),
      news('n1', 't1', 'ask', 3, 'pick'), news('n2', 't2', 'done', 4), news('n3', 't1', 'ask', 5, 'pick'), news('n4', 't3', 'done', 6),
      msg('u2', 'user', 'and this', { at: 7 }), news('n5', 't2', 'done', 8),
    ];
    const tasks = [task('t1', { status: 'needs', fromMessageId: 'u1' }), task('t2', { status: 'ready', fromMessageId: 'u1' }), task('t3', { status: 'done', fromMessageId: 'u1' })];
    const out = layout(msgs, tasks);
    // Every news message folds; each burst draws once, where its newest news is.
    expect([...out.newsFolded]).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']);
    expect([...out.updates.keys()]).toEqual(['n4', 'n5']);
    // What waits on you first, then ready, then over; a job is one line, with its newest words and its live ask.
    const first = out.updates.get('n4')!;
    expect(first.map((l) => l.task.id)).toEqual(['t1', 't2', 't3']);
    expect(first[0]).toMatchObject({ text: 'n3 text', ask: 'n3', at: 5 });
    expect(first[1].ask).toBeUndefined();
    // Your next message starts a fresh card.
    expect(out.updates.get('n5')!.map((l) => l.task.id)).toEqual(['t2']);
    // The face goes on the first thing said after you: the card when it is, never news folded into it.
    const heads = crewHeads(msgs, out, tasks, new Set(), () => false);
    expect([...heads]).toEqual(['a1', 'n5']);
    expect([...crewHeads(msgs.filter((m) => m.id !== 'a1'), out, tasks, new Set(), () => false)]).toEqual(['n4', 'n5']);
    // A plain chat keeps its news as the crew's own words.
    const plain = crewChat(msgs, tasks, botThreads(msgs, tasks), 'plain');
    expect(plain.updates.size + plain.newsFolded.size).toBe(0);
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
    const days = (at: number) => String(at);
    expect(digestLine([task('a', { routineId: 'r', createdAt: 1 }), task('b', { routineId: 'r', createdAt: 2 }), task('c', { routineId: 'r', createdAt: 3 })], name, days)).toBe('Daily email check: nothing new for 3 days.');
  });

  it('drops choice and next-step blocks from a summary', () => {
    expect(stripBlocks('Applied to 4.\n\n> [!NEXT]\n> - Merge it\n\nThanks').trim()).toBe('Applied to 4.\n\nThanks');
  });

  it("doesn't count the crew's news as unread: the task's own state does", () => {
    const p = { id: 'p', seenAt: 0, folders: [REPO] } as never;
    const msgs = [msg('u', 'user', 'go', { at: 1 }), msg('n', 'assistant', 'Done.', { at: 2, news: { kind: 'done' }, fromTask: { id: 't', title: 't' } })];
    expect(leadUnread(p, msgs)).toBe(0);
  });
});

describe('one crew, two chat shapes', () => {
  it('is plain until the crew has a repo, and plain again without it', () => {
    expect(chatShape({ folders: [] })).toBe('plain');
    expect(chatShape({ folders: [{ ...REPO, isGit: false, canChange: true }] })).toBe('plain');
    expect(chatShape({ folders: [{ ...REPO, isGit: false }, REPO] })).toBe('work');
    expect(chatShape(undefined)).toBe('plain');
  });

  it('keeps a plain crew\'s work in its chat: opening it opens the chat, but not group work or a loose card', () => {
    const plain = { folders: [] };
    expect(plainTask(task('t', { fromMessageId: 'u' }), plain)).toBe(true);
    expect(plainTask(task('t', { routineId: 'r' }), plain)).toBe(true);
    expect(plainTask(task('t', { fromMessageId: 'u', threadId: 'th' }), plain)).toBe(false);
    expect(plainTask(task('t'), plain)).toBe(false);
    expect(plainTask(task('t', { fromMessageId: 'u' }), { folders: [REPO] })).toBe(false);
  });

  it('brings what the work made into the chat by time, and leaves the chat\'s own order alone', () => {
    const chat = [msg('u', 'user', 'find seats', { at: 10 }), msg('a', 'assistant', 'On it.', { at: 20 }), msg('n', 'assistant', 'Two options.', { at: 40 })];
    const mine: Record<string, Message[]> = {
      t1: [msg('x1', 'assistant', 'thinking', { taskId: 't1', at: 25 }), msg('page', 'artifact', 'Seats', { taskId: 't1', at: 30, attachments: [{ name: 'seats.html' }] as never }), msg('empty', 'artifact', 'No file', { taskId: 't1', at: 31 }), msg('form', 'form', '', { taskId: 't1', at: 50 })],
      th: [msg('gp', 'artifact', 'Group page', { taskId: 'th', at: 15, attachments: [{ name: 'g.html' }] as never })],
    };
    const extras = plainExtras([task('t1', { fromMessageId: 'u' }), task('th', { threadId: 'thread' })], (id) => mine[id] || []);
    expect(extras.map((m) => m.id)).toEqual(['page', 'form']);
    expect(withExtras(chat, extras).map((m) => m.id)).toEqual(['u', 'a', 'page', 'n', 'form']);
    expect(withExtras(chat, [])).toBe(chat);
  });

  it('reads what the work said as the crew\'s own reply, and counts it as unread in a plain chat only', () => {
    const said = msg('n', 'assistant', 'Two options.', { at: 2, news: { kind: 'said' }, fromTask: { id: 't', title: 't' } });
    const ask = msg('q', 'assistant', 'Which one?', { at: 3, news: { kind: 'ask', ask: 'q1' }, fromTask: { id: 't', title: 't' } });
    expect(plainSaid(said)).toBe(true);
    expect(plainSaid(ask)).toBe(false);
    const msgs = [msg('u', 'user', 'go', { at: 1 }), said, ask];
    const ready = [task('t', { status: 'ready', readyAt: 5, seenAt: 0 })];
    const plain = { id: 'p', seenAt: 0, folders: [] } as never;
    const work = { id: 'p', seenAt: 0, folders: [REPO] } as never;
    // Plain: the reply counts, the Ready task nobody can open doesn't. Work: the other way round.
    expect(projectUnread(plain, { messages: msgs, tasks: ready })).toBe(1);
    expect(projectUnread(work, { messages: msgs, tasks: ready })).toBe(1);
    expect(leadUnread(work, msgs)).toBe(0);
    expect(projectUnread(plain, { messages: msgs.slice(0, 1), tasks: ready })).toBe(0);
  });

  it('never leaves a plain chat\'s Ready task as a "1" nothing clears, and counts its words after a reply you read', () => {
    // Car Guy: no repo, its work finished after you last opened the task, and you have read everything in the chat.
    const plain = { id: 'p', seenAt: 30, folders: [] } as never as Project;
    const work = { id: 'p', seenAt: 30, folders: [REPO] } as never as Project;
    const ready = [task('t', { status: 'ready', readyAt: 20, seenAt: 5, fromMessageId: 'u' }), task('g', { status: 'ready', readyAt: 20, seenAt: 5, threadId: 'th' })];
    expect(rowTasksUnread(plain, ready, (t) => taskNew(t, []))).toBe(0);
    expect(rowTasksUnread(work, ready, (t) => taskNew(t, []))).toBe(1);
    // Opening the plain chat sees its own task (not a group thread's); a work chat's tasks wait to be opened.
    expect(chatSeesTasks(plain, ready).map((t) => t.id)).toEqual(['t']);
    expect(chatSeesTasks(work, ready)).toEqual([]);
    // Pinhwa V1: you read "On it.", then what the work said came in. That is a new reply, though the bot spoke last.
    const msgs = [msg('u', 'user', 'go', { at: 10 }), msg('a', 'assistant', 'On it.', { at: 20 }), msg('n', 'assistant', 'The final plan.', { at: 40, news: { kind: 'said' }, fromTask: { id: 't', title: 't' } })];
    expect(leadUnread(plain, msgs)).toBe(1);
    expect(projectUnread(plain, { messages: msgs, tasks: ready })).toBe(1);
    // One reply in several blocks still counts once, seen or not.
    const blocks = [msg('u', 'user', 'go', { at: 10 }), msg('a', 'assistant', 'one', { at: 35 }), msg('b', 'assistant', 'two', { at: 36 })];
    expect(leadUnread(plain, blocks)).toBe(1);
    expect(leadUnread({ ...plain, seenAt: 50 } as never, blocks)).toBe(0);
  });

  it('tells a plain crew to talk, not to point at tasks, and its work that its last reply is what you read', () => {
    const base = { id: 'p', name: 'Movie', job: 'Help with movies', face: 'a', folders: [], pending: [] } as never as Project;
    const plain = leadSystem(base, '');
    expect(plain).toContain('This chat is plain');
    expect(plain).not.toContain('its card under their message says it');
    const work = leadSystem({ ...base, folders: [REPO] } as never, '');
    expect(work).toContain('its card under their message says it');
    expect(work).not.toContain('This chat is plain');
    expect(plainTaskRules(base)).toContain("posted in that chat under Movie's name");
  });

  it('shows a routine run by its last words, and leaves out steps that need a task to look at', () => {
    expect(lastSaid([msg('a', 'assistant', 'Checking…', { progress: true } as never), msg('b', 'assistant', 'Found 3 deals.'), msg('c', 'run')])).toBe('Found 3 deals.');
    expect(lastSaid([])).toBe('');
    expect(plainSteps([{ label: 'Mark it done' }, { label: 'Book the IMAX one' }, { label: 'Mark as resolved' }]).map((s) => s.label)).toEqual(['Book the IMAX one']);
    expect(plainSteps(undefined)).toEqual([]);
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
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: repo });
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo] });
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

  it('puts what the work said in a plain chat in full, once, with no summary on top', async () => {
    // No repo: the chat is plain, and there is no task to open.
    const p = await api('POST', '/api/projects', { name: 'P' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it' });
    await app.orch.idle();
    const st = await api('GET', '/api/state');
    const t = st.tasks.find((x: any) => x.projectId === p.id);
    expect(['ready', 'done']).toContain(t.status);
    const news = st.messages.filter((m: any) => m.projectId === p.id && !m.taskId && m.news);
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ role: 'assistant', news: { kind: 'said' }, fromTask: { id: t.id } });
    // Its words are the task's own last reply, not the short summary.
    const last = st.messages.filter((m: any) => m.taskId === t.id && m.role === 'assistant' && !m.progress && m.text.trim()).pop();
    expect(news[0].text).toBe(last.text);
    // The crew's own chat counts it as a reply you haven't read; the Ready task itself doesn't count.
    expect(projectUnread({ ...st.projects.find((x: any) => x.id === p.id), seenAt: 0 }, st)).toBeGreaterThanOrEqual(1);
  });

  it('clears a plain chat\'s finished task when you open the chat, with its Ready ping (no sticky "1")', async () => {
    const p = await api('POST', '/api/projects', { name: 'Car Guy' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build it' });
    await app.orch.idle();
    let st = await api('GET', '/api/state');
    let t = st.tasks.find((x: any) => x.projectId === p.id);
    expect(t.status).toBe('ready');
    // As in the owner's state: the chat was read after the work's reply, but the task's own mark is from before it.
    app.store.project(p.id).seenAt = Date.now() + 1000;
    app.store.task(t.id).seenAt = t.readyAt - 1;
    app.store.changed();
    st = await api('GET', '/api/state');
    const proj = st.projects.find((x: any) => x.id === p.id);
    expect(projectUnread(proj, st)).toBe(0);
    expect(chatSeesTasks(proj, st.tasks)).toHaveLength(1);
    expect(thingsOf(st, new Map()).some((x) => x.key.startsWith('ready:' + t.id))).toBe(true);
    // Opening the chat sees its task: nothing counts it and its Ready ping goes.
    await api('POST', `/api/projects/${p.id}/seen`);
    st = await api('GET', '/api/state');
    t = st.tasks.find((x: any) => x.id === t.id);
    expect(t.seenAt).toBeGreaterThanOrEqual(t.readyAt);
    expect(chatSeesTasks(st.projects.find((x: any) => x.id === p.id), st.tasks)).toEqual([]);
    expect(thingsOf(st, new Map()).some((x) => x.key.startsWith('ready:' + t.id))).toBe(false);
  });

  it('falls back to the summary in a plain chat when the turn ends without a word', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    const orch = app.orch as any;
    const you = orch.addMessage({ projectId: p.id, role: 'user', text: 'tidy up' });
    const t = { id: 't_y', projectId: p.id, title: 'Tidy up', status: 'working', steps: [], worktrees: [], fromMessageId: you.id, createdAt: Date.now(), updatedAt: Date.now() };
    orch.data.tasks.push(t);
    // Mid-turn (the task is running): the summary waits for the turn to end.
    orch.aborts.set('task:t_y', new AbortController());
    expect(orch.crewNews(t, 'done', 'Tidied 3 lists.')).toBe(true);
    expect(orch.data.messages.filter((m: Message) => m.news)).toHaveLength(0);
    orch.aborts.delete('task:t_y');
    // The turn ended with no reply: the summary goes up. Sent back for its options or stopped: nothing does.
    orch.plainReply(t, undefined, false);
    const news = orch.data.messages.filter((m: Message) => m.news);
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ text: 'Tidied 3 lists.', news: { kind: 'done' }, fromTask: { id: 't_y' } });
    orch.aborts.set('task:t_y', new AbortController());
    orch.crewNews(t, 'ask', 'Which list first?', 'pick');
    orch.aborts.delete('task:t_y');
    orch.plainReply(t, undefined, true);
    expect(orch.data.messages.filter((m: Message) => m.news)).toHaveLength(1);
    // With a reply, the reply goes up and a pick asked after it says nothing more.
    orch.plainReply(t, { id: 'm_r', projectId: p.id, taskId: 't_y', role: 'assistant', text: 'Pick a list:\n\n> [!CHOOSE] Which first?\n> - A · Groceries', at: Date.now() }, false);
    expect(orch.crewNews(t, 'ask', 'Which first?', 'pick')).toBe(true);
    const all = orch.data.messages.filter((m: Message) => m.news);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ news: { kind: 'said' }, fromTask: { id: 't_y' } });
    expect(all[1].text).toContain('[!CHOOSE]');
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

  it('tells the lead a job\'s news in one line, never a whole summary', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    const orch = app.orch as any;
    const you = orch.addMessage({ projectId: p.id, role: 'user', text: 'mock it' });
    const t = { id: 't_w', projectId: p.id, title: 'Mocks', status: 'working', steps: [], worktrees: [], fromMessageId: you.id, createdAt: Date.now(), updatedAt: Date.now() };
    orch.data.tasks.push(t);
    orch.waitOnOwner(t, 'Mocked three looks. '.repeat(80));
    const told = app.store.project(p.id).pending.at(-1) as string;
    expect(told).toContain('waits for the owner\'s pick: Mocked three looks.');
    expect(told).toContain('…');
    expect(told.length).toBeLessThan(500);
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

describe('direct single-session execution for plain bots', () => {
  let tmp = '';
  let app: Awaited<ReturnType<typeof startApp>>;
  const captured: TurnRequest[] = [];
  const spyEngine: Engine = {
    kind: 'fake',
    async run(req) {
      captured.push(req);
      req.onText('Done directly.');
      return { sessionId: 's-direct' };
    },
  };
  const api = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${url}`, {
      method,
      headers: { 'x-ao-token': 'tok', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json();
  };

  beforeEach(async () => {
    captured.length = 0;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-plain-direct-'));
    const data = path.join(tmp, 'data');
    app = await startApp({ dataDir: data, port: 0, engine: spyEngine, secrets: new FileSecrets(data), token: 'tok' });
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('gives plain bots fullTools, writable home permissions, and safe Bash while blocking protected folders and destructive commands', async () => {
    const p = await api('POST', '/api/projects', { name: 'Car Guy', kind: 'bot', job: 'Car advice' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'compare two cars' });
    await app.orch.idle();
    const req = captured[0];
    expect(req.role).toBe('lead');
    expect(req.fullTools).toBe(true);
    expect(req.writeRoots).toEqual([req.cwd]);
    expect(req.system).toContain('directly in this chat instead of calling start_task');
    const args = cliArgs(req, { mcpServers: {} });
    expect(args[args.indexOf('--tools') + 1]).toBe('default');

    // Inside its home folder: Write allowed. Outside: refused.
    expect(await req.canUseTool('Write', { file_path: path.join(req.cwd, 'notes.md') })).toEqual({ allow: true });
    expect((await req.canUseTool('Write', { file_path: path.join(tmp, 'elsewhere.md') })).allow).toBe(false);
    // Safe Bash allowed; destructive Bash refused; macOS protected Downloads refused.
    expect(await req.canUseTool('Bash', { command: 'ls' })).toEqual({ allow: true });
    expect((await req.canUseTool('Bash', { command: 'rm -rf /' })).allow).toBe(false);
    expect((await req.canUseTool('Read', { file_path: path.join(os.homedir(), 'Downloads', 'secret.pdf') })).allow).toBe(false);

    // The same rules answer before Claude Code's own, for every tool that runs a command.
    expect(req.preCheck!('Bash', { command: 'ls' })).toEqual({ decision: 'allow' });
    for (const tool of ['Bash', 'Monitor']) expect(req.preCheck!(tool, { command: 'rm -rf /' })).toMatchObject({ decision: 'deny' });
    expect(req.preCheck!('Write', { file_path: path.join(tmp, 'elsewhere.md') })).toMatchObject({ decision: 'deny' });
    // No rule speaks of a skill: Claude Code decides whether it needs asking about, and the chat can't ask.
    expect(req.preCheck!('Skill', { skill: 'hello' })).toBeUndefined();
    expect((await req.canUseTool('Skill', { skill: 'hello' })).allow).toBe(false);
  });

  it('keeps read-only plain folders non-writable and repo leads restricted', async () => {
    const roDir = path.join(tmp, 'docs');
    fs.mkdirSync(roDir);
    const plainRo = await api('POST', '/api/projects', { name: 'Reader', folders: [roDir] });
    await api('POST', `/api/projects/${plainRo.id}/messages`, { text: 'check docs' });
    await app.orch.idle();
    const roReq = captured[0];
    expect(roReq.fullTools).toBe(true);
    expect(roReq.writeRoots).toBeUndefined();
    expect((await roReq.canUseTool('Write', { file_path: path.join(roDir, 'a.md') })).allow).toBe(false);

    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
    const work = await api('POST', '/api/projects', { name: 'Dev', folders: [repo] });
    await api('POST', `/api/projects/${work.id}/messages`, { text: 'check repo' });
    await app.orch.idle();
    const workReq = captured[1];
    expect(workReq.fullTools).toBeUndefined();
    expect((await workReq.canUseTool('Write', { file_path: path.join(repo, 'a.ts') })).allow).toBe(false);
    expect((await workReq.canUseTool('Bash', { command: 'ls' })).allow).toBe(false);
    const args = cliArgs(workReq, { mcpServers: {} });
    expect(args[args.indexOf('--tools') + 1]).toContain('Read');
    expect(args[args.indexOf('--tools') + 1]).not.toBe('default');
  });
});
