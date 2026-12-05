import type { Run } from './types.js';

/**
 * Whether the chat's last item is a live run with something in it, so its spinning phase already
 * shows what the agent is doing. When it isn't (no step yet, or the agent wrote a line since its
 * last step) the chat shows a working line at the bottom instead.
 * hidden: messages the chat doesn't draw in their place, like the card of a task the lead just started, which hangs
 * under your message instead (BotThreads.hidden). They don't count as coming after the run, or the chat shows the
 * run's line and a second working line under it.
 */
export function runShowsAtEnd(msgs: { id?: string; role: string; run?: Run }[], hidden?: ReadonlySet<string>): boolean {
  let i = msgs.length - 1;
  while (i >= 0 && hidden && msgs[i].id !== undefined && hidden.has(msgs[i].id!)) i--;
  const last = msgs[i];
  return !!(last && last.role === 'run' && last.run?.live && last.run.phases.some((p) => p.state === 'live'));
}
