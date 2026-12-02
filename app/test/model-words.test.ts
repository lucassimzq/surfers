import { describe, it, expect } from 'vitest';
import { modelWords, pickFor, cleanPicks, type ModelSource } from '../src/shared/model-words';
import { FAKE_MODELS } from '../src/server/agents';

const sources: ModelSource[] = (['claude', 'codex', 'antigravity'] as const).map((agent) => ({ agent, models: FAKE_MODELS[agent] }));
const bots = [
  { id: 'dev', name: 'Surfers Dev' },
  { id: 'soc', name: 'Surfers Social Media Manager' },
  { id: 'qa', name: 'QA' },
];
const words = (t: string) => modelWords(t, bots, sources);

describe('model words', () => {
  it('gives each bot the model said after its name', () => {
    const w = words('@Surfers Dev on opus high fix the switch, @Surfers Social Media Manager on sonnet draft a post, @QA test it');
    expect(w.picks.dev).toEqual({ agent: 'claude', model: 'claude-opus-5-5', effort: 'high' });
    expect(w.picks.soc).toEqual({ agent: 'claude', model: 'claude-sonnet-5-5' });
    expect(w.picks.qa).toBeUndefined();
    expect(w.all).toBeUndefined();
    expect(w.spans).toHaveLength(2);
  });

  it('reads "both / everyone on" as every bot, and a named one wins', () => {
    const w = words('@Surfers Dev @Surfers Social Media Manager everyone on sonnet, dev on haiku');
    expect(w.all).toEqual({ agent: 'claude', model: 'claude-sonnet-5-5' });
    expect(w.picks.dev?.model).toBe('claude-haiku-5-5');
    expect(pickFor('soc', w)?.model).toBe('claude-sonnet-5-5');
    expect(pickFor('dev', w)?.model).toBe('claude-haiku-5-5');
    expect(words('@Surfers Dev @QA both on gpt-6 luna').all).toEqual({ agent: 'codex', model: 'gpt-6-luna' });
    expect(words('@all on opus freeze the release').all?.model).toBe('claude-opus-5-5');
  });

  it('needs a word like "on" or "use", so naming models is not a pick', () => {
    expect(words('@Surfers Dev compare sonnet and opus prices').picks).toEqual({});
    expect(words('@Surfers Dev compare sonnet and opus prices').spans).toEqual([]);
  });

  it('treats a model said before any @mention as everyone', () => {
    expect(words('On opus: @Surfers Dev fix it and @QA test it').all?.model).toBe('claude-opus-5-5');
    expect(words('ship it using sonnet').all?.model).toBe('claude-sonnet-5-5');
  });

  it('knows AI names, ids and labels, and picks the AI default for an AI name', () => {
    expect(words('@QA use chatgpt').picks.qa).toEqual({ agent: 'codex', model: '' });
    expect(words('@QA use claude').picks.qa).toEqual({ agent: 'claude', model: '' });
    expect(words('@QA on claude-sonnet-5-5').picks.qa?.model).toBe('claude-sonnet-5-5');
    expect(words('@QA switch to gemini 4 neon').picks.qa).toEqual({ agent: 'antigravity', model: 'gemini-4-neon' });
  });

  it('ignores AIs that are not connected', () => {
    expect(modelWords('@QA on sonnet', bots, sources.filter((s) => s.agent !== 'claude')).picks).toEqual({});
  });

  it('puts the words ahead of a tap, and a tap ahead of the default', () => {
    const taps = cleanPicks({ dev: { agent: 'codex', model: 'gpt-6-luna' }, qa: { agent: 'nope' } });
    expect(taps.qa).toBeUndefined();
    expect(pickFor('dev', words('@Surfers Dev fix it'), taps)?.model).toBe('gpt-6-luna');
    expect(pickFor('dev', words('@Surfers Dev on sonnet fix it'), taps)?.model).toBe('claude-sonnet-5-5');
    expect(pickFor('soc', words('@Surfers Dev fix it'), taps)).toBeUndefined();
  });
});
