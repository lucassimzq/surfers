import crypto from 'node:crypto';
import type {
  AgentId,
  Routine,
  RoutineGithubEvent,
  RoutineMissedPolicy,
  RoutineNotifyMode,
  RoutineRunOutcome,
  RoutineRunRecord,
  RoutineSchedule,
  RoutineSettings,
  RoutineTrigger,
} from '../shared/types.js';
import { defaultMissedPolicy, isLifeTrigger, localTimezone, nextRunAfter, validateSchedule } from '../shared/routines.js';
import { HttpError, newId, type Store } from './store.js';
import { normalizeLifeTrigger } from './life-triggers.js';
import { MAC } from './platform.js';

/** Missed runs older than 12 hours are skipped rather than caught up. */
export const CATCH_UP_WINDOW_MS = 12 * 60 * 60_000;
/** For 'skip' policy (e.g. hourly routines), a run missed by more than 5 minutes is skipped. */
export const SKIP_GRACE_MS = 5 * 60_000;
/** Auto-pause after this many consecutive failed runs. */
export const MAX_CONSECUTIVE_FAILURES = 3;
/** Keep the last 20 run records per routine. */
const MAX_RUN_HISTORY = 20;

export interface CreateRoutineInput {
  projectId: string;
  name: string;
  prompt: string;
  schedule?: RoutineSchedule;
  trigger?: RoutineTrigger;
  notify?: RoutineNotifyMode;
  missedPolicy?: RoutineMissedPolicy;
  readOnly?: boolean;
  enabled?: boolean;
}

export interface UpdateRoutineInput {
  name?: string;
  prompt?: string;
  schedule?: RoutineSchedule;
  trigger?: RoutineTrigger;
  notify?: RoutineNotifyMode;
  missedPolicy?: RoutineMissedPolicy;
  readOnly?: boolean;
  enabled?: boolean;
}

/**
 * A webhook token long enough that it can't be guessed: 24 or more letters, digits, _ or -. The app's own are
 * hk_ and 36 more. The token is all that protects the webhook address, so a shorter one is never saved or accepted.
 */
export const strongWebhookToken = (token: unknown): token is string => typeof token === 'string' && /^[\w-]{24,}$/.test(token);

function normalizeTrigger(raw: RoutineTrigger | undefined, existing?: RoutineTrigger): RoutineTrigger | undefined {
  if (!raw || raw.kind === 'schedule') return undefined;
  if (raw.kind === 'github') {
    const valid: RoutineGithubEvent[] = ['ci_failed', 'review_requested', 'changes_requested', 'pr_ready'];
    const event = valid.includes(raw.event) ? raw.event : 'ci_failed';
    const repo = typeof raw.repo === 'string' && raw.repo.trim() ? raw.repo.trim().slice(0, 120) : undefined;
    return { kind: 'github', event, ...(repo ? { repo } : {}) };
  }
  if (raw.kind === 'webhook') {
    const prevToken = existing?.kind === 'webhook' ? existing.token : undefined;
    // A token that is too short or has other characters (given now, or saved by an older version) is replaced by a new one.
    const given = typeof raw.token === 'string' ? raw.token.trim() : '';
    const token = [given, prevToken].find(strongWebhookToken) || 'hk_' + crypto.randomBytes(18).toString('hex');
    return { kind: 'webhook', token };
  }
  if (isLifeTrigger(raw)) return normalizeLifeTrigger(raw);
  return undefined;
}

export interface DueRoutine {
  routine: Routine;
  scheduledFor: number;
  lateByMs: number;
}

export interface UsageCheck {
  /** Epoch ms until the AI's limit resets, or undefined if not limited. */
  limitedUntil(agent: AgentId): number | undefined;
  /** True when the AI is at or above the 90% soft warning threshold. */
  isNearLimit(agent: AgentId): boolean;
}

/**
 * Manages recurring routines: CRUD, timezone-aware next-run scheduling, missed-run catch-up/skip,
 * overlap protection, plan-usage deferral/safeguard, and 3-failure auto-pause. Life triggers (folder, page, email,
 * calendar) are watched by LifeTriggers (life-triggers.ts), which reads the routines here and pauses them through it.
 */
export class RoutineManager {
  constructor(private store: Store) {}

  list(projectId?: string): Routine[] {
    const all = this.store.data.routines || [];
    return projectId ? all.filter((r) => r.projectId === projectId) : [...all];
  }

  get(id: string): Routine {
    const r = (this.store.data.routines || []).find((x) => x.id === id);
    if (!r) throw new HttpError(404, 'No such routine');
    return r;
  }

  settings(): RoutineSettings {
    return this.store.data.routineSettings || {};
  }

  updateSettings(patch: Partial<RoutineSettings>): RoutineSettings {
    const next: RoutineSettings = { ...this.settings() };
    if (typeof patch.skipAbove90 === 'boolean') next.skipAbove90 = patch.skipAbove90;
    this.store.data.routineSettings = next;
    this.store.changed();
    return next;
  }

  create(input: CreateRoutineInput, now = Date.now()): Routine {
    this.store.project(input.projectId);
    const name = String(input.name || '').trim().slice(0, 120);
    const prompt = String(input.prompt || '').trim();
    if (!name) throw new HttpError(400, 'Give the routine a name');
    if (!prompt) throw new HttpError(400, 'Describe what the routine should do');
    const trigger = normalizeTrigger(input.trigger);
    const schedule: RoutineSchedule = input.schedule
      ? { ...input.schedule, timezone: input.schedule.timezone || localTimezone() }
      : { kind: 'daily', hour: 9, minute: 0, timezone: localTimezone() };
    if (!trigger) {
      const err = validateSchedule(schedule);
      if (err) throw new HttpError(400, err);
    }
    const notify: RoutineNotifyMode = input.notify === 'always' || input.notify === 'needs_only' ? input.notify : 'changes';
    const missedPolicy: RoutineMissedPolicy = input.missedPolicy === 'catch_up' || input.missedPolicy === 'skip' ? input.missedPolicy : defaultMissedPolicy(schedule);
    const r: Routine = {
      id: newId('rt'),
      projectId: input.projectId,
      name,
      prompt,
      schedule,
      ...(trigger ? { trigger } : {}),
      enabled: input.enabled !== false,
      notify,
      missedPolicy,
      ...(input.readOnly ? { readOnly: true } : {}),
      nextRunAt: trigger ? 0 : nextRunAfter(schedule, now),
      runs: [],
      createdAt: now,
      updatedAt: now,
    };
    this.store.data.routines = [...(this.store.data.routines || []), r];
    this.store.changed();
    return r;
  }

  update(id: string, patch: UpdateRoutineInput, now = Date.now()): Routine {
    const r = this.get(id);
    if (patch.name !== undefined) {
      const name = String(patch.name).trim().slice(0, 120);
      if (!name) throw new HttpError(400, 'Give the routine a name');
      r.name = name;
    }
    if (patch.prompt !== undefined) {
      const prompt = String(patch.prompt).trim();
      if (!prompt) throw new HttpError(400, 'Describe what the routine should do');
      r.prompt = prompt;
    }
    if (patch.trigger !== undefined) {
      const next = normalizeTrigger(patch.trigger, r.trigger);
      if (next) {
        r.trigger = next;
        r.nextRunAt = 0;
        delete r.deferredUntil;
      } else {
        delete r.trigger;
        r.nextRunAt = nextRunAfter(r.schedule, now);
      }
    }
    if (patch.schedule !== undefined) {
      const schedule: RoutineSchedule = { ...patch.schedule, timezone: patch.schedule.timezone || r.schedule.timezone || localTimezone() };
      const err = validateSchedule(schedule);
      if (err) throw new HttpError(400, err);
      r.schedule = schedule;
      if (!r.trigger) r.nextRunAt = nextRunAfter(schedule, now);
      delete r.deferredUntil;
    }
    if (patch.notify === 'changes' || patch.notify === 'always' || patch.notify === 'needs_only') r.notify = patch.notify;
    if (patch.missedPolicy === 'catch_up' || patch.missedPolicy === 'skip') r.missedPolicy = patch.missedPolicy;
    if (typeof patch.readOnly === 'boolean') {
      if (patch.readOnly) r.readOnly = true;
      else delete r.readOnly;
    }
    if (typeof patch.enabled === 'boolean') {
      r.enabled = patch.enabled;
      if (patch.enabled) {
        // Re-enabling clears auto-pause state and computes a fresh next run if the old slot passed.
        delete r.pausedReason;
        r.consecutiveFailures = 0;
        delete r.deferredUntil;
        if (!r.trigger && r.nextRunAt <= now) r.nextRunAt = nextRunAfter(r.schedule, now);
      }
    }
    r.updatedAt = now;
    this.store.changed();
    return r;
  }

  /** Enabled routines triggered by a specific GitHub PR event on a project/repo. */
  matchingGithub(projectId: string, folderName: string, event: RoutineGithubEvent): Routine[] {
    return (this.store.data.routines || []).filter(
      (r) =>
        r.enabled &&
        r.projectId === projectId &&
        r.trigger?.kind === 'github' &&
        r.trigger.event === event &&
        (!r.trigger.repo || r.trigger.repo.toLowerCase() === folderName.toLowerCase()),
    );
  }

  /** Enabled routine matching a webhook token (constant-time comparison). */
  findByWebhookToken(token: string): Routine | undefined {
    if (!strongWebhookToken(token)) return undefined;
    const given = Buffer.from(token);
    return (this.store.data.routines || []).find((r) => {
      if (!r.enabled || r.trigger?.kind !== 'webhook' || !r.trigger.token) return false;
      const expected = Buffer.from(r.trigger.token);
      return expected.length === given.length && crypto.timingSafeEqual(expected, given);
    });
  }

  remove(id: string): { ok: true } {
    const before = (this.store.data.routines || []).length;
    this.store.data.routines = (this.store.data.routines || []).filter((r) => r.id !== id);
    if ((this.store.data.routines || []).length === before) throw new HttpError(404, 'No such routine');
    this.store.changed();
    return { ok: true };
  }

  /** Removes all routines belonging to a deleted project. */
  removeForProject(projectId: string): void {
    const list = this.store.data.routines || [];
    const next = list.filter((r) => r.projectId !== projectId);
    if (next.length !== list.length) {
      this.store.data.routines = next;
      this.store.changed();
    }
  }

  /**
   * Checks every enabled routine against `now`, advancing `nextRunAt` and logging skipped/deferred runs,
   * and returns the routines that should fire right now.
   */
  collectDue(
    now: number,
    isTaskOpen: (taskId: string) => boolean,
    usage?: UsageCheck,
  ): DueRoutine[] {
    const list = this.store.data.routines || [];
    if (!list.length) return [];
    const due: DueRoutine[] = [];
    let changed = false;
    const skipAbove90 = !!this.settings().skipAbove90;

    for (const r of list) {
      if (!r.enabled) continue;
      if (r.trigger && r.trigger.kind !== 'schedule') continue;
      const p = this.store.data.projects.find((x) => x.id === r.projectId);
      if (!p) continue;

      const triggerAt = r.deferredUntil ?? r.nextRunAt;
      if (triggerAt > now) continue;

      const scheduledFor = r.nextRunAt;
      const lateByMs = Math.max(0, now - scheduledFor);

      // 1. Overlap guard: never stack a run while the previous run is still working or needs you.
      if (r.lastTaskId && isTaskOpen(r.lastTaskId)) {
        this.pushRun(r, {
          id: newId('rr'),
          scheduledFor,
          startedAt: now,
          endedAt: now,
          outcome: 'skipped_overlap',
          summary: 'Skipped because the previous run is still open.',
        });
        r.nextRunAt = nextRunAfter(r.schedule, now);
        delete r.deferredUntil;
        r.updatedAt = now;
        changed = true;
        continue;
      }

      // 2. Missed-run policy (only when not waking from a limit deferral).
      if (!r.deferredUntil) {
        const tooLate =
          r.missedPolicy === 'skip'
            ? lateByMs > SKIP_GRACE_MS
            : lateByMs > CATCH_UP_WINDOW_MS;
        if (tooLate) {
          this.pushRun(r, {
            id: newId('rr'),
            scheduledFor,
            startedAt: now,
            endedAt: now,
            outcome: 'skipped_missed',
            summary: `Skipped (your ${MAC} was asleep or closed).`,
            lateByMs,
          });
          r.nextRunAt = nextRunAfter(r.schedule, now);
          r.updatedAt = now;
          changed = true;
          continue;
        }
      }

      // 3. Plan usage limits & 90% safeguard.
      const agent: AgentId = p.agent || 'claude';
      if (usage) {
        const until = usage.limitedUntil(agent);
        if (until && until > now) {
          const nextSlot = nextRunAfter(r.schedule, now);
          if (until < nextSlot) {
            // Defer until reset if it resets before the next scheduled slot.
            r.deferredUntil = until;
          } else {
            this.pushRun(r, {
              id: newId('rr'),
              scheduledFor,
              startedAt: now,
              endedAt: now,
              outcome: 'skipped_limit',
              summary: 'Skipped (AI plan limit reached).',
            });
            r.nextRunAt = nextSlot;
            delete r.deferredUntil;
          }
          r.updatedAt = now;
          changed = true;
          continue;
        }
        if (skipAbove90 && usage.isNearLimit(agent)) {
          this.pushRun(r, {
            id: newId('rr'),
            scheduledFor,
            startedAt: now,
            endedAt: now,
            outcome: 'skipped_limit',
            summary: 'Skipped (plan usage is above 90%).',
          });
          r.nextRunAt = nextRunAfter(r.schedule, now);
          delete r.deferredUntil;
          r.updatedAt = now;
          changed = true;
          continue;
        }
      }

      // 4. Ready to fire! Advance nextRunAt immediately so it never double-fires.
      r.nextRunAt = nextRunAfter(r.schedule, now);
      delete r.deferredUntil;
      r.lastRunAt = now;
      r.updatedAt = now;
      changed = true;
      due.push({ routine: r, scheduledFor, lateByMs });
    }

    if (changed) this.store.changed();
    return due;
  }

  /** Records a newly spawned task for a routine run (scheduled or manual "Run now"). */
  recordStarted(routineId: string, taskId: string, scheduledFor: number, lateByMs = 0, now = Date.now()): RoutineRunRecord {
    const r = this.get(routineId);
    const rec: RoutineRunRecord = {
      id: newId('rr'),
      taskId,
      scheduledFor,
      startedAt: now,
      outcome: 'running',
      ...(lateByMs > 60_000 ? { lateByMs } : {}),
    };
    r.lastTaskId = taskId;
    r.lastRunAt = now;
    r.updatedAt = now;
    this.pushRun(r, rec);
    this.store.changed();
    return rec;
  }

  /** Updates the run record when its task finishes or fails. Auto-pauses after 3 consecutive failures. */
  recordFinished(
    routineId: string,
    taskId: string,
    outcome: Extract<RoutineRunOutcome, 'done' | 'ready' | 'quiet' | 'failed'>,
    summary?: string,
    error?: string,
    now = Date.now(),
  ): { autoPaused: boolean; routine?: Routine } {
    const r = (this.store.data.routines || []).find((x) => x.id === routineId);
    if (!r) return { autoPaused: false };
    const rec = r.runs.find((x) => x.taskId === taskId);
    if (rec) {
      rec.outcome = outcome;
      rec.endedAt = now;
      if (summary) rec.summary = summary;
      if (error) rec.error = error;
    } else {
      this.pushRun(r, {
        id: newId('rr'),
        taskId,
        scheduledFor: now,
        startedAt: now,
        endedAt: now,
        outcome,
        summary,
        error,
      });
    }
    let autoPaused = false;
    if (outcome === 'failed') {
      r.consecutiveFailures = (r.consecutiveFailures || 0) + 1;
      if (r.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && r.enabled) {
        r.enabled = false;
        r.pausedReason = `Paused after ${r.consecutiveFailures} failed runs${error ? `: ${error}` : ''}`;
        autoPaused = true;
      }
    } else {
      r.consecutiveFailures = 0;
      delete r.pausedReason;
    }
    r.updatedAt = now;
    this.store.changed();
    return { autoPaused, routine: r };
  }

  /** Pauses a routine by itself with a plain reason (shows as Needs you, like the pause after failed runs). */
  autoPause(id: string, reason: string, now = Date.now()): void {
    const r = (this.store.data.routines || []).find((x) => x.id === id);
    if (!r || !r.enabled) return;
    r.enabled = false;
    r.pausedReason = reason.slice(0, 300);
    r.updatedAt = now;
    this.store.changed();
  }

  /** Notes a run that didn't start, with why, in the routine's run history. */
  recordSkipped(id: string, summary: string, now = Date.now()): void {
    const r = (this.store.data.routines || []).find((x) => x.id === id);
    if (!r) return;
    this.pushRun(r, { id: newId('rr'), scheduledFor: now, startedAt: now, endedAt: now, outcome: 'skipped_limit', summary });
    r.updatedAt = now;
    this.store.changed();
  }

  private pushRun(r: Routine, rec: RoutineRunRecord) {
    r.runs = [rec, ...(r.runs || [])].slice(0, MAX_RUN_HISTORY);
  }
}
