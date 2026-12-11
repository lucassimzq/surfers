import { AGENTS, usageState, type AgentBlock, type AgentId, type PlanUsage } from './types.js';
import { sameDay, timeOf, weekdayOf } from './format.js';

/*
 * A request a task passed to its lead while the lead's AI couldn't take a turn (Handoff.wait): what the task's card
 * says, and which AI it offers to run the lead on now. The iPhone mirrors this in Sources/Model/HandoffWait.swift.
 */

/**
 * The AIs the card offers, best first: connected, not the one that's out, not out of usage themselves. The task's own
 * AI leads the list, since it is clearly working.
 */
export function waitAlts(blocked: AgentId, ready: AgentId[], usage: Partial<Record<AgentId, PlanUsage>> | undefined, prefer?: AgentId, now = Date.now()): AgentId[] {
  const ok = ready.filter((a) => a !== blocked && usageState(usage?.[a], now) !== 'limited');
  return prefer && ok.includes(prefer) ? [prefer, ...ok.filter((a) => a !== prefer)] : ok;
}

/** The reset as the owner reads it: "3:40 PM", or "9:00 AM on Friday" when it isn't today. */
export function resetWords(at: number, now = Date.now()): string {
  return timeOf(at) + (sameDay(at, now) ? '' : ' on ' + weekdayOf(at));
}

/** The card's title and line. lead: the crew member's name; alt: the AI offered first, if any. */
export function waitCopy(lead: string, b: AgentBlock, alt?: AgentId, now = Date.now()): { title: string; body: string } {
  const name = AGENTS[b.agent].label;
  const now_ = alt ? `, or run ${lead} on ${AGENTS[alt].label} now` : '';
  if (b.why === 'signin')
    return { title: `${lead}'s ${name} sign-in expired`, body: `Your request is saved. Sign in again in ${lead}'s chat${now_}.` };
  if (b.why === 'off') return { title: `${lead} is waiting for an AI`, body: `${name} isn't connected. Your request is saved and goes to ${lead} once an AI is ready${now_}.` };
  if (b.why === 'error') return { title: `${lead} stopped`, body: `${b.error || 'Something went wrong.'} Your request is saved${now_ || '. Try again in ' + lead + "'s chat"}.` };
  const when = b.resetAt && b.resetAt > now ? ` at ${resetWords(b.resetAt, now)}` : ` once ${name} can take it`;
  return { title: `${lead} is waiting on ${name}`, body: `${name} hit its usage limit. Your request is saved and goes to ${lead} by itself${when}${now_}.` };
}
