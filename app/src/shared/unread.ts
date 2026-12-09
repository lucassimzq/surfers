import type { Message, Project, Snapshot, Task } from './types.js';
import { chatShape, plainSaid } from './crew-chat.js';

/**
 * Unread badges: finished work you haven't looked at yet.
 * A lead (or bot) reply counts once per reply, even when it came in several text blocks. Progress notes and quiet
 * replies (a turn that only started tasks) don't count.
 * A task counts once it is Ready and you haven't opened it since.
 * "Needs you" is not counted: it has its own yellow dot.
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
    if (m.projectId !== p.id || m.taskId || m.role === 'run' || m.role === 'memory' || m.progress || m.quiet || (m.news && !(plain && plainSaid(m)))) continue;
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
 * Its finished tasks that count on its row. A bot's work for a group thread counts in the group (its thread's
 * replies), not on the bot. A plain chat (a crew with no repo) has no task to open: what its work said counts as a
 * reply (leadUnread), so its tasks never do, or their "1" would stay with nothing that clears it.
 */
export function rowTasksUnread(p: Project, tasks: Task[]): number {
  if (chatShape(p) === 'plain') return 0;
  return tasks.filter((t) => t.projectId === p.id && !t.threadId && taskUnread(t)).length;
}

/**
 * The finished tasks that opening this chat sees: in a plain chat the chat is where its work shows, so looking at it
 * is looking at them (Orchestrator.seenProject marks them seen, which also takes their Ready ping away).
 */
export function chatSeesTasks(p: Project, tasks: Task[]): Task[] {
  if (chatShape(p) !== 'plain') return [];
  return tasks.filter((t) => t.projectId === p.id && !t.threadId && taskUnread(t));
}

/** Everything new in one project or bot: lead replies plus finished tasks. */
export function projectUnread(p: Project, snap: Pick<Snapshot, 'messages' | 'tasks'>): number {
  return leadUnread(p, snap.messages) + rowTasksUnread(p, snap.tasks);
}

/** The Mac Dock count: everything new across all projects and bots. */
export function totalUnread(snap: Pick<Snapshot, 'projects' | 'messages' | 'tasks'>): number {
  return snap.projects.reduce((n, p) => n + projectUnread(p, snap), 0);
}
