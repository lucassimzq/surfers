/**
 * Where the tokens went over the last few days, for Settings, Usage (GET /api/usage/spend).
 *
 * Summed from the token ledger (server/usage-ledger.ts), one row per day, AI, chat and task. Only AIs whose programs
 * report tokens show up: today that's Claude Code and OpenCode (which runs OpenRouter and Your own API too).
 */
import type { AgentId, Snapshot, TokenUse } from './types.js';
import { totalTokens } from './token-use.js';

/** One ledger row: what one chat (a crew member's or a group's) used on one AI on one local day, for one task or none. */
export interface UsageDay {
  /** Local date, YYYY-MM-DD. */
  day: string;
  agent: AgentId;
  /** The crew member's (project's) id, or a group's. */
  chat: string;
  taskId?: string;
  tokens: TokenUse;
}

export interface SpendRow {
  id: string;
  name: string;
  /** For a task: the crew member it belongs to. */
  crew?: string;
  tokens: TokenUse;
  /** Total tokens per AI, for the split bar. */
  byAgent: Partial<Record<AgentId, number>>;
}

export interface UsageSpend {
  /** The first day counted, YYYY-MM-DD. */
  since: string;
  days: number;
  total: TokenUse;
  byAgent: Partial<Record<AgentId, TokenUse>>;
  /** Biggest first. */
  crew: SpendRow[];
  tasks: SpendRow[];
}

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** The local date of a time, YYYY-MM-DD (sorts as text). */
export function localDay(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const ZERO: TokenUse = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

function add(a: TokenUse | undefined, b: TokenUse): TokenUse {
  const cost = (a?.cost || 0) + (b.cost || 0);
  return {
    input: (a?.input || 0) + b.input,
    cacheWrite: (a?.cacheWrite || 0) + b.cacheWrite,
    cacheRead: (a?.cacheRead || 0) + b.cacheRead,
    output: (a?.output || 0) + b.output,
    ...(cost ? { cost } : {}),
  };
}

function bump(rows: Map<string, SpendRow>, id: string, name: () => string, agent: AgentId, t: TokenUse, crew?: string) {
  let r = rows.get(id);
  if (!r) rows.set(id, (r = { id, name: name(), ...(crew ? { crew } : {}), tokens: { ...ZERO }, byAgent: {} }));
  r.tokens = add(r.tokens, t);
  r.byAgent[agent] = (r.byAgent[agent] || 0) + totalTokens(t);
}

const biggest = (rows: Map<string, SpendRow>) => [...rows.values()].sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens));

/** The last `days` local days, today included. */
export function usageSpend(ledger: UsageDay[], data: Pick<Snapshot, 'projects' | 'tasks' | 'groups'>, days = 7, now = Date.now()): UsageSpend {
  const since = localDay(now - (days - 1) * DAY);
  const projects = new Map(data.projects.map((p) => [p.id, p]));
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const groups = new Map((data.groups || []).map((g) => [g.id, g]));
  const crewName = (id: string) => projects.get(id)?.name || groups.get(id)?.name || 'Removed';
  const crew = new Map<string, SpendRow>();
  const taskRows = new Map<string, SpendRow>();
  const byAgent: UsageSpend['byAgent'] = {};
  let total: TokenUse = { ...ZERO };
  for (const r of ledger) {
    if (r.day < since || !totalTokens(r.tokens)) continue;
    total = add(total, r.tokens);
    byAgent[r.agent] = add(byAgent[r.agent], r.tokens);
    bump(crew, r.chat, () => crewName(r.chat), r.agent, r.tokens);
    if (r.taskId) {
      const task = tasks.get(r.taskId);
      bump(taskRows, r.taskId, () => task?.title || 'Removed task', r.agent, r.tokens, crewName(task?.projectId || r.chat));
    }
  }
  return { since, days, total, byAgent, crew: biggest(crew), tasks: biggest(taskRows) };
}
