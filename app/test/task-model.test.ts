import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { findModel, type AgentId } from '../src/shared/types';
import { FAKE_MODELS } from '../src/server/agents';

/* The lead starts a task on whatever AI and model the owner asked for, or says why it can't. It never swaps models. */

class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  lead?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    const r = req.role === 'lead' && this.lead ? await this.lead(req) : undefined;
    return r || super.run(req);
  }
}

describe('findModel', () => {
  it('matches ids, names and loose spellings across AIs', () => {
    expect(findModel('GPT-6.2 Sol', FAKE_MODELS)).toEqual({ agent: 'codex', model: 'gpt-6.2-sol' });
    expect(findModel('gpt 6.2 sol', FAKE_MODELS)).toEqual({ agent: 'codex', model: 'gpt-6.2-sol' });
    expect(findModel('grok-4.6', FAKE_MODELS)).toEqual({ agent: 'grok', model: 'grok-4.6' });
    expect(findModel('Opus 5.5', FAKE_MODELS)).toEqual({ agent: 'claude', model: 'claude-opus-5-5' });
    expect(findModel('claude-opus-4-8', FAKE_MODELS)).toEqual({ agent: 'claude', model: 'claude-opus-4-8' });
    expect(findModel('gpt-6-luna', FAKE_MODELS)).toEqual({ agent: 'codex', model: 'gpt-6-luna' });
  });
  it('finds nothing instead of guessing', () => {
    expect(findModel('chatgpt 7 ultra', FAKE_MODELS)).toBeUndefined();
    expect(findModel('gpt-6.2-sol', FAKE_MODELS, 'claude')).toBeUndefined();
    expect(findModel('claude-opus-5-5', FAKE_MODELS, 'codex')).toBeUndefined();
  });
  it('lets a named AI take an id the app does not list yet', () => {
    expect(findModel('gpt-7-new', FAKE_MODELS, 'codex')).toEqual({ agent: 'codex', model: 'gpt-7-new' });
  });
});

describe('start_task on any AI', { timeout: 20_000 }, () => {
  let tmp: string;
  let engine: ScriptEngine;
  let app: Awaited<ReturnType<typeof startApp>>;
  let ready: Partial<Record<AgentId, boolean>>;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-task-model-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    engine = new ScriptEngine();
    app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
    ready = { claude: true, codex: true, grok: false, gemini: true };
    app.orch.agents!.ready = async (a: AgentId) => !!ready[a];
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** One lead turn that calls start_task with these arguments; returns what the tool said, or its error. */
  async function ask(args: Record<string, unknown>) {
    const p = await app.orch.createProject({ name: 'AO', agent: 'claude', model: 'claude-opus-5-5', effort: 'medium' });
    let said = '';
    let req!: TurnRequest;
    engine.lead = async (r) => {
      req = r;
      const tool = r.tools.find((x) => x.name === 'start_task')!;
      try {
        said = String(await tool.run({ title: 'Check it works', brief: 'Check it', ...args }));
      } catch (e) {
        said = 'ERROR ' + (e as Error).message;
      }
      r.onText('ok');
      return { sessionId: 's' };
    };
    app.orch.sendLead(p.id, 'go');
    await app.orch.idle();
    return { p, said, req, tasks: app.store.data.tasks.filter((t) => t.projectId === p.id) };
  }

  it('starts on ChatGPT when the lead names it, from a Claude lead', async () => {
    const { said, tasks } = await ask({ agent: 'codex', model: 'gpt-6.2-sol' });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ agent: 'codex', model: 'gpt-6.2-sol' });
    expect(said).toContain('on ChatGPT GPT-6.2 Sol');
  });

  it('finds the AI from the model name alone', async () => {
    const { tasks } = await ask({ model: 'GPT-6.2 Sol' });
    expect(tasks[0]).toMatchObject({ agent: 'codex', model: 'gpt-6.2-sol' });
  });

  it("uses the named AI's default model when no model is given", async () => {
    const { tasks } = await ask({ agent: 'codex' });
    expect(tasks[0]).toMatchObject({ agent: 'codex', model: 'gpt-6.2-sol' });
  });

  it('keeps the project default when nothing is asked for', async () => {
    const { tasks } = await ask({});
    expect(tasks[0]).toMatchObject({ agent: 'claude', model: 'claude-opus-5-5' });
  });

  it('refuses an unknown model instead of swapping it', async () => {
    const { said, tasks } = await ask({ model: 'ChatGPT 9 Mega' });
    expect(tasks).toHaveLength(0);
    expect(said).toMatch(/^ERROR No task started: "ChatGPT 9 Mega" isn't a model any connected AI offers/);
    expect(said).toContain('gpt-6.2-sol');
  });

  it("refuses an AI that isn't connected", async () => {
    const { said, tasks } = await ask({ agent: 'grok', model: 'grok-4.6' });
    expect(tasks).toHaveLength(0);
    expect(said).toContain("No task started: Grok can't take it (not connected)");
  });

  it('says when the model runs at another effort than asked', async () => {
    const { said, tasks } = await ask({ model: 'gpt-6-luna', effort: 'max' });
    expect(tasks[0]).toMatchObject({ agent: 'codex', effort: 'xhigh' });
    expect(said).toMatch(/GPT-6 Luna doesn't offer Max, so it runs at /);
  });

  it('tells the lead every AI it can use, and which ones it cannot', async () => {
    const { req } = await ask({});
    expect(req.system).toContain('ChatGPT (agent codex): GPT-6.2 Sol (gpt-6.2-sol)');
    expect(req.system).toContain("Can't take tasks now: Grok (not connected)");
    expect(req.system).toContain('Never start a task on a different model than the owner asked for');
  });
});
