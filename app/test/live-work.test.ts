// Work on the phone's Lock Screen: what it says, when it is told, and when it stops.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LiveWork, stepsOf, workLook, type WorkPush, type WorkSent } from '../src/server/live-work';
import type { Message, Project, Run, Snapshot, Task, Thread } from '../src/shared/types';

const GIT = [{ id: 'f', name: 'app', path: '/app', isGit: true }] as any;
const project = (o: Partial<Project> = {}): Project => ({ id: 'p1', name: 'Garden shop', face: {} as any, folders: GIT, model: 'm', effort: 'medium' as any, leadBusy: false, pending: [], createdAt: 1, lastActivity: 1, lastLine: '', seenAt: 1, ...o });
const task = (id: string, o: Partial<Task> = {}): Task => ({ id, projectId: 'p1', title: 'Basket on small phones', brief: '', model: 'm', effort: 'medium' as any, status: 'working', busy: true, line: '', steps: [], branch: '', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: 1, updatedAt: 1, repliedAt: 1, seenAt: 1, ...o });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({ projects: [project()], tasks: [], messages: [], prs: [], notes: [], ...o });
/** A plan as set_plan leaves it: `at` is the phase being worked on, from 0. */
const run = (titles: string[], at: number, o: Partial<Run> = {}): Run => ({ live: true, startedAt: 1, phases: titles.map((title, i) => ({ title, state: i < at ? 'done' : i === at ? 'live' : 'todo', steps: [] })), ...o });
let n = 0;
const turn = (r: Run, o: Partial<Message> = {}): Message => ({ id: 'm' + n++, projectId: 'p1', role: 'run', text: '', at: n, run: r, ...o });
const PLAN = ['Look', 'Build', 'Check'];
const no = () => false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('how work stands', () => {
  it('counts the steps of the plan, not the groups the app made by itself', () => {
    expect(stepsOf(run(PLAN, 1))).toEqual({ step: 2, of: 3 });
    expect(stepsOf(run(PLAN, 3))).toEqual({ step: 3, of: 3 });
    expect(stepsOf({ ...run(PLAN, 0), live: false })).toEqual({});
    const auto = run(PLAN, 0);
    auto.phases.forEach((p) => (p.auto = true));
    expect(stepsOf(auto)).toEqual({});
    expect(stepsOf(undefined)).toEqual({});
  });

  it('a task: working on a step, needs you, stopped, ready and done', () => {
    const look = (o: Partial<Task>, messages: Message[] = []) => workLook(snap({ tasks: [task('t1', o)], messages }), 'task:t1', 0, no);
    expect(look({}, [turn(run(PLAN, 1), { taskId: 't1' }), turn(run(['Other'], 0), { taskId: 't2' })])).toEqual({ state: 'working', step: 2, of: 3 });
    expect(look({})).toEqual({ state: 'working' });
    expect(look({ status: 'needs', busy: false, question: { id: 'q', kind: 'question', text: 'Which one?', options: [] } })).toEqual({ state: 'needs' });
    expect(look({ status: 'needs', busy: false, question: { id: 'q', kind: 'error', text: 'You stopped this task.', options: ['Continue'] } })).toEqual({ state: 'stopped' });
    // finish was called, but it is still writing its last words.
    expect(look({ status: 'ready', busy: true })).toEqual({ state: 'working' });
    expect(look({ status: 'ready', busy: false })).toEqual({ state: 'ready' });
    expect(look({ status: 'done', busy: false })).toEqual({ state: 'done' });
    expect(workLook(snap(), 'task:gone', 0, no)).toBeNull();
  });

  it('a crew chat: the crew member itself, then what it started', () => {
    const busy = project({ leadBusy: true });
    expect(workLook(snap({ projects: [busy], messages: [turn(run(PLAN, 0)), turn(run(['Task'], 0), { taskId: 't1' })] }), 'lead:p1', 100, no)).toEqual({ state: 'working', step: 1, of: 3 });
    expect(workLook(snap({ tasks: [task('t1', { createdAt: 150 })], messages: [turn(run(PLAN, 1), { taskId: 't1' })] }), 'lead:p1', 100, no)).toEqual({ state: 'working', step: 2, of: 3 });
    expect(workLook(snap({ tasks: [task('t1', { createdAt: 150, status: 'ready', busy: false })] }), 'lead:p1', 100, no)).toEqual({ state: 'ready' });
    // A task from before isn't what you are waiting for, unless the chat is all there is of it.
    const old = [task('t1', { createdAt: 50 })];
    expect(workLook(snap({ tasks: old }), 'lead:p1', 100, no)).toEqual({ state: 'done' });
    expect(workLook(snap({ tasks: old, projects: [project({ folders: [] })] }), 'lead:p1', 100, no)).toEqual({ state: 'working' });
    // Its reply ends in a question: as the notifications see it, and only what it asked since.
    expect(workLook(snap(), 'lead:p1', 100, (chat, since) => chat === 'p:p1' && since === 100)).toEqual({ state: 'needs' });
  });

  it('a thread: its plan, or the step of whoever works in it', () => {
    const thread = (o: Partial<Thread> = {}): Thread => ({ id: 'th1', groupId: 'g1', title: 'Launch', createdAt: 1, lastActivity: 1, lastLine: '', steps: 0, stepLimit: 9, ...o });
    const look = (th: Thread, tasks: Task[], messages: Message[] = []) => workLook(snap({ threads: [th], tasks, messages }), 'thread:th1', 0, no);
    const mine = task('t1', { threadId: 'th1' });
    expect(look(thread({ plan: [{ state: 'done' }, { state: 'working' }] as any }), [mine])).toEqual({ state: 'working', step: 2, of: 2 });
    expect(look(thread(), [mine], [turn(run(PLAN, 2), { taskId: 't1' })])).toEqual({ state: 'working', step: 3, of: 3 });
    expect(look(thread({ question: { text: 'Go on?', options: [] } }), [mine])).toEqual({ state: 'needs' });
    expect(look(thread(), [{ ...mine, status: 'ready', busy: false }])).toEqual({ state: 'ready' });
  });
});

describe('telling the phone', () => {
  const all: LiveWork[] = [];
  afterEach(() => all.splice(0).forEach((w) => w.close()));
  const TOKEN = 'ab'.repeat(40);

  function setup(o: { file?: string; answers?: WorkSent[]; stepGapMs?: number; beatMs?: number; settleMs?: number; secondMs?: number } = {}) {
    const data = snap({ tasks: [task('t1'), task('t2')], messages: [turn(run(PLAN, 0), { taskId: 't1' })] });
    const sent: (WorkPush & { to: string })[] = [];
    const work = new LiveWork({
      data: () => data,
      send: async (to, p) => {
        sent.push({ to, ...p });
        return o.answers?.shift() || 'sent';
      },
      file: o.file,
      stepGapMs: o.stepGapMs ?? 0,
      secondMs: o.secondMs ?? 0,
      settleMs: o.settleMs ?? 20,
      beatMs: o.beatMs,
      retryMs: 10,
    });
    all.push(work);
    const step = (i: number) => {
      data.messages[0].run = run(PLAN, i);
      work.check();
    };
    const set = (p: Partial<Task>) => {
      Object.assign(data.tasks[0], p);
      work.check();
    };
    const start = (device = 'phone', v: Record<string, unknown> = {}) => work.start(device, { id: 'a1', key: 'task:t1', token: TOKEN, environment: 'sandbox', since: Date.now() - 60_000, ...v });
    return { data, sent, work, step, set, start };
  }

  it('answers how it stands, then says each step, a question and the end once', async () => {
    const { sent, step, set, start, work } = setup();
    expect(start()).toEqual({ state: 'working', step: 1, of: 3 });
    work.check();
    await sleep(5);
    expect(sent).toEqual([]);
    step(1);
    step(1);
    await sleep(5);
    expect(sent).toEqual([{ to: 'phone', token: TOKEN, environment: 'sandbox', event: 'update', state: 'working', step: 2, of: 3, staleIn: 1500, now: true }]);
    set({ status: 'needs', question: { id: 'q', kind: 'question', text: 'Which one?', options: [] } });
    await sleep(5);
    // Waiting on you stays true with the computer asleep, so it never goes stale.
    expect(sent[1]).toEqual({ to: 'phone', token: TOKEN, environment: 'sandbox', event: 'update', state: 'needs', now: true });
    set({ status: 'working', question: undefined });
    set({ status: 'ready', busy: false });
    await sleep(60);
    expect(sent).toHaveLength(4);
    expect(sent[3]).toEqual({ to: 'phone', token: TOKEN, environment: 'sandbox', event: 'end', state: 'ready', took: 60, goneIn: 1800, now: true });
    expect(work.count).toBe(0);
    // Nothing about the work itself goes out.
    expect(JSON.stringify(sent)).not.toMatch(/Basket|Garden|Look|Build|Which one/);
  });

  it('says steps that fly by as one, and a question at once', async () => {
    const { sent, step, set, start } = setup({ stepGapMs: 60 });
    start();
    step(1);
    step(2);
    await sleep(20);
    expect(sent).toEqual([]);
    await sleep(70);
    expect(sent).toMatchObject([{ state: 'working', step: 3 }]);
    set({ status: 'needs' });
    await sleep(5);
    expect(sent).toMatchObject([{ step: 3 }, { state: 'needs' }]);
  });

  it('never says two things in one second, or iOS could keep the earlier one', async () => {
    const { sent, set, start } = setup({ secondMs: 50 });
    start();
    set({ status: 'needs' });
    await sleep(130);
    set({ status: 'working' });
    set({ status: 'needs' });
    set({ status: 'working' });
    await sleep(5);
    expect(sent.map((s) => s.state)).toEqual(['needs', 'working']);
    set({ status: 'needs' });
    await sleep(5);
    expect(sent).toHaveLength(2);
    await sleep(60);
    expect(sent.map((s) => s.state)).toEqual(['needs', 'working', 'needs']);
  });

  it('goes on when the next turn is right behind the last', async () => {
    const { sent, set, start } = setup({ settleMs: 40 });
    start();
    set({ status: 'ready', busy: false });
    await sleep(10);
    set({ status: 'working', busy: true });
    await sleep(60);
    expect(sent).toEqual([]);
  });

  it('follows one thing per phone, and stops when the phone says so or it was swiped away', async () => {
    const { data, sent, work, step, start } = setup({ answers: ['gone'] });
    start();
    start('phone', { id: 'a2', key: 'task:t2' });
    start('other');
    expect(work.count).toBe(2);
    step(1);
    await sleep(5);
    // Only the other phone shows task 1; it was swiped away there.
    expect(sent.map((s) => s.to)).toEqual(['other']);
    expect(work.count).toBe(1);
    work.stop('phone');
    data.tasks[1].status = 'done';
    data.tasks[1].busy = false;
    work.check();
    await sleep(40);
    expect(sent).toHaveLength(1);
  });

  it('takes only what a phone really sends', () => {
    const { start, work } = setup();
    for (const bad of [{ id: '../x' }, { id: undefined }, { key: 'task:../x' }, { key: 'task:gone' }, { key: 'project:p1' }, { token: 'short' }, { token: 7 }, { environment: 'staging' }]) expect(start('phone', bad)).toBeNull();
    expect(work.count).toBe(0);
  });

  it('says it is still going now and then, and says it again when the relay was out of reach', async () => {
    const { sent, step, start } = setup({ beatMs: 30, answers: ['failed'] });
    start();
    step(1);
    await sleep(50);
    expect(sent.slice(0, 2)).toMatchObject([{ step: 2, now: true }, { step: 2, now: true }]);
    await sleep(60);
    const still = sent[2];
    expect(still).toMatchObject({ state: 'working', step: 2, staleIn: 1500 });
    expect(still).not.toHaveProperty('now');
  });

  it('tries the end again until it gets through', async () => {
    const { sent, set, start } = setup({ answers: ['failed', 'failed'] });
    start();
    set({ status: 'done', busy: false });
    await sleep(90);
    expect(sent.map((s) => s.event)).toEqual(['end', 'end', 'end']);
  });

  it('remembers it over a restart of Surfers', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-live-')), 'live-work.json');
    const one = setup({ file });
    one.start();
    one.work.close();
    const two = setup({ file });
    expect(two.work.count).toBe(1);
    two.set({ status: 'ready', busy: false });
    await sleep(50);
    expect(two.sent).toMatchObject([{ to: 'phone', token: TOKEN, event: 'end', state: 'ready' }]);
    expect(fs.existsSync(file)).toBe(false);
  });
});
