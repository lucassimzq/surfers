import type { Routine, RoutineGithubEvent, RoutineLifeTrigger, RoutineLifeTriggerKind, RoutineMissedPolicy, RoutineSchedule, RoutineTrigger } from './types.js';

export const GITHUB_EVENT_LABELS: Record<RoutineGithubEvent, string> = {
  ci_failed: 'CI check fails on PR',
  changes_requested: 'Changes requested on PR',
  review_requested: 'Review requested on PR',
  pr_ready: 'PR ready to merge',
};

/** Human-readable trigger summary: schedule text for time routines, or event label for Loops. */
export function formatTrigger(r: Pick<Routine, 'schedule' | 'trigger'>): string {
  if (r.trigger?.kind === 'github') {
    const label = GITHUB_EVENT_LABELS[r.trigger.event] || 'GitHub PR event';
    return r.trigger.repo ? `On ${label} · ${r.trigger.repo}` : `On ${label}`;
  }
  if (r.trigger?.kind === 'webhook') return 'On webhook event';
  if (r.trigger && isLifeTrigger(r.trigger)) return formatLifeTrigger(r.trigger);
  return formatSchedule(r.schedule);
}

export const LIFE_TRIGGER_KINDS: RoutineLifeTriggerKind[] = ['folder', 'page', 'email', 'calendar'];

export function isLifeTrigger(t: RoutineTrigger | undefined): t is RoutineLifeTrigger {
  return !!t && (LIFE_TRIGGER_KINDS as string[]).includes(t.kind);
}

/** The last part of a folder path: "Downloads" for /Users/me/Downloads, "your home folder" for ~ itself. */
export function folderName(p: string): string {
  const clean = String(p || '').replace(/[\\/]+$/, '');
  if (!clean || clean === '~' || /^\/Users\/[^/]+$/.test(clean) || /^[A-Za-z]:\\Users\\[^\\]+$/.test(clean)) return 'your home folder';
  return clean.split(/[\\/]/).pop() || clean;
}

/** "example.com" or "example.com/careers" (short), from a URL; the text itself when it isn't one. */
export function pageName(url: string, withPath = false): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (!withPath) return host;
    const path = u.pathname.replace(/\/+$/, '');
    const full = host + path;
    return full.length > 40 ? full.slice(0, 39) + '…' : full;
  } catch {
    return String(url || '').slice(0, 40);
  }
}

/** A number as people write it: 300, 1,299.5. */
export function formatAmount(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(n);
}

/**
 * A life trigger in plain words: "When a file lands in Downloads", "When the price on example.com drops below 300",
 * "When an email from my bank arrives", "When an event starts in 15 minutes".
 */
export function formatLifeTrigger(t: RoutineLifeTrigger): string {
  if (t.kind === 'folder') {
    const where = folderName(t.path);
    return t.match?.trim() ? `When a file matching "${t.match.trim()}" lands in ${where}` : `When a file lands in ${where}`;
  }
  if (t.kind === 'page') {
    const host = pageName(t.url);
    const hasBelow = typeof t.below === 'number' && Number.isFinite(t.below);
    const hasAbove = typeof t.above === 'number' && Number.isFinite(t.above);
    if (hasBelow && hasAbove) return `When the price on ${host} drops below ${formatAmount(t.below!)} or rises above ${formatAmount(t.above!)}`;
    if (hasBelow) return `When the price on ${host} drops below ${formatAmount(t.below!)}`;
    if (hasAbove) return `When the price on ${host} rises above ${formatAmount(t.above!)}`;
    return t.find?.trim() ? `When "${shortText(t.find.trim())}" changes on ${host}` : `When ${pageName(t.url, true)} changes`;
  }
  if (t.kind === 'email') {
    const from = t.from?.trim();
    const subject = t.subject?.trim();
    const contains = t.contains?.trim();
    let s = 'When an email';
    if (from) s += ` from ${from}`;
    if (subject) s += ` about "${shortText(subject)}"`;
    if (contains) s += ` mentioning "${shortText(contains)}"`;
    if (!from && !subject && !contains) s = 'When a new email';
    return s + ' arrives';
  }
  const mins = Math.max(1, Math.round(t.minutesBefore || 15));
  const inWhen = mins % 60 === 0 ? (mins === 60 ? 'an hour' : `${mins / 60} hours`) : mins === 1 ? '1 minute' : `${mins} minutes`;
  const what = t.match?.trim() ? `"${shortText(t.match.trim())}"` : t.calendar?.trim() ? `${/^[aeiou]/i.test(t.calendar.trim()) ? 'an' : 'a'} ${t.calendar.trim()} event` : 'an event';
  return `When ${what} starts in ${inWhen}`;
}

function shortText(s: string, max = 40): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_PLURAL = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

/** The Mac's local IANA timezone, falling back to UTC. */
export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function defaultMissedPolicy(schedule: RoutineSchedule): RoutineMissedPolicy {
  return schedule.kind === 'interval' ? 'skip' : 'catch_up';
}

export function validateSchedule(s: RoutineSchedule): string | null {
  if (!s || typeof s !== 'object') return 'Schedule is required.';
  if (s.kind === 'interval') {
    const mins = Number(s.everyMinutes);
    if (!Number.isFinite(mins) || mins < 15 || mins > 7 * 24 * 60) return 'Interval must be between 15 minutes and 7 days.';
    return null;
  }
  const hour = Number(s.hour);
  const minute = s.minute === undefined ? 0 : Number(s.minute);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return 'Hour must be between 0 and 23.';
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return 'Minute must be between 0 and 59.';
  if (s.kind === 'weekly') {
    const days = (s.daysOfWeek || []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    if (!days.length) return 'Pick at least one day of the week.';
  }
  if (s.kind === 'monthly') {
    const dom = Number(s.dayOfMonth);
    if (!Number.isInteger(dom) || dom < 1 || dom > 31) return 'Day of month must be between 1 and 31.';
  }
  if (s.timezone) {
    try {
      Intl.DateTimeFormat('en-US', { timeZone: s.timezone }).format(new Date());
    } catch {
      return `Unknown timezone "${s.timezone}".`;
    }
  }
  return null;
}

/** Formats hour/minute as "9:00 AM" or "5:30 PM". */
export function formatTimeOfDay(hour = 9, minute = 0): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const mm = String(minute).padStart(2, '0');
  return `${h12}:${mm} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** Human-readable schedule, e.g. "Weekdays at 9:00 AM", "Mondays at 10:00 AM", "Every 4 hours". */
export function formatSchedule(s: RoutineSchedule): string {
  if (s.kind === 'interval') {
    const mins = Math.max(15, Math.round(s.everyMinutes || 60));
    if (mins % (24 * 60) === 0) {
      const d = mins / (24 * 60);
      return d === 1 ? 'Every day' : `Every ${d} days`;
    }
    if (mins % 60 === 0) {
      const h = mins / 60;
      return h === 1 ? 'Every hour' : `Every ${h} hours`;
    }
    return `Every ${mins} minutes`;
  }
  const time = formatTimeOfDay(s.hour ?? 9, s.minute ?? 0);
  if (s.kind === 'daily') return `Every day at ${time}`;
  if (s.kind === 'weekdays') return `Weekdays at ${time}`;
  if (s.kind === 'weekly') {
    const days = [...new Set((s.daysOfWeek || []).filter((d) => d >= 0 && d <= 6))].sort((a, b) => a - b);
    if (days.length === 7) return `Every day at ${time}`;
    if (days.length === 5 && days.join(',') === '1,2,3,4,5') return `Weekdays at ${time}`;
    if (days.length === 1) return `${DAY_PLURAL[days[0]]} at ${time}`;
    return `${days.map((d) => DAY_NAMES[d]).join(', ')} at ${time}`;
  }
  const dom = s.dayOfMonth || 1;
  return `Monthly on day ${dom} at ${time}`;
}

/** Short relative label for nextRunAt, e.g. "Today 9:00 AM", "Tomorrow 9:00 AM", "Mon 10:00 AM". */
export function formatNextRun(ms: number | undefined, now = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return 'Not scheduled';
  const d = new Date(ms);
  const cur = new Date(now);
  const time = formatTimeOfDay(d.getHours(), d.getMinutes());
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, cur)) return `Today ${time}`;
  const tomorrow = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
  if (sameDay(d, tomorrow)) return `Tomorrow ${time}`;
  return `${DAY_NAMES[d.getDay()]} ${time}`;
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAY_MAP: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function zonedParts(ms: number, tz: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const map: Record<string, string> = {};
  for (const p of fmt.formatToParts(new Date(ms))) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    weekday: WEEKDAY_MAP[map.weekday] ?? 0,
  };
}

/** Converts a wall-clock (year, month 1..12, day, hour, minute) in `tz` to epoch ms, handling DST transitions. */
function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): number {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // Two-pass fixed-point adjustment handles timezone offsets and DST shifts accurately.
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const diff = wanted - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Computes the next epoch ms strictly after `afterMs` for the given schedule. */
export function nextRunAfter(s: RoutineSchedule, afterMs: number): number {
  if (s.kind === 'interval') {
    const mins = Math.max(15, Math.round(s.everyMinutes || 60));
    return afterMs + mins * 60_000;
  }
  const tz = s.timezone || localTimezone();
  const hour = s.hour ?? 9;
  const minute = s.minute ?? 0;
  const start = zonedParts(afterMs, tz);

  if (s.kind === 'monthly') {
    const targetDom = Math.max(1, Math.min(31, s.dayOfMonth || 1));
    for (let offset = 0; offset < 24; offset++) {
      const m0 = start.month - 1 + offset;
      const year = start.year + Math.floor(m0 / 12);
      const month = (m0 % 12) + 1;
      const day = Math.min(targetDom, daysInMonth(year, month));
      const candidate = zonedToUtc(year, month, day, hour, minute, tz);
      if (candidate > afterMs) return candidate;
    }
    return afterMs + 30 * 24 * 60 * 60_000;
  }

  const allowedDays =
    s.kind === 'daily'
      ? new Set([0, 1, 2, 3, 4, 5, 6])
      : s.kind === 'weekdays'
        ? new Set([1, 2, 3, 4, 5])
        : new Set((s.daysOfWeek || [1]).filter((d) => d >= 0 && d <= 6));

  // Scan up to 14 days forward in local calendar days.
  for (let addDays = 0; addDays < 14; addDays++) {
    const probe = new Date(Date.UTC(start.year, start.month - 1, start.day + addDays));
    const y = probe.getUTCFullYear();
    const m = probe.getUTCMonth() + 1;
    const d = probe.getUTCDate();
    const dow = probe.getUTCDay();
    if (!allowedDays.has(dow)) continue;
    const candidate = zonedToUtc(y, m, d, hour, minute, tz);
    if (candidate > afterMs) return candidate;
  }
  return afterMs + 24 * 60 * 60_000;
}
