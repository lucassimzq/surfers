import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { isAgentCommand } from '../src/server/agent-processes';
import { isTransientError, planLimit } from '../src/server/orchestrator';
import { PHONE_ROUTES } from '../src/server/relay-link';

class ControlledEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    if (this.script) {
      const r = await this.script(req);
      if (r) return r;
    }
    return super.run(req);
  }
}

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();

function repo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  g(dir, 'add', '.');
  g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

let tmp: string;
let engine: ControlledEngine;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-pc-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new ControlledEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
  api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, {
      method,
      headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('prompt control: queue, interject, stop, delivery state, and bug fixes', { timeout: 20_000 }, () => {
  it('queues multiple follow-ups while busy, lets you edit/cancel, combines remaining into one turn, and sets delivery state', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    let releaseTurn1!: () => void;
    const turn1Done = new Promise<void>((r) => (releaseTurn1 = r));
    let turn1Started!: () => void;
    const onTurn1 = new Promise<void>((r) => (turn1Started = r));
    const prompts: string[] = [];
    engine.script = async (req) => {
      prompts.push(req.prompt);
      if (prompts.length === 1) {
        turn1Started();
        await turn1Done;
        req.onText('Done with part 1.');
        return { sessionId: 's1' };
      }
      req.onText('Done with combined follow-ups.');
      return { sessionId: 's1' };
    };

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Start work' });
    await onTurn1;

    // First message is now marked read by agent.
    let st = await api('GET', '/api/state');
    const firstMsg = st.messages.find((m: any) => m.role === 'user' && m.text === 'Start work');
    expect(firstMsg.delivery).toBe('read');

    // Send 3 messages while busy -> all go to persistent queue, not messages yet.
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'First follow-up' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Typo follow-up' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Cancel me' });

    st = await api('GET', '/api/state');
    expect(st.queued).toHaveLength(3);
    expect(st.messages.filter((m: any) => m.role === 'user')).toHaveLength(1);

    // Edit the second and cancel the third.
    await api('PATCH', `/api/queued/${st.queued[1].id}`, { text: 'Edited follow-up' });
    await api('DELETE', `/api/queued/${st.queued[2].id}`);

    st = await api('GET', '/api/state');
    expect(st.queued.map((q: any) => q.text)).toEqual(['First follow-up', 'Edited follow-up']);

    // Finish turn 1 -> remaining 2 queued items combine into a single turn 2!
    releaseTurn1();
    await app.orch.idle();

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe('First follow-up\n\nEdited follow-up');
    st = await api('GET', '/api/state');
    expect(st.queued).toHaveLength(0);
    const userMsgs = st.messages.filter((m: any) => m.role === 'user');
    expect(userMsgs.map((m: any) => [m.text, m.delivery])).toEqual([
      ['Start work', 'read'],
      ['First follow-up', 'read'],
      ['Edited follow-up', 'read'],
    ]);
  });

  it('pauses queued messages on Stop instead of firing them behind Stopped, and runs them on Resume', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    let started!: () => void;
    const onStart = new Promise<void>((r) => (started = r));
    const prompts: string[] = [];
    engine.script = async (req) => {
      prompts.push(req.prompt);
      if (prompts.length === 1) {
        started();
        return new Promise((resolve) => {
          req.signal.addEventListener('abort', () => resolve({ sessionId: 's1', error: 'Stopped' }));
        });
      }
      const fin = req.tools.find((x) => x.name === 'finish');
      if (fin) await fin.run({ summary: 'Finished resumed work.' });
      return { sessionId: 's1' };
    };

    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Long task', brief: 'Do stuff' });
    await onStart;

    // Queue a message while task is running, then hit Stop.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'After this, add tests' });
    await api('POST', `/api/tasks/${t.id}/stop`);
    await app.orch.idle();

    // Must NOT have run turn 2; queued message is paused and task is Needs you: You stopped this task.
    expect(prompts).toHaveLength(1);
    let st = await api('GET', '/api/state');
    const taskNow = st.tasks.find((x: any) => x.id === t.id);
    expect(taskNow.status).toBe('needs');
    expect(taskNow.question?.text).toContain('You stopped this task');
    expect(st.queued).toHaveLength(1);
    expect(st.queued[0].paused).toBe(true);

    // Resuming queue drains and executes the paused item cleanly.
    await api('POST', `/api/tasks/${t.id}/queue/resume`);
    await app.orch.idle();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe('After this, add tests');
    st = await api('GET', '/api/state');
    expect(st.queued).toHaveLength(0);
  });

  it('supports Send now interject mid-turn without showing the yellow Stopped card', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    let started!: () => void;
    const onStart = new Promise<void>((r) => (started = r));
    const prompts: string[] = [];
    engine.script = async (req) => {
      prompts.push(req.prompt);
      if (prompts.length === 1) {
        started();
        return new Promise((resolve) => {
          req.signal.addEventListener('abort', () => resolve({ sessionId: 's1', error: 'Stopped' }));
        });
      }
      req.onText('Switched direction as asked.');
      const fin = req.tools.find((x) => x.name === 'finish');
      if (fin) await fin.run({ summary: 'Kept the dark header.' });
      return { sessionId: 's1' };
    };

    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Redesign', brief: 'Redesign header' });
    await onStart;

    // Queue a prompt, then promote it with Send now!
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Actually keep the dark header' });
    let st = await api('GET', '/api/state');
    const qid = st.queued[0].id;
    await api('POST', `/api/queued/${qid}/send-now`);
    await app.orch.idle();

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('[The owner interjected while you were working:]');
    expect(prompts[1]).toContain('Actually keep the dark header');

    st = await api('GET', '/api/state');
    const msgs = st.messages.filter((m: any) => m.taskId === t.id);
    expect(msgs.some((m: any) => m.role === 'system' && m.text === 'Interjected mid-turn.')).toBe(true);
    expect(st.tasks.find((x: any) => x.id === t.id).question).toBeUndefined();
  });

  it('resolves a pending permission card when the owner types a reply instead of tapping Allow/Deny (no deadlock)', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    await api('PATCH', `/api/projects/${p.id}`, { commands: 'ask' });

    let permResult: any;
    let asked!: () => void;
    const onAsk = new Promise<void>((r) => (asked = r));
    engine.script = async (req) => {
      const pPromise = req.canUseTool('Bash', { command: 'npm run deploy' });
      // Wait a tick for question to be set.
      setTimeout(() => asked(), 30);
      permResult = await pPromise;
      const fin = req.tools.find((x) => x.name === 'finish');
      if (fin) await fin.run({ summary: 'Used dry-run instead.' });
      return { sessionId: 's1' };
    };

    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Deploy', brief: 'Run deploy' });
    await onAsk;

    let st = await api('GET', '/api/state');
    expect(st.tasks.find((x: any) => x.id === t.id).question?.kind).toBe('permission');

    // Owner types a reply instead of pressing Allow or Deny.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Use --dry-run instead' });
    await app.orch.idle();

    expect(permResult).toEqual({
      allow: false,
      message: 'The owner did not allow that and replied instead: Use --dry-run instead',
    });
    st = await api('GET', '/api/state');
    expect(st.tasks.find((x: any) => x.id === t.id).question).toBeUndefined();
    const userMsg = st.messages.find((m: any) => m.taskId === t.id && m.role === 'user' && m.text === 'Use --dry-run instead');
    expect(userMsg?.delivery).toBe('read');
  });

  it('deduplicates messages with the same idempotencyKey', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Hello once', idempotencyKey: 'key-123' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Hello once', idempotencyKey: 'key-123' });
    await app.orch.idle();
    const st = await api('GET', '/api/state');
    expect(st.messages.filter((m: any) => m.role === 'user' && m.text === 'Hello once')).toHaveLength(1);
  });

  it('refuses the same suggestion after a restart, and takes it again once its queued copy is cancelled', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    const send = (key: string) => api('POST', `/api/projects/${p.id}/messages`, { text: 'Take screenshots', idempotencyKey: key });
    const mine = async () => (await api('GET', '/api/state')).messages.filter((m: any) => m.role === 'user' && m.text === 'Take screenshots');
    await send('next:m1:Take screenshots');
    await app.orch.idle();
    // What a restart leaves: the saved messages, and nothing in memory.
    const queues = (app.orch as any).queues;
    queues.seenKeys.clear();
    queues.seenLoaded = false;
    await send('next:m1:Take screenshots');
    await app.orch.idle();
    expect(await mine()).toHaveLength(1);

    const q = queues.enqueuePrompt({ projectId: p.id, text: 'Take screenshots', kind: 'paused', idempotencyKey: 'next:m2:Take screenshots' });
    queues.seenKeys.add('next:m2:Take screenshots');
    await send('next:m2:Take screenshots');
    expect(await mine()).toHaveLength(1);
    await api('DELETE', `/api/queued/${q.id}`);
    await send('next:m2:Take screenshots');
    await app.orch.idle();
    expect(await mine()).toHaveLength(2);
  });

  it('recognizes all 5 agent CLI command names in AgentProcesses and exposes queue routes to phones', () => {
    expect(isAgentCommand('/usr/local/bin/claude -p --output-format stream-json')).toBe(true);
    expect(isAgentCommand('/Users/me/.ao/codex app-server')).toBe(true);
    expect(isAgentCommand('/Users/me/.ao/opencode-cli/2.6.7/opencode acp')).toBe(true);
    expect(isAgentCommand('/opt/homebrew/bin/grok --acp')).toBe(true);
    expect(isAgentCommand('node /app/node_modules/@google/gemini-cli/dist/index.js --experimental-acp')).toBe(true);
    expect(isAgentCommand('/Users/me/.local/bin/agy --acp')).toBe(true);
    expect(isAgentCommand('/bin/zsh -l')).toBe(false);
    expect(isAgentCommand('python3 server.py')).toBe(false);

    const has = (method: string, url: string) => PHONE_ROUTES.some(([m, re]) => m === method && re.test(url));
    expect(has('PATCH', '/api/queued/qp_abc123')).toBe(true);
    expect(has('DELETE', '/api/queued/qp_abc123')).toBe(true);
    expect(has('POST', '/api/queued/qp_abc123/send-now')).toBe(true);
    expect(has('POST', '/api/projects/p_1/queue/resume')).toBe(true);
    expect(has('POST', '/api/tasks/t_1/queue/resume')).toBe(true);
  });
});

describe('prompt control PR 2: slow, retrying, stalled & failing providers', { timeout: 20_000 }, () => {
  it('auto-retries transient 529/503 errors with backoff and succeeds on the same session', async () => {
    app.orch.retryDelays = [25, 25, 25];
    const p = await api('POST', '/api/projects', { name: 'P' });
    let calls = 0;
    const seenSessions: (string | undefined)[] = [];
    engine.script = async (req) => {
      calls++;
      seenSessions.push(req.sessionId);
      if (calls < 3) return { sessionId: 'sess-retry', error: '529 Overloaded: provider busy' };
      req.onText('Succeeded after transient errors.');
      return { sessionId: req.sessionId || 'sess-retry' };
    };

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Hello' });
    await app.orch.idle();

    expect(calls).toBe(3);
    expect(seenSessions).toEqual([undefined, 'sess-retry', 'sess-retry']);
    const st = await api('GET', '/api/state');
    expect(st.messages.some((m: any) => m.role === 'assistant' && m.text.includes('Succeeded after transient errors'))).toBe(true);
    expect(st.projects[0].leadHealth).toBeUndefined();
  });

  it('transitions turn health through slow -> stalled when silent, and clears on activity or completion', async () => {
    app.orch.watchdogSlowMs = 40;
    app.orch.watchdogStallMs = 110;
    const p = await api('POST', '/api/projects', { name: 'P' });
    let finishTurn!: () => void;
    const gate = new Promise<void>((r) => (finishTurn = r));
    const phases: string[] = [];
    engine.script = async (req) => {
      await gate;
      req.onText('Finally answered.');
      return { sessionId: 's1' };
    };

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Wait slowly' });
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 20));
      const h = app.store.project(p.id).leadHealth?.phase;
      if (h && phases.at(-1) !== h) phases.push(h);
      if (h === 'stalled') break;
    }
    expect(phases).toContain('slow');
    expect(phases).toContain('stalled');

    finishTurn();
    await app.orch.idle();
    expect(app.store.project(p.id).leadHealth).toBeUndefined();
  });

  it('gives lead hard errors a BlockCard with retry & Switch AI recovery', async () => {
    app.orch.retryDelays = [10];
    const p = await api('POST', '/api/projects', { name: 'P' });
    let fail = true;
    engine.script = async (req) => {
      // A hard error that isn't a sign-in (a 401 gets the sign-in card instead: sign-in-expired.test.ts).
      if (fail) return { error: '400 Bad Request: the prompt is too long for this model' };
      req.onText('Recovered on retry.');
      return { sessionId: 's2' };
    };

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Please help' });
    await app.orch.idle();

    let st = await api('GET', '/api/state');
    const card = st.messages.find((m: any) => m.blocked?.why === 'error');
    expect(card).toBeTruthy();
    expect(card.blocked.error).toContain('400 Bad Request');
    const userMsg = st.messages.find((m: any) => m.role === 'user' && m.text === 'Please help');
    expect(userMsg.waiting).toBe(true);
    expect(userMsg.delivery).toBe('queued');

    // Retry succeeds and clears the block card!
    fail = false;
    await api('POST', `/api/projects/${p.id}/retry`);
    await app.orch.idle();
    st = await api('GET', '/api/state');
    expect(st.messages.some((m: any) => m.blocked)).toBe(false);
    expect(st.messages.some((m: any) => m.role === 'assistant' && m.text === 'Recovered on retry.')).toBe(true);
  });

  it('parses clock times, seconds, and ISO timestamps in planLimit and classifies transient errors accurately', () => {
    const base = new Date(2026, 10, 23, 14, 0, 0).getTime(); // 2:00 PM local
    const clock = planLimit('Usage limit reached · resets 3:30 PM', base);
    expect(clock?.resetAt).toBe(new Date(2026, 10, 23, 15, 30, 0).getTime());

    const secs = planLimit('429 Too Many Requests: retry-after 45s', base);
    expect(secs?.resetAt).toBe(base + 45_000);

    const iso = planLimit('Rate limit exceeded until 2026-11-24T00:00:00Z', base);
    expect(iso?.resetAt).toBe(Date.parse('2026-11-24T00:00:00Z'));

    expect(isTransientError('529 Overloaded')).toBe(true);
    expect(isTransientError('fetch failed: ECONNRESET')).toBe(true);
    expect(isTransientError('503 Service Unavailable')).toBe(true);
    expect(isTransientError('401 invalid api key')).toBe(false);
    expect(isTransientError('Stopped')).toBe(false);
  });
});

describe('prompt control PR 3: Run later, schedule_prompt & after_task triggers', { timeout: 20_000 }, () => {
  it('schedules a prompt for a future time, fires it when due, and exposes schedule_prompt tool to agents', async () => {
    const p = await api('POST', '/api/projects', { name: 'P' });
    const prompts: string[] = [];
    engine.script = async (req) => {
      prompts.push(req.prompt);
      if (prompts.length === 1) {
        const sched = req.tools.find((x) => x.name === 'schedule_prompt');
        expect(sched).toBeTruthy();
        await sched!.run({ text: 'Check CI status', in_minutes: 30 });
        req.onText('Scheduled CI check in 30 minutes.');
        return { sessionId: 's1' };
      }
      req.onText('CI is green.');
      return { sessionId: 's1' };
    };

    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Check CI in 30 min' });
    await app.orch.idle();

    let st = await api('GET', '/api/state');
    expect(st.queued).toHaveLength(1);
    expect(st.queued[0]).toMatchObject({ kind: 'scheduled', text: 'Check CI status' });
    expect(st.queued[0].runAt).toBeGreaterThan(Date.now() + 25 * 60_000);

    // Not due yet -> checkScheduled does not fire it.
    app.orch.checkScheduled(Date.now());
    expect(prompts).toHaveLength(1);

    // Fast-forward time past runAt -> fires automatically!
    app.orch.checkScheduled(st.queued[0].runAt + 1000);
    await app.orch.idle();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe('Check CI status');
    const after = await api('GET', '/api/state');
    expect(after.queued).toHaveLength(0);
    // The agent set it for itself, so it isn't something you said.
    expect(after.messages.filter((m: any) => m.role === 'user').map((m: any) => m.text)).toEqual(['Check CI in 30 min']);
    expect(after.messages.find((m: any) => m.app?.kind === 'followup')).toMatchObject({ role: 'system', text: 'Check CI status', app: { words: 'Check CI status', at: st.queued[0].runAt } });
  });

  it('triggers after_task prompts when the dependency task becomes Ready or Resolved, and parks paused if deleted', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    let finishDep!: () => void;
    const depGate = new Promise<void>((r) => (finishDep = r));
    let depStarted!: () => void;
    const onDepStart = new Promise<void>((r) => (depStarted = r));
    const leadPrompts: string[] = [];
    engine.script = async (req) => {
      if (req.role === 'lead') {
        leadPrompts.push(req.prompt);
        req.onText('Running follow-up now.');
        return { sessionId: 'lead1' };
      }
      depStarted();
      await depGate;
      const fin = req.tools.find((x) => x.name === 'finish');
      if (fin) await fin.run({ summary: 'Auth refactor finished.' });
      return { sessionId: 'task1' };
    };

    const dep = await app.orch.startTask(app.store.project(p.id), { title: 'Auth refactor', brief: 'Refactor auth' });
    await onDepStart;

    // Schedule a lead prompt after Auth refactor finishes.
    await api('POST', `/api/projects/${p.id}/queued`, { text: 'Start billing migration', kind: 'after_task', afterTaskId: dep.id });
    expect(leadPrompts).toHaveLength(0);
    expect((await api('GET', '/api/state')).queued).toHaveLength(1);

    // Finish dependency task -> scheduled prompt fires automatically!
    finishDep();
    await app.orch.idle();
    expect(leadPrompts).toHaveLength(1);
    expect(leadPrompts[0]).toContain('Start billing migration');
    const fired = await api('GET', '/api/state');
    expect(fired.queued).toHaveLength(0);
    // You scheduled it: still your message, with what it waited for.
    expect(fired.messages.find((m: any) => m.text === 'Start billing migration')).toMatchObject({ role: 'user', scheduled: { after: 'Auth refactor' } });

    // Phone routes include POST /api/projects/:id/queued and /api/tasks/:id/queued.
    const has = (method: string, url: string) => PHONE_ROUTES.some(([m, re]) => m === method && re.test(url));
    expect(has('POST', '/api/projects/p_1/queued')).toBe(true);
    expect(has('POST', '/api/tasks/t_1/queued')).toBe(true);
  });
});

describe('prompt control PR 4: app-managed Background Jobs with auto report-back', { timeout: 20_000 }, () => {
  it('runs a background job across turns, keeps task calmly Working while waiting, and auto-wakes task on exit with tail output', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    const prompts: string[] = [];
    let jobId = '';
    engine.script = async (req) => {
      prompts.push(req.prompt);
      if (prompts.length === 1) {
        const runBg = req.tools.find((x) => x.name === 'run_background');
        expect(runBg).toBeTruthy();
        const out = await runBg!.run({ command: 'echo "step 1 ok" && sleep 0.25 && echo "all 42 tests passed"', label: 'Test suite' });
        const m = String(out).match(/\((job_[\w]+)\)/);
        expect(m).toBeTruthy();
        jobId = m![1];
        // End turn cleanly without calling finish -> task should stay Working while job runs!
        req.onText('Started the test suite in the background.');
        return { sessionId: 's1' };
      }
      // Second turn: woken automatically when the background job exited!
      const fin = req.tools.find((x) => x.name === 'finish');
      if (fin) await fin.run({ summary: 'All 42 tests passed in background job.' });
      return { sessionId: 's1' };
    };

    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Run tests', brief: 'Run full test suite' });
    // Wait until turn 2 completes after job exits!
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 50));
      if (prompts.length >= 2) break;
    }
    await app.orch.idle();

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('[Background job "Test suite"');
    expect(prompts[1]).toContain('passed');
    expect(prompts[1]).toContain('all 42 tests passed');

    const st = await api('GET', '/api/state');
    const msgs = st.messages.filter((m: any) => m.taskId === t.id);
    // The chat gets one line that is the app's, in the activity row of the turn it started. Never your bubble.
    const report = msgs.filter((m: any) => m.app?.kind === 'job');
    expect(report).toHaveLength(1);
    expect(report[0]).toMatchObject({ role: 'system', text: 'Test suite passed after 1s.', app: { job: { id: jobId, label: 'Test suite', state: 'passed' } } });
    expect(report[0].app.job.tail).toContain('all 42 tests passed');
    expect(msgs.find((m: any) => m.id === report[0].app.job.runId)?.role).toBe('run');
    expect(msgs.some((m: any) => m.role === 'user')).toBe(false);
    expect((await api('GET', `/api/jobs/${jobId}/log?full=1`)).text).toContain('step 1 ok');
    const logRes = await api('GET', `/api/jobs/${jobId}/log`);
    expect(logRes.job.status).toBe('done');
    expect(logRes.text).toContain('all 42 tests passed');
  });

  it('tells a busy agent when its turn ends, in full, and never as your message or in your queue', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    const prompts: string[] = [];
    let midway: any;
    engine.script = async (req) => {
      prompts.push(req.prompt);
      if (prompts.length === 1) {
        const run = req.tools.find((x) => x.name === 'run_background')!;
        await run.run({ command: 'echo nope && exit 2', label: 'Full check' });
        await run.run({ command: 'echo fine', label: 'Lint' });
        for (let i = 0; i < 80 && (app.store.data.queued || []).length < 2; i++) await new Promise((r) => setTimeout(r, 50));
        midway = await api('GET', '/api/state');
        req.onText('Both are running.');
        return { sessionId: 's1' };
      }
      await req.tools.find((x) => x.name === 'finish')!.run({ summary: 'Done.' });
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Check', brief: 'Run the checks' });
    for (let i = 0; i < 160 && prompts.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    await app.orch.idle();

    // Waiting its turn, it is a plain line even for a phone that lists the whole queue.
    expect(midway.queued.map((q: any) => q.text).sort()).toEqual(['Full check failed after 1s.', 'Lint passed after 1s.']);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('[Background job "Full check" (job_');
    expect(prompts[1]).toContain('failed (exit 2)');
    expect(prompts[1]).toContain('Carry on from here.');
    const msgs = (await api('GET', '/api/state')).messages.filter((m: any) => m.taskId === t.id);
    expect(msgs.some((m: any) => m.role === 'user')).toBe(false);
    const reports = msgs.filter((m: any) => m.app?.job);
    expect(reports).toHaveLength(2);
    expect(new Set(reports.map((m: any) => m.app.job.runId)).size).toBe(1);
    expect(msgs.some((m: any) => m.id === reports[0].app.job.runId && m.role === 'run')).toBe(true);
    expect(JSON.stringify(reports.map((m: any) => [m.text, m.app.job.label, m.app.job.tail]))).not.toMatch(/job_|Carry on|\/T\//);
  });

  it('a report held back by Stop shows as a line and is told with the next turn', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    const prompts: string[] = [];
    engine.script = async (req) => {
      prompts.push(req.prompt);
      if (prompts.length > 1) return { sessionId: 's1' };
      await req.tools.find((x) => x.name === 'run_background')!.run({ command: 'exit 3', label: 'Full check' });
      await new Promise<void>((r) => req.abort.signal.addEventListener('abort', () => r()));
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Check', brief: 'Run the checks' });
    for (let i = 0; i < 80 && !(app.store.data.queued || []).length; i++) await new Promise((r) => setTimeout(r, 50));
    app.orch.stopTask(t.id);
    await app.orch.idle();
    expect(app.store.data.queued || []).toHaveLength(0);
    expect(app.store.data.messages.find((m) => m.taskId === t.id && m.app?.job)?.text).toBe('Full check failed after 1s.');
    app.orch.sendTask(t.id, 'Carry on');
    await app.orch.idle();
    expect(prompts[1]).toContain('[Background job "Full check"');
  });

  it('lets the user stop a running background job via API and exposes job routes to phones', async () => {
    const p = await api('POST', '/api/projects', { name: 'P', folders: [repo(path.join(tmp, 'app'))] });
    let jobId = '';
    engine.script = async (req) => {
      const runBg = req.tools.find((x) => x.name === 'run_background')!;
      const out = await runBg.run({ command: 'sleep 30', label: 'Long server' });
      jobId = String(out).match(/\((job_[\w]+)\)/)![1];
      return { sessionId: 's1' };
    };

    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Server', brief: 'Start long job' });
    await app.orch.idle();

    // Task stayed Working (not Needs you: stopped without finishing) while background job runs!
    let st = await api('GET', '/api/state');
    const taskNow = st.tasks.find((x: any) => x.id === t.id);
    expect(taskNow.status).toBe('working');
    expect(taskNow.line).toContain('Waiting on Long server');
    expect(st.jobs.some((j: any) => j.id === jobId && j.status === 'running')).toBe(true);

    // Stop the job via API.
    await api('POST', `/api/jobs/${jobId}/stop`);
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50));
      if (app.orch.jobs.get(jobId)?.status === 'stopped') break;
    }
    expect(app.orch.jobs.get(jobId)?.status).toBe('stopped');
    expect(app.store.data.messages.find((m) => m.app?.job?.id === jobId)).toMatchObject({ role: 'system', app: { job: { state: 'stopped', byYou: true } } });

    const has = (method: string, url: string) => PHONE_ROUTES.some(([m, re]) => m === method && re.test(url));
    expect(has('GET', '/api/jobs/job_123/log')).toBe(true);
    expect(has('POST', '/api/jobs/job_123/stop')).toBe(true);
  });
});
