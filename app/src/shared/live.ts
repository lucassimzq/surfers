import type { AgentId, Message } from './types.js';

/*
 * Writing to an agent while it works. These AIs take a message in the middle of a turn, and a command it was in goes on
 * beside it; the others read it with their next turn. The iPhone mirrors this in Sources/Model/MidTurn.swift.
 */
export const LIVE_AGENTS: ReadonlySet<AgentId> = new Set<AgentId>(['claude', 'codex', 'grok', 'antigravity']);

/** How long a message may wait to be read before the chat says why. Most are read sooner. */
export const WAIT_SAID_MS = 3_000;

/** Under your message while the AI hasn't read it: why, in one line. Empty when there is nothing to say. */
export function waitLine(m: Pick<Message, 'midTurn' | 'at'>, ai: string, agent: AgentId, now: number): string {
  if (now - m.at < WAIT_SAID_MS) return '';
  if (m.midTurn === 'held') return `${ai} reads this when it finishes what it’s doing`;
  if (m.midTurn !== 'sent') return '';
  return agent === 'antigravity' ? `${ai} reads this once its command steps aside, about 10s` : `${ai} reads this after its current step`;
}
