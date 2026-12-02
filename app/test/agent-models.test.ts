import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MainAgents, type AgentDeps } from '../src/server/agents';
import type { AgentModel } from '../src/shared/types';

const FREE: AgentModel[] = [
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['low', 'medium'], defaultEffort: 'medium' },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', efforts: ['low', 'medium'], defaultEffort: 'medium' },
];
const API: AgentModel[] = [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['low'], defaultEffort: 'low' }];

/** Codex signed in with a plan (or not), an API key (or not), and a models list for each. */
function setup(file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-agent-models-')), 'agent-models.json')) {
  const s = { chatgpt: true, key: false, asks: 0, fail: false, told: 0 };
  const deps = {
    store: { data: {} },
    secrets: { get: async (n: string) => (n === 'openai' && s.key ? 'sk-x' : null) },
    openai: { view: async () => ({ chatgpt: s.chatgpt, codex: { state: 'ready' } }), codexPath: () => '/fake/codex' },
    codex: {
      models: async () => {
        s.asks++;
        if (s.fail) throw new Error('offline');
        return s.chatgpt ? FREE : API;
      },
    },
    terminal: async () => undefined,
    find: async () => undefined,
    claude: async () => ({ ready: true, line: '', tone: '', plan: true, key: false }),
    modelsFile: file,
    onModels: () => s.told++,
  } as unknown as AgentDeps;
  return { s, file, agents: new MainAgents(deps) };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("ChatGPT's models in MainAgents", () => {
  it('asks Codex as soon as ChatGPT is connected and shows only what the plan allows', async () => {
    const { s, agents } = setup();
    expect((await agents.one('codex')).modelsFrom).toBe('none'); // nothing guessed before Codex answers
    await settle();
    expect(s.asks).toBe(1);
    expect(s.told).toBe(1);
    expect(agents.modelsOf('codex')).toEqual({ list: FREE, from: 'agent' });
    expect((await agents.one('codex')).models.map((m) => m.id)).toEqual(['gpt-6-luna', 'gpt-5.6-terra']);
    await settle();
    expect(s.asks).toBe(1); // fresh enough: not asked again on every look
  });

  it('keeps the list between launches', async () => {
    const a = setup();
    await a.agents.one('codex');
    await settle();
    const b = setup(a.file);
    b.s.fail = true;
    expect(b.agents.modelsOf('codex').list).toEqual(FREE);
    expect((await b.agents.one('codex')).modelsFrom).toBe('agent');
  });

  it('drops the list when the sign-in changes, and asks again', async () => {
    const { s, agents } = setup();
    await agents.one('codex');
    await settle();
    // Signed out of ChatGPT, left with an API key: the plan's list no longer applies.
    s.chatgpt = false;
    s.key = true;
    await agents.one('codex');
    await settle();
    expect(s.asks).toBe(2);
    expect(agents.modelsOf('codex').list).toEqual(API);
    // Not connected at all: no list, nothing asked.
    s.key = false;
    expect((await agents.one('codex')).models).toEqual([]);
    await settle();
    expect(s.asks).toBe(2);
  });

  it('starts one ask for many looks at once, and keeps nothing when it fails', async () => {
    const { s, agents } = setup();
    s.fail = true;
    await Promise.all([agents.one('codex'), agents.one('codex'), agents.refreshModels('codex')]);
    await settle();
    expect(s.asks).toBe(1);
    expect(agents.modelsOf('codex').from).toBe('none');
    const v = await agents.one('codex');
    expect(v.modelsError).toBe('offline');
    expect(v.models).toEqual([]);
  });

  it('picks up a plan change on the next ask, and tells the app', async () => {
    const { s, agents } = setup();
    await agents.one('codex');
    await settle();
    expect(s.told).toBe(1);
    // Upgraded: Codex now lists more. The 5-minute check (or the ↻) asks again.
    const PLUS = [...FREE, ...API];
    (agents as any).d.codex.models = async () => (s.asks++, PLUS);
    expect(await agents.refreshModels('codex', true)).toEqual(PLUS);
    expect(s.told).toBe(2);
    // Asking again with nothing changed doesn't tell the app again.
    await agents.refreshModels('codex', true);
    expect(s.told).toBe(2);
  });

  it('asks again once the list is five minutes old', async () => {
    const { s, agents } = setup();
    await agents.refreshModels('codex', true);
    await agents.refreshModels('codex');
    expect(s.asks).toBe(1);
    (agents as any).models.get('codex').at -= 5 * 60 * 1000 + 1;
    await agents.refreshModels('codex');
    expect(s.asks).toBe(2);
  });

  it('refreshes from the button before anything looked', async () => {
    const { s, agents } = setup();
    expect(await agents.refreshModels('codex', true)).toEqual(FREE);
    expect(s.asks).toBe(1);
  });

  it('keeps the agents list working when one agent check throws spawn ENOEXEC', async () => {
    const { agents } = setup();
    (agents as any).d.claude = async () => {
      throw Object.assign(new Error('spawn ENOEXEC'), { code: 'ENOEXEC' });
    };
    const v = await agents.view();
    expect(v.agents.map((a) => a.id)).toEqual(['claude', 'codex', 'grok', 'gemini', 'antigravity']);
    const claude = v.agents.find((a) => a.id === 'claude')!;
    expect(claude.ready).toBe(false);
    expect(claude.broken).toBe(true);
    expect(claude.tone).toBe('need');
    expect(claude.line).toMatch(/couldn't start/i);
    expect(claude.line).not.toMatch(/ENOEXEC/);
  });
});
