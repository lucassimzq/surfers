import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Notifier, chooseQuestion, groupBody, noteAction, thingsOf, AWAY_CHECK_MS, type NotifySinks } from '../src/server/notify';
import { askWindowsIdle, awayFromMac, idleSeconds, screenLocked } from '../src/server/away';
import type { PushNote } from '../src/server/phone-push';
import type { Message, Project, Snapshot, Task } from '../src/shared/types';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { replyText } from '../src/shared/reply-text';

const project = (id: string, o: Partial<Project> = {}): Project => ({ id, name: id === 'p1' ? 'Route planner' : 'Job bot', face: {} as any, folders: [{ id: 'f', name: 'app', path: '/app', isGit: true }] as any, model: 'm', effort: 'medium' as any, leadBusy: false, pending: [], createdAt: 1, lastActivity: 1, lastLine: '', seenAt: 1, ...o });
const task = (id: string, o: Partial<Task> = {}): Task => ({ id, projectId: 'p1', title: 'Task ' + id, brief: '', model: 'm', effort: 'medium' as any, status: 'working', busy: true, line: '', steps: [], branch: '', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: 1, updatedAt: 1, repliedAt: Date.now(), seenAt: 1, ...o });
let at = 10;
const msg = (o: Partial<Message>): Message => ({ id: 'm' + at, projectId: 'p1', role: 'assistant', text: '', at: at++, ...o });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({ projects: [project('p1'), project('p2')], tasks: [], messages: [], prs: [], notes: [], ...o });

const permission = (id = 'q1') => ({ id, kind: 'permission' as const, text: 'Run this command?', options: ['Allow', 'Deny'], detail: 'npm publish --tag next' });

describe('what needs a notification', () => {
  it('reads permission prompts, questions, forms, choice cards, Ready and Done from the state', () => {
    const form = msg({ id: 'f1', role: 'form', form: { status: 'open', spec: { title: 'About the trip', sections: [] } } });
    const leadForm = msg({ id: 'f2', projectId: 'p2', role: 'form', form: { status: 'open', spec: { title: 'Which cities?', sections: [] } } });
    const choose = msg({ id: 'c1', text: 'Three ways.\n\n> [!CHOOSE] Which way should I go?\n> - A · Drag only\n> - B · Button' });
    const data = snap({
      tasks: [
        task('t1', { status: 'needs', busy: false, question: permission() }),
        task('t2', { status: 'needs', busy: false, question: { id: 'q2', kind: 'question', text: 'Use the staging database?', options: ['Yes', 'No'] } }),
        task('t3', { status: 'needs', busy: false, question: { id: 'q3', kind: 'form', text: 'Asked you 3 questions.', options: [], formId: 'f1' } }),
        task('t4', { status: 'ready', busy: false, readyAt: 50, seenAt: 5, summary: 'Added the stop list.', worktrees: [{ folderName: 'app' } as any], hasChanges: true }),
        // Nothing to merge, kept Ready for its files: Open, no Merge button.
        task('t7', { status: 'ready', busy: false, readyAt: 50, seenAt: 5, summary: 'Updated the landing page.', worktrees: [{ folderName: 'app' } as any], hasChanges: false }),
        task('t5', { status: 'done', busy: false, line: 'Merged on github.' }),
        task('t6', { status: 'ready', busy: false, readyAt: 50, seenAt: 60, summary: 'Seen already' }),
      ],
      messages: [form, leadForm, choose],
    });
    const things = thingsOf(data, new Map([['t5', 40]]));
    const by = (k: string) => things.find((t) => t.key === k)!;
    expect(by('needs:t1:q1')).toMatchObject({ kind: 'needs', category: 'NEEDS_PERMISSION', title: 'Task t1', body: 'Needs you: npm publish --tag next', taskId: 't1', askId: 'q1', projectId: 'p1' });
    expect(by('needs:t2:q2')).toMatchObject({ category: 'NEEDS', body: 'Needs you: Use the staging database?', askId: 'q2' });
    expect(by('needs:t3:q3').body).toBe('Needs you: About the trip');
    expect(by('needs:form:f2')).toMatchObject({ category: 'NEEDS', title: 'Job bot', body: 'Needs you: Which cities?', askId: 'f2', projectId: 'p2' });
    expect(by('needs:choose:c1')).toMatchObject({ category: 'NEEDS', title: 'Route planner', body: 'Needs you: Which way should I go?' });
    expect(by('ready:t4:50')).toMatchObject({ kind: 'ready', category: 'READY', body: 'Ready: Added the stop list.' });
    expect(by('ready:t7:50')).toMatchObject({ kind: 'ready', category: 'NEEDS', body: 'Ready: Updated the landing page.' });
    // Its answers go along, to be picked on the notification; a form has none, and a permission has its own buttons.
    expect(by('needs:t2:q2')).toMatchObject({ answers: ['Yes', 'No'], reply: true });
    expect(by('needs:choose:c1')).toMatchObject({ answers: ['A · Drag only', 'B · Button'], reply: true });
    for (const k of ['needs:t1:q1', 'needs:t3:q3', 'needs:form:f2']) {
      expect(by(k)).not.toHaveProperty('answers');
      expect(by(k)).not.toHaveProperty('reply');
    }
    // Closed: you did that yourself, so it is no news.
    expect(things.some((t) => t.taskId === 't5')).toBe(false);
    // A Ready task you already opened is not news.
    expect(things.some((t) => t.taskId === 't6')).toBe(false);
  });

  it('holds Ready and Resolved until the turn ends, so the ping comes after the last reply', () => {
    const ready = { status: 'ready' as const, readyAt: 50, seenAt: 5, summary: 'Added it.' };
    // finish was called, but the agent is still writing its closing words.
    expect(thingsOf(snap({ tasks: [task('t1', { ...ready, busy: true })] }), new Map())).toEqual([]);
    expect(thingsOf(snap({ tasks: [task('t1', { status: 'done', busy: true, line: 'Merged.' })] }), new Map([['t1', 50]]))).toEqual([]);
    // The turn is over but the app is still checking its pull request.
    expect(thingsOf(snap({ tasks: [task('t1', { ...ready, busy: false, appStep: 'Checking pull request #4' })] }), new Map())).toEqual([]);
    expect(thingsOf(snap({ tasks: [task('t1', { ...ready, busy: false })] }), new Map())).toEqual([expect.objectContaining({ kind: 'ready', key: 'ready:t1:50' })]);
  });

  it('counts a finished lead reply you have not seen as Done, but not while it works or once you answered a choice', () => {
    const reply = msg({ text: '## Plan\n\n**Three stops added** to the route.' });
    let things = thingsOf(snap({ messages: [reply] }), new Map());
    expect(things).toEqual([expect.objectContaining({ key: `done:reply:${reply.id}`, body: 'Plan' })]);
    expect(thingsOf(snap({ projects: [project('p1', { leadBusy: true })], messages: [reply] }), new Map())).toEqual([]);
    expect(thingsOf(snap({ projects: [project('p1', { seenAt: reply.at + 1 })], messages: [reply] }), new Map())).toEqual([]);
    const choose = msg({ text: '> [!CHOOSE]\n> - A\n> - B' });
    things = thingsOf(snap({ messages: [choose, msg({ role: 'user', text: 'A' })] }), new Map());
    expect(things.filter((t) => t.kind === 'needs')).toEqual([]);
    expect(chooseQuestion(choose.text)).toBe('Which one?');
    expect(chooseQuestion('No card here')).toBeNull();
  });

  it('words a group of things from one project', () => {
    expect(groupBody([{ kind: 'ready', taskId: 'a' }, { kind: 'ready', taskId: 'b' }, { kind: 'ready', taskId: 'c' }])).toBe('3 tasks are ready');
    expect(groupBody([{ kind: 'needs', taskId: 'a' }, { kind: 'needs' }])).toBe('2 things need you');
    expect(groupBody([{ kind: 'needs' }, { kind: 'needs' }, { kind: 'ready', taskId: 'a' }])).toBe('2 need you, 1 is ready');
    expect(groupBody([{ kind: 'done' }, { kind: 'done', taskId: 'a' }])).toBe('2 updates');
    expect(groupBody([{ kind: 'ready', taskId: 'a' }, { kind: 'done' }])).toBe('1 is ready, 1 update');
  });
});

/** A notifier with every outlet recorded. */
function harness(o: { away?: boolean; ready?: boolean } = {}) {
  const shown: PushNote[] = [];
  const hidden: string[][] = [];
  const badges: number[] = [];
  const alerts: [PushNote, number][] = [];
  const clears: [string[], number][] = [];
  const state = { away: o.away ?? false };
  const sinks: NotifySinks = {
    show: (n) => shown.push(n),
    hide: (ids) => hidden.push(ids),
    badge: (n) => badges.push(n),
    away: async () => state.away,
    push: {
      ready: async () => o.ready ?? true,
      alert: async (n, b) => (alerts.push([n, b]), 1),
      clear: async (ids, b) => (clears.push([ids, b]), 1),
    },
  };
  return { n: new Notifier(sinks, 2000), shown, hidden, badges, alerts, clears, state };
}

describe('notifying', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('knows what a chat asked since a moment, and that a paused routine is not what you wait for', () => {
    const h = harness();
    const choose = msg({ text: '> [!CHOOSE]\n> - A\n> - B' });
    h.n.check(snap({ messages: [choose] }));
    expect([h.n.waits('p:p1'), h.n.waits('p:p1', choose.at), h.n.waits('p:p1', choose.at + 1), h.n.waits('p:p2')]).toEqual([true, true, false, false]);
    const routine = { id: 'r1', projectId: 'p1', name: 'Morning', enabled: false, pausedReason: 'It failed three times.', updatedAt: 900 } as any;
    h.n.check(snap({ routines: [routine] }));
    expect([h.n.waits('p:p1'), h.n.waits('p:p1', 100)]).toEqual([true, false]);
  });

  it('learns what is already there at start, then notifies new things once, and takes them back when answered', async () => {
    const h = harness();
    h.n.check(snap({ tasks: [task('t0', { status: 'needs', busy: false, question: permission('old') })] }));
    const asking = snap({ tasks: [task('t0', { status: 'needs', busy: false, question: permission('old') }), task('t1', { status: 'needs', busy: false, question: permission() })] });
    h.n.check(asking);
    h.n.check(asking);
    expect(h.shown).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([{ id: 'needs:t1:q1', kind: 'needs', category: 'NEEDS_PERMISSION', projectId: 'p1', taskId: 't1', askId: 'q1', title: 'Task t1', body: 'Needs you: npm publish --tag next', sender: { name: 'Route planner', avatar: 'tuxedo' } }]);
    expect(h.badges).toEqual([1, 2]);
    // Answered (anywhere): it goes from the Mac. The phone never got it, so nothing to clear there.
    h.n.check(snap({ tasks: [task('t0', { status: 'needs', busy: false, question: permission('old') }), task('t1')] }));
    expect(h.hidden).toEqual([['needs:t1:q1']]);
    expect(h.clears).toEqual([]);
    expect(h.badges).toEqual([1, 2, 1]);
  });

  it('leaves a task that has waited for weeks out of the count, and counts it again once it asks anew', () => {
    const h = harness();
    const old = Date.now() - 20 * 86_400_000;
    h.n.check(snap({ tasks: [task('t0', { status: 'needs', busy: false, question: permission('old'), repliedAt: old }), task('t1', { status: 'needs', busy: false, question: permission() })] }));
    expect(h.badges.at(-1)).toBe(1);
    h.n.check(snap({ tasks: [task('t0', { status: 'needs', busy: false, question: permission('new') }), task('t1', { status: 'needs', busy: false, question: permission() })] }));
    expect(h.badges.at(-1)).toBe(2);
  });

  it('stays quiet for kinds turned off in Settings and for muted crew members, but still counts them', async () => {
    const h = harness();
    const asks = [task('t1', { status: 'needs', busy: false, question: permission() }), task('t2', { status: 'ready', busy: false, readyAt: 9, seenAt: 1, summary: 'Done it' })];
    // Ready is off: only the question notifies.
    h.n.check(snap({ settings: { notify: { ready: false } } }));
    h.n.check(snap({ settings: { notify: { ready: false } }, tasks: asks }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown.map((s) => s.id)).toEqual(['needs:t1:q1']);
    expect(h.badges.at(-1)).toBe(1);
    // A muted crew member notifies nothing, yet the Dock still counts its question.
    const m = harness();
    const muted = [project('p1', { muted: true }), project('p2')];
    m.n.check(snap({ projects: muted }));
    m.n.check(snap({ projects: muted, tasks: asks }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(m.shown).toEqual([]);
    expect(m.badges.at(-1)).toBe(1);
  });

  it('shows nothing for the chat you are looking at', async () => {
    const h = harness();
    h.n.check(snap());
    h.n.viewing = { projectId: 'p1', taskId: 't1' };
    h.n.check(snap({ tasks: [task('t1', { status: 'needs', busy: false, question: permission() })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([]);
    // Looking at the lead chat doesn't hide its tasks.
    h.n.viewing = { projectId: 'p1' };
    h.n.check(snap({ tasks: [task('t1', { status: 'needs', busy: false, question: permission() }), task('t2', { status: 'ready', busy: false, readyAt: 9, seenAt: 1, summary: 'Done it' })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown.map((s) => s.id)).toEqual(['ready:t2:9']);
    // Nor is the lead's own reply shown while you look at it.
    h.n.check(snap({ tasks: [task('t1', { status: 'needs', busy: false, question: permission() }), task('t2', { status: 'ready', busy: false, readyAt: 9, seenAt: 1, summary: 'Done it' })], messages: [msg({ text: 'Here you go' })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toHaveLength(1);
  });

  it('groups things from one project that arrive together, without buttons', async () => {
    const h = harness();
    h.n.check(snap());
    const ready = (id: string) => task(id, { status: 'ready', busy: false, readyAt: 20, seenAt: 1, summary: 'ok' });
    h.n.check(snap({ tasks: [ready('a')] }));
    await vi.advanceTimersByTimeAsync(500);
    h.n.check(snap({ tasks: [ready('a'), ready('b'), ready('c'), task('x', { projectId: 'p2', status: 'ready', busy: false, readyAt: 20, seenAt: 1, summary: 'Bot task', worktrees: [{ folderName: 'app' } as any], hasChanges: true })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toHaveLength(2);
    const group = h.shown.find((s) => s.projectId === 'p1')!;
    expect(group).toMatchObject({ kind: 'ready', category: 'DONE', title: 'Route planner', body: '3 tasks are ready' });
    expect(group.taskId).toBeUndefined();
    expect(group).not.toHaveProperty('reply');
    expect(h.shown.find((s) => s.projectId === 'p2')).toMatchObject({ id: 'ready:x:20', category: 'READY', body: 'Ready: Bot task', reply: true });
    // The group goes once all three were opened, not before.
    h.n.check(snap({ tasks: [ready('b'), ready('c'), { ...ready('a'), seenAt: 30 }] }));
    expect(h.hidden).toEqual([['ready:x:20']]);
    h.n.check(snap({ tasks: [{ ...ready('a'), seenAt: 30 }, { ...ready('b'), seenAt: 30 }, { ...ready('c'), seenAt: 30 }] }));
    expect(h.hidden[1]).toEqual([group.id]);
  });

  it('says Merged once, and nothing when you close a task', async () => {
    const h = harness();
    const ready = { status: 'ready' as const, busy: false, readyAt: 5, seenAt: 9 };
    h.n.check(snap({ tasks: [task('t1', ready), task('t2', ready), task('t3', { busy: false })] }));
    const merged = task('t1', { ...ready, settled: { kind: 'merged', at: 20 }, line: 'Merged on github.' });
    h.n.check(snap({ tasks: [merged, task('t2', { ...ready, status: 'done', line: 'Marked resolved.' }), task('t3', { busy: false, status: 'done', line: 'Closed.' })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([expect.objectContaining({ id: 'merged:t1:20', kind: 'done', category: 'DONE', body: 'Merged on github.' })]);
    h.n.check(snap({ tasks: [{ ...merged, status: 'done', settled: undefined }] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toHaveLength(1);
  });

  it('sends the result of a routine run that resolves during its own turn, once the turn ends, by its notify setting', async () => {
    // A routine run calls finish mid-turn: it turns Done while busy, and the ping waits for the turn to end.
    const routine = (id: string, notify: 'always' | 'changes' | 'needs_only') => ({ id, projectId: 'p1', name: 'TGV check', enabled: true, notify }) as any;
    const routines = [routine('r1', 'always'), routine('r2', 'changes'), routine('r3', 'needs_only')];
    const run = (id: string, routineId: string, o: Partial<Task> = {}) => task(id, { routineId, seenAt: 1, ...(o.status === 'done' ? { readyAt: 50 } : {}), ...o });
    const h = harness({ away: true });
    h.n.check(snap({ routines, tasks: [run('a', 'r1'), run('b', 'r2'), run('c', 'r2'), run('d', 'r3')] }));
    // Mid-turn: all four resolve (c with nothing new, so quiet), still busy.
    const doneBusy = [
      run('a', 'r1', { status: 'done', line: 'Tickets not on sale yet.' }),
      run('b', 'r2', { status: 'done', line: 'Two new replies.' }),
      run('c', 'r2', { status: 'done', line: 'Nothing new.', quiet: true, seenAt: Date.now() }),
      run('d', 'r3', { status: 'done', line: 'Checked.' }),
    ];
    h.n.check(snap({ routines, tasks: doneBusy }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([]);
    // The turn ends: always and changes-with-news notify, on the Mac and the phone; quiet and needs-only don't.
    h.n.check(snap({ routines, tasks: doneBusy.map((t) => ({ ...t, busy: false })) }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([expect.objectContaining({ kind: 'done', body: '2 updates' })]);
    expect(h.alerts.map(([n]) => n.id)).toEqual([h.shown[0].id]);
    // One alone reads as itself.
    const one = harness();
    one.n.check(snap({ routines, tasks: [run('a', 'r1')] }));
    one.n.check(snap({ routines, tasks: [doneBusy[0]] }));
    one.n.check(snap({ routines, tasks: [{ ...doneBusy[0], busy: false }] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(one.shown).toEqual([expect.objectContaining({ id: 'ready:a:50', taskId: 'a', body: 'Tickets not on sale yet.' })]);
  });

  it('pushes to the phone only while you are away, and clears it there once answered', async () => {
    const h = harness({ away: false });
    h.n.check(snap());
    const asking = snap({ tasks: [task('t1', { status: 'needs', busy: false, question: permission() })] });
    h.n.check(asking);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toHaveLength(1);
    expect(h.alerts).toEqual([]);
    // Still at the Mac a minute later: nothing.
    await vi.advanceTimersByTimeAsync(AWAY_CHECK_MS);
    expect(h.alerts).toEqual([]);
    // You walked away and the question is still open: the phone gets it, with the needs-you count as its badge.
    h.state.away = true;
    await vi.advanceTimersByTimeAsync(AWAY_CHECK_MS);
    expect(h.alerts).toEqual([[h.shown[0], 1]]);
    await vi.advanceTimersByTimeAsync(AWAY_CHECK_MS * 3);
    expect(h.alerts).toHaveLength(1);
    // Answered on the Mac: a silent push takes it off the phone.
    h.n.check(snap({ tasks: [task('t1')] }));
    expect(h.clears).toEqual([[['needs:t1:q1'], 0]]);
  });

  it('pushes at once when you are already away, and never without a key and a phone', async () => {
    const away = harness({ away: true });
    away.n.check(snap());
    away.n.check(snap({ tasks: [task('t1', { status: 'ready', busy: false, readyAt: 9, seenAt: 1, summary: 'ok' })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(away.alerts.map(([n]) => n.id)).toEqual(['ready:t1:9']);
    const none = harness({ away: true, ready: false });
    none.n.check(snap());
    none.n.check(snap({ tasks: [task('t1', { status: 'ready', busy: false, readyAt: 9, seenAt: 1, summary: 'ok' })] }));
    await vi.advanceTimersByTimeAsync(2000 + AWAY_CHECK_MS);
    expect(none.shown).toHaveLength(1);
    expect(none.alerts).toEqual([]);
  });
});

describe('a plain crew (no repo)', () => {
  const crew = (o: Partial<Project> = {}) => project('p1', { name: 'Trip helper', folders: [], ...o });
  const plain = (o: Partial<Snapshot> = {}) => snap({ projects: [crew()], ...o });
  /** Work started from a message in the crew's chat, and what it said there. */
  const job = (o: Partial<Task> = {}) => task('t1', { title: 'Compare trains', fromMessageId: 'u1', busy: false, ...o });
  const says = (text: string, kind: 'said' | 'done' | 'ask' = 'said', id = 't1') => msg({ text, fromTask: { id, title: 'Compare trains' }, news: { kind } });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends a reply as its own words, with no status word', () => {
    const reply = msg({ text: '## Trains\n\n**The 9:05** is the cheapest.' });
    expect(thingsOf(plain({ messages: [reply] }), new Map())).toEqual([expect.objectContaining({ key: `done:reply:${reply.id}`, title: 'Trip helper', body: 'Trains The 9:05 is the cheapest.' })]);
  });

  it('tells what its work said once, and nothing more as it turns Ready and Resolved', async () => {
    const h = harness();
    h.n.check(plain({ tasks: [job({ busy: true })] }));
    const result = says('The 9:05 is the cheapest.');
    // Said, but its turn is still ending.
    h.n.check(plain({ tasks: [job({ busy: true, status: 'ready', readyAt: 50, summary: 'Compared trains' })], messages: [result] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([]);
    h.n.check(plain({ tasks: [job({ status: 'ready', readyAt: 50, summary: 'Compared trains' })], messages: [result] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([expect.objectContaining({ id: `done:reply:${result.id}`, kind: 'done', category: 'DONE', title: 'Trip helper', body: 'The 9:05 is the cheapest.' })]);
    expect(h.shown[0].taskId).toBeUndefined();
    h.n.check(plain({ tasks: [job({ status: 'done', readyAt: 50, summary: 'Compared trains', line: 'Marked resolved.' })], messages: [result] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toHaveLength(1);
    expect(h.hidden).toEqual([]);
    // Opening the chat takes it back.
    h.n.check(plain({ projects: [crew({ seenAt: result.at + 1 })], tasks: [job({ status: 'done', readyAt: 50 })], messages: [result] }));
    expect(h.hidden).toEqual([[`done:reply:${result.id}`]]);
  });

  it('says nothing when a job is closed without a result, or a quiet one tidies itself away', async () => {
    const h = harness();
    h.n.check(plain({ tasks: [job(), task('t2', { busy: false, status: 'ready', readyAt: 50, seenAt: 60 })] }));
    h.n.check(plain({ tasks: [job({ status: 'done', line: 'Closed.' }), task('t2', { busy: false, status: 'done', readyAt: 50, seenAt: 60, autoResolved: true, line: 'Resolved.' })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([]);
  });

  it('sends the result of work that has no word in the chat, and not again when it is resolved', async () => {
    // A routine run resolves in its own turn; group work turns Ready first.
    const h = harness();
    const group = { threadId: 'th1', summary: 'Booked the table for four.' };
    h.n.check(plain({ tasks: [task('r', { routineId: 'r1' })] }));
    h.n.check(plain({ tasks: [task('r', { routineId: 'r1', busy: false, status: 'done', readyAt: 50, summary: 'Tickets are on sale.', line: 'Tickets are on sale.' })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.shown).toEqual([expect.objectContaining({ kind: 'done', category: 'DONE', title: 'Trip helper', body: 'Tickets are on sale.', taskId: 'r' })]);
    const g = harness();
    g.n.check(plain({ tasks: [task('g', group)] }));
    g.n.check(plain({ tasks: [task('g', { ...group, busy: false, status: 'ready', readyAt: 50 })] }));
    await vi.advanceTimersByTimeAsync(2000);
    g.n.check(plain({ tasks: [task('g', { ...group, busy: false, status: 'done', readyAt: 50, line: 'Marked resolved.' })] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(g.shown.map((s) => s.body)).toEqual(['Booked the table for four.']);
  });

  it('asks once when its work waits on you, in the name of the crew', () => {
    const card = 'Two trains.\n\n> [!CHOOSE] Which train?\n> - A · 9:05\n> - B · 10:20';
    const own = msg({ taskId: 't1', text: card });
    const things = thingsOf(plain({ tasks: [job({ status: 'needs', line: 'Which train?' })], messages: [own, says(card)] }), new Map());
    expect(things).toEqual([expect.objectContaining({ key: `needs:choose:${own.id}`, kind: 'needs', title: 'Trip helper', chat: 'p:p1', body: 'Needs you: Which train?' })]);
    // Finished, but its reply still offers a pick.
    const open = says(card);
    expect(thingsOf(plain({ tasks: [job({ status: 'done' })], messages: [open] }), new Map())).toEqual([expect.objectContaining({ key: `needs:choose:${open.id}`, kind: 'needs' })]);
    expect(thingsOf(plain({ tasks: [job({ status: 'done' })], messages: [open, msg({ role: 'user', text: 'A' })] }), new Map())).toEqual([]);
  });

  it('still says when something went wrong, without talking about tasks', () => {
    const bad = (text: string) => thingsOf(plain({ tasks: [job({ status: 'needs', question: { id: 'q', kind: 'error', text, options: ['Retry'] } })] }), new Map())[0].body;
    expect(bad('The task stopped: no internet')).toBe('Needs you: Something went wrong: no internet');
    expect(bad('You stopped this task.')).not.toMatch(/task/);
    expect(bad('Nothing is running on this task, though it still said Working. Continue picks it up where it stopped.')).not.toMatch(/task|Working/);
    expect(bad('Out of credit.')).toBe('Needs you: Out of credit.');
  });

  it('waits for the result while a job still runs, and keeps two results apart', () => {
    const on = says('Checking, back soon.');
    expect(thingsOf(plain({ tasks: [job({ status: 'working' })], messages: [on] }), new Map())).toEqual([]);
    const two = [says('The 9:05.'), says('Hotel booked.', 'said', 't2'), says('Which card?', 'ask', 't3')];
    const things = thingsOf(plain({ tasks: [job({ status: 'ready', readyAt: 5 }), job({ id: 't2', status: 'ready', readyAt: 5 })], messages: two }), new Map());
    expect(things.map((t) => t.body)).toEqual(['The 9:05.', 'Hotel booked.']);
    expect(groupBody(things)).toBe('2 new messages');
    expect(groupBody([{ kind: 'needs', plain: true }, { kind: 'done', plain: true }])).toBe('1 needs you, 1 new message');
  });

  it('follows the Replies switch, the mute and the chat you are looking at', async () => {
    const result = says('The 9:05.');
    const after = { tasks: [job({ status: 'ready', readyAt: 5 })], messages: [result] };
    for (const [o, look] of [[{ settings: { notify: { done: false } } }, false], [{ projects: [crew({ muted: true })] }, false], [{}, true]] as [Partial<Snapshot>, boolean][]) {
      const h = harness();
      h.n.check(plain({ ...o, tasks: [job({ busy: true })] }));
      if (look) h.n.viewing = { projectId: 'p1' };
      h.n.check(plain({ ...o, ...after }));
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.shown).toEqual([]);
    }
  });
});

describe('notification buttons', () => {
  it('answers Allow and Deny, merges, and opens the chat', async () => {
    const calls: string[] = [];
    const to = {
      answer: (t: string, q: string, a: string) => void calls.push(`answer ${t} ${q} ${a}`),
      merge: async (t: string) => void calls.push(`merge ${t}`),
      open: (p: string, t?: string) => void calls.push(`open ${p} ${t ?? ''}`.trim()),
    };
    await noteAction({ id: 'n', action: 'allow', projectId: 'p1', taskId: 't1', askId: 'q1' }, to);
    await noteAction({ id: 'n', action: 'deny', projectId: 'p1', taskId: 't1', askId: 'q1' }, to);
    await noteAction({ id: 'n', action: 'merge', projectId: 'p1', taskId: 't1' }, to);
    await noteAction({ id: 'n', action: 'review', projectId: 'p1', taskId: 't1' }, to);
    await noteAction({ id: 'n', action: 'open', projectId: 'p2' }, to);
    expect(calls).toEqual(['answer t1 q1 Allow', 'answer t1 q1 Deny', 'merge t1', 'open p1 t1', 'open p2']);
    // Already answered on the phone: nothing breaks.
    await expect(noteAction({ id: 'n', action: 'allow', taskId: 't1', askId: 'q1' }, { ...to, answer: () => { throw new Error('That question was already answered'); } })).resolves.toBeUndefined();
  });
});

describe('away from the Mac', () => {
  it.runIf(process.platform === 'win32')('gets real numbers from Windows', async () => {
    const now = await askWindowsIdle();
    expect(now).not.toBeNull();
    expect(now!.idle).toBeGreaterThanOrEqual(0);
  });

  it('reads idle time and the lock from ioreg', async () => {
    expect(idleSeconds('    | |     "HIDIdleTime" = 301000000000\n')).toBeCloseTo(301);
    expect(idleSeconds('nothing')).toBeNull();
    expect(screenLocked('"IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=Yes,"kCGSSessionOnConsoleKey"=Yes})')).toBe(true);
    expect(screenLocked('"IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes})')).toBe(false);
    const ioreg = (hid: string, root: string) => async (_c: string, args: string[]) => (args.includes('IOHIDSystem') ? hid : root);
    expect(await awayFromMac(ioreg('"HIDIdleTime" = 30000000000', ''), 'darwin')).toBe(false);
    expect(await awayFromMac(ioreg('"HIDIdleTime" = 300000000000', ''), 'darwin')).toBe(true);
    expect(await awayFromMac(ioreg('"HIDIdleTime" = 1000000000', '"CGSSessionScreenIsLocked"=Yes'), 'darwin')).toBe(true);
    expect(await awayFromMac(ioreg('', ''), 'linux')).toBe(false);
    // Windows: one line with the idle seconds and whether the lock screen is up.
    const win = (line: string) => async () => line;
    expect(await awayFromMac(win('30 0\r\n'), 'win32')).toBe(false);
    expect(await awayFromMac(win('300 0\r\n'), 'win32')).toBe(true);
    expect(await awayFromMac(win('2 1\r\n'), 'win32')).toBe(true);
    expect(await awayFromMac(win(''), 'win32')).toBe(false);
  });
});

describe('the app', () => {
  let tmp: string;
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('notifies a Ready task but not a quiet "started a task" reply, and puts the needs-you count on the badge', { timeout: 20_000 }, async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-notify-'));
    const shown: PushNote[] = [];
    const badges: number[] = [];
    const app = await startApp({ dataDir: tmp, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(tmp), token: 'tok', noMcpCheck: true, notify: { show: (n) => shown.push(n), badge: (n) => badges.push(n) }, notifyGroupMs: 50, away: async () => false, relayUrl: 'http://127.0.0.1:9' });
    const api = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    };
    try {
      // A repo, so the task has something to merge and stops at Ready.
      const repo = path.join(tmp, 'repo');
      fs.mkdirSync(repo);
      const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo });
      g('init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(repo, 'README.md'), '# r\n');
      g('add', '.');
      g('commit', '-q', '-m', 'init');
      const p = await api('POST', '/api/projects', { name: 'KL', folders: [repo] });
      await api('POST', `/api/projects/${p.id}/seen`);
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
      await app.orch.idle();
      for (let i = 0; i < 50 && !shown.some((n) => n.kind === 'ready'); i++) await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 100));
      const s = await api('GET', '/api/state');
      // The lead's "I started a task" line is quiet (the card says it), so only the Ready task pings.
      expect(shown.map((n) => n.kind).sort()).toEqual(['ready']);
      expect(shown.find((n) => n.kind === 'ready')).toMatchObject({ category: 'READY', taskId: s.tasks[0].id, title: s.tasks[0].title });
      expect(badges.every((b) => b === 0)).toBe(true);
      // Looking at that task in a focused window, a new one for it isn't shown; the viewing call is local only.
      expect(await api('POST', '/api/viewing', { looking: true, projectId: p.id, taskId: s.tasks[0].id })).toEqual({ ok: true });
      expect(app.notifier.viewing).toEqual({ projectId: p.id, taskId: s.tasks[0].id });
    } finally {
      await app.close();
    }
  });

  it('a plain crew: a finished job is one message from the crew, and closing it later is silent', { timeout: 20_000 }, async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-notify-'));
    const shown: PushNote[] = [];
    const app = await startApp({ dataDir: tmp, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(tmp), token: 'tok', noMcpCheck: true, notify: { show: (n) => shown.push(n), badge: () => {} }, notifyGroupMs: 50, away: async () => false, relayUrl: 'http://127.0.0.1:9' });
    const api = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    };
    try {
      const p = await api('POST', '/api/projects', { name: 'Trip helper', folders: [] });
      await api('POST', `/api/projects/${p.id}/seen`);
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
      await app.orch.idle();
      await vi.waitFor(() => expect(shown).toHaveLength(1), 5000);
      let s = (await api('GET', '/api/state')) as Snapshot;
      const said = s.messages.find((m) => !m.taskId && m.news && m.fromTask)!;
      expect(shown[0]).toMatchObject({ id: 'done:reply:' + said.id, kind: 'done', title: 'Trip helper' });
      expect(shown[0].body).not.toMatch(/^(Resolved|Ready|Done):/);
      const row = s.projects[0].lastLine;
      expect(row).not.toMatch(/is ready|resolved/i);
      await api('POST', `/api/tasks/${s.tasks[0].id}/done`);
      await app.orch.idle();
      await new Promise((r) => setTimeout(r, 300));
      s = await api('GET', '/api/state');
      expect(s.tasks[0].status).toBe('done');
      expect(s.projects[0].lastLine).not.toMatch(/resolved/i);
      expect(shown).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('notifies when a routine run finishes, by its notify setting', { timeout: 20_000 }, async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-notify-'));
    const shown: PushNote[] = [];
    // Like a real agent, it goes on writing its last reply for a moment after finish, so the app sees the run Done while its turn is still on.
    class WritesAfterFinish extends FakeEngine {
      async run(req: Parameters<FakeEngine['run']>[0]) {
        const res = await super.run(req);
        if (req.role === 'task') await new Promise((r) => setTimeout(r, 300));
        return res;
      }
    }
    const app = await startApp({ dataDir: tmp, port: 0, engine: new WritesAfterFinish(), secrets: new FileSecrets(tmp), token: 'tok', noMcpCheck: true, notify: { show: (n) => shown.push(n), badge: () => {} }, notifyGroupMs: 50, away: async () => false, relayUrl: 'http://127.0.0.1:9' });
    const api = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    };
    const runOf = async (routineId: string) => {
      await api('POST', `/api/routines/${routineId}/run`);
      await app.orch.idle();
      await new Promise((r) => setTimeout(r, 300));
      return ((await api('GET', '/api/state')).tasks as Task[]).find((t) => t.routineId === routineId)!;
    };
    try {
      // No repo: a run has nothing to merge, so it resolves inside its own turn, the way the owner's routines do.
      const p = await api('POST', '/api/projects', { name: 'Movie', folders: [] });
      const schedule = { kind: 'daily', hour: 8, minute: 0, timezone: 'UTC' };
      const always = await api('POST', '/api/routines', { projectId: p.id, name: 'TGV check', prompt: 'Check TGV for tickets', schedule, notify: 'always' });
      const t = await runOf(always.id);
      expect(t.status).toBe('done');
      // It comes from the crew, in its own words, and its row in the sidebar reads the same.
      expect(shown).toEqual([expect.objectContaining({ id: `ready:${t.id}:${t.readyAt}`, kind: 'done', category: 'DONE', taskId: t.id, title: 'Movie' })]);
      expect(shown[0].body).not.toMatch(/resolved|ready:/i);
      expect(shown[0].body.slice(0, 20)).toBe(replyText(t.summary!).slice(0, 20));
      expect((await api('GET', '/api/state')).projects[0].lastLine).not.toMatch(/resolved|is ready/i);
      // Needs only: a run that just finishes stays quiet.
      const needsOnly = await api('POST', '/api/routines', { projectId: p.id, name: 'Inbox check', prompt: 'Check the inbox', schedule, notify: 'needs_only' });
      expect((await runOf(needsOnly.id)).status).toBe('done');
      expect(shown).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});
