import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { fakeSignIn, isSignInError } from '../src/server/sign-in-errors';
import { isTransientError, planLimit } from '../src/server/orchestrator';
import { MainAgents } from '../src/server/agents';
import { thingsOf } from '../src/server/notify';
import type { Snapshot } from '../src/shared/types';

describe('telling an expired sign-in from other errors', () => {
  const signIn = [
    'Not logged in · Please run /login',
    'OAuth token has expired. Please obtain a new token or refresh your existing token.',
    'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}',
    'OAuth token revoked',
    'unexpected status 401 Unauthorized: Your refresh token was already used. Please log out and sign in again.',
    'Authentication required',
    'auth_required',
    'API key not valid. Please pass a valid API key.',
    'Invalid API key · Fix external API key',
    'Antigravity isn’t signed in. In Settings, AI & Usage, sign in with Google or add a Gemini API key.',
  ];
  const notSignIn = [
    'fetch failed',
    'socket hang up',
    'read ECONNRESET',
    'API Error: 529 Overloaded',
    'stream ended unexpectedly',
    "You've hit your usage limit · resets 3pm",
    '429 RESOURCE_EXHAUSTED: quota exceeded',
    'Codex stopped without saying why.',
    'The model claude-old does not exist',
  ];

  it.each(signIn)('reads "%s" as a sign-in that stopped working', (t) => expect(isSignInError(t)).toBe(true));
  it.each(notSignIn)('does not read "%s" as one', (t) => expect(isSignInError(t)).toBe(false));

  it('never retries one as a network error, nor holds it as a plan limit', () => {
    for (const t of signIn) {
      expect(isTransientError(t)).toBe(false);
      expect(planLimit(t)).toBeNull();
    }
  });
});

/** The fake engine, remembering every turn it was given. */
class Spy extends FakeEngine {
  turns: TurnRequest[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    this.turns.push(req);
    return super.run(req);
  }
}

describe('a sign-in that expires mid-chat', { timeout: 30000 }, () => {
  let tmp: string;
  let spy: Spy;
  let app: Awaited<ReturnType<typeof startApp>>;
  let api: (method: string, p: string, body?: unknown) => Promise<any>;
  const until = async (f: () => Promise<boolean>, ms = 8000) => {
    const end = Date.now() + ms;
    while (!(await f())) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const claude = async () => (await api('GET', '/api/agents')).agents.find((a: any) => a.id === 'claude');

  beforeEach(async () => {
    process.env.SURFERS_FAKE_SIGNIN_MS = '100';
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-signin-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    spy = new Spy();
    app = await startApp({ dataDir: data, port: 0, engine: spy, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
    api = async (method, p, body) => {
      const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
      return j;
    };
  });

  afterEach(async () => {
    fakeSignIn.expired.clear();
    delete process.env.SURFERS_FAKE_SIGNIN_MS;
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('says the sign-in expired (not "not connected"), keeps the message, and sends it only on Try again after signing in', async () => {
    const p = await api('POST', '/api/projects', { name: 'site' });
    fakeSignIn.expired.add('claude');
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Why did the deploy fail?' });
    await until(async () => (await api('GET', '/api/state')).messages.some((m: any) => m.blocked));
    let st = await api('GET', '/api/state');
    const block = st.messages.find((m: any) => m.blocked);
    expect(block.blocked).toEqual({ agent: 'claude', why: 'signin' });
    expect(block.text).toMatch(/Your Claude sign-in expired/);
    expect(st.messages.find((m: any) => m.role === 'user').waiting).toBe(true);
    expect(st.messages.some((m: any) => m.role === 'assistant')).toBe(false);
    // Settings and the model picker say it too.
    expect(await claude()).toMatchObject({ expired: 'plan', tone: 'need', line: expect.stringMatching(/^Sign-in expired/) });

    const before = spy.turns.length;
    // Sign in again: straight into the AI's own sign-in, then it's back.
    expect((await api('POST', '/api/agents/claude/sign-in-again')).agents.find((a: any) => a.id === 'claude').waiting).toBe('sign-in');
    await until(async () => !(await claude()).expired);
    expect((await claude()).waiting).toBeUndefined();
    // Signed in again: nothing goes by itself (the owner picks Try again)...
    await app.orch.checkWaiting();
    await new Promise((r) => setTimeout(r, 300));
    expect(spy.turns.length).toBe(before);
    expect((await api('GET', '/api/state')).messages.some((m: any) => m.blocked?.why === 'signin')).toBe(true);
    // ...until Try again.
    await api('POST', `/api/projects/${p.id}/retry`);
    await until(async () => (await api('GET', '/api/state')).messages.some((m: any) => m.role === 'assistant'));
    st = await api('GET', '/api/state');
    expect(st.messages.some((m: any) => m.blocked || m.waiting)).toBe(false);
    expect(spy.turns[spy.turns.length - 1].prompt).toMatch(/Why did the deploy fail\?/);
  });

  it('a message sent while the sign-in is known to be gone waits with the sign-in card, not "isn\'t connected"', async () => {
    const p = await api('POST', '/api/projects', { name: 'site' });
    app.orch.agents!.signInFailed('claude', 'plan');
    app.orch.agents!.ready = async () => false;
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Hello' });
    await until(async () => (await api('GET', '/api/state')).messages.some((m: any) => m.blocked));
    expect((await api('GET', '/api/state')).messages.find((m: any) => m.blocked).blocked).toEqual({ agent: 'claude', why: 'signin' });
    expect(spy.turns.length).toBe(0);
  });

  it('a task stops as Needs you with Sign in on its card, and Continue carries on after signing in', async () => {
    const p = await api('POST', '/api/projects', { name: 'site' });
    fakeSignIn.expired.add('claude');
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Fix the upload test', brief: 'Fix it' });
    await until(async () => (await api('GET', '/api/state')).tasks.find((x: any) => x.id === t.id)?.question?.signIn === 'claude');
    const task = (await api('GET', '/api/state')).tasks.find((x: any) => x.id === t.id);
    expect(task.status).toBe('needs');
    expect(task.question).toMatchObject({ kind: 'error', signIn: 'claude', options: ['Continue'], text: expect.stringMatching(/Your Claude sign-in expired/) });
    fakeSignIn.expired.clear();
    app.orch.agents!.signInWorked('claude');
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: task.question.id, answer: 'Continue' });
    await until(async () => !(await api('GET', '/api/state')).tasks.find((x: any) => x.id === t.id)?.question?.signIn);
  });
});

describe('MainAgents remembers which sign-ins were lost', () => {
  const view = { ready: true, plan: true };
  function agents(dir: string) {
    const st = { ...view };
    const a = new MainAgents({
      store: { data: { settings: {} }, changed() {} } as any,
      secrets: { get: async () => null } as any,
      openai: { view: async () => ({ codex: { state: 'ready' }, chatgpt: false }) } as any,
      terminal: async () => undefined,
      lostFile: path.join(dir, 'sign-ins-lost.json'),
      claude: async () => ({ ready: st.ready, plan: st.plan, key: false, line: st.ready ? 'Connected' : 'Not connected · sign in to Claude Code', tone: st.ready ? 'ok' : 'need' }),
    });
    return { a, st };
  }

  it('reads a plan sign-in that went away by itself as expired, and a new sign-in as back', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-lost-'));
    const { a, st } = agents(dir);
    expect((await a.one('claude')).expired).toBeUndefined();
    Object.assign(st, { ready: false, plan: false });
    expect(await a.one('claude')).toMatchObject({ expired: 'plan', ready: false, line: expect.stringMatching(/^Sign-in expired/) });
    // Kept across a restart.
    expect(agents(dir).a.lostSignIn('claude')).toBe('plan');
    Object.assign(st, { ready: true, plan: true });
    expect((await a.one('claude')).expired).toBeUndefined();
    expect(agents(dir).a.lostSignIn('claude')).toBeUndefined();
  });

  it('a sign-out from the app is not an expired sign-in', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-lost-'));
    const { a, st } = agents(dir);
    await a.one('claude');
    a.signedOut('claude');
    Object.assign(st, { ready: false, plan: false });
    expect((await a.one('claude')).expired).toBeUndefined();
  });

  it('a turn that works clears it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-lost-'));
    const { a } = agents(dir);
    await a.one('claude');
    a.signInFailed('claude');
    expect((await a.one('claude')).expired).toBe('plan');
    a.signInWorked('claude');
    expect((await a.one('claude')).expired).toBeUndefined();
  });
});

describe('notifications', () => {
  it('pings once per waiting chat when its AI’s sign-in expired', () => {
    const data = {
      projects: [{ id: 'p1', name: 'Surfers Dev', seenAt: 0 }],
      tasks: [],
      messages: [
        { id: 'm1', projectId: 'p1', role: 'user', text: 'Hi', at: 1, waiting: true },
        { id: 'm2', projectId: 'p1', role: 'system', text: 'Your Claude sign-in expired. Sign in again to carry on. Your message is saved.', at: 2, blocked: { agent: 'claude', why: 'signin' } },
      ],
    } as unknown as Snapshot;
    const things = thingsOf(data, new Map()).filter((t) => t.key.startsWith('needs:signin'));
    expect(things).toHaveLength(1);
    expect(things[0].body).toMatch(/^Needs you: Your Claude sign-in expired/);
  });
});
