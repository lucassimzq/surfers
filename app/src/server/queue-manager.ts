import { z } from 'zod';
import type {
  AgentBlock,
  AgentId,
  AppSent,
  Message,
  Project,
  PullRequest,
  QueuedPrompt,
  Routine,
  RoutineGithubEvent,
  RoutineMissedPolicy,
  RoutineNotifyMode,
  RoutineSchedule,
  Snapshot,
  Task,
} from '../shared/types.js';
import { resetLabel } from '../shared/types.js';
import { formatNextRun, formatSchedule, formatTrigger } from '../shared/routines.js';
import { attachmentNote, type AttachedFile, type Attachments } from './attachments.js';
import type { ToolSpec } from './engine.js';
import { jobLine } from '../shared/app-sent.js';
import { timeOf } from './go-first.js';
import { attachedTo } from './orchestrator-helpers.js';
import type { PlanUsageWatch } from './plan-usage.js';
import { outside } from './outside.js';
import { MAC } from './platform.js';
import type { RoutineManager } from './routines.js';
import { HttpError, newId, type Store } from './store.js';

export interface AskedAfterState {
  status: 'ready' | 'done';
  line: string;
  settled?: Task['settled'];
  reopenedAt?: number;
}

export interface SendOpts {
  /**
   * While the agent works, a message goes to its running turn, or waits for the next one when its AI can't take it.
   * 'after' always waits. 'interrupt' stops the turn for an AI that can't take it.
   */
  mode?: 'after' | 'interrupt';
  idempotencyKey?: string;
  /** The app or an agent sends this, not you (shared/app-sent.ts). */
  app?: AppSent;
  /** You scheduled it. */
  scheduled?: Message['scheduled'];
}

/** The message a sent prompt becomes: yours, or the app's own line. */
export function sentAs(text: string, by: Pick<SendOpts, 'app' | 'scheduled'>): Pick<Message, 'role' | 'text' | 'app' | 'scheduled'> {
  if (by.app) return { role: 'system', text, app: { ...by.app } };
  return { role: 'user', text, ...(by.scheduled ? { scheduled: by.scheduled } : {}) };
}

/** The line a message shows on its own (and on an older iPhone) for the words the agent gets. */
export const shownText = (text: string, app?: AppSent) => (app?.kind === 'job' && app.job ? jobLine(app.job) : app?.kind === 'note' && app.from ? `From ${app.from}: ${app.words ?? text}` : text);

/** What the agent reads for a queued prompt. */
const promptOf = (q: QueuedPrompt) => q.prompt || q.app?.words || q.text;

export interface QueueHost {
  readonly store: Store;
  readonly data: Snapshot;
  readonly files: Attachments;
  readonly routines: RoutineManager;
  readonly askedAfterReady: Map<string, AskedAfterState>;
  readonly usage?: PlanUsageWatch;
  readonly isDraining?: () => boolean;
  markMayHaveWaiting(): void;
  addMessage(m: Omit<Message, 'id' | 'at'>): Message;
  touch(p: Project, line: string): void;
  waitingIn(projectId: string): Message[];
  canRun(p: Project): Promise<boolean>;
  release(p: Project): Promise<void>;
  block(p: Project, block: AgentBlock): void;
  offWhy(p: Project): AgentBlock['why'];
  queueLead(p: Project, fn: () => Promise<void>): void;
  leadTurn(p: Project, text: string, files?: AttachedFile[], from?: Task, delivered?: Message[]): Promise<void>;
  queueTurn(t: Task, fn: () => Promise<void>): void;
  reopen(t: Task, keepBranch?: boolean): Promise<string>;
  taskTurn(t: Task, prompt: string, files?: AttachedFile[], delivered?: Message[]): Promise<void>;
  halt(key: string, why: 'stopped' | 'deleted' | 'interjected'): void;
  running(t: Task): boolean;
  leadRunning(p: Project): boolean;
  /** A background job of this chat runs, or its result is on its way to the agent. */
  jobsOpenIn(projectId: string, taskId?: string): boolean;
  sendLead(projectId: string, text: string, attachments?: unknown, opts?: SendOpts): void;
  sendTask(taskId: string, text: string, from?: string, attachments?: unknown, opts?: SendOpts): void;
  startTask(p: Project, opts: { title: string; brief: string; routineId?: string; readOnly?: boolean }): Promise<Task>;
}

/**
 * Queued follow-ups, mid-turn interjections, scheduled/after-task prompts, and routine dispatch
 * (schedule, GitHub events, webhooks, and routine MCP tools) extracted from Orchestrator.
 */
export class QueueManager {
  /** Dedup keys for client-retried sends (e.g. phone offline outbox). */
  private seenKeys = new Set<string>();
  /** The keys kept with messages and queued prompts are read in once, so a repeat is refused after a restart too. */
  private seenLoaded = false;

  constructor(private h: QueueHost) {}

  seenIdempotencyKey(key?: string): boolean {
    if (!key) return false;
    if (!this.seenLoaded) {
      this.seenLoaded = true;
      for (const m of this.h.data.messages) if (m.idempotencyKey) this.seenKeys.add(m.idempotencyKey);
      for (const x of this.h.data.queued || []) if (x.idempotencyKey) this.seenKeys.add(x.idempotencyKey);
    }
    if (this.seenKeys.has(key)) return true;
    this.seenKeys.add(key);
    if (this.seenKeys.size > 500) {
      const first = this.seenKeys.values().next().value;
      if (first !== undefined) this.seenKeys.delete(first);
    }
    return false;
  }

  enqueuePrompt(item: Omit<QueuedPrompt, 'id' | 'createdAt'>): QueuedPrompt {
    const q: QueuedPrompt = { ...item, id: newId('qp'), createdAt: Date.now() };
    (this.h.data.queued ||= []).push(q);
    this.h.store.changed();
    this.h.store.keepNow('queued', q);
    return q;
  }

  nextQueued(projectId: string, taskId?: string): QueuedPrompt[] {
    return (this.h.data.queued || []).filter((q) => q.projectId === projectId && (q.taskId || undefined) === taskId && q.kind === 'next' && !q.paused);
  }

  pauseQueued(projectId: string, taskId?: string): void {
    let changed = false;
    for (const q of this.h.data.queued || []) {
      if (q.projectId === projectId && (q.taskId || undefined) === taskId && q.kind === 'next' && !q.paused) {
        q.paused = true;
        changed = true;
      }
    }
    if (changed) this.h.store.changed();
    this.settleReports();
  }

  /** What can go now: "After this" stays while a job runs. */
  private due(projectId: string, taskId?: string): QueuedPrompt[] {
    const list = this.nextQueued(projectId, taskId);
    return list.some((q) => q.afterJobs) && this.h.jobsOpenIn(projectId, taskId) ? list.filter((q) => !q.afterJobs) : list;
  }

  /** Drains all non-paused 'next' queued items for a lead into one combined follow-up turn. */
  drainLeadQueue(p: Project): boolean {
    const list = this.due(p.id);
    if (!list.length) return false;
    const ids = new Set(list.map((q) => q.id));
    this.h.data.queued = (this.h.data.queued || []).filter((q) => !ids.has(q.id));
    let files: AttachedFile[] = [];
    const msgs: Message[] = [];
    for (const q of list) {
      let qFiles: AttachedFile[] = [];
      try {
        qFiles = this.h.files.resolve(p.id, q.attachments || []);
      } catch {}
      files = files.concat(qFiles);
      msgs.push(this.h.addMessage({ projectId: p.id, ...sentAs(q.text, q), delivery: 'queued', ...attachedTo(qFiles), ...(q.idempotencyKey ? { idempotencyKey: q.idempotencyKey } : {}) }));
    }
    const combined = list.map(promptOf).filter((s) => s.trim()).join('\n\n');
    this.h.touch(p, combined || files.map((f) => f.name).join(', '));
    this.h.queueLead(p, async () => {
      const until = this.h.usage?.limited(p.agent || 'claude');
      if (until && !this.h.waitingIn(p.id).length) {
        for (const m of msgs) m.waiting = true;
        this.h.markMayHaveWaiting();
        return this.h.block(p, { agent: p.agent || 'claude', why: 'limit', resetAt: until });
      }
      if (this.h.waitingIn(p.id).length || !(await this.h.canRun(p))) {
        for (const m of msgs) m.waiting = true;
        this.h.markMayHaveWaiting();
        this.h.store.changed();
        if (await this.h.canRun(p)) return this.h.release(p);
        return this.h.block(p, { agent: p.agent || 'claude', why: this.h.offWhy(p) });
      }
      await this.h.leadTurn(p, combined + attachmentNote(files), files, undefined, msgs);
    });
    return true;
  }

  /** Drains all non-paused 'next' queued items for a task into one combined follow-up turn. */
  drainTaskQueue(t: Task): boolean {
    // Job reports last, right above the run that shows them.
    const list = this.due(t.projectId, t.id).sort((a, b) => Number(a.app?.kind === 'job') - Number(b.app?.kind === 'job'));
    if (!list.length) return false;
    const ids = new Set(list.map((q) => q.id));
    this.h.data.queued = (this.h.data.queued || []).filter((q) => !ids.has(q.id));
    let files: AttachedFile[] = [];
    const msgs: Message[] = [];
    for (const q of list) {
      let qFiles: AttachedFile[] = [];
      try {
        qFiles = this.h.files.resolve(t.projectId, q.attachments || []);
      } catch {}
      files = files.concat(qFiles);
      msgs.push(this.h.addMessage({ projectId: t.projectId, taskId: t.id, ...sentAs(q.text, q), delivery: 'queued', ...attachedTo(qFiles), ...(q.idempotencyKey ? { idempotencyKey: q.idempotencyKey } : {}) }));
    }
    const combined = list.map(promptOf).filter((s) => s.trim()).join('\n\n');
    const wasDone = t.status === 'done';
    const settled = t.status === 'ready' ? t.settled : undefined;
    if (settled) {
      this.h.askedAfterReady.set(t.id, { status: 'ready', line: t.line, settled, reopenedAt: t.reopenedAt });
      delete t.settled;
    }
    t.question = undefined;
    t.status = 'working';
    this.h.store.changed();
    this.h.queueTurn(t, async () => {
      const prefix = wasDone || settled ? await this.h.reopen(t, !!settled) : '';
      await this.h.taskTurn(t, prefix + combined + attachmentNote(files), files, msgs);
    });
    return true;
  }

  interjectLead(p: Project, text: string, files: AttachedFile[], key?: string, by: Pick<SendOpts, 'app' | 'scheduled'> = {}) {
    this.h.halt('lead:' + p.id, 'interjected');
    this.h.touch(p, text || files.map((f) => f.name).join(', '));
    this.h.queueLead(p, async () => {
      const msg = this.h.addMessage({ projectId: p.id, ...sentAs(shownText(text, by.app), by), delivery: 'queued', ...attachedTo(files), ...(key ? { idempotencyKey: key } : {}) });
      await this.h.leadTurn(p, `${by.app ? '' : '[The owner interjected while you were working:]\n'}${text}${attachmentNote(files)}`, files, undefined, [msg]);
    });
  }

  interjectTask(t: Task, text: string, files: AttachedFile[], key?: string, by: Pick<SendOpts, 'app' | 'scheduled'> = {}) {
    this.h.halt(t.id, 'interjected');
    t.question = undefined;
    t.status = 'working';
    this.h.store.changed();
    this.h.queueTurn(t, async () => {
      const msg = this.h.addMessage({ projectId: t.projectId, taskId: t.id, ...sentAs(shownText(text, by.app), by), delivery: 'queued', ...attachedTo(files), ...(key ? { idempotencyKey: key } : {}) });
      await this.h.taskTurn(t, `${by.app ? '' : '[The owner interjected while you were working:]\n'}${text}${attachmentNote(files)}`, files, [msg]);
    });
  }

  editQueued(id: string, text: string): QueuedPrompt {
    const q = (this.h.data.queued || []).find((x) => x.id === id);
    if (!q) throw new HttpError(404, 'No such queued message');
    if (q.app?.kind === 'job') throw new HttpError(409, 'The app wrote this one');
    const clean = text.trim();
    if (!clean && !(q.attachments?.length)) throw new HttpError(400, 'Type a message first');
    q.text = clean;
    // What you changed is what goes.
    delete q.prompt;
    if (q.app?.words !== undefined) q.app = { ...q.app, words: clean };
    this.h.store.changed();
    return q;
  }

  cancelQueued(id: string): { ok: true } {
    const q = (this.h.data.queued || []).find((x) => x.id === id);
    if (!q) throw new HttpError(404, 'No such queued message');
    this.h.data.queued = (this.h.data.queued || []).filter((x) => x.id !== id);
    // Taken out before it went: a suggestion can be tapped again.
    if (q.idempotencyKey) this.seenKeys.delete(q.idempotencyKey);
    this.h.store.changed();
    return { ok: true };
  }

  /** Job reports held back by a stop or a restart: shown as they are, and told to the agent when it next has a turn. */
  private settleReports(): void {
    const held = (this.h.data.queued || []).filter((q) => q.app?.kind === 'job' && q.paused);
    if (!held.length) return;
    this.h.data.queued = (this.h.data.queued || []).filter((q) => !held.includes(q));
    for (const q of held) {
      const t = this.h.data.tasks.find((x) => x.id === q.taskId);
      if (!t) continue;
      this.h.addMessage({ projectId: q.projectId, taskId: t.id, ...sentAs(q.text, q) });
      (t.notices ||= []).push(promptOf(q));
    }
    this.h.store.changed();
  }

  /** Pauses what a previous launch left queued, until you resume or send it. */
  pauseLeftovers(): void {
    for (const q of this.h.data.queued || []) if (q.kind === 'next' && !q.paused) q.paused = true;
    this.settleReports();
  }

  /** Promotes a queued prompt to run right now, interjecting mid-turn if the agent is currently busy. */
  sendQueuedNow(id: string): { ok: true } {
    const q = (this.h.data.queued || []).find((x) => x.id === id);
    if (!q) throw new HttpError(404, 'No such queued message');
    this.h.data.queued = (this.h.data.queued || []).filter((x) => x.id !== id);
    this.h.store.changed();
    // It goes through sendTask or sendLead again, which would refuse its own key.
    if (q.idempotencyKey) this.seenKeys.delete(q.idempotencyKey);
    if (q.taskId) {
      const t = this.h.store.task(q.taskId);
      this.h.sendTask(t.id, promptOf(q), undefined, q.attachments, { mode: 'interrupt', idempotencyKey: q.idempotencyKey, app: q.app, scheduled: q.scheduled });
    } else {
      const p = this.h.store.project(q.projectId);
      this.h.sendLead(p.id, promptOf(q), q.attachments, { mode: 'interrupt', idempotencyKey: q.idempotencyKey, app: q.app, scheduled: q.scheduled });
    }
    return { ok: true };
  }

  /** Unpauses queued prompts for a chat and drains them immediately if the agent is idle. */
  resumeQueue(projectId: string, taskId?: string): { ok: true } {
    const p = this.h.store.project(projectId);
    const t = taskId ? this.h.store.task(taskId) : undefined;
    let unpaused = false;
    for (const q of this.h.data.queued || []) {
      if (q.projectId === projectId && (q.taskId || undefined) === taskId && (q.paused || q.kind === 'paused')) {
        q.paused = false;
        if (q.kind === 'paused') q.kind = 'next';
        unpaused = true;
      }
    }
    if (unpaused) this.h.store.changed();
    if (t) {
      if (!this.h.running(t)) this.drainTaskQueue(t);
    } else if (!this.h.leadRunning(p)) {
      this.drainLeadQueue(p);
    }
    return { ok: true };
  }

  /** Schedules a prompt to run at a time, after another task finishes, or saved paused until resumed. */
  schedulePrompt(input: {
    projectId: string;
    taskId?: string;
    text: string;
    attachments?: unknown;
    kind: 'scheduled' | 'after_task' | 'paused';
    runAt?: number;
    afterTaskId?: string;
    /** An agent scheduled it for itself. */
    byAgent?: boolean;
  }): QueuedPrompt {
    const p = this.h.store.project(input.projectId);
    if (input.taskId) {
      const t = this.h.store.task(input.taskId);
      if (t.projectId !== p.id) throw new HttpError(400, 'Task does not belong to that project');
    }
    const files = this.h.files.resolve(p.id, input.attachments);
    const clean = String(input.text || '').trim();
    if (!clean && !files.length) throw new HttpError(400, 'Type a message first');
    const own = input.byAgent ? { app: { kind: 'followup' as const, words: clean, ...(input.runAt ? { at: Number(input.runAt) } : {}) } } : {};
    if (input.kind === 'scheduled') {
      const at = Number(input.runAt);
      if (!Number.isFinite(at) || at <= 0) throw new HttpError(400, 'Pick a time to run this prompt');
      const q = this.enqueuePrompt({ projectId: p.id, ...(input.taskId ? { taskId: input.taskId } : {}), text: clean, ...attachedTo(files), kind: 'scheduled', runAt: at, ...own });
      if (at <= Date.now()) this.checkScheduled();
      return q;
    }
    if (input.kind === 'after_task') {
      const depId = String(input.afterTaskId || '');
      const dep = this.h.data.tasks.find((x) => x.id === depId && x.projectId === p.id);
      if (!dep) throw new HttpError(404, 'No such task to wait for');
      const q = this.enqueuePrompt({ projectId: p.id, ...(input.taskId ? { taskId: input.taskId } : {}), text: clean, ...attachedTo(files), kind: 'after_task', afterTaskId: dep.id, ...own });
      if (dep.status === 'ready' || dep.status === 'done') this.checkScheduled();
      return q;
    }
    return this.enqueuePrompt({ projectId: p.id, ...(input.taskId ? { taskId: input.taskId } : {}), text: clean, ...attachedTo(files), kind: 'paused', paused: true, ...own });
  }

  /** Fires any due scheduled or after_task queued prompts, plus due recurring routines. Safe to call repeatedly. */
  checkScheduled(now = Date.now()): void {
    if (this.h.isDraining?.()) return;
    this.checkRoutines(now);
    const list = this.h.data.queued || [];
    if (!list.length) return;
    const due: QueuedPrompt[] = [];
    let changed = false;
    for (const q of list) {
      if (q.paused) continue;
      if (q.kind === 'scheduled' && typeof q.runAt === 'number' && q.runAt <= now) {
        due.push(q);
      } else if (q.kind === 'after_task' && q.afterTaskId) {
        const dep = this.h.data.tasks.find((x) => x.id === q.afterTaskId);
        if (!dep) {
          // Dependency task was deleted: park it paused rather than silently dropping the owner's prompt.
          q.kind = 'paused';
          q.paused = true;
          delete q.afterTaskId;
          changed = true;
        } else if (dep.status === 'ready' || dep.status === 'done') {
          due.push(q);
        }
      }
    }
    if (changed) this.h.store.changed();
    if (!due.length) return;
    const ids = new Set(due.map((q) => q.id));
    this.h.data.queued = list.filter((q) => !ids.has(q.id));
    this.h.store.changed();
    for (const q of due) {
      // One you scheduled stays yours, with a word on when; one an agent set for itself is the app's.
      const after = q.afterTaskId ? this.h.data.tasks.find((x) => x.id === q.afterTaskId)?.title : undefined;
      const by: SendOpts = q.app ? { app: q.app } : { scheduled: { ...(q.runAt ? { at: q.runAt } : {}), ...(after ? { after } : {}) } };
      // Set for a time, not for the middle of something: behind a turn that runs, it waits.
      by.mode = 'after';
      try {
        if (q.taskId) {
          if (this.h.data.tasks.some((x) => x.id === q.taskId)) this.h.sendTask(q.taskId, promptOf(q), undefined, q.attachments, by);
        } else if (this.h.data.projects.some((x) => x.id === q.projectId)) {
          this.h.sendLead(q.projectId, promptOf(q), q.attachments, by);
        }
      } catch (e) {
        console.error('[scheduled prompt]', q.id, e);
      }
    }
  }

  /** watch: in a bot's chat, how it notes something of its own idea, which the app keeps rare and quiet (go-first.ts). */
  schedulePromptTool(projectId: string, taskId?: string, watch?: (a: { about?: string; words: string; at: number; by?: number }) => string): ToolSpec {
    return {
      name: 'schedule_prompt',
      description: 'Schedule a follow-up prompt in this chat (after in_minutes, at run_at_iso, after after_task_id finishes, or saved paused).',
      shape: {
        text: z.string().describe('Prompt to send when triggered'),
        in_minutes: z.number().positive().optional().describe('Delay in minutes, e.g. 30'),
        run_at_iso: z.string().optional().describe('ISO 8601 timestamp'),
        after_task_id: z.string().optional().describe('Task id in this project to wait for'),
        paused: z.boolean().optional().describe('Save paused without a timer'),
        ...(watch
          ? {
              asked: z.boolean().optional().describe('true when the owner asked for it (it runs on time, every time). false when it is your own idea: a day to look quietly and write only if it matters. Then give run_at_iso (a day is enough) and about'),
              about: z.string().optional().describe('Only with asked false: what it is about in a few words, with its date, like "Northwind card bill, due 12 January"'),
              by_iso: z.string().optional().describe('Only with asked false: the day it has to be done by, if there is one'),
            }
          : {}),
      },
      run: async (a) => {
        if (watch && a.asked === false) {
          const at = typeof a.in_minutes === 'number' ? Date.now() + Math.round(a.in_minutes * 60_000) : timeOf(a.run_at_iso);
          return watch({ about: a.about, words: String(a.text || ''), at, ...(a.by_iso ? { by: timeOf(a.by_iso, true) } : {}) });
        }
        if (a.after_task_id) {
          const q = this.schedulePrompt({ projectId, taskId, text: a.text, kind: 'after_task', byAgent: true, afterTaskId: a.after_task_id });
          const dep = this.h.data.tasks.find((x) => x.id === a.after_task_id);
          return `Scheduled (${q.id}): will run after "${dep?.title || a.after_task_id}" finishes.`;
        }
        if (a.paused) {
          const q = this.schedulePrompt({ projectId, taskId, text: a.text, kind: 'paused', byAgent: true });
          return `Saved paused (${q.id}) in the queue tray.`;
        }
        const runAt = typeof a.in_minutes === 'number' ? Date.now() + Math.round(a.in_minutes * 60_000) : a.run_at_iso ? Date.parse(a.run_at_iso) : NaN;
        if (!Number.isFinite(runAt)) return 'Give in_minutes, run_at_iso, after_task_id, or paused: true.';
        const q = this.schedulePrompt({ projectId, taskId, text: a.text, kind: 'scheduled', byAgent: true, runAt });
        return `Scheduled (${q.id}) for ${resetLabel(runAt)}.`;
      },
    };
  }

  /** Evaluates all enabled routines and starts tasks for any that are due. */
  checkRoutines(now = Date.now()): void {
    const due = this.h.routines.collectDue(
      now,
      (taskId) => {
        const t = this.h.data.tasks.find((x) => x.id === taskId);
        return !!t && (t.status === 'working' || t.status === 'needs');
      },
      {
        limitedUntil: (agent: AgentId) => this.h.usage?.limited(agent),
        isNearLimit: (agent: AgentId) => {
          const u = this.h.data.usage?.[agent];
          if (!u) return false;
          if (u.warnUntil && u.warnUntil > now) return true;
          return (u.session?.pct ?? 0) >= 90 || (u.week?.pct ?? 0) >= 90;
        },
      },
    );
    for (const item of due) {
      void this.fireRoutine(item.routine, item.scheduledFor, item.lateByMs).catch((e) => {
        console.error('[routine]', item.routine.id, e);
      });
    }
  }

  /** Runs a routine immediately (manual "Run now" button), bypassing schedule and quota guards. */
  async runRoutineNow(id: string): Promise<Task> {
    const r = this.h.routines.get(id);
    return this.fireRoutine(r, Date.now(), 0);
  }

  /** Fires any enabled GitHub event Loop routines matching a PR state transition. */
  fireGithubEvent(projectId: string, pr: PullRequest, event: RoutineGithubEvent): void {
    const list = this.h.routines.matchingGithub(projectId, pr.folderName, event);
    for (const r of list) {
      if (r.lastTaskId && this.isTaskOpen(r.lastTaskId)) continue;
      const context = `[GitHub event: ${event} on ${pr.folderName}${pr.number ? ' #' + pr.number : ''}${pr.branch ? ' (' + pr.branch + ')' : ''}${pr.url ? ' · ' + pr.url : ''}]\n\n`;
      void this.fireRoutine(r, Date.now(), 0, context).catch((e) => console.error('[routine-github]', r.id, e));
    }
  }

  /**
   * Fires a webhook-triggered routine by its secret token (the local endpoint and the Relay both send it).
   * A routine id alone starts nothing; when the Relay names one, it must be the routine the token belongs to.
   */
  async fireWebhook(opts: { token?: string; routineId?: string; event?: string; body?: string }): Promise<{ routineId: string; taskId?: string; skipped?: boolean }> {
    const byToken = opts.token ? this.h.routines.findByWebhookToken(opts.token) : undefined;
    const r = byToken && (!opts.routineId || byToken.id === opts.routineId) ? byToken : undefined;
    if (!r) throw new HttpError(404, 'No matching enabled webhook routine');
    if (r.lastTaskId && this.isTaskOpen(r.lastTaskId)) return { routineId: r.id, skipped: true };
    // Whoever has the address wrote the payload and the event's name: the name keeps only a name's letters.
    const event = (opts.event || '').replace(/[^\w.:/-]+/g, '').slice(0, 60);
    const payload = opts.body ? '\n' + outside('the webhook’s payload', opts.body.slice(0, 8000)) : '';
    const prefix = `[Webhook event${event ? `: ${event}` : ''} received at ${new Date().toISOString()}]${payload}\n\n`;
    const t = await this.fireRoutine(r, Date.now(), 0, prefix);
    return { routineId: r.id, taskId: t.id };
  }

  private isTaskOpen(taskId: string): boolean {
    const t = this.h.data.tasks.find((x) => x.id === taskId);
    return !!t && (t.status === 'working' || t.status === 'needs');
  }

  private async fireRoutine(r: Routine, scheduledFor: number, lateByMs: number, eventPrefix = ''): Promise<Task> {
    const p = this.h.store.project(r.projectId);
    const lateNote =
      !eventPrefix && lateByMs > 5 * 60_000
        ? `[Scheduled for ${resetLabel(scheduledFor)}; running late at ${resetLabel(Date.now())} after the ${MAC} woke.]\n\n`
        : '';
    const t = await this.h.startTask(p, {
      title: r.name,
      brief: eventPrefix + lateNote + r.prompt,
      routineId: r.id,
      readOnly: r.readOnly,
    });
    this.h.routines.recordStarted(r.id, t.id, scheduledFor, lateByMs);
    return t;
  }

  routineTools(p: Project): ToolSpec[] {
    const scheduleShape = {
      kind: z.enum(['daily', 'weekdays', 'weekly', 'monthly', 'interval']).describe('Recurrence kind'),
      hour: z.number().int().min(0).max(23).optional().describe('Hour (0-23) local time'),
      minute: z.number().int().min(0).max(59).optional().describe('Minute (0-59), default 0'),
      days_of_week: z.array(z.number().int().min(0).max(6)).optional().describe('Weekly: 0=Sun..6=Sat'),
      day_of_month: z.number().int().min(1).max(31).optional().describe('Monthly: day 1-31'),
      every_minutes: z.number().int().min(15).max(10080).optional().describe('Interval minutes (min 15)'),
      timezone: z.string().optional().describe(`IANA timezone (default ${MAC} timezone)`),
    };
    const toSchedule = (a: {
      kind: RoutineSchedule['kind'];
      hour?: number;
      minute?: number;
      days_of_week?: number[];
      day_of_month?: number;
      every_minutes?: number;
      timezone?: string;
    }): RoutineSchedule => ({
      kind: a.kind,
      ...(a.hour !== undefined ? { hour: a.hour } : {}),
      ...(a.minute !== undefined ? { minute: a.minute } : {}),
      ...(a.days_of_week ? { daysOfWeek: a.days_of_week } : {}),
      ...(a.day_of_month !== undefined ? { dayOfMonth: a.day_of_month } : {}),
      ...(a.every_minutes !== undefined ? { everyMinutes: a.every_minutes } : {}),
      ...(a.timezone ? { timezone: a.timezone } : {}),
    });

    return [
      {
        name: 'create_routine',
        description: 'Create a recurring routine for this bot/project; each run starts an isolated task.',
        shape: {
          name: z.string().describe('Short plain title'),
          prompt: z.string().describe('Instructions for each scheduled run'),
          schedule: z.object(scheduleShape),
          notify: z.enum(['changes', 'always', 'needs_only']).optional().describe('changes (default), always, or needs_only'),
          missed_policy: z.enum(['catch_up', 'skip']).optional().describe('catch_up or skip'),
          read_only: z.boolean().optional().describe('Lock runs to safe/read-only commands'),
        },
        run: async (a) => {
          const r = this.h.routines.create({
            projectId: p.id,
            name: a.name,
            prompt: a.prompt,
            schedule: toSchedule(a.schedule),
            notify: a.notify as RoutineNotifyMode | undefined,
            missedPolicy: a.missed_policy as RoutineMissedPolicy | undefined,
            readOnly: a.read_only,
          });
          this.h.addMessage({ projectId: p.id, role: 'routine', text: `${r.name} · ${formatTrigger(r)}`, routine: { routineId: r.id, action: 'created' } });
          return `Created routine "${r.name}" (${r.id}): ${formatTrigger(r)}.${r.nextRunAt ? ` Next run: ${formatNextRun(r.nextRunAt)}.` : ''}`;
        },
      },
      {
        name: 'list_routines',
        description: 'List routines for this bot/project with schedule, status, and next run.',
        shape: {},
        run: async () => {
          const list = this.h.routines.list(p.id);
          if (!list.length) return 'No routines set up yet.';
          return list
            .map((r) => `${r.id} · ${r.name} · ${formatSchedule(r.schedule)} · ${r.enabled ? `Active (next: ${formatNextRun(r.nextRunAt)})` : `Paused${r.pausedReason ? ` (${r.pausedReason})` : ''}`}`)
            .join('\n');
        },
      },
      {
        name: 'update_routine',
        description: 'Update a routine: rename, change prompt/schedule, pause/resume, or change notifications.',
        shape: {
          routine_id: z.string().describe('Routine id from list_routines'),
          name: z.string().optional(),
          prompt: z.string().optional(),
          schedule: z.object(scheduleShape).optional(),
          enabled: z.boolean().optional().describe('false to pause, true to resume'),
          notify: z.enum(['changes', 'always', 'needs_only']).optional(),
          missed_policy: z.enum(['catch_up', 'skip']).optional(),
          read_only: z.boolean().optional(),
        },
        run: async (a) => {
          const existing = this.h.routines.get(a.routine_id);
          if (existing.projectId !== p.id) throw new Error('That routine belongs to another project');
          const wasEnabled = existing.enabled;
          const r = this.h.routines.update(a.routine_id, {
            ...(a.name !== undefined ? { name: a.name } : {}),
            ...(a.prompt !== undefined ? { prompt: a.prompt } : {}),
            ...(a.schedule ? { schedule: toSchedule(a.schedule) } : {}),
            ...(a.enabled !== undefined ? { enabled: a.enabled } : {}),
            ...(a.notify ? { notify: a.notify as RoutineNotifyMode } : {}),
            ...(a.missed_policy ? { missedPolicy: a.missed_policy as RoutineMissedPolicy } : {}),
            ...(a.read_only !== undefined ? { readOnly: a.read_only } : {}),
          });
          const action = a.enabled === false && wasEnabled ? 'paused' : a.enabled === true && !wasEnabled ? 'resumed' : 'updated';
          this.h.addMessage({ projectId: p.id, role: 'routine', text: `${r.name} · ${formatSchedule(r.schedule)}`, routine: { routineId: r.id, action } });
          return `Updated routine "${r.name}" (${r.id}): ${formatSchedule(r.schedule)} · ${r.enabled ? `Active (next: ${formatNextRun(r.nextRunAt)})` : 'Paused'}.`;
        },
      },
      {
        name: 'delete_routine',
        description: 'Delete a routine permanently.',
        shape: { routine_id: z.string().describe('Routine id from list_routines') },
        run: async (a) => {
          const existing = this.h.routines.get(a.routine_id);
          if (existing.projectId !== p.id) throw new Error('That routine belongs to another project');
          this.h.routines.remove(a.routine_id);
          return `Deleted routine "${existing.name}".`;
        },
      },
    ];
  }
}
