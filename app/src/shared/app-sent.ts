import type { AppSent, JobReport, Message } from './types.js';

/*
 * Messages the app sends an agent that you didn't write: a background job's report, a note from the main chat to a
 * task (message_task), and a follow-up an agent set for itself (schedule_prompt). They are role 'system' with
 * Message.app, never your bubble. Message.text is one plain line, which is all an older iPhone shows; the agent gets
 * its full words from the server. The iPhone mirrors this in Sources/Model/AppSent.swift.
 */

/** "38s", "4m 12s", "2h 5m". */
export function jobTime(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${s % 60 ? ` ${s % 60}s` : ''}`;
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
}

/** "Full check failed", "Full check passed on older code", "You stopped Full check". */
export function jobTitle(j: Pick<JobReport, 'label' | 'state' | 'byYou' | 'old'>): string {
  if (j.state === 'stopped') return j.byYou ? `You stopped ${j.label}` : `${j.label} stopped`;
  if (j.state === 'running') return `Checked on ${j.label}, still running`;
  return `${j.label} ${j.state}${j.old ? ' on older code' : ''}`;
}

/** The one line an older iPhone shows: "Full check failed after 1s." */
export function jobLine(j: JobReport): string {
  return `${jobTitle(j)} after ${jobTime(j.ms)}.`;
}

/** What a row says for the jobs a turn was told about: the job itself, or "3 jobs finished, 1 failed". */
export function jobsTitle(jobs: JobReport[]): string {
  if (jobs.length === 1) return jobTitle(jobs[0]);
  const failed = jobs.filter((j) => j.state === 'failed').length;
  const running = jobs.some((j) => j.state === 'running');
  return `${jobs.length} jobs ${running ? 'checked' : 'finished'}${failed ? `, ${failed} failed` : ''}`;
}

/** The state a group of jobs shows as: a failure first, then one still running, then stopped. */
export function jobsState(jobs: JobReport[]): JobReport['state'] {
  for (const s of ['failed', 'running', 'stopped'] as const) if (jobs.some((j) => j.state === s)) return s;
  return 'passed';
}

/** Somebody steering the agent: you, or the main chat passing on what you want. A job's report never is. */
export const steers = (m: { role: string; app?: AppSent }): boolean => m.role === 'user' || m.app?.kind === 'note';

/** Whether the queue tray shows a prompt: what you queued, and what an agent scheduled for later or is paused. Not a report on its way. */
export const yoursToSee = (q: { kind: string; paused?: boolean; app?: AppSent }): boolean => !q.app || (q.app.kind !== 'job' && (q.kind !== 'next' || !!q.paused));

/** Whether a message belongs in a recap of what was asked and answered, for an agent that starts afresh. */
export const isSaid = (m: Pick<Message, 'role' | 'app'>): boolean => m.role === 'user' || m.role === 'assistant' || m.app?.kind === 'note' || m.app?.kind === 'followup';

/** Who a recap line is from, when it isn't the agent. */
export const saidBy = (m: Pick<Message, 'role' | 'app'>): string => (m.app?.kind === 'note' ? 'Note: ' : m.app?.kind === 'followup' ? 'Your own follow-up: ' : 'Owner: ');

/**
 * The job reports that go in their turn's activity row, by the run's id, and the ids that don't show on their own.
 * A report whose run isn't in the list (you stopped the job, so no turn followed) keeps its own line.
 */
export function jobLayout(msgs: Message[]): { jobs: Map<string, Message[]>; hidden: Set<string> } {
  const jobs = new Map<string, Message[]>();
  const hidden = new Set<string>();
  const reports = msgs.filter((m) => m.app?.job?.runId);
  if (!reports.length) return { jobs, hidden };
  const runs = new Set(msgs.filter((m) => m.run).map((m) => m.id));
  for (const m of reports) {
    const run = m.app!.job!.runId!;
    if (!runs.has(run)) continue;
    jobs.set(run, [...(jobs.get(run) || []), m]);
    hidden.add(m.id);
  }
  return { jobs, hidden };
}

const OLD_DONE = /^\[Background job "([\s\S]*?)" \((job_\w+)\) finished: (passed|stopped|failed \(exit (-?\d+|\?)\)) in ((?:\d+m )?\d+s)\. Full log: [^\n]*\]/;
const OLD_LOOK = /^\[Background job "([\s\S]*?)" \((job_\w+)\) is still running and has (?:run|printed nothing) for ([^.\n]+)\. Full log: [^\n]*\]/;
const OLD_LINE = /^Background job finished: ([\s\S]*) · (passed|stopped|failed \(exit (-?\d+|\?)\)) in ((?:\d+m )?\d+s)\.$/;
const OLD_TAIL = /Last lines of output:\n```\n([\s\S]*)\n```\n\n/;

/** "4m 12s", "2h 5m", "45 minutes", in ms. */
function msOf(words: string): number {
  const n = (re: RegExp) => Number(re.exec(words)?.[1] || 0);
  return (n(/(\d+)h/) * 3600 + n(/(\d+) ?m/) * 60 + n(/(\d+)s/)) * 1000 || 1000;
}

/** A report saved before Message.app existed, read back from the exact words the app wrote. */
function oldReport(m: Message): JobReport | undefined {
  if (m.app || (m.role !== 'user' && m.role !== 'system')) return undefined;
  const done = m.role === 'user' ? OLD_DONE.exec(m.text) : null;
  const look = m.role === 'user' ? OLD_LOOK.exec(m.text) : null;
  const line = m.role === 'system' ? OLD_LINE.exec(m.text) : null;
  const tail = m.role === 'user' ? OLD_TAIL.exec(m.text)?.[1] : undefined;
  const shown = tail && tail !== '(no output)' ? { tail: tail.split('\n').slice(-JOB_TAIL_LINES).join('\n').slice(-JOB_TAIL_CHARS) } : {};
  if (look) return { id: look[2], label: look[1], state: 'running', ms: msOf(look[3]), ...shown };
  const [label, id, said, exit, dur] = done ? [done[1], done[2], done[3], done[4], done[5]] : line ? [line[1], '', line[2], line[3], line[4]] : [];
  if (!label || !said || !dur) return undefined;
  const state = said === 'passed' ? 'passed' : said === 'stopped' ? 'stopped' : 'failed';
  return { id: id || '', label, state, ms: msOf(dur), ...(exit && exit !== '?' ? { exitCode: Number(exit) } : {}), ...shown };
}

/** How much of a job's output its report keeps, for the row you open. The full log is read from its file. */
export const JOB_TAIL_LINES = 12;
export const JOB_TAIL_CHARS = 2000;

/**
 * Turns job reports in old chats into the new kind: your bubble, and the small "Background job finished" line it often
 * came with. The words must be exactly the app's own, so nothing you wrote is touched. Changes the list in place and
 * returns how many it found.
 */
export function markOldReports(messages: Message[]): number {
  const drop = new Set<Message>();
  // Per chat: the plain lines still waiting for the bubble that says the same, and reports waiting for their run.
  const lines = new Map<string, Message[]>();
  const waiting = new Map<string, Message[]>();
  let n = 0;
  for (const m of messages) {
    if (!m.taskId) continue;
    const bubble = m.role === 'user';
    const job = oldReport(m);
    if (job) {
      n++;
      if (bubble) {
        const said = lines.get(m.taskId) || [];
        const same = said.find((x) => x.app!.job!.label === job.label && x.app!.job!.state === job.state && x.app!.job!.ms === job.ms);
        if (same) {
          drop.add(same);
          lines.set(m.taskId, said.filter((x) => x !== same));
          waiting.set(m.taskId, (waiting.get(m.taskId) || []).filter((x) => x !== same));
          delete same.app!.job!.runId;
        }
      }
      m.role = 'system';
      m.app = { kind: 'job', job };
      m.text = jobLine(job);
      delete m.delivery;
      if (!bubble) lines.set(m.taskId, [...(lines.get(m.taskId) || []), m]);
      if (job.state !== 'stopped') waiting.set(m.taskId, [...(waiting.get(m.taskId) || []), m]);
    } else if (m.role === 'user') {
      waiting.delete(m.taskId);
    } else if (m.role === 'run' && m.run) {
      for (const w of waiting.get(m.taskId) || []) w.app!.job!.runId = m.id;
      waiting.delete(m.taskId);
    }
  }
  if (drop.size) {
    const keep = messages.filter((m) => !drop.has(m));
    messages.length = 0;
    for (const m of keep) messages.push(m);
  }
  return n;
}
