/**
 * The Mac's own Calendar, Reminders, Notes and Contacts, for personal crews: one tool per app with an `action`, so
 * the tool list stays short. They talk to the apps with osascript (JavaScript for Automation). What the agent typed
 * goes in as one JSON argument the script reads with run(argv), never into the script's source.
 *
 * The first call to each app makes macOS ask the owner whether Surfers may control it (Privacy & Security >
 * Automation). Reads never ask in Surfers; adding or completing something asks the owner first, with a card.
 * Not on Windows: there the tools are left out.
 */
import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { ToolSpec } from './engine.js';

/** Runs a JXA script with one JSON argument and returns what it printed. Throws with osascript's error text. */
export type Osa = (script: string, arg: string, timeoutMs: number) => Promise<string>;

export const osascript: Osa = (script, arg, timeoutMs) =>
  new Promise((resolve, reject) => {
    // The argument is JSON, so it starts with "{" and osascript never reads it as one of its own options.
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, arg], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const e = new Error(String(stderr || err.message).trim()) as Error & { timedOut?: boolean };
      e.timedOut = !!(err as { killed?: boolean }).killed;
      reject(e);
    });
  });

/**
 * Asks the owner before a change. key: what "Allow for this task" remembers. Resolves true to go ahead, or with what
 * the agent hears instead.
 */
export type MacConfirm = (key: string, text: string, detail: string) => Promise<true | string>;

export interface MacAppsOptions {
  osa?: Osa;
  /** Missing for the lead, which can't ask: changes then say to start a task. */
  confirm?: MacConfirm;
  platform?: NodeJS.Platform;
  now?: () => Date;
}

/** Reads wait this long: the first one may sit behind macOS's "Surfers wants to control Calendar" box. */
const WAIT_MS = 150_000;
const MAX_EVENTS = 100;
const MAX_REMINDERS = 100;
const MAX_NOTES = 20;
const MAX_NOTE_TEXT = 20_000;
const MAX_CONTACTS = 20;

// ---------- scripts (JXA). Each reads JSON.parse(argv[0]) and prints JSON. ----------

const CAL_LIST = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Calendar');
  let cals = app.calendars();
  if (a.calendar) {
    cals = cals.filter(function (c) { return c.name().toLowerCase() === a.calendar.toLowerCase(); });
    if (!cals.length) throw new Error('There is no calendar named "' + a.calendar + '". Calendars: ' + app.calendars.name().join(', '));
  }
  const out = [];
  const to = new Date(a.to);
  for (const c of cals) {
    const ev = c.events.whose({ startDate: { _lessThan: to } });
    const titles = ev.summary();
    if (!titles.length) continue;
    const starts = ev.startDate(), ends = ev.endDate(), allDay = ev.alldayEvent(), locs = ev.location(), rec = ev.recurrence();
    let excl = [];
    try { excl = ev.excludedDates(); } catch (e) {}
    const name = c.name();
    for (let i = 0; i < titles.length; i++) {
      const end = ends[i].getTime();
      if (end <= a.from && !rec[i]) continue;
      out.push({ calendar: name, title: titles[i] || '', start: starts[i].getTime(), end: end, allDay: !!allDay[i], location: locs[i] || '', recurrence: rec[i] || '', excluded: (excl[i] || []).map(function (d) { return d.getTime(); }) });
    }
  }
  return JSON.stringify(out);
}`;

const CAL_ADD = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Calendar');
  const cals = app.calendars();
  const cal = a.calendar
    ? cals.find(function (c) { return c.name().toLowerCase() === a.calendar.toLowerCase(); })
    : cals.find(function (c) { try { return c.writable(); } catch (e) { return false; } });
  if (!cal) throw new Error(a.calendar ? 'There is no calendar named "' + a.calendar + '". Calendars: ' + app.calendars.name().join(', ') : 'No calendar on this Mac can take new events.');
  const props = { summary: a.title, startDate: new Date(a.start), endDate: new Date(a.end), alldayEvent: !!a.allDay };
  if (a.location) props.location = a.location;
  if (a.notes) props.description = a.notes;
  cal.events.push(app.Event(props));
  return JSON.stringify({ calendar: cal.name() });
}`;

const REM_LISTS = `function run(argv) {
  const app = Application('Reminders');
  const names = app.lists.name();
  return JSON.stringify(names.map(function (n, i) { return { name: n, open: app.lists[i].reminders.whose({ completed: false }).name().length }; }));
}`;

const REM_ITEMS = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Reminders');
  let lists = app.lists();
  if (a.list) {
    lists = lists.filter(function (l) { return l.name().toLowerCase() === a.list.toLowerCase(); });
    if (!lists.length) throw new Error('There is no list named "' + a.list + '". Lists: ' + app.lists.name().join(', '));
  }
  const out = [];
  for (const l of lists) {
    const rs = l.reminders.whose({ completed: !!a.done });
    const names = rs.name();
    if (!names.length) continue;
    const ids = rs.id(), due = rs.dueDate(), body = rs.body(), prio = rs.priority();
    const list = l.name();
    for (let i = 0; i < names.length; i++) out.push({ id: ids[i], title: names[i] || '', list: list, due: due[i] ? due[i].getTime() : null, notes: body[i] || '', priority: prio[i] || 0 });
  }
  return JSON.stringify(out);
}`;

const REM_FIND = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Reminders');
  if (a.id) {
    try { const r = app.reminders.byId(a.id); return JSON.stringify([{ id: r.id(), title: r.name(), list: r.container().name(), completed: r.completed() }]); } catch (e) {}
  }
  if (!a.title) return '[]';
  const rs = app.reminders.whose({ _and: [{ name: a.title }, { completed: false }] });
  const ids = rs.id();
  return JSON.stringify(ids.map(function (id) { const r = app.reminders.byId(id); return { id: id, title: r.name(), list: r.container().name(), completed: false }; }));
}`;

const REM_ADD = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Reminders');
  let list;
  if (a.list) {
    list = app.lists().find(function (l) { return l.name().toLowerCase() === a.list.toLowerCase(); });
    if (!list) throw new Error('There is no list named "' + a.list + '". Lists: ' + app.lists.name().join(', '));
  } else list = app.defaultList();
  const props = { name: a.title };
  if (a.notes) props.body = a.notes;
  if (a.due != null) { if (a.dueAllDay) props.alldayDueDate = new Date(a.due); else props.dueDate = new Date(a.due); }
  const r = app.Reminder(props);
  list.reminders.push(r);
  let id = '';
  try { id = r.id(); } catch (e) {}
  return JSON.stringify({ list: list.name(), id: id });
}`;

const REM_DONE = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const r = Application('Reminders').reminders.byId(a.id);
  r.completed = true;
  return JSON.stringify({ title: r.name() });
}`;

const NOTES_SEARCH = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Notes');
  const ns = a.query ? app.notes.whose({ _or: [{ name: { _contains: a.query } }, { plaintext: { _contains: a.query } }] }) : app.notes;
  const ids = ns.id(), names = ns.name(), mod = ns.modificationDate();
  const order = ids.map(function (_, i) { return i; }).sort(function (x, y) { return mod[y] - mod[x]; });
  const out = [];
  for (const i of order) {
    if (out.length >= a.limit) break;
    const n = app.notes.byId(ids[i]);
    let folder = '';
    try { folder = n.container().name(); } catch (e) {}
    if (folder === 'Recently Deleted') continue;
    let text = '';
    try { text = n.plaintext(); } catch (e) {}
    out.push({ id: ids[i], title: names[i] || '', folder: folder, modified: mod[i].getTime(), text: text.slice(0, 4000) });
  }
  return JSON.stringify({ total: ids.length, notes: out });
}`;

const NOTES_READ = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Notes');
  let n = null;
  if (a.id) { try { n = app.notes.byId(a.id); n.name(); } catch (e) { n = null; } }
  if (!n && a.title) { const m = app.notes.whose({ name: a.title })(); n = m[0] || null; }
  if (!n) return 'null';
  let folder = '';
  try { folder = n.container().name(); } catch (e) {}
  return JSON.stringify({ id: n.id(), title: n.name(), folder: folder, modified: n.modificationDate().getTime(), text: n.plaintext() });
}`;

const NOTES_ADD = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const app = Application('Notes');
  let folder = null;
  if (a.folder) {
    folder = app.folders().find(function (f) { return f.name().toLowerCase() === a.folder.toLowerCase(); }) || null;
    if (!folder) throw new Error('There is no Notes folder named "' + a.folder + '". Folders: ' + app.folders.name().join(', '));
  } else {
    try { folder = app.defaultAccount().defaultFolder(); folder.name(); } catch (e) { folder = null; }
    if (!folder) folder = app.folders()[0];
  }
  const n = app.Note({ body: a.html });
  folder.notes.push(n);
  let id = '';
  try { id = n.id(); } catch (e) {}
  return JSON.stringify({ folder: folder.name(), id: id });
}`;

const CONTACTS_FIND = `function run(argv) {
  const a = JSON.parse(argv[0]);
  const ppl = Application('Contacts').people;
  const names = ppl.name(), orgs = ppl.organization(), emails = ppl.emails.value(), phones = ppl.phones.value(), bdays = ppl.birthDate();
  const q = a.query.toLowerCase();
  const digits = a.query.replace(/[^0-9]/g, '');
  const phone = /^[+0-9 ().-]+$/.test(a.query) && digits.length >= 4;
  const words = q.split(/\\s+/).filter(Boolean);
  const out = [];
  let total = 0;
  for (let i = 0; i < names.length; i++) {
    const em = emails[i] || [], ph = phones[i] || [];
    const hay = ((names[i] || '') + ' ' + (orgs[i] || '')).toLowerCase();
    const hit = phone
      ? ph.some(function (p) { return String(p).replace(/[^0-9]/g, '').indexOf(digits) >= 0 || digits.indexOf(String(p).replace(/[^0-9]/g, '')) >= 0 && String(p).replace(/[^0-9]/g, '').length >= 7; })
      : q.indexOf('@') >= 0
        ? em.some(function (e) { return String(e).toLowerCase().indexOf(q) >= 0; })
        : words.every(function (w) { return hay.indexOf(w) >= 0 || em.some(function (e) { return String(e).toLowerCase().indexOf(w) >= 0; }); });
    if (!hit) continue;
    total++;
    if (out.length < a.limit) out.push({ name: names[i] || '', organization: orgs[i] || '', emails: em, phones: ph, birthday: bdays[i] ? bdays[i].getTime() : null });
  }
  return JSON.stringify({ total: total, people: out });
}`;

// ---------- dates ----------

const pad = (n: number) => String(n).padStart(2, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "2026-12-12T10:00" in this Mac's time, or "2026-12-12" for a whole day. */
export function localIso(ms: number, dateOnly = false): string {
  const d = new Date(ms);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return dateOnly ? day : `${day}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (ms: number, n: number) => {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

/** A time the agent gave: 2026-12-12, 2026-12-12T10:00 (this Mac's time), one with an offset, today or tomorrow. */
export function parseWhen(s: unknown, now = new Date()): { ms: number; dateOnly: boolean } | null {
  if (typeof s !== 'string' || !s.trim()) return null;
  const t = s.trim();
  if (/^today$/i.test(t)) return { ms: startOfDay(now).getTime(), dateOnly: true };
  if (/^tomorrow$/i.test(t)) return { ms: addDays(startOfDay(now).getTime(), 1), dateOnly: true };
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return { ms: new Date(+m[1], +m[2] - 1, +m[3]).getTime(), dateOnly: true };
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/i.exec(t);
  if (m) return { ms: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime(), dateOnly: false };
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : { ms, dateOnly: false };
}

/** "Sat 12 Dec, 10:00", as the owner reads it on a card. */
function spoken(ms: number, dateOnly = false): string {
  const o: Intl.DateTimeFormatOptions = dateOnly ? { weekday: 'short', day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' };
  return new Date(ms).toLocaleString(undefined, o);
}

const WEEKDAY: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/**
 * Where a repeating event falls between from and to. Calendar's scripting only reports a series at its first date,
 * so the rule (FREQ=WEEKLY;BYDAY=MO,WE…) is expanded here. Covers daily, weekly, monthly and yearly rules with
 * INTERVAL, COUNT, UNTIL and BYDAY/BYMONTHDAY; null for anything else.
 */
export function occurrences(start: number, durMs: number, rule: string, from: number, to: number, excluded: number[] = []): number[] | null {
  const r: Record<string, string> = {};
  for (const part of rule.replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = part.split('=');
    if (k && v) r[k.toUpperCase()] = v.toUpperCase();
  }
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.FREQ)) return null;
  const interval = Math.max(1, parseInt(r.INTERVAL || '1', 10) || 1);
  const count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
  let until = Infinity;
  const u = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(r.UNTIL || '');
  if (u) until = u[4] ? (u[7] ? Date.UTC(+u[1], +u[2] - 1, +u[3], +u[4], +u[5], +u[6]) : new Date(+u[1], +u[2] - 1, +u[3], +u[4], +u[5], +u[6]).getTime()) : new Date(+u[1], +u[2] - 1, +u[3], 23, 59, 59).getTime();
  const s = new Date(start);
  const at = (y: number, mo: number, d: number) => new Date(y, mo, d, s.getHours(), s.getMinutes(), s.getSeconds()).getTime();
  const byDay = (r.BYDAY || '').split(',').filter(Boolean).map((x) => ({ n: x.length > 2 ? parseInt(x.slice(0, -2), 10) : 0, day: WEEKDAY[x.slice(-2)] })).filter((x) => x.day !== undefined);
  const byMonthDay = (r.BYMONTHDAY || '').split(',').map((x) => parseInt(x, 10)).filter((x) => !Number.isNaN(x));
  const skip = new Set(excluded.map((x) => localIso(x, true)));
  const out: number[] = [];
  let n = 0;
  // Candidates for period k, in time order. Days that don't exist (31 Feb) are dropped.
  const period = (k: number): number[] => {
    if (r.FREQ === 'DAILY') return [at(s.getFullYear(), s.getMonth(), s.getDate() + k * interval)];
    if (r.FREQ === 'WEEKLY') {
      const days = byDay.length ? byDay.map((x) => x.day).sort((a, b) => a - b) : [s.getDay()];
      const base = s.getDate() - s.getDay() + k * interval * 7;
      return days.map((d) => at(s.getFullYear(), s.getMonth(), base + d));
    }
    if (r.FREQ === 'MONTHLY') {
      const first = new Date(s.getFullYear(), s.getMonth() + k * interval, 1);
      const y = first.getFullYear(), mo = first.getMonth();
      const len = new Date(y, mo + 1, 0).getDate();
      let days: number[];
      if (byDay.length)
        days = byDay.flatMap((b) => {
          const all = Array.from({ length: len }, (_, i) => i + 1).filter((d) => new Date(y, mo, d).getDay() === b.day);
          return b.n ? [all[b.n > 0 ? b.n - 1 : all.length + b.n]].filter((x) => x !== undefined) : all;
        });
      else days = (byMonthDay.length ? byMonthDay : [s.getDate()]).map((d) => (d < 0 ? len + d + 1 : d)).filter((d) => d >= 1 && d <= len);
      return [...new Set(days)].sort((a, b) => a - b).map((d) => at(y, mo, d));
    }
    const y = s.getFullYear() + k * interval;
    return new Date(y, s.getMonth(), s.getDate()).getMonth() === s.getMonth() ? [at(y, s.getMonth(), s.getDate())] : [];
  };
  for (let k = 0; k < 50_000; k++) {
    for (const t of period(k)) {
      if (t < start) continue;
      if (t > until || n >= count || t >= to) return out;
      n++;
      if (t + durMs > from && !skip.has(localIso(t, true))) out.push(t);
    }
  }
  return out;
}

// ---------- errors ----------

const APP_NAMES = { calendar: 'Calendar', reminders: 'Reminders', notes: 'Notes', contacts: 'Contacts' } as const;
type AppKey = keyof typeof APP_NAMES;

/** What the agent hears when osascript failed, in plain words. Exported for tests. */
export function osaProblem(app: string, e: Error & { timedOut?: boolean }): string {
  const msg = e.message || '';
  if (/-1743|-1744|not authori[sz]ed to send apple events|not allowed to send apple events/i.test(msg))
    return `macOS isn't letting Surfers use ${app}. Tell the owner: open System Settings > Privacy & Security > Automation, find Surfers and turn on ${app}, then ask again.`;
  if (e.timedOut || /-1712|timed out/i.test(msg))
    return `${app} didn't answer in time. If macOS is showing a box asking whether Surfers may control ${app}, the owner needs to click Allow (or OK); then try again.`;
  if (/-600|-10810|isn.t running|application can.t be found/i.test(msg)) return `${app} couldn't be opened on this Mac.`;
  const last = msg.split('\n').filter((l) => l.trim()).pop() || '';
  const clean = last
    .replace(/^.*?execution error:\s*/i, '')
    .replace(/^(Error:\s*)+/i, '')
    .replace(/\s*\(-?\d+\)\s*$/, '');
  return `${app} said: ${clean || 'something went wrong'}`;
}

// ---------- tools ----------

const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '');
const json = (x: unknown) => JSON.stringify(x);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A note's body as Notes keeps it: the title as its first line, then the text. */
export function noteHtml(title: string, body: string): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  return `<div><h1>${esc(title)}</h1></div>` + lines.map((l) => `<div>${l.trim() ? esc(l) : '<br>'}</div>`).join('');
}

export function macAppTools(opts: MacAppsOptions = {}): ToolSpec[] {
  if ((opts.platform ?? process.platform) !== 'darwin') return [];
  const osa = opts.osa ?? osascript;
  const now = opts.now ?? (() => new Date());
  const call = async <T>(app: AppKey, script: string, arg: Record<string, unknown>): Promise<T> => JSON.parse((await osa(script, json(arg), WAIT_MS)).trim() || 'null') as T;
  /** Runs a tool's body; osascript trouble comes back as plain words. */
  const guard = (app: AppKey, f: (a: any) => Promise<string>) => async (a: any) => {
    try {
      return await f(a);
    } catch (e) {
      const err = e as Error & { timedOut?: boolean };
      if (err instanceof SyntaxError) return `${APP_NAMES[app]} sent back something unreadable.`;
      return osaProblem(APP_NAMES[app], err);
    }
  };
  /** The owner's OK for a change, or what to say instead. */
  const ok = async (key: string, text: string, detail: string): Promise<true | string> => {
    if (!opts.confirm) return `${text.replace(/\?$/, '')} needs the owner's OK, and you can't ask from here. Start a task for it.`;
    return opts.confirm(key, text, detail);
  };
  const lines = (pairs: [string, unknown][]) =>
    pairs
      .filter(([, v]) => typeof v === 'string' && v.trim())
      .map(([k, v]) => `${k}: ${String(v).trim().slice(0, 300)}`)
      .join('\n');

  return [
    {
      name: 'mac_calendar',
      description: "The owner's Calendar app on this Mac. list: events from `from` to `to` (default the next 7 days). add: a new event; the owner is asked first.",
      shape: {
        action: z.enum(['list', 'add']),
        from: z.string().optional().describe('list: first day or time, like 2026-12-12. Default today'),
        to: z.string().optional().describe('list: last day (included) or time. Default 7 days on'),
        calendar: z.string().optional().describe('Only this calendar (list), or where to add. Default: all / the first one that takes events'),
        title: z.string().max(300).optional().describe('add'),
        start: z.string().optional().describe("add: 2026-12-12T10:00 in the Mac's time, or 2026-12-12 for an all-day event"),
        end: z.string().optional().describe('add: default one hour after start, or the same day for all-day'),
        location: z.string().max(300).optional(),
        notes: z.string().max(4000).optional(),
        limit: z.number().optional().describe(`list: at most this many, up to ${MAX_EVENTS}. Default 50`),
      },
      run: guard('calendar', async (a) => {
        if (a.action === 'add') {
          const title = clip(a.title, 300);
          const start = parseWhen(a.start, now());
          if (!title || !start) return 'Give a title and a start, like 2026-12-12T10:00 (or 2026-12-12 for all day).';
          const allDay = start.dateOnly;
          const endW = parseWhen(a.end, now());
          let end = endW ? (endW.dateOnly && allDay ? addDays(endW.ms, 1) : endW.ms) : allDay ? addDays(start.ms, 1) : start.ms + 3600_000;
          if (end <= start.ms) end = allDay ? addDays(start.ms, 1) : start.ms + 3600_000;
          const when = allDay ? spoken(start.ms, true) + (end > addDays(start.ms, 1) ? ' to ' + spoken(addDays(end, -1), true) : '') : `${spoken(start.ms)} to ${new Date(end).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
          const go = await ok('mac_calendar:add', `Add “${title}” to your Calendar${a.calendar ? ` (${clip(a.calendar, 80)})` : ''}, ${when}?`, lines([['Calendar', a.calendar], ['Where', a.location], ['Notes', a.notes]]));
          if (go !== true) return go;
          const r = await call<{ calendar: string }>('calendar', CAL_ADD, { title, start: start.ms, end, allDay, calendar: clip(a.calendar, 200), location: clip(a.location, 300), notes: clip(a.notes, 4000) });
          return `Added “${title}” to ${r.calendar}, ${when}.`;
        }
        const today = startOfDay(now()).getTime();
        const fromW = parseWhen(a.from, now());
        const from = fromW ? fromW.ms : today;
        const toW = parseWhen(a.to, now());
        const to = toW ? (toW.dateOnly ? addDays(toW.ms, 1) : toW.ms) : addDays(from, 7);
        if (to <= from) return '`to` has to come after `from`.';
        const limit = Math.min(MAX_EVENTS, Math.max(1, Number(a.limit) || 50));
        const raw = await call<{ calendar: string; title: string; start: number; end: number; allDay: boolean; location: string; recurrence: string; excluded: number[] }[]>('calendar', CAL_LIST, { from, to, calendar: clip(a.calendar, 200) });
        const events: { calendar: string; title: string; start: number; end: number; allDay: boolean; location: string; repeats?: string }[] = [];
        for (const e of raw || []) {
          const dur = Math.max(0, e.end - e.start);
          if (!e.recurrence) {
            if (e.start < to && e.end > from) events.push(e);
            continue;
          }
          const at = occurrences(e.start, dur, e.recurrence, from, to, e.excluded);
          if (at) for (const t of at) events.push({ ...e, start: t, end: t + dur });
          else if (e.start < to && e.end > from) events.push({ ...e, repeats: e.recurrence });
        }
        events.sort((x, y) => x.start - y.start);
        const range = `${localIso(from, true)} to ${localIso(addDays(to, -1), true)}`;
        if (!events.length) return `No events from ${range}.`;
        const shown = events.slice(0, limit).map((e) => ({
          title: e.title,
          day: DAYS[new Date(e.start).getDay()],
          start: localIso(e.start, e.allDay),
          ...(e.allDay ? (e.end - e.start > 86_400_000 + 3600_000 ? { end: localIso(addDays(e.end, -1), true) } : {}) : { end: localIso(e.end) }),
          ...(e.allDay ? { allDay: true } : {}),
          calendar: e.calendar,
          ...(e.location ? { location: e.location.slice(0, 200) } : {}),
          ...(e.repeats ? { repeats: e.repeats } : {}),
        }));
        return json({ range, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, events: shown, ...(events.length > limit ? { more: events.length - limit } : {}) });
      }),
    },
    {
      name: 'mac_reminders',
      description: "The owner's Reminders app on this Mac. lists: the lists. items: open reminders (done: true for completed ones). add: a new reminder. complete: tick one off by id. add and complete ask the owner first.",
      shape: {
        action: z.enum(['lists', 'items', 'add', 'complete']),
        list: z.string().optional().describe('items, add: the list. Default: all lists / the default list'),
        done: z.boolean().optional().describe('items: completed reminders instead of open ones'),
        title: z.string().max(300).optional().describe('add; complete when you have no id'),
        due: z.string().optional().describe("add: 2026-12-12 or 2026-12-12T09:00 in the Mac's time"),
        notes: z.string().max(4000).optional().describe('add'),
        id: z.string().optional().describe('complete: the id from items'),
        limit: z.number().optional().describe(`items: at most this many, up to ${MAX_REMINDERS}. Default 50`),
      },
      run: guard('reminders', async (a) => {
        if (a.action === 'lists') {
          const r = await call<{ name: string; open: number }[]>('reminders', REM_LISTS, {});
          return r?.length ? json(r) : 'There are no reminder lists.';
        }
        if (a.action === 'items') {
          const limit = Math.min(MAX_REMINDERS, Math.max(1, Number(a.limit) || 50));
          const r = (await call<{ id: string; title: string; list: string; due: number | null; notes: string; priority: number }[]>('reminders', REM_ITEMS, { list: clip(a.list, 200), done: !!a.done })) || [];
          if (!r.length) return a.done ? 'No completed reminders.' : 'No open reminders.';
          // Due ones first, soonest first; then the rest as Reminders lists them.
          r.sort((x, y) => (x.due ?? Infinity) - (y.due ?? Infinity));
          const items = r.slice(0, limit).map((x) => ({ id: x.id, title: x.title, list: x.list, ...(x.due ? { due: localIso(x.due) } : {}), ...(x.notes ? { notes: x.notes.slice(0, 300) } : {}), ...(x.priority ? { priority: x.priority } : {}) }));
          return json({ items, ...(r.length > limit ? { more: r.length - limit } : {}) });
        }
        if (a.action === 'add') {
          const title = clip(a.title, 300);
          if (!title) return 'Give the reminder a title.';
          const due = a.due ? parseWhen(a.due, now()) : null;
          if (a.due && !due) return 'Give due as 2026-12-12 or 2026-12-12T09:00.';
          const when = due ? ', due ' + spoken(due.ms, due.dateOnly) : '';
          const go = await ok('mac_reminders:change', `Add the reminder “${title}”${a.list ? ` to ${clip(a.list, 80)}` : ''}${when}?`, lines([['List', a.list], ['Notes', a.notes]]));
          if (go !== true) return go;
          const r = await call<{ list: string; id: string }>('reminders', REM_ADD, { title, list: clip(a.list, 200), notes: clip(a.notes, 4000), due: due?.ms ?? null, dueAllDay: !!due?.dateOnly });
          return `Added “${title}” to ${r.list}${when}.${r.id ? ` Its id: ${r.id}` : ''}`;
        }
        if (a.action === 'complete') {
          if (!a.id && !a.title) return 'Give the id of the reminder (from items), or its exact title.';
          const found = (await call<{ id: string; title: string; list: string; completed: boolean }[]>('reminders', REM_FIND, { id: clip(a.id, 300), title: clip(a.title, 300) })) || [];
          if (!found.length) return 'No open reminder matches that. Use items to see them with their ids.';
          if (found.length > 1) return `Several open reminders are called that: ${json(found)}. Call again with one id.`;
          const r = found[0];
          if (r.completed) return `“${r.title}” is already done.`;
          const go = await ok('mac_reminders:change', `Mark “${r.title}” done in Reminders (${r.list})?`, '');
          if (go !== true) return go;
          await call('reminders', REM_DONE, { id: r.id });
          return `Ticked off “${r.title}”.`;
        }
        return 'Unknown action.';
      }),
    },
    {
      name: 'mac_notes',
      description: "The owner's Notes app on this Mac. search: notes whose title or text has the words (no words: the latest). read: one note by id or title. add: a new note; the owner is asked first.",
      shape: {
        action: z.enum(['search', 'read', 'add']),
        query: z.string().max(200).optional().describe('search'),
        id: z.string().optional().describe('read: the id from search'),
        title: z.string().max(200).optional().describe('read when you have no id; add'),
        body: z.string().max(20000).optional().describe('add: plain text'),
        folder: z.string().optional().describe('add: the folder. Default: the default folder'),
        limit: z.number().optional().describe(`search: at most this many, up to ${MAX_NOTES}. Default 10`),
      },
      run: guard('notes', async (a) => {
        if (a.action === 'search') {
          const limit = Math.min(MAX_NOTES, Math.max(1, Number(a.limit) || 10));
          const q = clip(a.query, 200);
          const r = await call<{ total: number; notes: { id: string; title: string; folder: string; modified: number; text: string }[] }>('notes', NOTES_SEARCH, { query: q, limit });
          if (!r?.notes.length) return q ? `No notes with “${q}”.` : 'There are no notes.';
          const notes = r.notes.map((n) => ({ id: n.id, title: n.title, folder: n.folder, modified: localIso(n.modified), snippet: snippet(n.text, q) }));
          return json({ notes, ...(r.total > notes.length ? { more: r.total - notes.length } : {}) });
        }
        if (a.action === 'read') {
          if (!a.id && !a.title) return 'Give the id of the note (from search), or its exact title.';
          const n = await call<{ id: string; title: string; folder: string; modified: number; text: string } | null>('notes', NOTES_READ, { id: clip(a.id, 300), title: clip(a.title, 200) });
          if (!n) return 'No note matches that. Use search to find it.';
          const cut = n.text.length > MAX_NOTE_TEXT;
          return json({ id: n.id, title: n.title, folder: n.folder, modified: localIso(n.modified), text: n.text.slice(0, MAX_NOTE_TEXT), ...(cut ? { cut: `Only the first ${MAX_NOTE_TEXT} of ${n.text.length} characters.` } : {}) });
        }
        if (a.action === 'add') {
          const title = clip(a.title, 200);
          if (!title) return 'Give the note a title.';
          const body = typeof a.body === 'string' ? a.body.slice(0, 20000) : '';
          const go = await ok('mac_notes:add', `Add the note “${title}” to Notes${a.folder ? ` (${clip(a.folder, 80)})` : ''}?`, body.slice(0, 600));
          if (go !== true) return go;
          const r = await call<{ folder: string; id: string }>('notes', NOTES_ADD, { html: noteHtml(title, body), folder: clip(a.folder, 200) });
          return `Added the note “${title}” to ${r.folder}.${r.id ? ` Its id: ${r.id}` : ''}`;
        }
        return 'Unknown action.';
      }),
    },
    {
      name: 'mac_contacts',
      description: "Find people in the owner's Contacts app on this Mac by name, email or phone number. Read only.",
      shape: {
        query: z.string().min(1).max(200).describe('A name (or part), an email or a phone number'),
        limit: z.number().optional().describe(`At most this many, up to ${MAX_CONTACTS}. Default 10`),
      },
      run: guard('contacts', async (a) => {
        const query = clip(a.query, 200);
        if (!query) return 'Give a name, email or phone number.';
        const limit = Math.min(MAX_CONTACTS, Math.max(1, Number(a.limit) || 10));
        const r = await call<{ total: number; people: { name: string; organization: string; emails: string[]; phones: string[]; birthday: number | null }[] }>('contacts', CONTACTS_FIND, { query, limit });
        if (!r?.people.length) return `Nobody in Contacts matches “${query}”.`;
        const people = r.people.map((p) => ({
          name: p.name,
          ...(p.organization ? { organization: p.organization } : {}),
          ...(p.emails?.length ? { emails: p.emails.slice(0, 5) } : {}),
          ...(p.phones?.length ? { phones: p.phones.slice(0, 5) } : {}),
          ...(p.birthday ? { birthday: localIso(p.birthday, true) } : {}),
        }));
        return json({ people, ...(r.total > people.length ? { more: r.total - people.length } : {}) });
      }),
    },
  ];
}

/** Up to 300 characters of a note around the first match, or its start. */
function snippet(text: string, q: string): string {
  const flat = (text || '').replace(/\s+/g, ' ').trim();
  const i = q ? flat.toLowerCase().indexOf(q.toLowerCase()) : -1;
  const from = Math.max(0, i - 100);
  return (from ? '…' : '') + flat.slice(from, from + 300) + (flat.length > from + 300 ? '…' : '');
}

/** The scripts, for a syntax check in the tests. */
export const MAC_SCRIPTS = { CAL_LIST, CAL_ADD, REM_LISTS, REM_ITEMS, REM_FIND, REM_ADD, REM_DONE, NOTES_SEARCH, NOTES_READ, NOTES_ADD, CONTACTS_FIND };
