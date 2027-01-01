import type { AgentId, Message } from './types.js';

/*
 * Writing to an agent while it works. These AIs take a message in the middle of a turn, and a command it was in goes on
 * beside it; the others read it with their next turn. The iPhone mirrors this in Sources/Model/MidTurn.swift.
 */
export const LIVE_AGENTS: ReadonlySet<AgentId> = new Set<AgentId>(['claude', 'codex', 'grok', 'antigravity']);

/** How long a message may wait to be read before the chat says why. Most are read sooner. */
export const WAIT_SAID_MS = 3_000;

/** How long an AI that has read a message may take to answer before the chat says that it was read. */
export const READ_SAID_MS = 15_000;

/** Under your message while it has no answer: why, in one line. Empty when there is nothing to say. */
export function waitLine(m: Pick<Message, 'midTurn' | 'at'>, ai: string, agent: AgentId, now: number): string {
  if (now - m.at < WAIT_SAID_MS) return '';
  if (m.midTurn === 'held') return `${ai} reads this when it finishes what it’s doing`;
  if (m.midTurn === 'read') return now - m.at < READ_SAID_MS ? '' : `${ai} has read this, no answer yet`;
  if (m.midTurn !== 'sent') return '';
  return agent === 'antigravity' ? `${ai} reads this once its command steps aside, about 10s` : `${ai} reads this after its current step`;
}
