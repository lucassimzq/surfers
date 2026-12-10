import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { TurnToolServer } from '../src/server/turn-tools';
import type { Task } from '../src/shared/types';

/* Feedback while agents work: a question never dies quietly, and a message you send is never swallowed. */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a tool call that waits on you', () => {
  let server: http.Server;
  let tools: TurnToolServer;
  let answer: (s: string) => void;
  let dropped: string[];
  let turn: ReturnType<TurnToolServer['open']>;

  beforeEach(async () => {
    tools = new TurnToolServer();
    tools.keepAliveMs = 30;
    server = http.createServer((req, res) => void tools.handle(req, res, new URL(req.url || '/', 'http://x').pathname));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    tools.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    dropped = [];
    turn = tools.open({
      tools: [{ name: 'ask_user', description: 'Asks', shape: { question: z.string() }, run: () => new Promise<string>((r) => (answer = r)) }],
      canUseTool: async () => ({ allow: true }),
      server: 'surfers',
      dropped: (name) => dropped.push(name),
    });
  });

  afterEach(async () => {
    turn.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const call = (signal?: AbortSignal) =>
    fetch(turn.url, {
      method: 'POST',
      signal,
      headers: { ...turn.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_user', arguments: { question: 'Which one?' }, _meta: { progressToken: 'p1' } } }),
    });

  it('answers at once with a stream, says it is still there while it waits, then sends the result', async () => {
    // The headers come back before the tool has an answer: a CLI that hears nothing gives up after five minutes.
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    let text = '';
    const read = async (until: (s: string) => boolean) => {
      while (!until(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += Buffer.from(value).toString('utf8');
      }
    };
    await read((s) => (s.match(/^: waiting$/gm) || []).length >= 2);
    expect((text.match(/^: waiting$/gm) || []).length).toBeGreaterThanOrEqual(2);
    // Claude Code drops a call with "no response or progress for 300s": progress is what it counts.
    await read((s) => (s.match(/notifications\/progress/g) || []).length >= 2);
    expect(text).toContain('"progressToken":"p1"');
    expect(text).not.toContain('"result"');
    answer('The blue one');
    await read((s) => s.includes('"result"'));
    const data = text.split('\n').find((l) => l.startsWith('data: ') && l.includes('"result"'))!;
    expect(JSON.parse(data.slice(6)).result.content[0].text).toBe('The blue one');
    expect(dropped).toEqual([]);
  });

  it('tells the turn when the connection closes before the answer', async () => {
    const stop = new AbortController();
    const res = await call(stop.signal);
    expect(res.status).toBe(200);
    stop.abort();
    for (let i = 0; i < 100 && !dropped.length; i++) await wait(10);
    expect(dropped).toEqual(['ask_user']);
  });
});

class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    if (req.role === 'task' && this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    return super.run(req);
  }
}

describe('a question nobody waits for any more', { timeout: 20_000 }, () => {
  let tmp: string;
  let engine: ScriptEngine;
  let app: Awaited<ReturnType<typeof startApp>>;
  let api: (method: string, p: string, body?: unknown) => Promise<any>;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-feedback-'));
    engine = new ScriptEngine();
    app = await startApp({ dataDir: tmp, port: 0, engine, secrets: new FileSecrets(tmp), token: 'tok' });
    api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
      return j;
    };
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const toolOf = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name)!;
  const taskTurns = () => engine.reqs.filter((r) => r.role === 'task');

  /** A task that asks, hears nothing (its call to the app dropped), says so and ends its turn. */
  async function askedAndGaveUp(): Promise<Task> {
    const p = await api('POST', '/api/projects', { name: 'Release' });
    engine.script = async (req) => {
      if (taskTurns().length > 1) {
        req.onText('On it.');
        await toolOf(req, 'finish').run({ summary: 'Released.' });
        return { sessionId: 's1' };
      }
      // The answer never comes back to this call, as when Claude Code gives up on it.
      void toolOf(req, 'ask_user').run({ question: 'Approve the Mac build?', options: ['Approve', 'Not yet'] });
      await wait(20);
      req.onText('The Mac build is waiting for your approval.');
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Release 0.1.0', brief: 'Release it' });
    await app.orch.idle();
    return app.store.task(t.id);
  }

  it('keeps the question open after the turn, and starts a turn when you write instead of swallowing it', async () => {
    const t = await askedAndGaveUp();
    expect(taskTurns()).toHaveLength(1);
    expect(t).toMatchObject({ status: 'needs', busy: false });
    expect(t.question?.text).toBe('Approve the Mac build?');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'I see the release CI is up, can you release on my behalf' });
    await app.orch.idle();
    // Before: the message went to a waiter nobody listened to, and the task said Working for hours with nothing running.
    expect(taskTurns()).toHaveLength(2);
    expect(taskTurns()[1].prompt).toContain('can you release on my behalf');
    expect(app.store.task(t.id).question).toBeUndefined();
    expect(app.store.task(t.id).status).not.toBe('working');
  });

  it('starts a turn with your pick when you tap an option on that question', async () => {
    const t = await askedAndGaveUp();
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question!.id, answer: 'Approve' });
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(2);
    expect(taskTurns()[1].prompt).toContain('Approve the Mac build?');
    expect(taskTurns()[1].prompt).toContain('Their answer: Approve');
  });

  it('takes your answer in the next turn when the call dropped but the turn goes on', async () => {
    const p = await api('POST', '/api/projects', { name: 'Release' });
    let go: () => void = () => {};
    const held = new Promise<void>((r) => (go = r));
    engine.script = async (req) => {
      if (taskTurns().length > 1) {
        req.onText('Thanks, approving.');
        await toolOf(req, 'finish').run({ summary: 'Approved.' });
        return { sessionId: 's1' };
      }
      void toolOf(req, 'ask_user').run({ question: 'Approve the Mac build?', options: ['Approve', 'Not yet'] });
      await wait(10);
      req.onToolDropped?.('ask_user');
      await held;
      req.onText('Still building.');
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Release 0.1.0', brief: 'Release it' });
    for (let i = 0; i < 100 && !app.store.task(t.id).question; i++) await wait(10);
    await wait(30);
    const q = app.store.task(t.id).question!;
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: q.id, answer: 'Approve' });
    go();
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(2);
    expect(taskTurns()[1].prompt).toContain('Their answer: Approve');
  });
});

describe('working with nothing behind it, quiet jobs and long stalls', { timeout: 30_000 }, () => {
  let tmp: string;
  let engine: ScriptEngine;
  let app: Awaited<ReturnType<typeof startApp>>;
  let api: (method: string, p: string, body?: unknown) => Promise<any>;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-feedback-'));
    engine = new ScriptEngine();
    app = await startApp({ dataDir: tmp, port: 0, engine, secrets: new FileSecrets(tmp), token: 'tok' });
    api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
      return j;
    };
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const toolOf = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name)!;
  const taskTurns = () => engine.reqs.filter((r) => r.role === 'task');
  const start = async (script: NonNullable<ScriptEngine['script']>) => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    engine.script = script;
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Check the release', brief: 'Check it' });
    return { p, id: t.id };
  };

  it('says so when a task still reads Working but nothing runs for it, and Continue picks it up', async () => {
    const { id } = await start(async (req) => {
      req.onText(taskTurns().length === 1 ? 'Looked around.' : 'Carried on and finished.');
      await toolOf(req, 'finish').run({ summary: 'Done.' });
      return { sessionId: 's1' };
    });
    await app.orch.idle();
    const t = app.store.task(id);
    // Something lost track of it (before the fix: an answer that went to a waiter nobody listened to).
    t.status = 'working';
    t.question = undefined;
    const now = Date.now();
    app.orch.checkIdle(now);
    expect(t.question).toBeUndefined();
    app.orch.checkIdle(now + app.orch.idleWorkingMs - 1);
    expect(t.question).toBeUndefined();
    app.orch.checkIdle(now + app.orch.idleWorkingMs);
    expect(t).toMatchObject({ status: 'needs', question: { kind: 'error', options: ['Continue'] } });
    expect(t.question!.text).toContain('Nothing is running');
    await api('POST', `/api/tasks/${id}/answer`, { questionId: t.question!.id, answer: 'Continue' });
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(2);
  });

  it('leaves a task alone while a turn, a background job or the app itself works for it', async () => {
    let go: () => void = () => {};
    const held = new Promise<void>((r) => (go = r));
    const { id } = await start(async (req) => {
      if (taskTurns().length > 1) {
        await toolOf(req, 'finish').run({ summary: 'Done.' });
        return { sessionId: 's1' };
      }
      await held;
      await toolOf(req, 'run_background').run({ command: 'sleep 30', label: 'Wait for CI' });
      req.onText('Waiting on CI.');
      return { sessionId: 's1' };
    });
    const far = Date.now() + 10 * app.orch.idleWorkingMs;
    // A running turn.
    for (let i = 0; i < 100 && !app.store.task(id).busy; i++) await wait(10);
    app.orch.checkIdle(Date.now());
    app.orch.checkIdle(far);
    expect(app.store.task(id).question).toBeUndefined();
    go();
    await app.orch.idle();
    // Waiting on its background job.
    const t = app.store.task(id);
    expect(t).toMatchObject({ status: 'working', busy: false });
    app.orch.checkIdle(Date.now());
    app.orch.checkIdle(far);
    expect(t.question).toBeUndefined();
    app.orch.jobs.stopForTask(id);
  });

  it('wakes the task once when its job printed nothing for a long time, and once when it ran past its limit', async () => {
    const { id } = await start(async (req) => {
      if (taskTurns().length === 1) await toolOf(req, 'run_background').run({ command: 'echo started; sleep 30', label: 'Wait for approval', max_minutes: 45 });
      req.onText(taskTurns().length === 1 ? 'Waiting on the release run.' : 'It waits on your approval of the Mac build.');
      return { sessionId: 's1' };
    });
    await app.orch.idle();
    const job = app.orch.jobs.runningFor(id)[0];
    expect(job).toMatchObject({ label: 'Wait for approval', maxMinutes: 45 });
    for (let i = 0; i < 100 && !app.orch.jobs.get(job.id)!.tail; i++) await wait(20);
    const last = app.orch.jobs.get(job.id)!.lastOutputAt!;
    // Not yet.
    app.orch.checkJobs(last + app.orch.jobQuietMs - 1000);
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(1);
    // Quiet for half an hour: one turn to look at it, and a line in the chat.
    app.orch.checkJobs(last + app.orch.jobQuietMs);
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(2);
    expect(taskTurns()[1].prompt).toContain('has printed nothing for 30 minutes');
    expect(taskTurns()[1].prompt).toContain('stop_job');
    expect(app.store.task(id)).toMatchObject({ status: 'working', line: 'Waiting on Wait for approval…' });
    app.orch.checkJobs(last + app.orch.jobQuietMs + 60_000);
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(2);
    // Past the limit the agent gave: asked once more, and you get a notification until you open the task.
    app.orch.checkJobs(job.startedAt + 45 * 60_000);
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(3);
    expect(taskTurns()[2].prompt).toContain('has run for 45 minutes');
    const { thingsOf } = await import('../src/server/notify');
    const s = await api('GET', '/api/state');
    const late = thingsOf(s, new Map()).find((x) => x.key === `job:${job.id}:late`);
    expect(late).toMatchObject({ kind: 'needs', taskId: id, body: 'Still running after 45m: Wait for approval' });
    s.tasks.find((x: Task) => x.id === id).seenAt = Date.now() + 46 * 60_000;
    expect(thingsOf(s, new Map()).some((x) => x.key === `job:${job.id}:late`)).toBe(false);
    app.orch.checkJobs(job.startedAt + 300 * 60_000);
    await app.orch.idle();
    expect(taskTurns()).toHaveLength(3);
    app.orch.jobs.stopForTask(id);
  });

  it('does not call a long command slow, and notifies you after a long stall', async () => {
    app.orch.watchdogSlowMs = 30;
    app.orch.watchdogStallMs = 60;
    app.orch.watchdogNotifyMs = 120;
    let go: () => void = () => {};
    let held = new Promise<void>((r) => (go = r));
    const { id } = await start(async (req) => {
      if (taskTurns().length === 1) req.onStep('Ran make check', 'Bash');
      await held;
      req.onText('Done.');
      await toolOf(req, 'finish').run({ summary: 'Done.' });
      return { sessionId: 's1' };
    });
    // A command is running: silence is the command, not the AI.
    await wait(200);
    expect(app.store.task(id).liveHealth?.phase).toBe('active');
    go();
    await app.orch.idle();
    // No tool open and nothing for a long time: stalled, then worth a notification.
    held = new Promise<void>((r) => (go = r));
    await api('POST', `/api/tasks/${id}/messages`, { text: 'And again' });
    for (let i = 0; i < 100 && !app.store.task(id).liveHealth?.long; i++) await wait(10);
    expect(app.store.task(id).liveHealth).toMatchObject({ phase: 'stalled', long: true });
    const { thingsOf } = await import('../src/server/notify');
    const s = await api('GET', '/api/state');
    expect(thingsOf(s, new Map()).find((x) => x.key.startsWith(`stalled:${id}:`))).toMatchObject({ kind: 'needs', body: 'Needs you: no response for 10 minutes. Retry it or stop it.' });
    go();
    await app.orch.idle();
    expect(app.store.task(id).liveHealth).toBeUndefined();
  });

  it('puts a card or line made mid-turn above the live run, so the run stays the last thing in the chat', async () => {
    let go: () => void = () => {};
    const held = new Promise<void>((r) => (go = r));
    const { id } = await start(async (req) => {
      req.onStep('Read notes.md', 'Read');
      await toolOf(req, 'show_artifact').run({ title: 'Plan', content: '<!doctype html><p>Plan</p>' });
      await held;
      req.onText('Here is the plan.');
      await toolOf(req, 'finish').run({ summary: 'Planned.' });
      return { sessionId: 's1' };
    });
    const mine = () => app.store.data.messages.filter((m) => m.taskId === id);
    for (let i = 0; i < 200 && !mine().some((m) => m.role === 'artifact'); i++) await wait(10);
    const { runShowsAtEnd } = await import('../src/shared/run-at-end');
    expect(mine().at(-1)).toMatchObject({ role: 'run', run: { live: true } });
    expect(mine().at(-2)?.role).toBe('artifact');
    expect(runShowsAtEnd(mine())).toBe(true);
    go();
    await app.orch.idle();
    // The answer still comes after the run.
    expect(mine().at(-1)).toMatchObject({ role: 'assistant', text: 'Here is the plan.' });
  });

  it('sends what you wrote while it worked once you continue after the app was closed', async () => {
    const { p, id } = await start(async (req) => {
      req.onText(taskTurns().length === 1 ? 'First pass done.' : 'Got your notes.');
      await toolOf(req, 'finish').run({ summary: 'Done.' });
      return { sessionId: 's1' };
    });
    await app.orch.idle();
    const t = app.store.task(id);
    // As after a restart mid-turn: the card, and your follow-up held in the tray.
    t.status = 'needs';
    t.question = { id: 'q_cut', kind: 'error', text: 'The app was closed while this task was working, so it stopped partway. Continue to pick up where it left off.', options: ['Continue'] };
    app.store.data.queued = [{ id: 'qp_1', projectId: p.id, taskId: id, text: 'Hey this keeps popping up', kind: 'next', paused: true, createdAt: Date.now() }];
    await api('POST', `/api/tasks/${id}/answer`, { questionId: 'q_cut', answer: 'Continue' });
    await app.orch.idle();
    expect(taskTurns().map((r) => r.prompt).join('\n')).toContain('Hey this keeps popping up');
    expect((app.store.data.queued || []).filter((q) => q.taskId === id)).toEqual([]);
  });
});
