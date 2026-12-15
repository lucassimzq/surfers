import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MainAgents, isNoAnswer, type AgentDeps } from '../src/server/agents';
import { KNOWN_CLAUDE_MODELS, askClaudeModels, parseClaudeModels } from '../src/server/claude-models';
import { leadSystem } from '../src/server/prompts';
import { defaultModel, menuModels, modelName, pickEffort, pickModel, stillOffered, type AgentModel, type Project } from '../src/shared/types';

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-cm-'));
const E5 = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Trimmed from Claude Code 2.1.323's initialize reply on a Mac (22 Nov 2026). */
const REAL = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', supportsEffort: true, supportedEffortLevels: E5 },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'For complex work and everyday tasks', supportsEffort: true, supportedEffortLevels: E5 },
  { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2', description: 'For your toughest challenges', supportsEffort: true, supportedEffortLevels: E5 },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: 'Most efficient for simpler tasks', supportsEffort: true, supportedEffortLevels: E5 },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', description: 'Fastest for quick answers', supportsEffort: true, supportedEffortLevels: E5 },
  { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable 5.1', description: 'Older', supportsEffort: true, supportedEffortLevels: E5 },
  { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', description: 'Fastest for quick answers', supportsThinkingOff: true },
  { value: 'claude-opus-4-6', resolvedModel: 'claude-opus-4-6', displayName: 'Opus 4.6', description: 'Older', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
];

describe('parseClaudeModels', () => {
  it("offers Claude Code's current models under the ids they run, with its names and efforts", () => {
    const list = parseClaudeModels(REAL);
    expect(menuModels(list).map((m) => [m.id, m.label, m.alias])).toEqual([
      ['claude-opus-5-5', 'Opus 5.5', 'opus'],
      ['claude-fable-5-2', 'Fable 5.2', 'fable'],
      ['claude-sonnet-5-5', 'Sonnet 5.5', 'sonnet'],
      ['claude-haiku-5-5', 'Haiku 5.5', 'haiku'],
    ]);
    expect(list[0]).toMatchObject({ efforts: E5, defaultEffort: 'medium', isDefault: true });
    // Older ones stay usable by id, out of menus.
    expect(list.filter((m) => m.older).map((m) => m.id)).toEqual(['claude-fable-5-1', 'claude-haiku-4-5-20251001', 'claude-opus-4-6']);
  });

  it("marks the model Claude Code's default resolves to", () => {
    const rows = [{ ...REAL[0], resolvedModel: 'claude-sonnet-5-5' }, ...REAL.slice(1)];
    expect(defaultModel(parseClaudeModels(rows))?.id).toBe('claude-sonnet-5-5');
  });

  it('uses the efforts Claude Code reports per model, and none when a model takes none', () => {
    const list = parseClaudeModels([
      { value: 'nova', resolvedModel: 'claude-nova-6', displayName: 'Nova 6', supportedEffortLevels: ['low', 'high', 'turbo'] },
      { value: 'mini', displayName: 'Mini', supportsEffort: false },
      { value: 'plain', displayName: 'Plain', supportsEffort: true },
    ]);
    expect(list[0]).toMatchObject({ id: 'claude-nova-6', efforts: ['low', 'high'], defaultEffort: 'low' });
    expect(list[1]).toMatchObject({ id: 'mini', efforts: [] });
    expect(list[1].defaultEffort).toBeUndefined();
    expect(list[2].efforts).toEqual(E5);
  });

  it('offers full ids when Claude Code lists no short names, and ignores rows it can’t read', () => {
    expect(parseClaudeModels([REAL[5], REAL[7], { value: 3 }, { value: 'x', displayName: '' }, null]).map((m) => m.id)).toEqual(['claude-fable-5-1', 'claude-opus-4-6']);
    expect(parseClaudeModels(undefined)).toEqual([]);
    expect(parseClaudeModels({ models: [] })).toEqual([]);
  });
});

describe('askClaudeModels', () => {
  it('asks Claude Code with the initialize control request, without a prompt', async () => {
    const list = await askClaudeModels(FAKE, path.join(tmp(), 'q'));
    expect(menuModels(list).map((m) => m.label)).toEqual(['Opus 5.5', 'Nova 6', 'Haiku 5.5']);
    expect(list[1].efforts).toEqual(['low', 'medium', 'high']);
  });
  it('fails when Claude Code lists none', async () => {
    process.env.FAKE_MODELS = 'none';
    try {
      await expect(askClaudeModels(FAKE, path.join(tmp(), 'q'))).rejects.toThrow(/didn't list any/);
    } finally {
      delete process.env.FAKE_MODELS;
    }
  });
});

describe("Claude's models in MainAgents", () => {
  const deps = (ask: () => Promise<{ list: AgentModel[]; version?: string }>, file?: string): AgentDeps =>
    ({ store: { data: {} }, secrets: { get: async () => null }, openai: {}, terminal: async () => undefined, claude: async () => ({ ready: true, line: '', tone: '', plan: true, key: false }), claudeModels: { ask }, ...(file ? { modelsFile: file } : {}) }) as unknown as AgentDeps;
  const NOVA: AgentModel[] = [{ id: 'claude-nova-6', label: 'Nova 6', efforts: ['low', 'medium'], defaultEffort: 'medium', alias: 'nova' }];

  it('offers nothing while Claude Code can’t be asked, and says why', async () => {
    const a = new MainAgents(deps(async () => Promise.reject(new Error('not installed'))));
    expect(await a.refreshModels('claude', true)).toEqual([]);
    expect(a.modelsOf('claude').from).toBe('none');
    expect((await a.one('claude')).modelsError).toBe('not installed');
  });

  it('keeps the list on disk, so the next launch has it at once', async () => {
    const file = path.join(tmp(), 'agent-models.json');
    const a = new MainAgents(deps(async () => ({ list: NOVA, version: '2.6.0' }), file));
    await a.refreshModels('claude', true);
    expect(a.modelsOf('claude')).toEqual({ list: NOVA, from: 'agent' });
    // A later launch where Claude Code can't be asked keeps the saved list.
    const b = new MainAgents(deps(async () => Promise.reject(new Error('offline')), file));
    expect(b.modelsOf('claude').list).toEqual(NOVA);
    expect(await b.refreshModels('claude', true)).toEqual(NOVA);
  });

  it('asks again after a Claude Code update', async () => {
    let asked = 0;
    let list = NOVA;
    const a = new MainAgents(deps(async () => (asked++, { list, version: asked === 1 ? '2.5.3' : '2.6.0' })));
    await a.refreshClaude(true);
    expect(asked).toBe(1);
    // Fresh and the same version: no new ask.
    await a.refreshClaude(false, '2.5.3');
    expect(asked).toBe(1);
    list = [...NOVA, { id: 'claude-opus-6', label: 'Opus 6', efforts: E5 as AgentModel['efforts'], defaultEffort: 'medium' }];
    await a.refreshClaude(false, '2.6.0');
    expect(asked).toBe(2);
    expect(a.modelsOf('claude').list.map((m) => m.label)).toEqual(['Nova 6', 'Opus 6']);
  });
});

describe("the model picker never sticks on Claude's models", () => {
  const NOVA: AgentModel[] = [{ id: 'claude-nova-6', label: 'Nova 6', efforts: ['low', 'medium'], defaultEffort: 'medium', alias: 'nova' }];
  const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
  const make = (ask: () => Promise<{ list: AgentModel[]; version?: string }>, over: Partial<AgentDeps> = {}) => {
    const told: string[] = [];
    const deps = {
      store: { data: {} },
      secrets: { get: async () => null },
      openai: {},
      terminal: async () => undefined,
      claude: async () => ({ ready: true, line: '', tone: '', plan: true, key: false }),
      claudeModels: { ask },
      onChange: (a: string) => told.push('change:' + a),
      onModels: (a: string) => told.push('models:' + a),
      askRetryDelay: 1,
      ...over,
    } as unknown as AgentDeps;
    return { agents: new MainAgents(deps), told };
  };

  it("shows Claude's usual models by name while Claude Code hasn't answered, never a raw id", async () => {
    let answer!: (v: { list: AgentModel[] }) => void;
    const { agents } = make(() => new Promise((r) => (answer = r)));
    const v = await agents.one('claude');
    expect(v.modelsChecking).toBe(true);
    expect(v.modelsFrom).toBe('known');
    expect(menuModels(v.models).map((m) => m.label)).toEqual(['Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5']);
    expect(defaultModel(v.models)?.id).toBe('claude-opus-5-5');
    // Turns and fitModels never go by the stand-in: a lead on an older model isn't moved because of it.
    expect(agents.modelsOf('claude')).toEqual({ list: [], from: 'none' });
    answer({ list: NOVA });
    await settle();
    expect(await agents.one('claude')).toMatchObject({ models: NOVA, modelsFrom: 'agent' });
    expect(KNOWN_CLAUDE_MODELS.every((m) => modelName('claude', m.id, KNOWN_CLAUDE_MODELS) === m.label)).toBe(true);
  });

  it('tells the app when an ask it showed as checking ends, even with the same failure as last time', async () => {
    const { agents, told } = make(async () => Promise.reject(new Error('offline')));
    await agents.refreshModels('claude', true);
    expect(told).toEqual(['change:claude']); // the first failure
    // The menu opens: its row says checking, and the ask fails the same way.
    const asking = agents.refreshModels('claude', true);
    expect((await agents.one('claude')).modelsChecking).toBe(true);
    await asking;
    await settle();
    expect(told).toEqual(['change:claude', 'change:claude']); // before: nothing, so the menu said "Asking…" for good
    const v = await agents.one('claude');
    expect(v.modelsChecking).toBeUndefined();
    expect(v.modelsError).toBe('offline');
    expect(v.modelsFrom).toBe('known'); // still names to pick from, with the error and Try again under them
  });

  it('gives up on a Claude Code that never answers, asks once more, and shows the list when that works', async () => {
    let asks = 0;
    const { agents, told } = make(() => (++asks === 1 ? new Promise(() => undefined) : Promise.resolve({ list: NOVA })), { askTimeout: 30 });
    expect(await agents.refreshModels('claude', true)).toEqual(NOVA);
    expect(asks).toBe(2);
    expect(told).toContain('models:claude');
  });

  it('says why when Claude Code never answers twice, instead of checking forever', async () => {
    let asks = 0;
    const { agents } = make(() => (asks++, new Promise(() => undefined)), { askTimeout: 30 });
    const asking = agents.refreshModels('claude', true);
    expect((await agents.one('claude')).modelsChecking).toBe(true);
    await asking;
    expect(asks).toBe(2);
    const v = await agents.one('claude');
    expect(v.modelsChecking).toBeUndefined();
    expect(v.modelsError).toMatch(/didn't answer in/);
  });

  it("asks once more only when the program didn't answer, not when it gave an error", () => {
    expect(isNoAnswer("Claude Code didn't list its models")).toBe(true);
    expect(isNoAnswer('No answer to initialize in 30 seconds.')).toBe(true);
    expect(isNoAnswer("Claude Code didn't answer in 90 seconds")).toBe(true);
    expect(isNoAnswer('Authentication required')).toBe(false);
    expect(isNoAnswer('offline')).toBe(false);
  });
});

describe('a saved model Claude Code no longer lists', () => {
  const list = parseClaudeModels(REAL);
  it('counts as gone, so the chat moves to the default; older listed ones still count', () => {
    expect(stillOffered(list, 'claude-opus-4-8')).toBe(false);
    expect(pickModel('claude', 'claude-opus-4-8', list)).toBe('claude-opus-5-5');
    expect(stillOffered(list, 'claude-opus-4-6')).toBe(true);
    expect(stillOffered(list, 'claude-haiku-4-5')).toBe(true); // the dated id Claude Code lists
    expect(stillOffered(list, '')).toBe(true);
    expect(stillOffered([], 'claude-opus-4-8')).toBe(true); // nothing known: nothing moved
    // It keeps a readable name for the note.
    expect(modelName('claude', 'claude-opus-4-8', list)).toBe('Opus 4.8');
    expect(modelName('claude', 'claude-haiku-4-5-20251001', list)).toBe('Haiku 4.5');
    expect(pickEffort(list.find((m) => m.id === 'claude-opus-4-8'), 'high')).toBe('high');
  });
  it('picks by name or Claude Code short name, and never takes another AI’s id', () => {
    expect(pickModel('claude', 'Fable 5.2', list)).toBe('claude-fable-5-2');
    expect(pickModel('claude', 'sonnet', list)).toBe('claude-sonnet-5-5');
    expect(pickModel('claude', 'gpt-6.2-sol', list)).toBe('claude-opus-5-5');
  });
  it("tells the lead the real names and ids", () => {
    const p = { id: 'p1', name: 'App', kind: 'project', folders: [], model: 'claude-opus-5-5', effort: 'medium' } as unknown as Project;
    const s = leadSystem(p, '', undefined, [{ agent: 'claude', models: list }]);
    expect(s).toContain('project default (Opus 5.5, Medium)');
    expect(s).toContain('from this list: Claude (agent claude): Opus 5.5 (claude-opus-5-5), Fable 5.2 (claude-fable-5-2), Sonnet 5.5 (claude-sonnet-5-5), Haiku 5.5 (claude-haiku-5-5).');
  });
  it('tells the lead to leave the model empty before an AI has listed its models', () => {
    const p = { id: 'p1', name: 'App', kind: 'project', folders: [], agent: 'codex', model: '', effort: 'medium' } as unknown as Project;
    const s = leadSystem(p, '', undefined, [{ agent: 'codex', models: [] }]);
    expect(s).toContain('ChatGPT (agent codex) (its models aren\'t known yet: leave model empty for its default)');
  });
});
