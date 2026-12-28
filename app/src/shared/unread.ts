import type { Message, Project, Snapshot, Task } from './types.js';
import { chatShape, plainSaid } from './crew-chat.js';

/**
 * Unread badges: finished work you haven't looked at yet.
 * A lead (or bot) reply counts once per reply, even when it came in several text blocks. Progress notes and quiet
 * replies (a turn that only started tasks) don't count.
 * A job (a task of a project) counts every reply, form and question you haven't seen (taskNew), whatever its status.
 * Its yellow dot still says that it needs you; the number says how much is new.
 */
export function leadUnread(p: Project, messages: Message[]): number {
  const seen = p.seenAt ?? Infinity;
  const plain = chatShape(p) === 'plain';
  // Progress notes never count. While the lead works, what it wrote this turn may still turn out to be one,
  // so the reply counts once the turn ends.
  let from = Infinity;
  if (p.leadBusy) for (const m of messages) if (m.projectId === p.id && !m.taskId && m.run?.live) from = Math.min(from, m.run.startedAt);
  let n = 0;
  // Who spoke last, with the bot's words already seen told apart: a reply that comes after one you saw is new, even
  // with nothing of yours between them (a plain chat's "On it." you read, then what its work said).
  let prev: Message['role'] | 'seen' | '' = '';
  for (const m of messages) {
    // The crew's own "done" or "needs you" line (Message.news) is the task's news: its Ready or yellow dot counts it.
    // In a plain chat there is no task to open, so what its work said counts as a reply of the crew.
    if (m.projectId !== p.id || m.taskId || m.role === 'run' || m.role === 'memory' || m.progress || m.quiet || m.react || (m.news && !(plain && plainSaid(m)))) continue;
    if (m.role === 'assistant' && m.at >= from) continue;
    if (m.role === 'assistant' && m.at > seen && prev !== 'assistant') n++;
    prev = m.role === 'assistant' && m.at <= seen ? 'seen' : m.role;
  }
  return n;
}

export function taskUnread(t: Task): boolean {
  return t.status === 'ready' && !!t.readyAt && t.readyAt > (t.seenAt ?? Infinity);
}

/**
 * How much is new in a job since you last opened it (owner's pick, 2026-12-22): each finished reply counts once, even in
 * several text blocks, and so does each form it opened. Progress notes never count, and while its turn runs, what it
 * wrote this turn waits until the turn ends (it may still turn out to be a note). A question, or turning Ready, counts
 * as one when no reply says so already. messages: its own, or any list with them in it.
 */
export function taskNew(t: Task, messages: Message[]): number {
  if (t.status === 'done' || t.quiet) return 0;
  const seen = t.seenAt ?? Infinity;
  let from = Infinity;
  if (t.busy) for (const m of messages) if (m.taskId === t.id && m.run?.live) from = Math.min(from, m.run.startedAt);
  let n = 0;
  let speaking = false;
  for (const m of messages) {
    if (m.taskId !== t.id || m.progress || m.quiet || m.react) continue;
    if (m.role === 'form' && m.form?.status === 'open') {
      if (m.at > seen) n++;
      speaking = false;
    } else if (m.role === 'assistant') {
      if (m.at <= seen || m.at >= from) continue;
      if (!speaking) n++;
      speaking = true;
    } else if (m.role === 'user' || m.role === 'run') speaking = false;
  }
  const asks = t.status === 'needs' && t.updatedAt > seen;
  return Math.max(n, asks || taskUnread(t) ? 1 : 0);
}

/**
 * What is new in its jobs, for its row. A bot's work for a group thread counts in the group (its thread's
 * replies), not on the bot. A plain chat (a crew with no repo) has no task to open: what its work said counts as a
 * reply (leadUnread), so its tasks never do, or their "1" would stay with nothing that clears it.
 */
export function rowTasksUnread(p: Project, tasks: Task[], newIn: (t: Task) => number): number {
  if (chatShape(p) === 'plain') return 0;
  return tasks.reduce((n, t) => n + (t.projectId === p.id && !t.threadId ? newIn(t) : 0), 0);
}

/**
 * The finished tasks that opening this chat sees: in a plain chat the chat is where its work shows, so looking at it
 * is looking at them (Orchestrator.seenProject marks them seen, which also takes their Ready ping away).
 */
export function chatSeesTasks(p: Project, tasks: Task[]): Task[] {
  if (chatShape(p) !== 'plain') return [];
  return tasks.filter((t) => t.projectId === p.id && !t.threadId && taskUnread(t));
}

/** Everything new in one project or bot: lead replies plus what is new in its jobs. */
export function projectUnread(p: Project, snap: Pick<Snapshot, 'messages' | 'tasks'>): number {
  return leadUnread(p, snap.messages) + rowTasksUnread(p, snap.tasks, (t) => taskNew(t, snap.messages));
}

/** The Mac Dock count: everything new across all projects and bots. */
export function totalUnread(snap: Pick<Snapshot, 'projects' | 'messages' | 'tasks'>): number {
  return snap.projects.reduce((n, p) => n + projectUnread(p, snap), 0);
}
