import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MainAgents, MODELS_FOR, RETRY_AFTER, isModelAuthError, type AgentDeps } from '../src/server/agents';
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
    openai: { view: async () => ({ chatgpt: s.chatgpt, codex: { state: 'ready' } }), ready: async () => undefined, codexPath: () => '/fake/codex' },
    codex: {
      readAccount: async () => undefined,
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

  it('asks again once the list is older than MODELS_FOR (one hour)', async () => {
    const { s, agents } = setup();
    await agents.refreshModels('codex', true);
    await agents.refreshModels('codex');
    expect(s.asks).toBe(1);
    (agents as any).models.get('codex').at -= MODELS_FOR + 1;
    await agents.refreshModels('codex');
    expect(s.asks).toBe(2);
  });

  it('backs off exponentially on repeated non-auth failures and suppresses duplicate onChange', async () => {
    const { s, agents } = setup();
    const changes: string[] = [];
    (agents as any).d.onChange = (a: string) => changes.push(a);
    s.fail = true;

    await agents.one('codex');
    await settle();
    expect(s.asks).toBe(1);
    expect(changes).toEqual(['codex']);

    // Within 1m backoff: skipped.
    await agents.refreshModels('codex');
    expect(s.asks).toBe(1);

    // Past 1m: 2nd failure doubles wait to 2m and does not re-broadcast unchanged error.
    (agents as any).asked.set('codex', Date.now() - RETRY_AFTER - 10);
    await agents.refreshModels('codex');
    expect(s.asks).toBe(2);
    expect(changes).toEqual(['codex']);

    // At 1m + 10ms after 2nd failure: still inside 2m backoff, skipped.
    (agents as any).asked.set('codex', Date.now() - RETRY_AFTER - 10);
    await agents.refreshModels('codex');
    expect(s.asks).toBe(2);

    // Past 2m: allowed again.
    (agents as any).asked.set('codex', Date.now() - RETRY_AFTER * 2 - 10);
    await agents.refreshModels('codex');
    expect(s.asks).toBe(3);
  });

  it('stops auto-retrying models on Authentication required until fresh refresh or connection change', async () => {
    expect(isModelAuthError('Authentication required')).toBe(true);
    expect(isModelAuthError('HTTP 401 Unauthorized')).toBe(true);
    expect(isModelAuthError('offline')).toBe(false);

    const { s, agents } = setup();
    (agents as any).d.codex.models = async () => {
      s.asks++;
      throw new Error('Authentication required');
    };
    await agents.one('codex');
    await settle();
    expect(s.asks).toBe(1);

    // Even hours later, background refresh stays paused on auth errors.
    (agents as any).asked.set('codex', Date.now() - 24 * 60 * 60 * 1000);
    await agents.refreshModels('codex');
    expect(s.asks).toBe(1);

    // Explicit fresh refresh clears the pause and tries again.
    (agents as any).d.codex.models = async () => (s.asks++, FREE);
    expect(await agents.refreshModels('codex', true)).toEqual(FREE);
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
    expect(v.agents.map((a) => a.id)).toEqual(['claude', 'codex', 'grok', 'gemini', 'antigravity', 'opencode', 'openrouter', 'custom']);
    const claude = v.agents.find((a) => a.id === 'claude')!;
    expect(claude.ready).toBe(false);
    expect(claude.broken).toBe(true);
    expect(claude.tone).toBe('need');
    expect(claude.line).toMatch(/couldn't start/i);
    expect(claude.line).not.toMatch(/ENOEXEC/);
  });

  it('notifies onConnection and clears a prior failure when an AI connects or changes', async () => {
    const { s, agents } = setup();
    const connections: [string, string][] = [];
    const changes: string[] = [];
    (agents as any).d.onConnection = (a: string, via: string) => connections.push([a, via]);
    (agents as any).d.onChange = (a: string) => changes.push(a);

    // Fails while connected via key (no cached models yet, so failed + asked are set).
    s.chatgpt = false;
    s.key = true;
    s.fail = true;
    await agents.one('codex');
    await settle();
    expect(s.asks).toBe(1);
    expect(changes).toContain('codex');
    expect((await agents.one('codex')).modelsChecking).toBeUndefined();

    // Switching to plan immediately clears the retry throttle and asks again without waiting 60s.
    s.fail = false;
    s.chatgpt = true;
    await agents.one('codex');
    await settle();
    expect(connections).toEqual([['codex', 'plan']]);
    expect(s.asks).toBe(2);
    expect(agents.modelsOf('codex').list).toEqual(FREE);
  });

  it('re-asks models if the connection changes while an earlier ask is still in flight', async () => {
    const { s, agents } = setup();
    s.chatgpt = false;
    s.key = true;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (agents as any).d.codex.models = async () => {
      s.asks++;
      if (s.asks === 1) {
        await gate;
        return API;
      }
      return FREE;
    };
    await agents.one('codex');
    // Connection switches to plan while the key ask is still in flight.
    s.chatgpt = true;
    await agents.one('codex');
    release();
    await settle();
    expect(s.asks).toBe(2);
    expect(agents.modelsOf('codex').list).toEqual(FREE);
    expect(s.told).toBe(1);
  });

  it('Antigravity background sign-in completion immediately syncs connection, models and change events', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-agy-sync-')), 'agent-models.json');
    const connections: [string, string][] = [];
    const changes: string[] = [];
    const models: string[] = [];
    let finishSignIn!: () => void;
    const agyModels: AgentModel[] = [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: [] }];
    const agents = new MainAgents({
      store: { data: {} },
      secrets: { get: async () => null },
      openai: { view: async () => ({ chatgpt: false, codex: { state: 'missing' } }), ready: async () => undefined, codexPath: () => undefined },
      antigravity: {
        signIn: () => new Promise<void>((r) => (finishSignIn = r)),
        signOut: async () => undefined,
        models: async () => agyModels,
      },
      terminal: async () => undefined,
      find: async (name: string) => (name === 'agy' ? '/fake/agy' : undefined),
      claude: async () => ({ ready: false, line: '', tone: '', plan: false, key: false }),
      modelsFile: file,
      onModels: (a) => models.push(a),
      onConnection: (a, via) => connections.push([a, via]),
      onChange: (a) => changes.push(a),
    } as unknown as AgentDeps);

    // Mock antigravityRow so the test doesn't depend on the host machine's ~/.gemini/antigravity-cli state.
    let signedIn = false;
    (agents as any).antigravityRow = async (_key: boolean, shown: any) => ({
      ...shown(signedIn ? 'plan' : ''),
      installed: true,
      plan: signedIn,
      ready: signedIn,
      canPlan: true,
      canKey: true,
      line: signedIn ? 'Connected' : 'Not connected',
      tone: signedIn ? 'ok' : '',
      ...((agents as any).agySignIn ? { waiting: 'sign-in' as const } : {}),
    });

    // Seed initial disconnected state, then start sign-in.
    await agents.one('antigravity');
    await agents.signIn('antigravity');
    expect((await agents.one('antigravity')).waiting).toBe('sign-in');

    // Simulate agy finishing OAuth in the browser and becoming signed in.
    signedIn = true;
    finishSignIn();
    await settle();

    expect(changes).toContain('antigravity');
    expect(connections).toEqual([['antigravity', 'plan']]);
    expect(models).toContain('antigravity');
    expect(agents.modelsOf('antigravity').list).toEqual(agyModels);
  });
});
