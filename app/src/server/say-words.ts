import type { AgentId } from '../shared/types.js';

/** How an agent keeps you posted. Kept short: it sits in every chat's rules. */
export const SAY_RULE =
  "\n\nSaying what you're doing: the owner sees only what you write to them, never your thinking or tool calls, so silence looks like nothing is happening. " +
  'When a request takes more than a quick look, write one or two short, plain sentences before your first tool call: what you understood and what you do first, like "I\'ll go through the app on Mac and iPhone first, then mock three directions. You\'ll see the first one here." Then carry on in the same turn, without waiting for an answer. ' +
  'During long work, do it again when a phase ends, you find something that matters or the plan changes; never for every step. Say it once: as text, or in the say of set_plan when you call that anyway. ' +
  'Everyday words, no file names, no code, no guess at how long it takes. A quick answer gets no such line, only the answer.';

/** These read the rules only when a conversation starts (AcpEngine), so each turn repeats the one line that matters here. */
const HEARS_ONCE: ReadonlySet<AgentId> = new Set(['antigravity', 'gemini']);

export const sayNews = (agent: AgentId): string =>
  HEARS_ONCE.has(agent)
    ? "[from the app] If this takes more than a quick look, first write the owner one or two plain sentences on what you understood and what you do first, before any tool call, then carry on. They can't see your thinking. If it is quick, just answer. Don't mention this note.\n\n"
    : '';
