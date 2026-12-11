import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AcpEngine } from '../src/server/acp-engine';
import { CodexEngine } from '../src/server/codex-engine';
import { COMPACTED, type Engine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { Orchestrator } from '../src/server/orchestrator';
import { kindOf } from '../src/server/runs';
import { acpContext, acpTurnUsage, codexUsage, needsTrim, rulesAfter, rulesHash, rulesUpdate, TRIMMED } from '../src/server/same-brain';
import { FileSecrets } from '../src/server/secrets';
import { Store } from '../src/server/store';
import { TurnToolServer } from '../src/server/turn-tools';
import type { TokenUse } from '../src/shared/types';

const CODEX = path.join(__dirname, 'fixtures', 'fake-codex.mjs');
const ACP = path.join(__dirname, 'fixtures', 'fake-acp.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-same-brain-'));
const dir = () => fs.mkdtempSync(path.join(tmp, 'd-'));

describe('rules on every turn', () => {
  it('fingerprints the rules, but not the data store counts that move as work goes on', () => {
    const rules = (rev: number, n: number) => `Be brief.\n\nLive data store for this bot (rev #${rev}, read by artifacts via window.surfers.data):\n- jobs: list (${n} items; fields: id)`;
    expect(rulesHash(rules(3, 10))).toBe(rulesHash(rules(9, 12)));
    expect(rulesHash('Be brief.')).not.toBe(rulesHash('Be brief. Never push.'));
    expect(rulesHash('Be brief.')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('sends the rules again only when they changed since the session got them', () => {
    expect(rulesUpdate({ system: 'Be brief.', rulesSent: rulesHash('Be brief.') })).toBe('');
    expect(rulesUpdate({ system: 'Be brief. Never push.', rulesSent: rulesHash('Be brief.') })).toBe('<instructions from Surfers, updated: these replace the earlier ones>\nBe brief. Never push.\n</instructions from Surfers>\n\n');
    // Not known what an older session got: once more, to be sure.
    expect(rulesUpdate({ system: 'Be brief.' })).toContain('Be brief.');
    expect(rulesUpdate({ system: '  ' })).toBe('');
  });

  it('keeps what the saved session has after each turn', () => {
    const h = rulesHash('new');
    expect(rulesAfter({ sessionId: 's1' }, { sessionId: 's1', rules: 'old' }, 'new')).toBe(h);
    expect(rulesAfter({ sessionId: 's2' }, { sessionId: 's1', rules: 'old' }, 'new')).toBe(h);
    // Failed: the same session keeps what it had; a new one may never have got its first message.
    expect(rulesAfter({ sessionId: 's1', error: 'x' }, { sessionId: 's1', rules: 'old' }, 'new')).toBe('old');
    expect(rulesAfter({ sessionId: 's2', error: 'x' }, { sessionId: 's1', rules: 'old' }, 'new')).toBeUndefined();
    expect(rulesAfter({ error: 'x' }, { sessionId: 's1', rules: 'old' }, 'new')).toBe('old');
  });
});

describe('long sessions on other AIs', () => {
  it('start over near the size they are kept under, never for Claude, never without a reported size', () => {
    expect(needsTrim('codex', 'lead', 119_000)).toBe(false);
    expect(needsTrim('codex', 'lead', 120_000)).toBe(true); // 80% of the lead's 150k
    expect(needsTrim('gemini', 'task', 400_000)).toBe(true); // 80% of a task's 500k
    expect(needsTrim('grok', 'task', 210_000, 256_000)).toBe(true); // the model's own window is smaller
    expect(needsTrim('antigravity', 'task', 399_000, 2_000_000)).toBe(false);
    expect(needsTrim('claude', 'task', 900_000)).toBe(false); // Claude Code summarises itself
    expect(needsTrim('codex', 'task', undefined)).toBe(false);
    expect(kindOf('Compact', TRIMMED)).toBe('Tidied its session');
  });
});

describe('token meter on every AI', () => {
  it("reads Codex's thread token counts", () => {
    expect(codexUsage({ total: { totalTokens: 1600, inputTokens: 1500, cachedInputTokens: 1000, outputTokens: 100, reasoningOutputTokens: 40 }, last: { inputTokens: 1200 }, modelContextWindow: 272000 })).toEqual({
      total: { input: 500, cacheWrite: 0, cacheRead: 1000, output: 100 },
      context: 1200,
      window: 272000,
    });
    expect(codexUsage({ total: { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, last: {}, modelContextWindow: null })).toEqual({});
  });

  it("reads ACP's usage_update and a turn's usage, and makes up nothing when there is none", () => {
    expect(acpContext({ sessionUpdate: 'usage_update', used: 53000, size: 200000 })).toEqual({ context: 53000, window: 200000 });
    expect(acpTurnUsage({ stopReason: 'end_turn', usage: { totalTokens: 3300, inputTokens: 3000, outputTokens: 300, cachedReadTokens: 2000 } })).toEqual({ input: 1000, cacheWrite: 0, cacheRead: 2000, output: 300 });
    // A total that covers cached tokens apart says input doesn't hold them.
    expect(acpTurnUsage({ usage: { totalTokens: 5300, inputTokens: 3000, outputTokens: 300, cachedReadTokens: 2000 } })).toEqual({ input: 3000, cacheWrite: 0, cacheRead: 2000, output: 300 });
    expect(acpTurnUsage({ stopReason: 'end_turn' })).toBeNull();
    expect(acpTurnUsage({ usage: { totalTokens: 0 } })).toBeNull();
    expect(acpContext({ sessionUpdate: 'usage_update' })).toEqual({});
  });
});

// The engines against their fakes.
const tt = new TurnToolServer();
const srv = http.createServer((req, res) => {
  if (!tt.handle(req, res, new URL(req.url!, 'http://x').pathname)) res.writeHead(404).end();
});
beforeAll(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  tt.base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(() => {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function turn(over: Partial<TurnRequest> = {}) {
  const texts: string[] = [];
  const steps: string[] = [];
  const tokens: [string | undefined, TokenUse][] = [];
  const context: number[] = [];
  const windows: number[] = [];
  const req: TurnRequest = {
    role: 'task',
    prompt: 'hello',
    cwd: __dirname,
    extraDirs: [],
    writeRoots: ['/work/copy'],
    model: '',
    effort: 'high',
    system: 'Be brief.',
    tools: [{ name: 'remember', description: 'Save a note', shape: {}, run: async () => 'Saved.' }],
    canUseTool: async () => ({ allow: true }),
    onText: (t) => texts.push(t),
    onStep: (s) => steps.push(s),
    onTokens: (s, t) => tokens.push([s, t]),
    onContext: (n) => context.push(n),
    onWindow: (n) => windows.push(n),
    signal: new AbortController().signal,
    ...over,
  };
  return { req, texts, steps, tokens, context, windows };
}

describe('Codex', { timeout: 30000 }, () => {
  const codex = new CodexEngine({ codexPath: () => CODEX, home: path.join(tmp, 'codex-home') }, tt);
  const said = (r: { texts: string[] }) => JSON.parse(r.texts[r.texts.length - 1]).prompt as string;

  it('gets changed rules on a resumed thread, and nothing extra when they are the same', async () => {
    const same = turn({ sessionId: 'thr_old', rulesSent: rulesHash('Be brief.') });
    expect((await codex.run(same.req)).sessionId).toBe('thr_old');
    expect(said(same)).toBe('hello');
    const changed = turn({ sessionId: 'thr_old', rulesSent: rulesHash('Be slow.') });
    await codex.run(changed.req);
    expect(said(changed)).toBe('<instructions from Surfers, updated: these replace the earlier ones>\nBe brief.\n</instructions from Surfers>\n\nhello');
    // A new thread has them as developer instructions already.
    const fresh = turn();
    await codex.run(fresh.req);
    expect(said(fresh)).toBe('hello');
  });

  it('reports the tokens, how full the thread is and its window, and its own summary as a step', async () => {
    process.env.FAKE_CODEX_COMPACT = '1';
    const r = turn({ sessionId: 'thr_old', rulesSent: rulesHash('Be brief.') });
    await codex.run(r.req);
    delete process.env.FAKE_CODEX_COMPACT;
    expect(r.tokens[0]).toEqual(['thr_old', { input: 500, cacheWrite: 0, cacheRead: 1000, output: 100 }]);
    expect(r.context).toContain(1200);
    expect(r.windows).toContain(272000);
    expect(r.steps.filter((s) => s === COMPACTED)).toHaveLength(1);
  });
});

describe('ACP agents', { timeout: 30000 }, () => {
  const gemini = new AcpEngine({ agent: 'gemini', find: async () => ACP, dataDir: tmp }, tt);
  const grok = new AcpEngine({ agent: 'grok', find: async () => ACP, dataDir: tmp }, tt);
  const said = (r: { texts: string[] }) => JSON.parse(r.texts[r.texts.length - 1]).text as string;

  it('get changed rules on a loaded session, and nothing extra when they are the same', async () => {
    const same = turn({ sessionId: 'ses_old', agentKey: 'AIzaGOOD', rulesSent: rulesHash('Be brief.') });
    expect((await gemini.run(same.req)).sessionId).toBe('ses_old');
    expect(said(same)).toBe('hello');
    const changed = turn({ sessionId: 'ses_old', agentKey: 'AIzaGOOD', rulesSent: rulesHash('Be slow.') });
    await gemini.run(changed.req);
    expect(said(changed)).toMatch(/^<instructions from Surfers, updated: these replace the earlier ones>\nBe brief\.\n<\/instructions from Surfers>\n\nhello$/);
    // Grok's rules went in as session rules when it started; changed ones reach its loaded session the same way.
    const g = turn({ sessionId: 'ses_old', rulesSent: rulesHash('Be slow.') });
    await grok.run(g.req);
    expect(said(g)).toMatch(/^<instructions from Surfers, updated/);
    const g2 = turn({ sessionId: 'ses_old', rulesSent: rulesHash('Be brief.') });
    await grok.run(g2.req);
    expect(said(g2)).toBe('hello');
  });

  it('report how full the session is and the turn’s tokens when the agent says, and nothing when it doesn’t', async () => {
    process.env.FAKE_ACP_USAGE = '1';
    const r = turn({ agentKey: 'AIzaGOOD' });
    await gemini.run(r.req);
    delete process.env.FAKE_ACP_USAGE;
    expect(r.context).toEqual([53000]);
    expect(r.windows).toEqual([200000]);
    expect(r.tokens).toEqual([[undefined, { input: 1000, cacheWrite: 0, cacheRead: 2000, output: 300 }]]);
    const none = turn({ agentKey: 'AIzaGOOD' });
    await gemini.run(none.req);
    expect(none.tokens).toEqual([]);
    expect(none.context).toEqual([]);
    expect(none.windows).toEqual([]);
  });
});

class ScriptEngine implements Engine {
  kind = 'sdk' as const;
  seen: TurnRequest[] = [];
  constructor(private script: (req: TurnRequest, n: number) => Promise<TurnResult>) {}
  run(req: TurnRequest) {
    this.seen.push({ ...req });
    return this.script(req, this.seen.length);
  }
}

describe('the app', () => {
  it('keeps the rules each session got, so unchanged rules are not sent again after a restart', async () => {
    const data = dir();
    const engine = new ScriptEngine(async (req) => ({ sessionId: req.sessionId || (req.role === 'lead' ? 'lead-1' : 'task-1') }));
    const secrets = dir();
    const store = new Store(data);
    const o = new Orchestrator(store, engine, new FileSecrets(secrets));
    const p = await o.createProject({ name: 'P', agent: 'gemini' });
    o.sendLead(p.id, 'first');
    await o.idle();
    expect(engine.seen[0].rulesSent).toBeUndefined();
    expect(o.data.projects[0].leadSessionRules).toBe(rulesHash(engine.seen[0].system));
    store.saveNow();
    store.close();
    // After a restart the saved session still says which rules it has.
    const o2 = new Orchestrator(new Store(data), engine, new FileSecrets(secrets));
    o2.sendLead(p.id, 'second');
    await o2.idle();
    const second = engine.seen[engine.seen.length - 1];
    expect(second.sessionId).toBe('lead-1');
    expect(second.rulesSent).toBe(rulesHash(second.system));
    expect(rulesUpdate(second)).toBe('');
  });

  it('starts a long task session of another AI over from a handover, shown as a step', async () => {
    const engine = new ScriptEngine(async (req, n) => {
      // The first task turn reports a session near its window; the next one should not resume it.
      if (req.role === 'task' && n === 2) req.onContext?.(450_000);
      return { sessionId: req.sessionId || `ses-${n}` };
    });
    const o = new Orchestrator(new Store(dir()), engine, new FileSecrets(dir()));
    const p = await o.createProject({ name: 'P', agent: 'codex' });
    o.sendLead(p.id, 'hi');
    await o.idle();
    const t = await o.startTask(o.data.projects[0], { title: 'Fix the build', brief: 'Fix the build' });
    await o.idle();
    expect(o.data.tasks[0].context).toBe(450_000);
    o.sendTask(t.id, 'go on');
    await o.idle();
    const next = engine.seen[engine.seen.length - 1];
    expect(next.role).toBe('task');
    expect(next.sessionId).toBeUndefined();
    expect(next.fallback).toBeUndefined();
    expect(next.prompt).toMatch(/^\[Your earlier session on this task grew long, so this is a new one\. This is the handover from it:\]\nBrief: Fix the build/);
    expect(next.prompt).toMatch(/go on$/);
    const task = o.data.tasks[0];
    expect(task.sessionId).toBe(`ses-${engine.seen.length}`);
    expect(task.context).toBeUndefined();
    const runs = o.data.messages.filter((m) => m.role === 'run' && m.taskId === t.id);
    expect(JSON.stringify(runs[runs.length - 1].run)).toContain(TRIMMED);
  });

  it('never starts a Claude session over: Claude Code summarises itself', async () => {
    const engine = new ScriptEngine(async (req, n) => {
      if (req.role === 'task' && n === 2) req.onContext?.(450_000);
      return { sessionId: req.sessionId || `ses-${n}` };
    });
    const o = new Orchestrator(new Store(dir()), engine, new FileSecrets(dir()));
    const p = await o.createProject({ name: 'P', agent: 'claude' });
    o.sendLead(p.id, 'hi');
    await o.idle();
    const t = await o.startTask(o.data.projects[0], { title: 'Fix the build', brief: 'Fix the build' });
    await o.idle();
    o.sendTask(t.id, 'go on');
    await o.idle();
    const next = engine.seen[engine.seen.length - 1];
    expect(next.sessionId).toBe('ses-2');
    expect(next.prompt).not.toMatch(/grew long/);
  });
});
