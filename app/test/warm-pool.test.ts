import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WarmPool, requestKey, type Warm } from '../src/server/warm-pool';
import { CodexEngine } from '../src/server/codex-engine';
import { AcpEngine } from '../src/server/acp-engine';
import { CliEngine } from '../src/server/cli-engine';
import { TurnToolServer } from '../src/server/turn-tools';
import type { TurnRequest } from '../src/server/engine';
import { rulesHash } from '../src/server/same-brain';

const WIN = process.platform === 'win32';
const CODEX = path.join(__dirname, 'fixtures', 'fake-codex.mjs');
const ACP = path.join(__dirname, 'fixtures', 'fake-acp.mjs');
const CLAUDE = path.join(__dirname, 'fixtures', 'fake-claude-warm.mjs');

/** A stand-in program: alive until it dies or is disposed. */
function fake() {
  let exit!: () => void;
  const p = {
    dead: false,
    disposed: 0,
    exited: new Promise<void>((r) => (exit = r)),
    alive: () => !p.dead && !p.disposed,
    dispose: () => void p.disposed++,
    die: () => ((p.dead = true), exit()),
  };
  return p satisfies Warm & Record<string, unknown>;
}

describe('WarmPool', () => {
  afterEach(() => vi.useRealTimers());

  it('gives a kept program back to the same session with the same key, once', () => {
    const pool = new WarmPool();
    const a = fake();
    pool.keep('codex:s1', 'k', a);
    expect(pool.take('codex:s2', 'k')).toBeUndefined();
    expect(pool.take('codex:s1', 'k')).toBe(a);
    // Taken out for the turn: a second turn at the same time starts its own.
    expect(pool.take('codex:s1', 'k')).toBeUndefined();
    expect(a.disposed).toBe(0);
  });

  it('stops a kept program when anything it was started with changed', () => {
    const pool = new WarmPool();
    const a = fake();
    pool.keep('codex:s1', 'k1', a);
    expect(pool.take('codex:s1', 'k2')).toBeUndefined();
    expect(a.disposed).toBe(1);
    expect(pool.size).toBe(0);
  });

  it('stops a program after ten idle minutes', () => {
    vi.useFakeTimers();
    const pool = new WarmPool();
    const a = fake();
    pool.keep('s', 'k', a);
    vi.advanceTimersByTime(9 * 60 * 1000);
    expect(pool.size).toBe(1);
    vi.advanceTimersByTime(60 * 1000);
    expect(pool.size).toBe(0);
    expect(a.disposed).toBe(1);
  });

  it('keeps a few at most, stopping the least recently used first', () => {
    const pool = new WarmPool({ max: 2 });
    const [a, b, c] = [fake(), fake(), fake()];
    pool.keep('a', 'k', a);
    pool.keep('b', 'k', b);
    // a is used again, so b is now the oldest.
    pool.keep('a', 'k', pool.take('a', 'k')!);
    pool.keep('c', 'k', c);
    expect(pool.size).toBe(2);
    expect([a.disposed, b.disposed, c.disposed]).toEqual([0, 1, 0]);
  });

  it('lets go of a program that died while it waited, and never hands out a dead one', async () => {
    const pool = new WarmPool();
    const a = fake();
    pool.keep('a', 'k', a);
    a.die();
    await a.exited;
    await Promise.resolve();
    expect(pool.size).toBe(0);
    const b = fake();
    pool.keep('b', 'k', b);
    b.dead = true; // dead, but its exit not heard yet
    expect(pool.take('b', 'k')).toBeUndefined();
    expect(b.disposed).toBe(1);
  });

  it('keeps nothing with no room, and stops everything when the app quits', () => {
    const none = new WarmPool({ max: 0 });
    const a = fake();
    none.keep('a', 'k', a);
    expect(a.disposed).toBe(1);
    const pool = new WarmPool();
    const [b, c] = [fake(), fake()];
    pool.keep('b', 'k', b);
    pool.keep('c', 'k', c);
    pool.clear();
    expect([b.disposed, c.disposed, pool.size]).toEqual([1, 1, 0]);
  });
});

describe('requestKey', () => {
  const base = request().req;
  it('changes with anything a program was started with, not with the prompt or callbacks', () => {
    const k = requestKey(base);
    expect(requestKey({ ...base, prompt: 'other', attachments: [], onText: () => undefined, signal: new AbortController().signal })).toBe(k);
    for (const over of [
      { model: 'other' },
      { effort: 'low' as const },
      { system: 'Be long.' },
      { tools: [{ ...base.tools[0], description: 'Changed' }] },
      { tools: [] },
      { mcpServers: { x: { type: 'http' as const, url: 'https://x', headers: {} } } },
      { env: { TMPDIR: '/other' } },
      { cwd: '/elsewhere' },
      { permissionMode: 'auto' as const },
      { agentKey: 'sk-other' },
      { role: 'lead' as const },
    ]) {
      expect(requestKey({ ...base, ...over }), JSON.stringify(Object.keys(over))).not.toBe(k);
    }
    expect(requestKey(base, { bin: '/a' })).not.toBe(requestKey(base, { bin: '/b' }));
  });
});

function request(over: Partial<TurnRequest> = {}) {
  const texts: string[] = [];
  const saved: string[] = [];
  const req: TurnRequest = {
    role: 'task',
    prompt: 'hello',
    cwd: __dirname,
    extraDirs: [],
    writeRoots: ['/work/copy'],
    model: 'gpt-6.2-sol',
    effort: 'high',
    system: 'Be brief.',
    tools: [{ name: 'remember', description: 'Save a note', shape: { text: z.string() }, run: async (a) => (saved.push(a.text), 'Saved.') }],
    canUseTool: async (name) => (name === 'Bash' ? { allow: true } : { allow: false, message: 'No.' }),
    onText: (t) => texts.push(t),
    onStep: () => undefined,
    signal: new AbortController().signal,
    ...over,
  };
  // The orchestrator records which rules a session already has (same-brain.ts): these sessions have them.
  if (!('rulesSent' in over)) req.rulesSent = rulesHash(req.system);
  return { req, texts, saved };
}

const tt = new TurnToolServer();
const srv = http.createServer((req, res) => {
  if (!tt.handle(req, res, new URL(req.url!, 'http://x').pathname)) res.writeHead(404).end();
});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-warm-'));
beforeAll(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  tt.base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(() => {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const readLog = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
const count = (log: any, method: string) => log.calls.filter((c: any) => c.method === method).length;

describe('a turn endpoint kept between turns', () => {
  it('lists the same tools, does nothing between turns, and runs the next turn’s tools after rebind', async () => {
    const ran: string[] = [];
    const tools = (who: string) => [{ name: 'remember', description: 'Save a note', shape: { text: z.string() }, run: async () => (ran.push(who), 'Saved.') }];
    const ep = tt.open({ tools: tools('first'), canUseTool: async () => ({ allow: true }), server: 'surfers' });
    const call = async () => {
      const client = new Client({ name: 't', version: '0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(ep.url), { requestInit: { headers: ep.headers } }));
      const names = (await client.listTools()).tools.map((t) => t.name);
      const out = (await client.callTool({ name: 'remember', arguments: { text: 'x' } })) as any;
      await client.close();
      return { names, text: out.content[0].text };
    };
    ep.idle();
    expect(await call()).toEqual({ names: ['remember', 'approve'], text: 'This turn has ended. Nothing was done.' });
    ep.rebind({ tools: tools('second'), canUseTool: async () => ({ allow: true }), server: 'surfers' });
    expect((await call()).text).toBe('Saved.');
    expect(ran).toEqual(['second']);
    ep.close();
    expect(tt.size).toBe(0);
  });
});

describe.skipIf(WIN)('Codex kept warm', { timeout: 30000 }, () => {
  const host = { codexPath: () => CODEX, home: path.join(tmp, 'codex') };
  afterEach(() => {
    delete process.env.FAKE_CODEX_DIE_AT_TURN;
  });

  it("reuses the thread's app-server for its next turn, and sends each turn's events to that turn only", async () => {
    const pool = new WarmPool();
    const engine = new CodexEngine(host, tt, undefined, pool);
    const log = path.join(tmp, 'codex-warm-1.json');
    process.env.FAKE_CODEX_LOG = log;
    const r1 = request({ prompt: 'first' });
    expect(await engine.run(r1.req)).toEqual({ sessionId: 'thr_1' });
    expect(pool.size).toBe(1);
    const r2 = request({ prompt: 'second', sessionId: 'thr_1' });
    expect(await engine.run(r2.req)).toEqual({ sessionId: 'thr_1' });
    const l = readLog(log);
    // One app-server, signed in and opened once, two turns.
    expect([count(l, 'initialize'), count(l, 'thread/start'), count(l, 'thread/resume'), count(l, 'turn/start')]).toEqual([1, 1, 0, 2]);
    expect(r1.texts.length).toBe(1);
    expect(JSON.parse(r2.texts[0]).prompt).toBe('second');
    expect([r1.saved, r2.saved]).toEqual([['first'], ['second']]);
    pool.clear();
    expect(tt.size).toBe(0);
  });

  it('starts a new app-server when the settings changed', async () => {
    const pool = new WarmPool();
    const engine = new CodexEngine(host, tt, undefined, pool);
    const log = path.join(tmp, 'codex-warm-2.json');
    process.env.FAKE_CODEX_LOG = log;
    await engine.run(request().req);
    expect(await engine.run(request({ sessionId: 'thr_1', system: 'New rules.' }).req)).toEqual({ sessionId: 'thr_1' });
    const l = readLog(log);
    expect([count(l, 'initialize'), count(l, 'thread/resume'), count(l, 'turn/start')]).toEqual([1, 1, 1]);
    pool.clear();
  });

  it('stops the app-server when the turn is stopped', async () => {
    const pool = new WarmPool();
    const engine = new CodexEngine(host, tt, undefined, pool);
    process.env.FAKE_CODEX_LOG = path.join(tmp, 'codex-warm-3.json');
    const ac = new AbortController();
    const r = request({ signal: ac.signal, canUseTool: async () => (ac.abort(), { allow: false, message: 'Stopped.' }) });
    expect(await engine.run(r.req)).toMatchObject({ error: 'Stopped' });
    expect(pool.size).toBe(0);
  });

  it('runs the turn in a new app-server when the kept one crashed', async () => {
    const pool = new WarmPool();
    const engine = new CodexEngine(host, tt, undefined, pool);
    const log = path.join(tmp, 'codex-warm-4.json');
    process.env.FAKE_CODEX_LOG = log;
    process.env.FAKE_CODEX_DIE_AT_TURN = '2';
    await engine.run(request().req);
    const r2 = request({ prompt: 'again', sessionId: 'thr_1' });
    expect(await engine.run(r2.req)).toEqual({ sessionId: 'thr_1' });
    expect(JSON.parse(r2.texts[0]).prompt).toBe('again');
    // The new app-server opened the thread again.
    expect(count(readLog(log), 'thread/resume')).toBe(1);
    pool.clear();
  });

  it('keeps nothing without a pool', async () => {
    const engine = new CodexEngine(host, tt);
    process.env.FAKE_CODEX_LOG = path.join(tmp, 'codex-warm-5.json');
    await engine.run(request().req);
    expect(tt.size).toBe(0);
  });
});

describe.skipIf(WIN)('Claude Code kept warm', { timeout: 30000 }, () => {
  afterEach(() => {
    for (const k of ['FAKE_CLAUDE_DIE_AT_TURN', 'FAKE_CLAUDE_BG_AT_TURN', 'FAKE_CLAUDE_STRAY']) delete process.env[k];
  });
  const claude = (pool: WarmPool) => new CliEngine(tt, async () => CLAUDE, undefined, pool);
  const seen = (r: { texts: string[] }) => JSON.parse(r.texts[0]);

  it("sends the session's next message to the same Claude Code, and each turn's events to that turn", async () => {
    const pool = new WarmPool();
    const engine = claude(pool);
    const r1 = request({ prompt: 'first' });
    expect(await engine.run(r1.req)).toEqual({ sessionId: 'warm-session-1' });
    expect(pool.size).toBe(1);
    const r2 = request({ prompt: 'second', sessionId: 'warm-session-1' });
    expect(await engine.run(r2.req)).toEqual({ sessionId: 'warm-session-1' });
    expect(seen(r2)).toMatchObject({ prompt: 'second', turn: 2, pid: seen(r1).pid });
    expect(r1.texts.length).toBe(1);
    expect([r1.saved, r2.saved]).toEqual([['first'], ['second']]);
    pool.clear();
    expect(tt.size).toBe(0);
  });

  it('starts a new one when the settings changed, after a stop, and after background work', async () => {
    const pool = new WarmPool();
    const engine = claude(pool);
    const r1 = request();
    await engine.run(r1.req);
    // A different model: a new process.
    const r2 = request({ sessionId: 'warm-session-1', model: 'claude-haiku-5-5' });
    await engine.run(r2.req);
    expect(seen(r2)).toMatchObject({ turn: 1 });
    expect(seen(r2).pid).not.toBe(seen(r1).pid);
    // A stopped turn is never kept.
    const ac = new AbortController();
    ac.abort();
    expect(await engine.run(request({ sessionId: 'warm-session-1', model: 'claude-haiku-5-5', signal: ac.signal }).req)).toMatchObject({ error: 'Stopped' });
    expect(pool.size).toBe(0);
    // A turn that left a command running in the background is not kept either.
    process.env.FAKE_CLAUDE_BG_AT_TURN = '1';
    await engine.run(request({ sessionId: 'warm-session-1' }).req);
    expect(pool.size).toBe(0);
  });

  it('runs the turn in a new Claude Code when the kept one crashed', async () => {
    const pool = new WarmPool();
    const engine = claude(pool);
    process.env.FAKE_CLAUDE_DIE_AT_TURN = '2';
    const r1 = request();
    await engine.run(r1.req);
    const r2 = request({ prompt: 'again', sessionId: 'warm-session-1' });
    expect(await engine.run(r2.req)).toEqual({ sessionId: 'warm-session-1' });
    expect(seen(r2)).toMatchObject({ prompt: 'again', turn: 1 });
    expect(seen(r2).pid).not.toBe(seen(r1).pid);
    pool.clear();
  });

  it('stops a kept Claude Code that starts working on its own between turns', async () => {
    const pool = new WarmPool();
    const engine = claude(pool);
    process.env.FAKE_CLAUDE_STRAY = '1';
    const r1 = request();
    await engine.run(r1.req);
    await new Promise((r) => setTimeout(r, 300));
    expect(r1.texts).toHaveLength(1); // its words went nowhere
    expect(pool.size).toBe(0);
    expect(tt.size).toBe(0);
  });
});

describe.skipIf(WIN)('ACP agents kept warm', { timeout: 30000 }, () => {
  afterEach(() => {
    delete process.env.FAKE_ACP_DIE_AT_PROMPT;
  });
  const gemini = (pool: WarmPool) => new AcpEngine({ agent: 'gemini', find: async () => ACP, dataDir: tmp }, tt, undefined, pool);

  it('prompts the open session again without loading it, and sends events to the turn running now', async () => {
    const pool = new WarmPool();
    const engine = gemini(pool);
    const log = path.join(tmp, 'acp-warm-1.json');
    process.env.FAKE_ACP_LOG = log;
    const r1 = request({ prompt: 'first', agentKey: 'AIzaGOOD' });
    expect(await engine.run(r1.req)).toEqual({ sessionId: 'ses_new' });
    expect(pool.size).toBe(1);
    const r2 = request({ prompt: 'second', agentKey: 'AIzaGOOD', sessionId: 'ses_new' });
    expect(await engine.run(r2.req)).toEqual({ sessionId: 'ses_new' });
    const l = readLog(log);
    expect([count(l, 'initialize'), count(l, 'session/new'), count(l, 'session/load'), count(l, 'session/prompt')]).toEqual([1, 1, 0, 2]);
    // The rules start a new conversation only, and the second turn's words go to the second turn.
    expect(JSON.parse(r2.texts[0]).text).toBe('second');
    expect(r1.texts.length).toBe(1);
    expect([r1.saved, r2.saved]).toEqual([['<instructions from Surfers>\nBe brief.\n</instructions from Surfers>\n\nfirst'], ['second']]);
    pool.clear();
    expect(tt.size).toBe(0);
  });

  it('starts a new program when the key changed, and when the kept one crashed', async () => {
    const pool = new WarmPool();
    const engine = gemini(pool);
    const log = path.join(tmp, 'acp-warm-2.json');
    process.env.FAKE_ACP_LOG = log;
    await engine.run(request({ agentKey: 'AIzaGOOD' }).req);
    // Different MCP servers: a new program, which loads the session.
    expect(await engine.run(request({ agentKey: 'AIzaGOOD', sessionId: 'ses_new', mcpServers: { x: { type: 'http', url: 'https://x.example/mcp', headers: {} } } }).req)).toEqual({ sessionId: 'ses_new' });
    expect(count(readLog(log), 'session/load')).toBe(1);
    process.env.FAKE_ACP_DIE_AT_PROMPT = '2';
    const r = request({ agentKey: 'AIzaGOOD', sessionId: 'ses_new', mcpServers: { x: { type: 'http', url: 'https://x.example/mcp', headers: {} } }, prompt: 'after crash' });
    expect(await engine.run(r.req)).toEqual({ sessionId: 'ses_new' });
    expect(JSON.parse(r.texts[0]).text).toBe('after crash');
    expect(count(readLog(log), 'session/load')).toBe(1);
    pool.clear();
  });

  it('stops the program when the turn is stopped', async () => {
    const pool = new WarmPool();
    const engine = gemini(pool);
    process.env.FAKE_ACP_LOG = path.join(tmp, 'acp-warm-3.json');
    const ac = new AbortController();
    const r = request({ agentKey: 'AIzaGOOD', signal: ac.signal, canUseTool: async () => (ac.abort(), { allow: false, message: 'Stopped.' }) });
    expect(await engine.run(r.req)).toMatchObject({ error: 'Stopped' });
    expect(pool.size).toBe(0);
  });
});
