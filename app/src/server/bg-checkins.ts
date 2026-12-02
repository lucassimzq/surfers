/**
 * Check-ins on Claude's own background work.
 *
 * Claude Code can start work that outlives its tool call: a shell command with run_in_background, a background
 * subagent (the default for Agent) or a Monitor. It only hears back from them while its session is open, and the app
 * ends the session when the turn ends, so that work could finish (or stop) with nobody following up. When a task's
 * turn ends on such work without finishing, the app wakes it every few minutes to check on it, a few times at most.
 * The app's own run_background jobs don't need this: they wake the task when they exit (bg-jobs.ts).
 */

export const CHECK_EVERY_MS = 5 * 60_000;
export const CHECK_TRIES = 5;

const CHECK_IN = '[Check-in ';

/** A short label for a tool call that leaves Claude's own background work running, or undefined. */
export function nativeBackground(name: string, input: Record<string, unknown>): string | undefined {
  const said = (v: unknown) => (typeof v === 'string' ? v.split('\n')[0].trim().slice(0, 60) : '');
  if (name === 'Bash' && input.run_in_background === true) return said(input.description) || said(input.command) || 'a background command';
  // Subagents run in the background unless told not to.
  if ((name === 'Agent' || name === 'Task') && input.run_in_background !== false) return said(input.description) || 'a background agent';
  if (name === 'Monitor') return said(input.description) || said(input.command) || 'a monitor';
  return undefined;
}

/** The prompt that wakes a task to check on its background work. */
export function checkInPrompt(labels: string[], n: number, of: number = CHECK_TRIES): string {
  const what = labels.length ? labels.map((l) => `"${l}"`).join(', ') : 'background work';
  const mins = Math.round(CHECK_EVERY_MS / 60_000);
  return (
    `${CHECK_IN}${n} of ${of}] Your last turn ended while ${what} was still running in the background. ` +
    `Background work you start with your own tools can stop when your turn ends, and its result doesn't come back to you on its own. ` +
    `Check on it now (its output file, the files it writes, or the result it was making).\n` +
    `- Finished: report the result and carry on; call finish when your part is done.\n` +
    `- Gone or stopped before finishing: start it again with run_background, which wakes you when it exits.\n` +
    `- Still running: say so in one short line and end your turn; the app checks back in ${mins} minutes.`
  );
}

export function isCheckIn(prompt: string): boolean {
  return prompt.startsWith(CHECK_IN);
}

interface CheckState {
  n: number;
  labels: string[];
  timer?: ReturnType<typeof setTimeout>;
}

/** The check-ins waiting per task: at most `tries` of them, `every` ms apart. */
export class CheckIns {
  private state = new Map<string, CheckState>();

  constructor(
    private due: (taskId: string, n: number, labels: string[]) => void,
    private every = CHECK_EVERY_MS,
    private tries = CHECK_TRIES,
  ) {}

  /** Plans the next check-in. Returns its number (from 1), or undefined when every try is used up. */
  schedule(taskId: string, labels: string[] = []): number | undefined {
    const s = this.state.get(taskId) || { n: 0, labels: [] };
    if (s.timer) clearTimeout(s.timer);
    if (s.n >= this.tries) {
      this.state.delete(taskId);
      return undefined;
    }
    s.n += 1;
    s.labels = [...new Set([...s.labels, ...labels])];
    s.timer = setTimeout(() => {
      s.timer = undefined;
      this.due(taskId, s.n, s.labels);
    }, this.every);
    (s.timer as { unref?: () => void }).unref?.();
    this.state.set(taskId, s);
    return s.n;
  }

  /** Whether the task is checking on background work (a check-in waits or is running). */
  active(taskId: string): boolean {
    return this.state.has(taskId);
  }

  labels(taskId: string): string[] {
    return this.state.get(taskId)?.labels || [];
  }

  get tryCount(): number {
    return this.tries;
  }

  cancel(taskId: string): void {
    const s = this.state.get(taskId);
    if (s?.timer) clearTimeout(s.timer);
    this.state.delete(taskId);
  }

  cancelAll(): void {
    for (const id of [...this.state.keys()]) this.cancel(id);
  }
}
