import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPACTED, forwardMessage, type Engine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { COMPACT_WINDOW, addUse, compactEnv, contextOf, totalsOf, turnUse, windowOf } from '../src/server/token-use';
import { sessionWindow } from '../src/shared/token-use';
import { kindOf } from '../src/server/runs';
import { Orchestrator } from '../src/server/orchestrator';
import { Store } from '../src/server/store';
import { FileSecrets } from '../src/server/secrets';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-tokens-'));

/** Claude Code's result message, as `claude -p --output-format stream-json` ends a turn (2.1.323). */
const result = (sessionId: string, cost: number, usage: Record<string, number>) => ({
  type: 'result',
  subtype: 'success',
  session_id: sessionId,
  total_cost_usd: cost,
  modelUsage: { 'claude-opus-5-5': { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, ...usage } },
});

class ScriptEngine implements Engine {
  kind = 'sdk' as const;
  seen: TurnRequest[] = [];
  constructor(private script: (req: TurnRequest, n: number) => Promise<TurnResult>) {}
  run(req: TurnRequest) {
    this.seen.push(req);
    return this.script(req, this.seen.length);
  }
}

describe('the session size limit', () => {
  it('gives leads and tasks their own window, and leaves yours alone', () => {
    expect(compactEnv('lead', {})).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(COMPACT_WINDOW.lead) });
    expect(compactEnv('task', {})).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(COMPACT_WINDOW.task) });
    expect(compactEnv('task', { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' })).toEqual({});
    // Tasks keep half of a 1M window; Claude Code takes none over 1,000,000.
    expect(COMPACT_WINDOW.task).toBe(500_000);
    expect(COMPACT_WINDOW.task).toBeLessThanOrEqual(1_000_000);
    // Claude Code takes no window under 100,000 tokens.
    expect(Math.min(COMPACT_WINDOW.lead, COMPACT_WINDOW.task)).toBeGreaterThanOrEqual(100_000);
  });

  it('reaches every turn, next to a task’s own environment', async () => {
    const engine = new ScriptEngine(async () => ({}));
    const o = new Orchestrator(new Store(tmp()), engine, new FileSecrets(tmp()));
    const p = await o.createProject({ name: 'P' });
    o.sendLead(p.id, 'hello');
    await o.idle();
    await o.startTask(o.data.projects[0], { title: 'Look into it', brief: 'Look into it' });
    await o.idle();
    // A lead turn that says nothing is sent back once (silent-turn.ts), so find each turn by its role.
    const lead = engine.seen.find((r) => r.role === 'lead')!;
    const task = engine.seen.find((r) => r.role === 'task')!;
    expect(lead.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('150000');
    expect(task.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('500000');
    expect(task.env?.TMPDIR).toBeTruthy();
  });

  it('shows as a step when Claude Code summarises a session', () => {
    const steps: [string, string | undefined][] = [];
    const sizes: number[] = [];
    const req = { onText: () => undefined, onStep: (s: string, tool?: string) => void steps.push([s, tool]), onContext: (n: number) => void sizes.push(n) } as unknown as TurnRequest;
    forwardMessage({ type: 'system', subtype: 'status', status: 'compacting' }, req);
    forwardMessage({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 78227, post_tokens: 17116 } }, req);
    expect(steps).toEqual([[COMPACTED, 'Compact']]);
    expect(sizes).toEqual([17116]);
    expect(kindOf('Compact', COMPACTED)).toBe('Tidied its session');
  });

  it('learns the model’s own window from the result, so a smaller one caps the meter', () => {
    const result = {
      type: 'result',
      session_id: 's1',
      modelUsage: {
        'claude-haiku-5-5': { inputTokens: 900, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 40, contextWindow: 1_000_000 },
        'claude-opus-4-5': { inputTokens: 10, cacheReadInputTokens: 80_000, cacheCreationInputTokens: 4_000, outputTokens: 900, contextWindow: 200_000 },
      },
    };
    expect(windowOf(result)).toBe(200_000);
    expect(windowOf({ modelUsage: { m: { inputTokens: 5 } } })).toBeUndefined();
    expect(windowOf({})).toBeUndefined();
    const windows: number[] = [];
    forwardMessage(result, { onText: () => undefined, onStep: () => undefined, onWindow: (n: number) => void windows.push(n) } as unknown as TurnRequest);
    expect(windows).toEqual([200_000]);
    expect(sessionWindow('task', 200_000)).toBe(200_000);
    expect(sessionWindow('task', 1_000_000)).toBe(500_000);
    expect(sessionWindow('task')).toBe(500_000);
    expect(sessionWindow('lead', 1_000_000)).toBe(150_000);
  });

  it('keeps the window Claude Code reports on the task', async () => {
    const engine = new ScriptEngine(async (req) => {
      forwardMessage({ type: 'result', session_id: 's1', modelUsage: { m: { inputTokens: 100, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 1_000_000 } } }, req);
      return {};
    });
    const o = new Orchestrator(new Store(tmp()), engine, new FileSecrets(tmp()));
    const p = await o.createProject({ name: 'P' });
    o.sendLead(p.id, 'hello');
    await o.idle();
    await o.startTask(o.data.projects[0], { title: 'Look into it', brief: 'Look into it' });
    await o.idle();
    expect(o.data.projects[0].leadModelWindow).toBe(1_000_000);
    expect(o.data.tasks[0].modelWindow).toBe(1_000_000);
  });
});

describe('tokens a turn used', () => {
  it('adds up every model of the session, with Claude Code’s own cost', () => {
    const r = { total_cost_usd: 0.5, modelUsage: { a: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40 }, b: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } } };
    expect(totalsOf(r)).toEqual({ input: 11, output: 22, cacheRead: 303, cacheWrite: 44, cost: 0.5 });
    expect(totalsOf({ type: 'result' })).toBeNull();
    expect(totalsOf({ modelUsage: {} })).toBeNull();
    expect(contextOf({ input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000 })).toBe(5102);
  });

  it('is the difference from the turn before in the same session', () => {
    const first = { input: 10, cacheWrite: 100, cacheRead: 1000, output: 50, cost: 0.2 };
    const second = { input: 12, cacheWrite: 130, cacheRead: 3000, output: 80, cost: 0.5 };
    expect(turnUse(undefined, 's1', first)).toEqual(first);
    const used = turnUse({ ...first, sessionId: 's1' }, 's1', second);
    expect({ ...used, cost: Math.round(used.cost! * 100) / 100 }).toEqual({ input: 2, cacheWrite: 30, cacheRead: 2000, output: 30, cost: 0.3 });
    // A new session, or totals that started again, count in full.
    expect(turnUse({ ...first, sessionId: 's1' }, 's2', second)).toEqual(second);
    expect(turnUse({ ...second, sessionId: 's1' }, 's1', first)).toEqual(first);
    expect(addUse(first, { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 })).toEqual({ input: 11, cacheWrite: 101, cacheRead: 1001, output: 51, cost: 0.2 });
  });

  it('is kept on the turn, the task and the lead', async () => {
    const engine = new ScriptEngine(async (req, n) => {
      const sessionId = req.role === 'lead' ? 'lead-1' : 'task-1';
      forwardMessage({ type: 'assistant', message: { usage: { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: 20_000 * n }, content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/a/b.ts' } }] } }, req);
      forwardMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } }, req);
      // Totals carry on across turns of one session, as Claude Code's do after --resume.
      forwardMessage(result(sessionId, 0.1 * n, { inputTokens: 10 * n, outputTokens: 100 * n, cacheReadInputTokens: 1000 * n, cacheCreationInputTokens: 500 * n }), req);
      return { sessionId };
    });
    const o = new Orchestrator(new Store(tmp()), engine, new FileSecrets(tmp()));
    const p = await o.createProject({ name: 'P' });
    o.sendLead(p.id, 'first');
    await o.idle();
    o.sendLead(p.id, 'second');
    await o.idle();
    const lead = o.data.projects[0];
    // Two turns: totals of 1x then 2x, so the lead used 2x in all and the second turn 1x.
    expect(lead.leadTokens).toMatchObject({ input: 20, output: 200, cacheRead: 2000, cacheWrite: 1000 });
    expect(lead.leadSessionTokens).toMatchObject({ sessionId: 'lead-1', output: 200 });
    expect(lead.leadContext).toBe(41_002);
    const runs = o.data.messages.filter((m) => m.role === 'run').map((m) => m.run!.tokens);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ input: 10, output: 100, cacheRead: 1000, cacheWrite: 500 });
    expect(Math.round(runs[1]!.cost! * 100)).toBe(10);

    const t = await o.startTask(lead, { title: 'Look into it', brief: 'Look into it' });
    await o.idle();
    const task = o.data.tasks.find((x) => x.id === t.id)!;
    expect(task.tokens).toMatchObject({ input: 30, output: 300 });
    expect(task.sessionTokens?.sessionId).toBe('task-1');
    expect(task.context).toBe(61_002);
  });
});
