import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatSchedule, nextRunAfter } from '../src/shared/routines.js';
import { Store } from '../src/server/store.js';
import { RoutineManager, CATCH_UP_WINDOW_MS, MAX_CONSECUTIVE_FAILURES, strongWebhookToken } from '../src/server/routines.js';
import { thingsOf } from '../src/server/notify.js';

const dirs: string[] = [];
function makeStore(): Store {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-routines-'));
  dirs.push(dir);
  const store = new Store(dir);
  store.data.projects.push({
    id: 'p_1',
    kind: 'bot',
    name: 'Job Scout',
    face: 'k',
    folders: [],
    model: '',
    effort: 'medium',
    leadBusy: false,
    pending: [],
    createdAt: Date.now(),
    lastActivity: Date.now(),
    lastLine: '',
  });
  return store;
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('shared/routines schedule math', () => {
  it('formats schedules in plain words', () => {
    expect(formatSchedule({ kind: 'daily', hour: 9, minute: 0 })).toBe('Every day at 9:00 AM');
    expect(formatSchedule({ kind: 'weekdays', hour: 8, minute: 30 })).toBe('Weekdays at 8:30 AM');
    expect(formatSchedule({ kind: 'weekly', hour: 10, minute: 0, daysOfWeek: [1] })).toBe('Mondays at 10:00 AM');
    expect(formatSchedule({ kind: 'interval', everyMinutes: 240 })).toBe('Every 4 hours');
    expect(formatSchedule({ kind: 'monthly', hour: 9, minute: 0, dayOfMonth: 15 })).toBe('Monthly on day 15 at 9:00 AM');
  });

  it('skips weekend for weekdays schedule (Fri after 9 -> Mon 9)', () => {
    // 2026-11-27 is Friday 10:00 UTC
    const fri = Date.UTC(2026, 10, 27, 10, 0, 0);
    const next = nextRunAfter({ kind: 'weekdays', hour: 9, minute: 0, timezone: 'UTC' }, fri);
    const d = new Date(next);
    expect(d.getUTCDay()).toBe(1); // Monday
    expect(d.getUTCDate()).toBe(30);
    expect(d.getUTCHours()).toBe(9);
  });

  it('clamps monthly day 31 to Feb 28', () => {
    const jan31After = Date.UTC(2026, 0, 31, 10, 0, 0);
    const next = nextRunAfter({ kind: 'monthly', hour: 9, minute: 0, dayOfMonth: 31, timezone: 'UTC' }, jan31After);
    const d = new Date(next);
    expect(d.getUTCMonth()).toBe(1); // Feb
    expect(d.getUTCDate()).toBe(28);
  });
});

describe('webhook tokens', () => {
  it('saves and accepts only tokens too long to guess, and keeps the ones the app makes', () => {
    const store = makeStore();
    const mgr = new RoutineManager(store);
    const make = (token: string) => mgr.create({ projectId: 'p_1', name: 'Hook', prompt: 'Log it', trigger: { kind: 'webhook', token } });
    const tokenOf = (r: { trigger?: unknown }) => (r.trigger as { token: string }).token;

    // None given: the app makes one, and it is accepted.
    const own = make('');
    expect(tokenOf(own)).toMatch(/^hk_[0-9a-f]{36}$/);
    expect(mgr.findByWebhookToken(tokenOf(own))?.id).toBe(own.id);
    // Saving the routine again with its token (what the window sends) keeps it.
    expect(tokenOf(mgr.update(own.id, { trigger: { kind: 'webhook', token: tokenOf(own) } }))).toBe(tokenOf(own));
    expect(tokenOf(mgr.update(own.id, { trigger: { kind: 'webhook', token: '' } }))).toBe(tokenOf(own));

    // Too short, or with other characters: replaced by one of the app's own.
    for (const weak of ['a', 'hk_short', 'x'.repeat(23), 'has spaces and is quite long enough', '../../' + 'x'.repeat(30)]) {
      const r = make(weak);
      expect(tokenOf(r), weak).toMatch(/^hk_[0-9a-f]{36}$/);
      expect(mgr.findByWebhookToken(weak), weak).toBeUndefined();
    }
    // Long enough: kept as given.
    const long = 'my-own_token-' + '7'.repeat(20);
    expect(tokenOf(make(long))).toBe(long);
    expect(strongWebhookToken(long)).toBe(true);

    // A short one an older version saved no longer opens the routine, and is replaced the next time it is saved.
    const old = make('');
    (store.data.routines!.find((x) => x.id === old.id)!.trigger as { token: string }).token = 'a';
    expect(mgr.findByWebhookToken('a')).toBeUndefined();
    expect(tokenOf(mgr.update(old.id, { trigger: { kind: 'webhook', token: 'a' } }))).toMatch(/^hk_[0-9a-f]{36}$/);
  });
});

describe('RoutineManager lifecycle & safeguards', () => {
  it('creates, updates, toggles and removes routines', () => {
    const store = makeStore();
    const mgr = new RoutineManager(store);
    const now = Date.UTC(2026, 10, 24, 8, 0, 0);
    const r = mgr.create({
      projectId: 'p_1',
      name: 'Morning search',
      prompt: 'Find new roles',
      schedule: { kind: 'daily', hour: 9, minute: 0, timezone: 'UTC' },
    }, now);
    expect(r.enabled).toBe(true);
    expect(r.nextRunAt).toBe(Date.UTC(2026, 10, 24, 9, 0, 0));

    mgr.update(r.id, { enabled: false }, now + 1000);
    expect(mgr.get(r.id).enabled).toBe(false);

    mgr.remove(r.id);
    expect(mgr.list('p_1')).toHaveLength(0);
  });

  it('catches up once within 12h window, skips if missed beyond 12h', () => {
    const store = makeStore();
    const mgr = new RoutineManager(store);
    const created = Date.UTC(2026, 10, 24, 8, 0, 0);
    const r = mgr.create({
      projectId: 'p_1',
      name: 'Daily brief',
      prompt: 'Summarize PRs',
      schedule: { kind: 'daily', hour: 9, minute: 0, timezone: 'UTC' },
      missedPolicy: 'catch_up',
    }, created);

    // Woke up 2 hours late -> catches up once
    const twoHoursLate = Date.UTC(2026, 10, 24, 11, 0, 0);
    const due = mgr.collectDue(twoHoursLate, () => false);
    expect(due).toHaveLength(1);
    expect(due[0].lateByMs).toBe(2 * 60 * 60_000);
    expect(mgr.get(r.id).nextRunAt).toBe(Date.UTC(2026, 10, 25, 9, 0, 0));

    // Next day, woke up 14 hours late -> skipped
    const fourteenHoursLate = Date.UTC(2026, 10, 25, 9, 0, 0) + CATCH_UP_WINDOW_MS + 2 * 60 * 60_000;
    const due2 = mgr.collectDue(fourteenHoursLate, () => false);
    expect(due2).toHaveLength(0);
    expect(mgr.get(r.id).runs[0].outcome).toBe('skipped_missed');
  });

  it('skips when previous run is still open (overlap guard)', () => {
    const store = makeStore();
    const mgr = new RoutineManager(store);
    const now = Date.UTC(2026, 10, 24, 8, 0, 0);
    const r = mgr.create({
      projectId: 'p_1',
      name: 'Hourly check',
      prompt: 'Check status',
      schedule: { kind: 'interval', everyMinutes: 60 },
    }, now);
    mgr.recordStarted(r.id, 't_open', now, 0, now);

    const due = mgr.collectDue(now + 60 * 60_000, (tid) => tid === 't_open');
    expect(due).toHaveLength(0);
    expect(mgr.get(r.id).runs[0].outcome).toBe('skipped_overlap');
  });

  it('defers on plan limit and respects 90% safeguard', () => {
    const store = makeStore();
    const mgr = new RoutineManager(store);
    const now = Date.UTC(2026, 10, 24, 8, 0, 0);
    const r = mgr.create({
      projectId: 'p_1',
      name: 'Daily search',
      prompt: 'Find jobs',
      schedule: { kind: 'daily', hour: 9, minute: 0, timezone: 'UTC' },
    }, now);

    const at9 = Date.UTC(2026, 10, 24, 9, 0, 0);
    const resetAt = at9 + 30 * 60_000;
    const due1 = mgr.collectDue(at9, () => false, { limitedUntil: () => resetAt, isNearLimit: () => false });
    expect(due1).toHaveLength(0);
    expect(mgr.get(r.id).deferredUntil).toBe(resetAt);

    // At reset time, with skipAbove90 enabled and near limit -> skipped_limit
    mgr.updateSettings({ skipAbove90: true });
    const due2 = mgr.collectDue(resetAt, () => false, { limitedUntil: () => undefined, isNearLimit: () => true });
    expect(due2).toHaveLength(0);
    expect(mgr.get(r.id).runs[0].outcome).toBe('skipped_limit');
  });

  it('auto-pauses after 3 consecutive failures and emits Needs you notification', () => {
    const store = makeStore();
    const mgr = new RoutineManager(store);
    const now = Date.UTC(2026, 10, 24, 8, 0, 0);
    const r = mgr.create({
      projectId: 'p_1',
      name: 'Newsletter digest',
      prompt: 'Summarize emails',
      schedule: { kind: 'daily', hour: 9, minute: 0, timezone: 'UTC' },
    }, now);

    for (let i = 1; i <= MAX_CONSECUTIVE_FAILURES; i++) {
      const res = mgr.recordFinished(r.id, `t_${i}`, 'failed', undefined, 'Gmail auth expired', now + i * 1000);
      expect(res.autoPaused).toBe(i === MAX_CONSECUTIVE_FAILURES);
    }
    const paused = mgr.get(r.id);
    expect(paused.enabled).toBe(false);
    expect(paused.pausedReason).toContain('Gmail auth expired');

    const notes = thingsOf(store.data, new Map());
    expect(notes.some((n) => n.kind === 'needs' && n.title === 'Newsletter digest')).toBe(true);
  });

  it('suppresses notifications for quiet routine tasks', () => {
    const store = makeStore();
    const now = Date.now();
    store.data.tasks.push({
      id: 't_q',
      projectId: 'p_1',
      title: 'Daily search',
      brief: 'Find jobs',
      model: '',
      effort: 'medium',
      status: 'done',
      busy: false,
      line: 'No new roles today.',
      steps: [],
      branch: '',
      dir: '/tmp/t_q',
      folders: [],
      worktrees: [],
      allowShell: false,
      createdAt: now - 5000,
      updatedAt: now,
      seenAt: now - 5000,
      routineId: 'rt_1',
      quiet: true,
    });
    const doneAt = new Map([['t_q', now]]);
    expect(thingsOf(store.data, doneAt)).toHaveLength(0);
  });
});
