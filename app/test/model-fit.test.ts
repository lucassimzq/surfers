import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { modelRefused } from '../src/server/orchestrator';
import type { AgentId, AgentModel } from '../src/shared/types';

/*
 * Plans change mid-use (an upgrade, a downgrade, a model the maker drops). A lead or task on a model its AI no
 * longer offers carries on with the AI's default and says so in its chat, for every AI.
 */

class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  refuse?: (req: TurnRequest) => string | undefined;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    const error = this.refuse?.(req);
    if (error) return { sessionId: req.sessionId, error };
    return super.run(req);
  }
}

const LUNA: AgentModel = { id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: true };
const SOL: AgentModel = { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['low', 'high', 'ultra'], defaultEffort: 'low' };

describe('a model the plan no longer allows', { timeout: 20_000 }, () => {
  let tmp: string;
  let engine: ScriptEngine;
  let app: Awaited<ReturnType<typeof startApp>>;
  /** Sets what an AI's program lists now, as an ask would. */
  const lists = (a: AgentId, list: AgentModel[]) => {
    const agents = app.orch.agents as any;
    for (const m of agents.models.get(a)?.list || []) agents.seen.set(a + ':' + m.id, m.label);
    agents.models.set(a, { at: Date.now(), via: 'plan', list });
  };
  const notes = (projectId: string) => app.store.data.messages.filter((m) => m.projectId === projectId && m.role === 'system').map((m) => m.text);

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-model-fit-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    await new FileSecrets(data).set('openai', 'sk-test');
    engine = new ScriptEngine();
    app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
    app.orch.agents!.ready = async () => true;
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('moves leads and open tasks to the default when the list drops their model, and says so', async () => {
    lists('codex', [SOL, LUNA]);
    const p = await app.orch.createProject({ name: 'AO', agent: 'codex', model: 'gpt-6.2-sol', effort: 'ultra' });
    const keep = await app.orch.createProject({ name: 'Keep', agent: 'codex', model: 'gpt-6-luna', effort: 'medium' });
    const t = await app.orch.startTask(p, { title: 'Check', brief: 'Check it' });
    await app.orch.idle();
    expect(t.model).toBe('gpt-6.2-sol');
    const done = await app.orch.startTask(p, { title: 'Old', brief: 'Old one' });
    await app.orch.idle();
    t.status = 'ready'; // finished, not merged yet: still open
    done.status = 'done'; // moves when it's reopened, at its next turn
    // Downgraded: Codex lists only Luna now.
    lists('codex', [LUNA]);
    app.orch.fitModels('codex');
    expect(p).toMatchObject({ model: 'gpt-6-luna', effort: 'high' }); // nearest effort Luna has
    expect(t.model).toBe('gpt-6-luna');
    expect(done.model).toBe('gpt-6.2-sol');
    expect(keep.model).toBe('gpt-6-luna');
    expect(notes(p.id)).toContain("GPT-6.2 Sol isn't available on your ChatGPT plan any more, so this carries on with GPT-6 Luna.");
    expect(notes(keep.id)).toEqual([]);
    // Nothing moves a second time.
    const before = notes(p.id).length;
    app.orch.fitModels('codex');
    expect(notes(p.id).length).toBe(before);
  });

  it('works the same for Claude, and leaves models alone while the list is unknown', async () => {
    const p = await app.orch.createProject({ name: 'C', agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' });
    lists('claude', []);
    (app.orch.agents as any).models.delete('claude');
    process.env.SURFERS_FAKE_MODELS = 'none';
    try {
      app.orch.fitModels('claude');
      expect(p.model).toBe('claude-sonnet-5-5');
    } finally {
      delete process.env.SURFERS_FAKE_MODELS;
    }
    lists('claude', [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium'], isDefault: true }]);
    app.orch.fitModels('claude');
    expect(p.model).toBe('claude-opus-5-5');
    expect(notes(p.id).at(-1)).toBe("Sonnet 5.5 isn't available on your Claude plan any more, so this carries on with Opus 5.5.");
  });

  it('checks again at the start of each turn', async () => {
    lists('codex', [SOL, LUNA]);
    const p = await app.orch.createProject({ name: 'AO', agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
    (app.orch.agents as any).models.get('codex').list = [LUNA]; // changed without telling the app
    app.orch.sendLead(p.id, 'hi');
    await app.orch.idle();
    expect(engine.reqs.find((r) => r.role === 'lead')?.model).toBe('gpt-6-luna');
  });

  it('retries a turn the AI refused for its model once, on the default, after asking for the list again', async () => {
    lists('codex', [SOL, LUNA]);
    const p = await app.orch.createProject({ name: 'AO', agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
    engine.refuse = (r) => (r.role === 'lead' && r.model === 'gpt-6.2-sol' ? "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account." : undefined);
    let asked = 0;
    app.orch.agents!.refreshModels = async (a: AgentId) => {
      asked++;
      lists(a, [LUNA]);
      return [LUNA];
    };
    app.orch.sendLead(p.id, 'hi');
    await app.orch.idle();
    expect(asked).toBe(1);
    expect(engine.reqs.filter((r) => r.role === 'lead').map((r) => r.model)).toEqual(['gpt-6.2-sol', 'gpt-6-luna']);
    expect(p.model).toBe('gpt-6-luna');
    expect(notes(p.id)).toContain("GPT-6.2 Sol isn't available on your ChatGPT plan any more, so this carries on with GPT-6 Luna.");
    expect(notes(p.id).some((n) => /not supported/.test(n))).toBe(false);
  });

  it('shows the error when the model is still listed after asking again', async () => {
    lists('codex', [SOL, LUNA]);
    const p = await app.orch.createProject({ name: 'AO', agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
    engine.refuse = (r) => (r.role === 'lead' ? 'The model gpt-6.2-sol does not exist or you do not have access to it.' : undefined);
    app.orch.agents!.refreshModels = async () => [SOL, LUNA];
    app.orch.sendLead(p.id, 'hi');
    await app.orch.idle();
    expect(engine.reqs.filter((r) => r.role === 'lead')).toHaveLength(1);
    expect(p.model).toBe('gpt-6.2-sol');
    expect(notes(p.id).at(-1)).toMatch(/does not exist/);
  });
});

describe('modelRefused', () => {
  it('reads each AI’s wording for a model it won’t run', () => {
    expect(modelRefused("The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.")).toBe(true);
    expect(modelRefused('There\'s an issue with the selected model (claude-opus-4-8). It may not exist or you may not have access to it.')).toBe(true);
    expect(modelRefused('API Error: 404 {"type":"not_found_error","message":"model: claude-x"}')).toBe(false);
    expect(modelRefused('Invalid model: grok-9')).toBe(true);
    expect(modelRefused("You've hit your usage limit. Try again in 2 hours.")).toBe(false);
    expect(modelRefused('Network error')).toBe(false);
  });
});
