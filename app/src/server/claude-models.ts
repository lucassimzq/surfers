/**
 * Claude's models, from the Claude Code on this Mac instead of a list built into the app, so a new model shows up
 * once you update Claude Code.
 *
 * The list is the `models` of Claude Code's reply to the `initialize` control request: the Agent SDK's handshake,
 * documented as SDKControlInitializeResponse, and what the SDK's Query.supportedModels() returns
 * (code.claude.com/docs/en/agent-sdk/typescript). The app sends that one request to your own `claude` in stream-json
 * mode, the same way it asks for plan usage: no prompt, no model runs, and the sign-in is never read (cli-engine.ts).
 *
 * The list is kept on disk so menus are instant, and asked again every few minutes like the other AIs' (agents.ts).
 * Until it first answers, menus show KNOWN_CLAUDE_MODELS (names only; turns never go by it).
 */
import { ALL_EFFORTS, DEFAULT_EFFORT, type AgentModel, type Effort } from '../shared/types.js';
import { claudeControl } from './cli-engine.js';

/** One model as Claude Code reports it (ModelInfo in the Agent SDK's types). */
export interface ClaudeModelInfo {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
}

const C5: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_IDS = ALL_EFFORTS.map((e) => e.id as string);

/**
 * Claude Code's list, for your sign-in. Claude Code lists its current models by short name ("opus", "sonnet") and
 * older ones by full id; menus offer the current ones, as Claude Code's own /model does first, under the full id
 * they run (so saved projects match) and with Claude Code's own names. Older ones stay in the list marked older:
 * usable by id, not in menus. "Default" is not a model of its own: the one it resolves to is marked isDefault.
 * Efforts are the ones Claude Code says each model takes; none when it takes none.
 */
export function parseClaudeModels(models: unknown): AgentModel[] {
  if (!Array.isArray(models)) return [];
  const rows = models.filter((m): m is ClaudeModelInfo => !!m && typeof m.value === 'string' && typeof m.displayName === 'string' && !!m.displayName.trim());
  const def = rows.find((m) => m.value === 'default');
  const defId = (def?.resolvedModel || '').trim();
  const current = rows.filter((m) => m.value !== 'default' && !m.value.startsWith('claude-'));
  // A Claude Code that lists only full ids: offer those.
  const shown = new Set(current.length ? current : rows.filter((m) => m.value !== 'default'));
  const out: AgentModel[] = [];
  for (const m of [...shown, ...rows.filter((r) => r.value !== 'default' && !shown.has(r))]) {
    const id = (m.resolvedModel || m.value).trim();
    if (!id || out.some((x) => x.id === id)) continue;
    const levels = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is Effort => EFFORT_IDS.includes(e)) : [];
    const efforts = levels.length ? levels : m.supportsEffort === false ? [] : m.supportsEffort ? C5 : [];
    out.push({
      id,
      label: m.displayName.trim(),
      efforts,
      ...(efforts.length ? { defaultEffort: efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : efforts[0] } : {}),
      ...(id !== m.value ? { alias: m.value.toLowerCase() } : {}),
      ...(defId && id === defId && shown.has(m) ? { isDefault: true } : {}),
      ...(!shown.has(m) ? { older: true } : {}),
    });
  }
  return out;
}

/**
 * The models current Claude Code lists, as it names them, for menus only while your Claude Code hasn't answered yet
 * (a first launch, or an ask that failed): a menu with names and a way to pick beats a raw id and "Asking…".
 * Turns never go by it (MainAgents.menuModelsOf), and Claude Code's own answer replaces it as soon as it comes.
 */
export const KNOWN_CLAUDE_MODELS: AgentModel[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: C5, defaultEffort: 'medium', alias: 'opus', isDefault: true },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', efforts: C5, defaultEffort: 'medium', alias: 'fable' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: C5, defaultEffort: 'medium', alias: 'sonnet' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: C5, defaultEffort: 'medium', alias: 'haiku' },
];

/** Asks your Claude Code for its models. Throws when it can't be asked or lists none. */
export async function askClaudeModels(bin: string, dir: string, timeout = 30_000): Promise<AgentModel[]> {
  const r = await claudeControl(bin, dir, { subtype: 'initialize' }, { timeout, failed: "Claude Code couldn't list its models", silent: "Claude Code didn't list its models" });
  const list = parseClaudeModels(r?.models);
  if (!list.length) throw new Error("Claude Code didn't list any models");
  return list;
}
