import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';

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


describe('the lead shows it is on it at once', { timeout: 20000 }, () => {
  it('is busy the moment the message is accepted, before the sign-in check answers', async () => {
    const p = await api('POST', '/api/projects', { name: 'site' });
    // The first check (can the project's AI run?) hangs until the test lets it answer; later ones say yes.
    let answer!: (ok: boolean) => void;
    const first = new Promise<boolean>((r) => (answer = r));
    let calls = 0;
    app.orch.agents!.ready = () => (calls++ ? Promise.resolve(true) : first);
    const t0 = performance.now();
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Explain the layout' });
    const st = await api('GET', '/api/state');
    const busyAfter = performance.now() - t0;
    expect(st.projects.find((x: any) => x.id === p.id).leadBusy).toBe(true);
    expect(busyAfter).toBeLessThan(1000);
    expect(spy.turns.length).toBe(0);
    answer(true);
    await until(async () => spy.turns.length === 1);
  });

  it('a check that fails clears busy and says the message is waiting', async () => {
    const p = await api('POST', '/api/projects', { name: 'site' });
    app.orch.agents!.ready = async () => {
      throw new Error('claude auth status: spawn EACCES');
    };
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Explain the layout' });
    await until(async () => (await api('GET', '/api/state')).messages.some((m: any) => m.blocked));
    const st = await api('GET', '/api/state');
    expect(st.projects.find((x: any) => x.id === p.id).leadBusy).toBe(false);
    expect(st.messages.find((m: any) => m.role === 'user')).toMatchObject({ waiting: true });
    expect(st.messages.find((m: any) => m.blocked).blocked).toEqual({ agent: 'claude', why: 'off' });
    expect(spy.turns.length).toBe(0);
  });
});

describe('messages wait for an AI', { timeout: 20000 }, () => {
  it('keeps a message while the project’s AI isn’t connected, then sends it once it is', async () => {
    const p = await api('POST', '/api/projects', { name: 'site', agent: 'gemini' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Explain the layout' });
    await until(async () => (await api('GET', '/api/state')).messages.some((m: any) => m.blocked));
    let st = await api('GET', '/api/state');
    expect(st.messages.find((m: any) => m.role === 'user')).toMatchObject({ waiting: true });
    expect(st.messages.find((m: any) => m.blocked).blocked).toEqual({ agent: 'gemini', why: 'off' });
    expect(spy.turns.length).toBe(0);
    // A second message waits too, and both go out together.
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'And the tests' });
    await api('POST', '/api/accounts', { name: 'gemini', value: 'AIza' + 'x'.repeat(35) });
    await until(async () => spy.turns.length === 1, 8000);
    expect(spy.turns[0].prompt).toContain('Explain the layout');
    expect(spy.turns[0].prompt).toContain('And the tests');
    st = await api('GET', '/api/state');
    expect(st.messages.some((m: any) => m.blocked || m.waiting)).toBe(false);
  });

  it('switching to a connected AI sends what was waiting', async () => {
    const p = await api('POST', '/api/projects', { name: 'site', agent: 'gemini' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Hello' });
    await until(async () => (await api('GET', '/api/state')).messages.some((m: any) => m.blocked));
    await api('PATCH', `/api/projects/${p.id}`, { agent: 'claude' });
    await until(async () => spy.turns.length === 1);
    expect(spy.turns[0].agent).toBe('claude');
  });

  it('a plan limit keeps the message and offers the others; Try again sends it', async () => {
    await api('POST', '/api/accounts', { name: 'gemini', value: 'AIza' + 'x'.repeat(35) });
    const p = await api('POST', '/api/projects', { name: 'site', agent: 'gemini' });
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'pretend you hit the limit' });
    await until(async () => (await api('GET', '/api/state')).messages.some((m: any) => m.blocked));
    const st = await api('GET', '/api/state');
    const b = st.messages.find((m: any) => m.blocked).blocked;
    expect(b).toMatchObject({ agent: 'gemini', why: 'limit' });
    expect(b.resetAt).toBeGreaterThan(Date.now() + 60 * 60 * 1000);
    expect(st.messages.find((m: any) => m.role === 'user').waiting).toBe(true);
    // It doesn't send by itself while the limit lasts.
    await new Promise((r) => setTimeout(r, 3500));
    expect(spy.turns.length).toBe(1);
    await api('POST', `/api/projects/${p.id}/retry`);
    await until(async () => spy.turns.length === 2);
  });

  it('remembers one-time tips', async () => {
    expect((await api('POST', '/api/tips', { id: 'first-task' })).tipsSeen).toEqual(['first-task']);
    expect((await api('GET', '/api/state')).settings.tipsSeen).toEqual(['first-task']);
    await expect(api('POST', '/api/tips', { id: 'Bad Tip!' })).rejects.toMatchObject({ status: 400 });
  });

  it('the default moves to a connected AI when yours isn’t', async () => {
    await api('POST', '/api/agents/default', { agent: 'claude' });
    await api('POST', '/api/accounts/claude/via', { via: 'api-key' });
    expect((await api('GET', '/api/agents')).default).toBe('claude');
  });
});
