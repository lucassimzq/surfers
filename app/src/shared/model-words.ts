import type { AgentId, AgentModel, Effort } from './types.js';
import { AGENTS, ALL_EFFORTS, menuModels, pickEffort } from './types.js';

/*
 * Picking a bot's model for a group message, by words or by tap. "@Dev on Opus, @Social on Sonnet" gives each bot
 * its own; "both / all / everyone on Sonnet" gives every bot one; a tap on the model by a bot's name is used only
 * when the message names none for it. Order: words for that bot, words for everyone, the tap, the bot's default.
 * The iPhone keeps the same rules in Sources/Model/ModelWords.swift.
 */

/** A model a bot can run: one of a connected AI's models, or the AI's own default (model ''). */
export interface ModelPick {
  agent: AgentId;
  model: string;
  effort?: Effort;
}

/** A connected AI and the models it offers. */
export interface ModelSource {
  agent: AgentId;
  models: AgentModel[];
}

export interface ModelWords {
  /** Bots the words gave a model to, by id. */
  picks: Record<string, ModelPick>;
  /** "everyone on Sonnet", or a model said before any @mention: every bot the message wakes. */
  all?: ModelPick;
  /** Where the model words are in the text, to highlight them. */
  spans: { from: number; to: number }[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "Opus 5.5" also matches "opus-5.5", "opus_5.5" and "opus5.5". */
const loose = (s: string) => esc(s.trim()).replace(/(?:\\ |\s|[-_])+/g, '[\\s_-]*');
const CUE = String.raw`(?:on|use|using|with|via|switch(?:ed)?\s+to|move\s+to|run\s+on)`;
const EFFORT_WORDS: Record<string, Effort> = { low: 'low', med: 'medium', medium: 'medium', high: 'high', 'extra high': 'xhigh', xhigh: 'xhigh', 'x-high': 'xhigh', max: 'max', ultra: 'ultra' };
const EFFORT = String.raw`(?:\s*(?:·|,|-|at)?\s*(extra\s+high|x-?high|medium|med|high|low|max|ultra)(?:\s+effort)?)?`;
const EVERYONE = String.raw`(?:both(?:\s+of\s+you)?|all(?:\s+of\s+you)?|everyone|everybody|each(?:\s+of\s+you)?|you\s+all|y'?all)`;

interface Alias {
  re: string;
  agent: AgentId;
  model?: AgentModel;
}

/** Every name a connected model goes by: its label, id and short name, and its family ("opus" for "Opus 5.5"). */
function aliases(sources: ModelSource[]): Alias[] {
  const out: (Alias & { len: number })[] = [];
  const seen = new Set<string>();
  const add = (name: string, agent: AgentId, model?: AgentModel) => {
    const key = name.trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (key.length < 3 || seen.has(key)) return;
    seen.add(key);
    out.push({ re: loose(name), agent, model, len: name.length });
  };
  // Exact names first, so "opus 5.5" wins over the family word "opus" from another AI.
  for (const s of sources) for (const m of menuModels(s.models)) (add(m.label, s.agent, m), add(m.id, s.agent, m));
  for (const s of sources) for (const m of s.models.filter((x) => x.older)) (add(m.label, s.agent, m), add(m.id, s.agent, m));
  for (const s of sources) for (const m of menuModels(s.models)) if (m.alias) add(m.alias, s.agent, m);
  // An AI's name picks its default, ahead of family words ("Claude Opus 5.5" on Antigravity mustn't take "claude").
  for (const s of sources) {
    add(AGENTS[s.agent].label, s.agent);
    if (s.agent === 'codex') (add('codex', s.agent), add('openai', s.agent), add('gpt', s.agent));
  }
  for (const s of sources) {
    const menu = menuModels(s.models);
    // A family word picks the AI's default when it belongs to that family, else its first model of it.
    const families = new Map<string, AgentModel>();
    for (const m of [...menu].sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault))) {
      const word = m.label.trim().split(/\s+/)[0];
      if (m.label.trim().includes(' ') && !families.has(word.toLowerCase())) families.set(word.toLowerCase(), m);
      const bare = word.replace(/[-_]?\d[\d.]*$/, '');
      if (bare !== word && !families.has(bare.toLowerCase())) families.set(bare.toLowerCase(), m);
    }
    for (const [w, m] of families) add(w, s.agent, m);
  }
  return out.sort((a, b) => b.len - a.len);
}

/** The bot names a message can use: "@Name" anywhere, or a name (or a word only it has) right before "on <model>". */
function namePattern(names: string[]): string {
  return [...names].filter((n) => n.trim()).sort((a, b) => b.length - a.length).map(loose).join('|');
}

/**
 * The model words in a message, for the bots it can wake. Only connected AIs' models count, and only after a word
 * like "on", "use" or "with", so "compare Sonnet and Opus" picks nothing.
 */
export function modelWords(text: string, bots: { id: string; name: string }[], sources: ModelSource[]): ModelWords {
  const empty: ModelWords = { picks: {}, spans: [] };
  if (!text || !sources.length) return empty;
  const list = aliases(sources);
  if (!list.length) return empty;
  const model = `(${list.map((a) => a.re).join('|')})`;
  const phrase = new RegExp(String.raw`(?<![\p{L}\p{N}_])${CUE}\s+(?:the\s+)?${model}(?![\p{L}\p{N}_])${EFFORT}(?![\p{L}\p{N}_])`, 'giu');
  const resolve = (said: string, effortWord?: string): ModelPick | undefined => {
    const a = list.find((x) => new RegExp(`^(?:${x.re})$`, 'iu').test(said));
    if (!a) return undefined;
    const e = effortWord ? EFFORT_WORDS[effortWord.toLowerCase().replace(/\s+/g, ' ')] : undefined;
    const effort = e && a.model?.efforts.length ? pickEffort(a.model, e) : e;
    return { agent: a.agent, model: a.model?.id ?? '', ...(effort ? { effort } : {}) };
  };

  // Where each bot is named: "@Name" anywhere, and a plain name or a word only it has right before the phrase.
  const ordered = [...bots].sort((a, b) => b.name.length - a.name.length);
  const at = new RegExp(String.raw`(^|[^\p{L}\p{N}_])@(${namePattern(ordered.map((b) => b.name)) || '(?!)'})(?![\p{L}\p{N}_])`, 'giu');
  const byName = (said: string) => ordered.find((b) => new RegExp(`^(?:${loose(b.name)})$`, 'iu').test(said));
  const mentions: { at: number; id: string }[] = [];
  for (let m = at.exec(text); m; m = at.exec(text)) {
    const b = byName(m[2]);
    if (b) mentions.push({ at: m.index + m[1].length, id: b.id });
  }
  const words = new Map<string, string>();
  const count = new Map<string, number>();
  for (const b of bots) for (const w of new Set(b.name.toLowerCase().split(/[\s_-]+/))) if (w.length >= 3) count.set(w, (count.get(w) || 0) + 1);
  for (const b of bots) for (const w of new Set(b.name.toLowerCase().split(/[\s_-]+/))) if (count.get(w) === 1) words.set(w, b.id);

  const out: ModelWords = { picks: {}, spans: [] };
  const own = new Set<string>();
  for (let m = phrase.exec(text); m; m = phrase.exec(text)) {
    const pick = resolve(m[1], m[2]);
    if (!pick) continue;
    out.spans.push({ from: m.index, to: m.index + m[0].length });
    const before = text.slice(0, m.index);
    // "both on Sonnet": everyone the message wakes.
    if (new RegExp(String.raw`(?<![\p{L}\p{N}_])${EVERYONE}[\s,]*$`, 'iu').test(before)) {
      out.all = pick;
      continue;
    }
    // "Dev on Fable" or "@Surfers Dev on Fable": that bot, even when another bot was @mentioned before it.
    const named = new RegExp(String.raw`(?:^|[^\p{L}\p{N}_])@?(${namePattern(bots.map((b) => b.name)) || '(?!)'}|[\p{L}\p{N}_]+)[\s,]*$`, 'iu').exec(before);
    const id = named && (byName(named[1])?.id || words.get(named[1].toLowerCase()));
    if (id) {
      out.picks[id] = pick;
      own.add(id);
      continue;
    }
    // Otherwise the closest @mention before the words; before any @mention, everyone.
    const last = mentions.filter((x) => x.at < m!.index).pop();
    if (last) {
      if (!own.has(last.id)) out.picks[last.id] = pick;
    } else out.all = pick;
  }
  return out;
}

/** The model a bot starts on for this message: its own words, the words for everyone, your tap, else none (its default). */
export function pickFor(botId: string, words: ModelWords | undefined, taps?: Record<string, ModelPick> | null): ModelPick | undefined {
  return words?.picks[botId] || words?.all || cleanPick(taps?.[botId]);
}

/** A pick from the outside (an API body), checked: a known AI, a string model, a known effort. */
export function cleanPick(p: unknown): ModelPick | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const o = p as Record<string, unknown>;
  if (typeof o.agent !== 'string' || !(o.agent in AGENTS)) return undefined;
  const effort = ALL_EFFORTS.find((e) => e.id === o.effort)?.id;
  return { agent: o.agent as AgentId, model: typeof o.model === 'string' ? o.model : '', ...(effort ? { effort } : {}) };
}

/** Picks from an API body, by bot id. */
export function cleanPicks(p: unknown): Record<string, ModelPick> {
  const out: Record<string, ModelPick> = {};
  if (!p || typeof p !== 'object') return out;
  for (const [id, v] of Object.entries(p as Record<string, unknown>)) {
    const c = cleanPick(v);
    if (c) out[id] = c;
  }
  return out;
}
