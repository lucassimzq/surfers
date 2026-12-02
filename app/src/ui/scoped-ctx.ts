// What one chat reads from the window's snapshot, so the chat draws again only when that part changed (M01).
// Every small change makes a new snapshot; unchanged objects keep their identity (state-apply.ts) and a chat nobody
// wrote in keeps its message list (msg-index.ts). A scope lists the pieces a chat shows. While they are all the same
// objects as last time, the chat keeps its old Ctx, so the memoised Chat or TaskPane is not drawn at all: a crew
// member working in another chat doesn't touch this one.
import { useRef } from 'react';
import type { Project, Snapshot, Task } from '../shared/types';
import type { Ctx } from './App';
import { isApp } from '../shared/apps';
import { leadMessages, taskMessages } from './msg-index';

/**
 * Fields of a crew member that change while it works (a step, tokens, its last line…). Another crew member's chat
 * never shows these, so they don't count as a change there.
 */
const LIVE: ReadonlySet<string> = new Set(['leadBusy', 'leadStep', 'leadHealth', 'leadTokens', 'leadSessionTokens', 'leadContext', 'leadModelWindow', 'leadSessionId', 'leadSessionAgent', 'pending', 'lastActivity', 'lastLine', 'seenAt', 'dataRev']);

/** A crew member as other chats see it: the same object while only its live fields changed. */
const calm = new WeakMap<Project, Record<string, unknown>>();
function calmOf(p: Project): Record<string, unknown> {
  let c = calm.get(p);
  if (!c) {
    c = {};
    for (const [k, v] of Object.entries(p)) if (!LIVE.has(k)) c[k] = v;
    calm.set(p, c);
  }
  return c;
}
const sameCalm = (a: Project, b: Project) => {
  if (a === b) return true;
  const x = calmOf(a);
  const y = calmOf(b);
  const kx = Object.keys(x);
  return kx.length === Object.keys(y).length && kx.every((k) => sameValue(x[k], y[k]));
};
/** A changed crew member comes whole from the server, so its lists (folders, MCP…) are new objects: compare those by value. */
const sameValue = (a: unknown, b: unknown) => Object.is(a, b) || (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b));

/** One piece of a scope: compared by identity, a list item by item, or crew members without their live fields. */
type Piece = unknown | { items: readonly unknown[] } | { crew: readonly Project[]; own?: string };

/** The one-time tips under task cards look at every task (the first ready one…), so a scope keeps what they'd pick. */
function tips(s: Snapshot): string {
  const seen = s.settings?.tipsSeen || [];
  const first = (pred: (t: Task) => boolean) => s.tasks.filter(pred).sort((a, b) => a.createdAt - b.createdAt)[0]?.id || '';
  return [
    seen.includes('first-task') ? '' : first((t) => t.status === 'ready'),
    seen.includes('first-ask') ? '' : first((t) => t.status === 'needs' && t.question?.kind === 'permission'),
  ].join(' ');
}

/** Everything app-wide a chat reads besides its own messages and tasks. */
const shared = (s: Snapshot): Piece[] => [s.settings, s.usage, s.notes, s.mcpServers, s.memoryFiles, s.groups, s.threads, s.workflows, s.claudeCode, s.routines, s.routineSettings, tips(s)];

/** What a crew member's lead chat shows: its messages, its tasks and theirs, its PRs, queue and jobs, and the crew. */
export function leadScope(s: Snapshot, projectId: string): Piece[] {
  const tasks = s.tasks.filter((t) => t.projectId === projectId);
  const ids = new Set(tasks.map((t) => t.id));
  return [
    leadMessages(s.messages, projectId),
    { items: tasks },
    { items: tasks.map((t) => taskMessages(s.messages, t.id)) },
    { items: s.prs.filter((r) => r.projectId === projectId) },
    { items: (s.queued || []).filter((q) => q.projectId === projectId) },
    { items: (s.jobs || []).filter((j) => ids.has(j.taskId)) },
    { crew: s.projects, own: projectId },
    ...shared(s),
  ];
}

/** What a task's chat shows: its messages, itself and its crew member's other tasks, PRs, queue, jobs and Apps. */
export function taskScope(s: Snapshot, taskId: string): Piece[] {
  const task = s.tasks.find((t) => t.id === taskId);
  const pid = task?.projectId || '';
  const tasks = s.tasks.filter((t) => t.projectId === pid);
  return [
    taskMessages(s.messages, taskId),
    { items: tasks },
    { items: s.prs.filter((r) => r.projectId === pid) },
    { items: (s.queued || []).filter((q) => q.taskId === taskId) },
    { items: (s.jobs || []).filter((j) => j.taskId === taskId) },
    // The Apps pill and an open App's icon list every App the crew member made, in its lead chat or any of its tasks.
    { items: [leadMessages(s.messages, pid), ...tasks.map((t) => taskMessages(s.messages, t.id))].flatMap((l) => l.filter(isApp)) },
    // An open App's "Data #N": its crew member's live store version (a live field, so the crew piece skips it).
    s.projects.find((p) => p.id === pid)?.dataRev || 0,
    { crew: s.projects },
    ...shared(s),
  ];
}

const isItems = (p: unknown): p is { items: readonly unknown[] } => !!p && typeof p === 'object' && 'items' in p && Object.keys(p).length === 1;
const isCrew = (p: unknown): p is { crew: readonly Project[]; own?: string } => !!p && typeof p === 'object' && 'crew' in p;

/** True when two scopes show the same: the chat can keep what it drew. */
export function sameScope(a: Piece[], b: Piece[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    if (isItems(x) && isItems(y)) return x.items.length === y.items.length && x.items.every((v, j) => v === y.items[j]);
    if (isCrew(x) && isCrew(y)) {
      if (x.crew === y.crew) return true;
      if (x.crew.length !== y.crew.length) return false;
      // Its own crew member counts whole (its chat shows Working, the step…); the others without their live fields.
      return x.crew.every((p, j) => p === y.crew[j] || (p.id === y.crew[j].id && p.id !== x.own && sameCalm(p, y.crew[j])));
    }
    return Object.is(x, y);
  });
}

/**
 * The window's Ctx for one chat: the same object as last time while its scope shows the same, so a memoised chat
 * doesn't draw. A new one when its scope, accounts or open task changed.
 */
export function useScopedCtx(ctx: Ctx | null, scope: (s: Snapshot) => Piece[]): Ctx | null {
  const last = useRef<{ ctx: Ctx; key: Piece[] } | null>(null);
  if (!ctx) return (last.current = null);
  const key = scope(ctx.snap);
  const was = last.current;
  if (was && was.ctx.acc === ctx.acc && was.ctx.taskId === ctx.taskId && sameScope(was.key, key)) return was.ctx;
  last.current = { ctx, key };
  return ctx;
}

/** For speed checks only (nothing sets it in the app): counts how often a chat or one of its rows drew. */
export function countDraw(key: string): void {
  const c = (window as unknown as { __surfersDraws?: Record<string, number> }).__surfersDraws;
  if (c) c[key] = (c[key] || 0) + 1;
}
