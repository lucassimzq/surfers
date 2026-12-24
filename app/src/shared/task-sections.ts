import { dayMonthOf } from './format.js';
import { latestTasks } from './order.js';
import { prOfTask } from './pr-status.js';
import type { Message, PullRequest, Task } from './types.js';

/*
 * How a list of tasks is sorted into sections, and the one mark each task wears everywhere (owner's pick, 2026-12-24):
 * what needs you first, then what is ready for a look, then what is working. Work that is over, and anything nobody has
 * heard from in two weeks, rests in Idle, so an old question never shouts like today's. Nothing here changes a task:
 * one that waits for you stays open however old it gets. The iPhone's Sources/Model/TaskSections.swift says the same.
 */

/** With no reply for this long, a task that isn't working rests in Idle. */
export const IDLE_AFTER_MS = 14 * 864e5;

export type Section = 'needs' | 'ready' | 'working' | 'idle' | 'resolved';
export const SECTIONS: Section[] = ['needs', 'ready', 'working', 'idle', 'resolved'];
export const SECTION_LABEL: Record<Section, string> = { needs: 'Needs you', ready: 'Ready', working: 'Working', idle: 'Idle', resolved: 'Resolved' };
/** Folded until you open them. */
export const FOLDED_AT_FIRST: Section[] = ['idle', 'resolved'];
/** How many rows a section shows before "Show all". What needs you is never cut. */
export const SECTION_SHOWN: Record<Section, number> = { needs: Infinity, ready: 6, working: Infinity, idle: 6, resolved: 20 };

/** What counts as a task saying something to you (Task.repliedAt). */
export const REPLY_ROLES = new Set<Message['role']>(['assistant', 'form', 'artifact', 'image']);

type Timed = Pick<Task, 'status' | 'createdAt' | 'updatedAt' | 'readyAt' | 'repliedAt'>;
type Marked = Timed & Pick<Task, 'settled' | 'question'>;

/** When it last said something to you. updatedAt won't do: it moves on every step and when the app tidies up. */
export const lastReply = (t: Timed): number => t.repliedAt ?? t.readyAt ?? (t.status === 'working' ? t.createdAt : t.updatedAt);

/** Tasks from before repliedAt get it from their own messages; ones whose chat is put away keep the fallback. */
export function fillReplied(tasks: Task[], messages: Message[]): void {
  const at = new Map<string, number>();
  for (const m of messages) if (m.taskId && REPLY_ROLES.has(m.role)) at.set(m.taskId, Math.max(at.get(m.taskId) ?? 0, m.at));
  for (const t of tasks) t.repliedAt ??= at.get(t.id);
}

export function sectionOf(t: Marked, now: number): Section {
  if (t.status === 'done') return 'resolved';
  if (t.status === 'working') return 'working';
  if (now - lastReply(t) >= IDLE_AFTER_MS) return 'idle';
  if (t.status === 'needs') return 'needs';
  // Merged or closed: nothing left to look at. One that finished with nothing to merge stays Ready, since what it made
  // is still there to read.
  return t.settled && t.settled.kind !== 'finished' ? 'idle' : 'ready';
}

/** It waits for you, and not since weeks ago: what the yellow marks and the counts are about. */
export const needsNow = (t: Marked, now: number): boolean => sectionOf(t, now) === 'needs';

/** waiting: it still needs you, in Idle. failed: it stopped with an error. */
export type Mark = Section | 'failed' | 'waiting';
export const MARK_LABEL: Record<Mark, string> = { ...SECTION_LABEL, failed: 'Needs you · stopped', waiting: 'Still waiting for you' };

export function markOf(t: Marked, now: number): Mark {
  const s = sectionOf(t, now);
  if (s === 'idle' && t.status === 'needs') return 'waiting';
  return s === 'needs' && t.question?.kind === 'error' ? 'failed' : s;
}

/** Tasks by section, the one that replied last on top. Working ones keep the order they started in, so they never swap. */
export function sections<T extends Marked & Pick<Task, 'id'>>(tasks: T[], now: number): Record<Section, T[]> {
  const out: Record<Section, T[]> = { needs: [], ready: [], working: [], idle: [], resolved: [] };
  for (const t of latestTasks(tasks)) out[sectionOf(t, now)].push(t);
  for (const s of ['needs', 'ready', 'idle'] as const) out[s].sort((a, b) => lastReply(b) - lastReply(a));
  out.resolved.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  return out;
}

/** Idle tasks that can be resolved together: nothing waits for you in them and no work would be left unmerged. */
export function finishedIdle<T extends Marked & Pick<Task, 'id' | 'hasChanges'>>(idle: T[], prs: PullRequest[]): T[] {
  return idle.filter((t) => t.status === 'ready' && (!!t.settled || (t.hasChanges === false && !prs.some((r) => prOfTask(r, t.id) && r.state === 'open'))));
}

/** "now", "5m", "2h", "6d", then the date ("27 Nov"), then the month and year once that date would be last year's. */
export function replyAge(at: number, now: number): string {
  const m = Math.floor((now - at) / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return m + 'm';
  if (m < 1440) return Math.floor(m / 60) + 'h';
  if (m < 7 * 1440) return Math.floor(m / 1440) + 'd';
  if (now - at < 330 * 864e5) return dayMonthOf(at);
  return new Date(at).toLocaleDateString([], { month: 'short', year: 'numeric' });
}
