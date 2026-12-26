import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, checkAgentKey } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { PHONE_ROUTES } from '../src/server/relay-link';
import { MAC } from '../src/server/platform';

/** The fake engine, remembering every turn it was given. */
class Spy extends FakeEngine {
  turns: TurnRequest[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    this.turns.push(req);
    return super.run(req);
  }
}

let tmp: string;
let spy: Spy;
let app: Awaited<ReturnType<typeof startApp>>;
let api: (method: string, p: string, body?: unknown) => Promise<any>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-agents-srv-'));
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
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const until = async (f: () => Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('main agents', () => {
  it('lists every agent; Gemini offers no plan sign-in', async () => {
    const v = await api('GET', '/api/agents');
    expect(v.default).toBe('claude');
    expect(v.agents.map((a: any) => a.id)).toEqual(['claude', 'codex', 'grok', 'gemini', 'antigravity', 'opencode', 'openrouter', 'custom']);
    expect(v.agents.find((a: any) => a.id === 'antigravity')).toMatchObject({ installed: false, canPlan: true, canKey: true, ready: false, line: 'Not connected · installs Antigravity CLI when you connect' });
    const gem = v.agents.find((a: any) => a.id === 'gemini');
    expect(gem).toMatchObject({ canPlan: false, canKey: true, ready: false, line: `Not connected · Gemini CLI is on this ${MAC}, API key only`, tone: '' });
    await expect(api('POST', '/api/agents/gemini/sign-in')).rejects.toMatchObject({ status: 404 });
  });

  it('ChatGPT sign-in: waiting as soon as it starts, then connected; a failure comes back as the error', async () => {
    process.env.SURFERS_FAKE_SIGNIN_MS = '150';
    try {
      const codex = (v: any) => v.agents.find((a: any) => a.id === 'codex');
      expect(codex(await api('POST', '/api/agents/codex/sign-in'))).toMatchObject({ waiting: 'sign-in', line: 'Finish signing in, in your browser' });
      await until(async () => codex(await api('GET', '/api/agents')).plan);
      process.env.SURFERS_FAKE_CODEX_SIGNIN = 'fail';
      await api('POST', '/api/agents/codex/sign-out');
      await api('POST', '/api/agents/codex/sign-in');
      await until(async () => !!codex(await api('GET', '/api/agents')).error);
      const failed = codex(await api('GET', '/api/agents'));
      expect(failed.waiting).toBeUndefined();
      expect(failed).toMatchObject({ tone: 'need', error: 'Codex couldn’t reach OpenAI. Check your internet connection.' });
      // Trying again clears the old error at once.
      expect(codex(await api('POST', '/api/agents/codex/sign-in')).error).toBeUndefined();
    } finally {
      delete process.env.SURFERS_FAKE_SIGNIN_MS;
      delete process.env.SURFERS_FAKE_CODEX_SIGNIN;
    }
  });

  it('installs a missing Gemini CLI with progress on the row, and shows why when it fails', async () => {
    process.env.SURFERS_FAKE_GEMINI = 'missing';
    process.env.SURFERS_FAKE_INSTALL_MS = '300';
    try {
      const gem = (v: any) => v.agents.find((a: any) => a.id === 'gemini');
      expect(gem(await api('GET', '/api/agents'))).toMatchObject({ installed: false, line: 'Not connected · API key only, installs Gemini CLI' });
      // A key saved before Gemini CLI is there doesn't connect it, and the row says what's missing.
      await api('POST', '/api/accounts', { name: 'gemini', value: 'AIza' + 'x'.repeat(35) });
      expect(gem(await api('GET', '/api/agents'))).toMatchObject({ ready: false, tone: 'need', line: 'Not connected · install Gemini CLI to use your key' });
      process.env.SURFERS_FAKE_INSTALL = 'fail';
      const started = gem(await api('POST', '/api/agents/gemini/install', { program: true }));
      expect(started).toMatchObject({ waiting: 'install', tone: 'work', setup: { state: 'installing', progress: 0 } });
      expect(started.line).toMatch(/^Installing Gemini CLI… \d+%$/);
      await until(async () => gem(await api('GET', '/api/agents')).setup?.state === 'failed');
      expect(gem(await api('GET', '/api/agents'))).toMatchObject({ retry: true, tone: 'need', line: 'Couldn’t install Gemini CLI · The download stopped: no internet connection.', setup: { error: 'The download stopped: no internet connection.' } });
      delete process.env.SURFERS_FAKE_INSTALL;
      // Try again from the row (no program flag) installs again, then the saved key connects it.
      await api('POST', '/api/agents/gemini/install');
      await until(async () => gem(await api('GET', '/api/agents')).installed);
      expect(gem(await api('GET', '/api/agents'))).toMatchObject({ ready: true, tone: 'ok' });
    } finally {
      delete process.env.SURFERS_FAKE_GEMINI;
      delete process.env.SURFERS_FAKE_INSTALL_MS;
      delete process.env.SURFERS_FAKE_INSTALL;
    }
  });

  it('Antigravity: installs agy, signs in with Google in the browser, cancels and signs out', async () => {
    process.env.SURFERS_FAKE_INSTALL_MS = '100';
    process.env.SURFERS_FAKE_SIGNIN_MS = '300';
    const agy = (v: any) => v.agents.find((a: any) => a.id === 'antigravity');
    try {
      await expect(api('POST', '/api/agents/antigravity/sign-in')).rejects.toMatchObject({ status: 400 });
      expect(agy(await api('POST', '/api/agents/antigravity/install', { program: true }))).toMatchObject({ waiting: 'install', setup: { state: 'installing', progress: 0 } });
      await until(async () => agy(await api('GET', '/api/agents')).installed);
      expect(agy(await api('GET', '/api/agents'))).toMatchObject({ ready: false, line: `Not connected · Antigravity CLI is on this ${MAC}` });
      // Cancel stops the wait without signing in.
      expect(agy(await api('POST', '/api/agents/antigravity/sign-in'))).toMatchObject({ waiting: 'sign-in', tone: 'work', line: 'Finish signing in, in your browser' });
      expect(agy(await api('DELETE', '/api/agents/antigravity/sign-in')).waiting).toBeUndefined();
      await new Promise((r) => setTimeout(r, 400));
      expect(agy(await api('GET', '/api/agents')).plan).toBe(false);
      // A failed sign-in says why; the next try clears it.
      process.env.SURFERS_FAKE_AGY_SIGNIN = 'fail';
      await api('POST', '/api/agents/antigravity/sign-in');
      await until(async () => !!agy(await api('GET', '/api/agents')).error);
      expect(agy(await api('GET', '/api/agents'))).toMatchObject({ tone: 'need', line: 'Couldn’t sign in · the sign-in was cancelled in the browser' });
      delete process.env.SURFERS_FAKE_AGY_SIGNIN;
      expect(agy(await api('POST', '/api/agents/antigravity/sign-in')).error).toBeUndefined();
      await until(async () => agy(await api('GET', '/api/agents')).plan);
      expect(agy(await api('GET', '/api/agents'))).toMatchObject({ ready: true, tone: 'ok', line: 'Connected · your Google AI plan through Antigravity CLI', models: [{ id: 'gemini-4-neon' }, { id: 'claude-opus-5-5' }] });
      // Cancel with nothing waiting changes nothing; Sign out signs out.
      expect(agy(await api('DELETE', '/api/agents/antigravity/sign-in'))).toMatchObject({ plan: true, ready: true });
      expect(agy(await api('POST', '/api/agents/antigravity/sign-out'))).toMatchObject({ plan: false, ready: false });
    } finally {
      delete process.env.SURFERS_FAKE_INSTALL_MS;
      delete process.env.SURFERS_FAKE_SIGNIN_MS;
      delete process.env.SURFERS_FAKE_AGY_SIGNIN;
    }
  });

  it('Cancel on a Grok sign-in stops the wait instead of signing out', async () => {
    process.env.SURFERS_FAKE_INSTALL_MS = '100';
    const grok = (v: any) => v.agents.find((a: any) => a.id === 'grok');
    await api('POST', '/api/agents/grok/install');
    await until(async () => grok(await api('GET', '/api/agents')).installed);
    expect(grok(await api('POST', '/api/agents/grok/sign-in')).waiting).toBe('sign-in');
    expect(grok(await api('DELETE', '/api/agents/grok/sign-in')).waiting).toBeUndefined();
    delete process.env.SURFERS_FAKE_INSTALL_MS;
  });

  it('starts new projects on the default agent with one of its models, and keeps efforts the model has', async () => {
    await api('POST', '/api/agents/default', { agent: 'codex' });
    const p = await api('POST', '/api/projects', { name: 'Icons' });
    expect(p).toMatchObject({ agent: 'codex', model: 'gpt-6.2-sol' });
    const g = await api('POST', '/api/projects', { name: 'Grok one', agent: 'grok', model: 'grok-4.6', effort: 'max' });
    expect(g).toMatchObject({ agent: 'grok', model: 'grok-4.6', effort: 'xhigh' });
    await expect(api('POST', '/api/agents/default', { agent: 'llama' })).rejects.toMatchObject({ status: 400 });
  });

  it('runs the lead on its agent, and a switch starts a new session that opens with the conversation so far', async () => {
    await new FileSecrets(path.join(tmp, 'data')).set('openai', 'sk-test'); // Codex is connected, so the message isn't held
    const p = await api('POST', '/api/projects', { name: 'Switch', agent: 'codex' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'what is up' });
    await until(async () => spy.turns.length === 1 && !(await api('GET', '/api/state')).projects[0].leadBusy);
    expect(spy.turns[0]).toMatchObject({ role: 'lead', agent: 'codex', model: 'gpt-6.2-sol' });
    const sid = (await api('GET', '/api/state')).projects[0].leadSessionId;
    expect(sid).toBeTruthy();

    const moved = await api('PATCH', `/api/projects/${p.id}`, { agent: 'claude' });
    expect(moved).toMatchObject({ agent: 'claude', model: 'claude-opus-5-5' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'and now' });
    await until(async () => spy.turns.length === 2 && !(await api('GET', '/api/state')).projects[0].leadBusy);
    expect(spy.turns[1].agent).toBe('claude');
    expect(spy.turns[1].sessionId).toBeUndefined();
    expect(spy.turns[1].prompt).toMatch(/^\[You are taking over this conversation from another agent; you are now Claude\. The conversation so far, oldest first:\]\nOwner: what is up\n/);
    expect(spy.turns[1].prompt).toMatch(/\n\nand now$/);
    // The next turn resumes the new session as usual.
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'again' });
    await until(async () => spy.turns.length === 3 && !(await api('GET', '/api/state')).projects[0].leadBusy);
    expect(spy.turns[2].sessionId).toBeTruthy();
    expect(spy.turns[2].prompt).toBe('again');
  });

  it("starts tasks on the project's agent and moves a task to another agent from its menu", async () => {
    await new FileSecrets(path.join(tmp, 'data')).set('openai', 'sk-test');
    const p = await api('POST', '/api/projects', { name: 'Tasks', agent: 'codex', model: 'gpt-6.2-sol' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the thing' });
    await until(async () => (await api('GET', '/api/state')).tasks.length === 1);
    const t = (await api('GET', '/api/state')).tasks[0];
    expect(t).toMatchObject({ agent: 'codex', model: 'gpt-6.2-sol' });
    await until(async () => spy.turns.some((x) => x.role === 'task'));
    expect(spy.turns.find((x) => x.role === 'task')).toMatchObject({ agent: 'codex', writeRoots: expect.any(Array) });
    const moved = await api('PATCH', `/api/tasks/${t.id}`, { agent: 'gemini' });
    expect(moved).toMatchObject({ agent: 'gemini', model: 'gemini-3.5-flash' });
    const effort = await api('PATCH', `/api/tasks/${t.id}`, { model: 'gemini-3.5-flash', effort: 'low' });
    expect(effort).toMatchObject({ agent: 'gemini', model: 'gemini-3.5-flash' });
    await expect(api('PATCH', `/api/tasks/${t.id}`, { agent: 'nope' })).rejects.toMatchObject({ status: 400 });
  });

  it('stamps replies with their model, notes a switch once, and hands a task over to the new AI', async () => {
    await new FileSecrets(path.join(tmp, 'data')).set('openai', 'sk-test');
    const p = await api('POST', '/api/projects', { name: 'Handover', agent: 'codex', model: 'gpt-6.2-sol' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'build the thing' });
    await until(async () => (await api('GET', '/api/state')).tasks.length === 1);
    const t = (await api('GET', '/api/state')).tasks[0];
    await until(async () => {
      const s = await api('GET', '/api/state');
      return !s.tasks[0].busy && s.messages.some((m: any) => m.taskId === t.id && m.role === 'assistant');
    });
    let s = await api('GET', '/api/state');
    const reply = s.messages.find((m: any) => m.taskId === t.id && m.role === 'assistant');
    expect(reply.by).toMatchObject({ agent: 'codex', model: 'gpt-6.2-sol' });
    expect(s.messages.find((m: any) => m.projectId === p.id && !m.taskId && m.role === 'assistant').by).toMatchObject({ agent: 'codex' });

    // Two picks before its next reply make one line, from where it was to the last pick; picking back removes it.
    await api('PATCH', `/api/tasks/${t.id}`, { agent: 'gemini' });
    await api('PATCH', `/api/tasks/${t.id}`, { agent: 'claude' });
    const lines = (await api('GET', '/api/state')).messages.filter((m: any) => m.switched?.taskId === t.id);
    expect(lines).toHaveLength(1);
    expect(lines[0].switched).toMatchObject({ from: { agent: 'codex', model: 'gpt-6.2-sol' }, to: { agent: 'claude' } });
    expect(lines[0].text).toMatch(/switched from .+ to .+, with a handover/);
    await api('PATCH', `/api/tasks/${t.id}`, { agent: 'codex', model: 'gpt-6.2-sol' });
    expect((await api('GET', '/api/state')).messages.filter((m: any) => m.switched?.taskId === t.id)).toHaveLength(0);

    await api('PATCH', `/api/tasks/${t.id}`, { agent: 'claude', handover: 'full' });
    expect((await api('GET', '/api/state')).tasks[0].handover).toBe('full');
    await expect(api('PATCH', `/api/tasks/${t.id}`, { handover: 'all' })).rejects.toMatchObject({ status: 400 });
    const before = spy.turns.length;
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'carry on' });
    await until(async () => spy.turns.length > before && !(await api('GET', '/api/state')).tasks[0].busy);
    const turn = spy.turns.filter((x) => x.role === 'task').pop()!;
    expect(turn.agent).toBe('claude');
    expect(turn.sessionId).toBeUndefined();
    expect(turn.prompt).toMatch(/^\[You are taking over this task from another agent; you are now Claude\./);
    expect(turn.prompt).toContain('Brief: ');
    expect(turn.prompt).toContain('The conversation, oldest first:');
    expect(turn.prompt).toMatch(/carry on$/);
    s = await api('GET', '/api/state');
    expect(s.tasks[0].handover).toBeUndefined();
    expect(s.messages.filter((m: any) => m.taskId === t.id && m.role === 'assistant').pop().by).toMatchObject({ agent: 'claude' });
  });

  it('saves xAI and Gemini keys after checking their shape, and the agents show them', async () => {
    await expect(api('POST', '/api/accounts', { name: 'xai', value: 'sk-nope' })).rejects.toMatchObject({ status: 400 });
    await api('POST', '/api/accounts', { name: 'gemini', value: 'AIza' + 'x'.repeat(35) });
    const v = await api('GET', '/api/agents');
    expect(v.agents.find((a: any) => a.id === 'gemini')).toMatchObject({ key: true, ready: true, tone: 'ok' });
    await api('DELETE', '/api/accounts/gemini');
    expect((await api('GET', '/api/agents')).agents.find((a: any) => a.id === 'gemini').key).toBe(false);
  });

  it('pushes SSE agents events when Antigravity or Codex finishes background install or sign-in', async () => {
    process.env.SURFERS_FAKE_INSTALL_MS = '80';
    process.env.SURFERS_FAKE_SIGNIN_MS = '120';
    const ac = new AbortController();
    const events: string[] = [];
    const sseReady = fetch(`http://127.0.0.1:${app.port}/api/events?t=tok`, { signal: ac.signal })
      .then(async (res) => {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            if (line.startsWith('data: ')) events.push(line.slice(6).trim());
          }
        }
      })
      .catch(() => undefined);

    try {
      // Initial load (like ConnectHost on app startup) settles Claude's initial models list first.
      await api('GET', '/api/agents');
      await new Promise((r) => setTimeout(r, 30));
      await until(async () => events.includes('changed'));
      const countAgents = () => events.filter((e) => e === 'agents').length;

      // Install Antigravity: POST emits one 'agents' event, and install completion emits another without polling.
      const beforeInstall = countAgents();
      await api('POST', '/api/agents/antigravity/install', { program: true });
      await until(async () => countAgents() >= beforeInstall + 2);
      const afterInstall = await api('GET', '/api/agents');
      expect(afterInstall.agents.find((a: any) => a.id === 'antigravity').installed).toBe(true);

      // Sign in to Antigravity: POST emits one 'agents' event, and sign-in completion emits another without polling.
      const beforeSignIn = countAgents();
      await api('POST', '/api/agents/antigravity/sign-in');
      await until(async () => countAgents() >= beforeSignIn + 2);
      const afterSignIn = await api('GET', '/api/agents');
      expect(afterSignIn.agents.find((a: any) => a.id === 'antigravity')).toMatchObject({
        plan: true,
        ready: true,
        models: [{ id: 'gemini-4-neon' }, { id: 'claude-opus-5-5' }],
      });

      // Sign in to Codex: POST emits one 'agents' event, and sign-in completion emits another without polling.
      const beforeCodex = countAgents();
      await api('POST', '/api/agents/codex/sign-in');
      await until(async () => countAgents() >= beforeCodex + 2);
      const afterCodex = await api('GET', '/api/agents');
      expect(afterCodex.agents.find((a: any) => a.id === 'codex')).toMatchObject({ plan: true, ready: true });
    } finally {
      ac.abort();
      await sseReady;
      delete process.env.SURFERS_FAKE_INSTALL_MS;
      delete process.env.SURFERS_FAKE_SIGNIN_MS;
    }
  });

  it('lets your phone read agents and pick the default, but not connect one', () => {
    const allowed = (m: string, p: string) => PHONE_ROUTES.some(([mm, re]) => mm === m && re.test(p));
    expect(allowed('GET', '/api/agents')).toBe(true);
    expect(allowed('POST', '/api/agents/default')).toBe(true);
    expect(allowed('POST', '/api/agents/antigravity/models')).toBe(true);
    expect(allowed('POST', '/api/agents/grok/sign-in')).toBe(false);
    expect(allowed('POST', '/api/agents/claude/sign-out')).toBe(false);
    expect(allowed('POST', '/api/agents/grok/install')).toBe(false);
    expect(allowed('POST', '/api/accounts')).toBe(false);
  });
});

describe('checkAgentKey', () => {
  it('asks the service once and explains a refusal', async () => {
    const fx = (async (url: string, init: any) => {
      expect(String(url)).toBe('https://api.x.ai/v1/models');
      expect(init.headers.Authorization).toBe('Bearer xai-' + 'a'.repeat(30));
      return new Response('{}', { status: 401 });
    }) as any;
    await expect(checkAgentKey('xai', 'xai-' + 'a'.repeat(30), fx)).rejects.toThrow(/didn't accept/);
    await expect(checkAgentKey('gemini', 'nope')).rejects.toThrow(/starts with AIza/);
  });
});

describe('OpenCode, OpenRouter and Your own API', () => {
  const row = (v: any, id: string) => v.agents.find((a: any) => a.id === id);
  beforeEach(() => {
    process.env.SURFERS_FAKE_INSTALL_MS = '100';
    process.env.SURFERS_FAKE_SIGNIN_MS = '100';
  });
  afterEach(() => {
    delete process.env.SURFERS_FAKE_INSTALL_MS;
    delete process.env.SURFERS_FAKE_SIGNIN_MS;
  });

  it('OpenRouter’s sign-in puts its key in the Keychain and installs OpenCode; signing out deletes it', async () => {
    expect(row(await api('GET', '/api/agents'), 'openrouter')).toMatchObject({ ready: false, canPlan: true, canKey: true, line: 'Not connected · installs OpenCode when you connect' });
    expect(row(await api('POST', '/api/agents/openrouter/sign-in'), 'openrouter')).toMatchObject({ waiting: 'sign-in', line: 'Finish signing in, in your browser' });
    await until(async () => row(await api('GET', '/api/agents'), 'openrouter').ready);
    const or = row(await api('GET', '/api/agents'), 'openrouter');
    expect(or).toMatchObject({ key: true, installed: true, line: 'Connected · OpenRouter key, billed per use', tone: 'ok' });
    expect(or.models.find((m: any) => m.id === 'moonshotai/kimi-k3')).toMatchObject({ price: { in: 0.6, out: 2.5 } });
    // OpenCode was installed for OpenRouter, but isn't connected itself.
    expect(row(await api('GET', '/api/agents'), 'opencode')).toMatchObject({ ready: false, installed: true });
    // Cancel with nothing waiting changes nothing; signing out is its own request.
    await api('DELETE', '/api/agents/openrouter/sign-in');
    expect(row(await api('GET', '/api/agents'), 'openrouter')).toMatchObject({ key: true, ready: true });
    await api('POST', '/api/agents/openrouter/sign-out');
    expect(row(await api('GET', '/api/agents'), 'openrouter')).toMatchObject({ key: false, ready: false });
  });

  it('a pasted OpenRouter key is checked; OpenCode’s free models need no key', async () => {
    await expect(api('POST', '/api/accounts', { name: 'openrouter', value: 'sk-ant-xyz' })).rejects.toMatchObject({ status: 400 });
    await api('POST', '/api/accounts', { name: 'openrouter', value: 'sk-or-v1-' + 'a'.repeat(40) });
    await until(async () => row(await api('GET', '/api/agents'), 'openrouter').ready);
    await api('POST', '/api/agents/opencode/sign-in');
    const oc = row(await api('GET', '/api/agents'), 'opencode');
    expect(oc).toMatchObject({ ready: true, plan: true, line: 'Connected · OpenCode’s free models' });
    expect(oc.models.map((m: any) => m.id)).toContain('opencode/big-pickle');
    await api('POST', '/api/agents/opencode/sign-out');
    const off = row(await api('GET', '/api/agents'), 'opencode');
    expect(off.ready).toBe(false);
    expect(off.expired, 'turning free models off is not an expired sign-in').toBeUndefined();
    await api('DELETE', '/api/accounts/openrouter');
    expect(row(await api('GET', '/api/agents'), 'openrouter').key).toBe(false);
  });

  it('adds an endpoint (its key only in the Keychain), lists its models under its name, removes it', async () => {
    expect(row(await api('GET', '/api/agents'), 'custom')).toMatchObject({ ready: false, canPlan: false, canKey: false, endpoints: [], line: 'Not connected · any OpenAI- or Anthropic-format URL' });
    expect(await api('POST', '/api/agents/custom/test', { baseUrl: 'https://api.moonshot.ai/anthropic' })).toMatchObject({ format: 'anthropic', models: ['kimi-k3', 'kimi-k3-turbo'] });
    await expect(api('POST', '/api/agents/custom/test', { baseUrl: 'https://fail.example.com' })).rejects.toMatchObject({ status: 400 });
    await expect(api('POST', '/api/agents/custom/endpoints', { baseUrl: 'https://x.example.com' })).rejects.toThrow('Give it a name');
    await api('POST', '/api/agents/custom/endpoints', { name: 'Moonshot (Kimi)', baseUrl: 'https://api.moonshot.ai/anthropic', key: 'sk-kimi-secret' });
    await until(async () => row(await api('GET', '/api/agents'), 'custom').ready);
    const cu = row(await api('GET', '/api/agents'), 'custom');
    expect(cu).toMatchObject({ line: 'Connected · Moonshot (Kimi)', endpoints: [{ id: 'moonshot-kimi', name: 'Moonshot (Kimi)', format: 'anthropic', key: true }] });
    expect(cu.models).toEqual([
      { id: 'moonshot-kimi/kimi-k3', label: 'kimi-k3', efforts: [], group: 'Moonshot (Kimi)' },
      { id: 'moonshot-kimi/kimi-k3-turbo', label: 'kimi-k3-turbo', efforts: [], group: 'Moonshot (Kimi)' },
    ]);
    expect(JSON.stringify(cu)).not.toContain('sk-kimi-secret');
    // Only the secrets file holds it: not the app's state or anything else in its folder.
    await app.close().catch(() => undefined);
    const files = (fs.readdirSync(path.join(tmp, 'data'), { recursive: true }) as string[]).map((f) => path.join(tmp, 'data', f)).filter((f) => fs.statSync(f).isFile() && !/secrets/.test(path.basename(f)));
    expect(files.some((f) => path.basename(f) === 'state.json')).toBe(true);
    for (const f of files) expect(fs.readFileSync(f, 'utf8'), f).not.toContain('sk-kimi-secret');
    app = await startApp({ dataDir: path.join(tmp, 'data'), port: 0, engine: spy, secrets: new FileSecrets(path.join(tmp, 'data')), token: 'tok', noMcpCheck: true });
    // Editing without the key keeps the saved one; typed models win.
    await api('POST', '/api/agents/custom/endpoints', { id: 'moonshot-kimi', name: 'Kimi', baseUrl: 'https://api.moonshot.ai/anthropic', models: ['kimi-k3'] });
    expect(row(await api('GET', '/api/agents'), 'custom').endpoints).toMatchObject([{ id: 'moonshot-kimi', name: 'Kimi', models: ['kimi-k3'], key: true }]);
    // Moved to another server: the old key stays behind instead of going there.
    await api('POST', '/api/agents/custom/endpoints', { id: 'moonshot-kimi', name: 'Kimi', baseUrl: 'https://gateway.example.com/anthropic', models: ['kimi-k3'] });
    expect(row(await api('GET', '/api/agents'), 'custom').endpoints).toMatchObject([{ id: 'moonshot-kimi', key: false }]);
    await api('DELETE', '/api/agents/custom/endpoints/moonshot-kimi');
    expect(row(await api('GET', '/api/agents'), 'custom')).toMatchObject({ ready: false, endpoints: [] });
  });
});
