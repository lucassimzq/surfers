import type { Message, Run } from './types.js';

/**
 * Messages that are not somebody speaking: a card, a memory or data line, an artifact, a picture, a form, a question
 * to another crew member. Made while the agent works, they don't end its run's place at the bottom of the chat.
 * The iPhone has the same list (RunAtEnd.quietRoles in Types.swift).
 */
export const QUIET_ROLES: ReadonlySet<Message['role']> = new Set(['card', 'image', 'form', 'artifact', 'memory', 'routine', 'data', 'access', 'talk']);

/**
 * Whether the chat's last item is a live run with something in it, so its spinning phase already
 * shows what the agent is doing. When it isn't (no step yet, or the agent wrote a line since its
 * last step) the chat shows a working line at the bottom instead.
 * hidden: messages the chat doesn't draw in their place, like the card of a task the lead just started, which hangs
 * under your message instead (BotThreads.hidden). They don't count as coming after the run, or the chat shows the
 * run's line and a second working line under it.
 * Nor does anything that isn't words (QUIET_ROLES): only your message or the agent's own words after the run mean
 * the run no longer says what is happening now.
 */
export function runShowsAtEnd(msgs: { id?: string; role: string; run?: Run }[], hidden?: ReadonlySet<string>): boolean {
  let i = msgs.length - 1;
  while (i >= 0 && ((hidden && msgs[i].id !== undefined && hidden.has(msgs[i].id!)) || QUIET_ROLES.has(msgs[i].role as Message['role']))) i--;
  const last = msgs[i];
  return !!(last && last.role === 'run' && last.run?.live && last.run.phases.some((p) => p.state === 'live'));
}
