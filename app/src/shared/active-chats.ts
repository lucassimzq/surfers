import type { Group, Message, Project, Snapshot, Task } from './types.js';
import { membersOf, threadStatus, threadTasks } from './groups.js';
import { activityOf, askOf, livePlan, since } from './task-meta.js';
import { replyText } from './reply-text.js';
import { clip } from './format.js';

/*
 * Model 1 · Independent Crew + Active Chats:
 * Crew members are reusable teammates that outlive any group. The sidebar shows only active conversations
 * (groups + direct DMs you have actually messaged, or standalone crew not in any group), never dead 0-message
 * bots created for a group. Hidden crew stay reachable in Groups, + New, and ⌘K.
 */

const DIRECT_ROLES: ReadonlySet<Message['role']> = new Set(['user', 'assistant', 'artifact', 'image', 'form', 'talk']);

/** True when this crew member has a direct (non-group) conversation or direct task. */
export function hasDirectChat(
  p: Pick<Project, 'id' | 'leadBusy'>,
  messages: Pick<Message, 'projectId' | 'taskId' | 'threadId' | 'groupId' | 'role'>[],
  tasks: Pick<Task, 'projectId' | 'threadId'>[],
): boolean {
  if (p.leadBusy) return true;
  if (tasks.some((t) => t.projectId === p.id && !t.threadId)) return true;
  return messages.some((m) => m.projectId === p.id && !m.taskId && !m.threadId && !m.groupId && DIRECT_ROLES.has(m.role));
}

/**
 * Whether a crew member shows as a row in the active-chats sidebar.
 * - Always shown while its direct chat is currently open (`openProjectId`).
 * - Hidden if explicitly tucked away (`hiddenFromSidebar: true`), until messaged directly again.
 * - Shown if it has direct chat messages/tasks, or is busy on a direct turn.
 * - Hidden if it has 0 direct chat activity AND already belongs to at least one group (so group-only crew don't clutter the sidebar).
 * - Standalone crew in 0 groups stay visible unless explicitly hidden.
 */
export function showInSidebar(
  p: Pick<Project, 'id' | 'leadBusy' | 'hiddenFromSidebar'>,
  snap: Pick<Snapshot, 'groups' | 'messages' | 'tasks'>,
  openProjectId?: string | null,
): boolean {
  if (openProjectId && p.id === openProjectId) return true;
  if (p.hiddenFromSidebar) return false;
  if (hasDirectChat(p, snap.messages, snap.tasks)) return true;
  const inGroup = (snap.groups || []).some((g) => g.members.includes(p.id));
  return !inGroup;
}

/**
 * Splits a group's crew into:
 * - `safe`: members that also belong to another group OR have a direct chat (stay untouched if the group is deleted).
 * - `unassigned`: members that belong ONLY to this group and have 0 direct messages (the delete dialog asks whether to keep or delete them).
 */
export function unassignedOnGroupDelete(
  g: Pick<Group, 'id' | 'members'>,
  snap: Pick<Snapshot, 'projects' | 'groups' | 'messages' | 'tasks'>,
): { safe: Project[]; unassigned: Project[] } {
  const members = membersOf(g, snap.projects);
  const others = (snap.groups || []).filter((x) => x.id !== g.id);
  const safe: Project[] = [];
  const unassigned: Project[] = [];
  for (const p of members) {
    const inOther = others.some((o) => o.members.includes(p.id));
    if (inOther || hasDirectChat(p, snap.messages, snap.tasks)) safe.push(p);
    else unassigned.push(p);
  }
  return { safe, unassigned };
}

export interface GroupLiveSummary {
  workingCount: number;
  needsCount: number;
  /** Short live preview for the group's sidebar row when work is running, like "Dev · Editing styles.css". */
  liveLine: string;
  workingBots: Project[];
}

/** Live running & needs-you summary for a group's sidebar row. */
export function groupLiveSummary(
  g: Pick<Group, 'id'>,
  snap: Pick<Snapshot, 'projects' | 'threads' | 'tasks' | 'messages'>,
): GroupLiveSummary {
  const threads = (snap.threads || []).filter((th) => th.groupId === g.id);
  let workingCount = 0;
  let needsCount = 0;
  const workingBots: Project[] = [];
  const seenBots = new Set<string>();
  let liveLine = '';

  const sorted = [...threads].sort((a, b) => b.lastActivity - a.lastActivity);
  for (const th of sorted) {
    const st = threadStatus(th, snap.tasks);
    if (st === 'needs') needsCount++;
    if (st !== 'working') continue;
    workingCount++;
    const tasks = threadTasks(th, snap.tasks).filter((t) => t.status === 'working' || t.busy);
    for (const t of tasks) {
      const bot = snap.projects.find((p) => p.id === t.projectId);
      if (bot && !seenBots.has(bot.id)) {
        seenBots.add(bot.id);
        workingBots.push(bot);
      }
      if (!liveLine) {
        const plan = livePlan(snap.messages, t.id);
        const last = t.steps[t.steps.length - 1];
        const doing = plan.phase || (last ? activityOf(last) : '') || activityOf(replyText(t.line || '')) || 'Working';
        liveLine = bot ? `${bot.name} · ${clip(doing, 44)}` : clip(doing, 48);
      }
    }
    if (!liveLine && th.coordBusy) liveLine = 'Picking who answers';
  }
  if (!liveLine && workingCount > 0) liveLine = workingCount === 1 ? 'Working' : `${workingCount} threads working`;
  return { workingCount, needsCount, liveLine, workingBots };
}

export interface LiveActivityItem {
  id: string;
  kind: 'thread' | 'task' | 'lead';
  status: 'needs' | 'working';
  title: string;
  subtitle: string;
  where: string;
  projectId?: string;
  groupId?: string;
  threadId?: string;
  taskId?: string;
  bot?: Project;
  group?: Group;
  sinceAt: number;
  canStop: boolean;
}

/**
 * Every active Needs-you and Working run across all groups and crew, for the bottom-left Live Activity dock.
 * Needs-you items come first (newest first), then Working items (newest first).
 */
export function liveActivityItems(
  snap: Pick<Snapshot, 'projects' | 'groups' | 'threads' | 'tasks' | 'messages'>,
  now = Date.now(),
  /** A crew member's open form in its own chat. The window passes one that doesn't read every message per member. */
  openForm: (projectId: string) => Message | undefined = (id) => snap.messages.find((m) => m.projectId === id && !m.taskId && !m.threadId && m.role === 'form' && m.form?.status === 'open'),
): LiveActivityItem[] {
  const out: LiveActivityItem[] = [];
  const byProj = new Map(snap.projects.map((p) => [p.id, p]));
  const byGroup = new Map((snap.groups || []).map((g) => [g.id, g]));

  // 1. Group threads (working or needs you)
  for (const th of snap.threads || []) {
    const g = byGroup.get(th.groupId);
    if (!g) continue;
    const st = threadStatus(th, snap.tasks);
    if (st !== 'needs' && st !== 'working') continue;
    const mine = threadTasks(th, snap.tasks);
    const asking = mine.find((t) => t.status === 'needs');
    const active = mine.find((t) => t.status === 'working' || t.busy);
    const focus = st === 'needs' ? asking || active : active;
    const bot = focus ? byProj.get(focus.projectId) : undefined;
    let subtitle = '';
    let sinceAt = th.lastActivity || th.createdAt;
    if (st === 'needs') {
      subtitle = asking ? askOf(asking) : th.question?.text ? clip(replyText(th.question.text), 60) : 'Needs your input';
    } else if (active) {
      const plan = livePlan(snap.messages, active.id);
      const last = active.steps[active.steps.length - 1];
      const doing = plan.phase || (last ? activityOf(last) : '') || activityOf(replyText(active.line || '')) || 'Working';
      sinceAt = plan.startedAt || active.createdAt || sinceAt;
      subtitle = `${clip(doing, 50)} · ${since(sinceAt, now)}`;
    } else {
      subtitle = th.coordBusy ? 'Picking who answers' : 'Working';
    }
    out.push({
      id: 'th:' + th.id,
      kind: 'thread',
      status: st,
      title: th.title || 'Thread',
      subtitle,
      where: bot ? `${g.name} · ${bot.name}` : g.name,
      groupId: g.id,
      threadId: th.id,
      projectId: bot?.id,
      bot,
      group: g,
      sinceAt,
      canStop: st === 'working',
    });
  }

  // 2. Direct (non-thread) tasks
  for (const t of snap.tasks) {
    if (t.threadId) continue;
    if (t.status !== 'needs' && t.status !== 'working') continue;
    const p = byProj.get(t.projectId);
    if (!p) continue;
    const plan = t.status === 'working' ? livePlan(snap.messages, t.id) : {};
    const last = t.steps[t.steps.length - 1];
    const sinceAt = plan.startedAt || t.createdAt;
    const subtitle =
      t.status === 'needs'
        ? askOf(t)
        : `${clip(plan.phase || (last ? activityOf(last) : '') || activityOf(replyText(t.line || '')) || 'Working', 50)} · ${since(sinceAt, now)}`;
    out.push({
      id: 't:' + t.id,
      kind: 'task',
      status: t.status,
      title: t.title,
      subtitle,
      where: p.name,
      projectId: p.id,
      taskId: t.id,
      bot: p,
      sinceAt,
      canStop: t.status === 'working',
    });
  }

  // 3. Direct crew chats mid-turn (or with an open direct form / blocked message)
  for (const p of snap.projects) {
    if (p.leadBusy) {
      out.push({
        id: 'lead:' + p.id,
        kind: 'lead',
        status: 'working',
        title: p.name,
        subtitle: clip(p.leadStep || 'Thinking', 54),
        where: 'Direct chat',
        projectId: p.id,
        bot: p,
        sinceAt: p.lastActivity,
        canStop: true,
      });
    } else {
      const form = openForm(p.id);
      if (form) {
        out.push({
          id: 'lead-form:' + p.id,
          kind: 'lead',
          status: 'needs',
          title: p.name,
          subtitle: clip(form.form?.spec?.title || 'Waiting on your form answers', 54),
          where: 'Direct chat',
          projectId: p.id,
          bot: p,
          sinceAt: form.at,
          canStop: false,
        });
      }
    }
  }

  return out.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'needs' ? -1 : 1;
    return b.sinceAt - a.sinceAt;
  });
}
