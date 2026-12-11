import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { MAC_SCRIPTS, macAppTools, noteHtml, occurrences, osaProblem, parseWhen, localIso, type Osa } from '../src/server/mac-apps';
import { stepFor, FakeEngine, type TurnRequest, type TurnResult, type ToolSpec } from '../src/server/engine';
import { startApp } from '../src/server/main';
import { FileSecrets } from '../src/server/secrets';

/* The Mac's Calendar, Reminders, Notes and Contacts for personal crews. Every script call goes to a fake osascript:
   the owner's real apps are never touched. */

type Call = { script: string; arg: Record<string, any> };

/** A stand-in osascript: answers by script, and records what it was given. */
function fakeOsa(answers: Partial<Record<keyof typeof MAC_SCRIPTS, unknown>> = {}, fail?: Error) {
  const calls: Call[] = [];
  const osa: Osa = async (script, arg) => {
    calls.push({ script, arg: JSON.parse(arg) });
    if (fail) throw fail;
    const name = (Object.keys(MAC_SCRIPTS) as (keyof typeof MAC_SCRIPTS)[]).find((k) => MAC_SCRIPTS[k] === script);
    if (!name) throw new Error('unknown script');
    const a = answers[name];
    return JSON.stringify(typeof a === 'function' ? a(JSON.parse(arg)) : (a ?? null));
  };
  const did = (name: keyof typeof MAC_SCRIPTS) => calls.filter((c) => c.script === MAC_SCRIPTS[name]);
  return { osa, calls, did };
}

const named = (tools: ToolSpec[], name: string) => tools.find((t) => t.name === name)!;
const text = async (p: ReturnType<ToolSpec['run']>) => {
  const r = await p;
  return typeof r === 'string' ? r : r.text;
};
const NOW = new Date(2026, 11, 11, 9, 0);

describe('mac app tools', () => {
  it('are only there on a Mac', () => {
    expect(macAppTools({ platform: 'win32' })).toEqual([]);
    expect(macAppTools({ platform: 'linux' })).toEqual([]);
    expect(macAppTools({ platform: 'darwin' }).map((t) => t.name)).toEqual(['mac_calendar', 'mac_reminders', 'mac_notes', 'mac_contacts']);
    for (const t of macAppTools({ platform: 'darwin' })) expect(t.description.length).toBeLessThan(260);
  });

  it('passes what the agent typed as one JSON argument, never inside the script', async () => {
    const { osa, calls } = fakeOsa({ NOTES_SEARCH: { total: 0, notes: [] } });
    const nasty = `"); do shell script "rm -rf ~"; ("`;
    await text(named(macAppTools({ platform: 'darwin', osa }), 'mac_notes').run({ action: 'search', query: nasty }));
    expect(calls).toHaveLength(1);
    expect(calls[0].script).toBe(MAC_SCRIPTS.NOTES_SEARCH);
    expect(calls[0].script).not.toContain('rm -rf');
    expect(calls[0].arg.query).toBe(nasty);
  });

  it('lists calendar events in the range, with repeating ones on each day they fall', async () => {
    const mon = new Date(2026, 10, 2, 9, 30).getTime(); // a Monday, weeks before
    const { osa, did } = fakeOsa({
      CAL_LIST: [
        { calendar: 'Home', title: 'Dentist', start: new Date(2026, 11, 12, 10).getTime(), end: new Date(2026, 11, 12, 11).getTime(), allDay: false, location: 'High St', recurrence: '', excluded: [] },
        { calendar: 'Work', title: 'Standup', start: mon, end: mon + 15 * 60_000, allDay: false, location: '', recurrence: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO', excluded: [] },
        { calendar: 'Home', title: 'Old thing', start: new Date(2026, 0, 1).getTime(), end: new Date(2026, 0, 2).getTime(), allDay: true, location: '', recurrence: '', excluded: [] },
      ],
    });
    const out = JSON.parse(await text(named(macAppTools({ platform: 'darwin', osa, now: () => NOW }), 'mac_calendar').run({ action: 'list', from: '2026-12-11', to: '2026-12-21' })));
    // to is a whole day, so it runs to the end of the 21st.
    expect(did('CAL_LIST')[0].arg).toMatchObject({ from: new Date(2026, 11, 11).getTime(), to: new Date(2026, 11, 22).getTime() });
    expect(out.range).toBe('2026-12-11 to 2026-12-21');
    expect(out.events.map((e: any) => [e.title, e.start, e.day])).toEqual([
      ['Dentist', '2026-12-12T10:00', 'Sat'],
      ['Standup', '2026-12-14T09:30', 'Mon'],
      ['Standup', '2026-12-21T09:30', 'Mon'],
    ]);
    expect(out.events[0]).toMatchObject({ end: '2026-12-12T11:00', calendar: 'Home', location: 'High St' });
  });

  it('defaults to the next 7 days and says when there is nothing', async () => {
    const { osa, did } = fakeOsa({ CAL_LIST: [] });
    const r = await text(named(macAppTools({ platform: 'darwin', osa, now: () => NOW }), 'mac_calendar').run({ action: 'list' }));
    expect(did('CAL_LIST')[0].arg).toMatchObject({ from: new Date(2026, 11, 11).getTime(), to: new Date(2026, 11, 18).getTime() });
    expect(r).toBe('No events from 2026-12-11 to 2026-12-17.');
  });

  it('caps how many events come back', async () => {
    const day = (i: number) => new Date(2026, 11, 11, 8 + (i % 10), 0).getTime();
    const many = Array.from({ length: 150 }, (_, i) => ({ calendar: 'Home', title: 'E' + i, start: day(i), end: day(i) + 60_000, allDay: false, location: '', recurrence: '', excluded: [] }));
    const { osa } = fakeOsa({ CAL_LIST: many });
    const out = JSON.parse(await text(named(macAppTools({ platform: 'darwin', osa, now: () => NOW }), 'mac_calendar').run({ action: 'list', limit: 500 })));
    expect(out.events).toHaveLength(100);
    expect(out.more).toBe(50);
  });

  it('asks the owner before adding an event, and adds nothing on no', async () => {
    const { osa, did } = fakeOsa({ CAL_ADD: { calendar: 'Home' } });
    const asked: string[][] = [];
    let say: true | string = 'The owner said no.';
    const tools = macAppTools({ platform: 'darwin', osa, now: () => NOW, confirm: async (key, q, detail) => (asked.push([key, q, detail]), say) });
    const cal = named(tools, 'mac_calendar');
    expect(await text(cal.run({ action: 'add', title: 'Dentist', start: '2026-12-12T10:00', location: 'High St' }))).toBe('The owner said no.');
    expect(did('CAL_ADD')).toHaveLength(0);
    expect(asked[0][0]).toBe('mac_calendar:add');
    expect(asked[0][1]).toMatch(/^Add “Dentist” to your Calendar, /);
    expect(asked[0][2]).toContain('Where: High St');
    say = true;
    const r = await text(cal.run({ action: 'add', title: 'Dentist', start: '2026-12-12T10:00' }));
    expect(r).toMatch(/^Added “Dentist” to Home/);
    expect(did('CAL_ADD')[0].arg).toMatchObject({ title: 'Dentist', start: new Date(2026, 11, 12, 10).getTime(), end: new Date(2026, 11, 12, 11).getTime(), allDay: false });
    // A day on its own is an all-day event.
    await cal.run({ action: 'add', title: 'Holiday', start: '2026-12-24', end: '2026-12-26' });
    expect(did('CAL_ADD')[1].arg).toMatchObject({ allDay: true, start: new Date(2026, 11, 24).getTime(), end: new Date(2026, 11, 27).getTime() });
  });

  it("tells the lead, which can't ask, to start a task for a change", async () => {
    const { osa, calls } = fakeOsa();
    const tools = macAppTools({ platform: 'darwin', osa, now: () => NOW });
    expect(await text(named(tools, 'mac_reminders').run({ action: 'add', title: 'Pay rent' }))).toMatch(/needs the owner's OK.*Start a task/);
    expect(await text(named(tools, 'mac_notes').run({ action: 'add', title: 'Ideas', body: 'x' }))).toMatch(/Start a task/);
    expect(calls).toHaveLength(0);
  });

  it('reads reminders, adds one and ticks one off after asking', async () => {
    const { osa, did } = fakeOsa({
      REM_LISTS: [{ name: 'Home', open: 2 }],
      REM_ITEMS: [
        { id: 'r2', title: 'Water plants', list: 'Home', due: null, notes: '', priority: 0 },
        { id: 'r1', title: 'Pay rent', list: 'Home', due: new Date(2026, 11, 15, 9).getTime(), notes: 'by transfer', priority: 1 },
      ],
      REM_ADD: { list: 'Home', id: 'r3' },
      REM_FIND: (a: any) => (a.id === 'r1' ? [{ id: 'r1', title: 'Pay rent', list: 'Home', completed: false }] : []),
      REM_DONE: { title: 'Pay rent' },
    });
    const keys: string[] = [];
    const rem = named(macAppTools({ platform: 'darwin', osa, now: () => NOW, confirm: async (k) => (keys.push(k), true) }), 'mac_reminders');
    expect(JSON.parse(await text(rem.run({ action: 'lists' })))).toEqual([{ name: 'Home', open: 2 }]);
    const items = JSON.parse(await text(rem.run({ action: 'items' }))).items;
    expect(items[0]).toEqual({ id: 'r1', title: 'Pay rent', list: 'Home', due: '2026-12-15T09:00', notes: 'by transfer', priority: 1 });
    expect(keys).toEqual([]);
    expect(await text(rem.run({ action: 'add', title: 'Call mum', due: '2026-12-13' }))).toMatch(/Added “Call mum” to Home, due /);
    expect(did('REM_ADD')[0].arg).toMatchObject({ title: 'Call mum', due: new Date(2026, 11, 13).getTime(), dueAllDay: true });
    expect(await text(rem.run({ action: 'complete', id: 'r1' }))).toBe('Ticked off “Pay rent”.');
    expect(did('REM_DONE')[0].arg).toEqual({ id: 'r1' });
    expect(keys).toEqual(['mac_reminders:change', 'mac_reminders:change']);
    expect(await text(rem.run({ action: 'complete', id: 'nope' }))).toMatch(/No open reminder matches/);
  });

  it('searches, reads and adds notes, keeping the text safe as HTML', async () => {
    const { osa, did } = fakeOsa({
      NOTES_SEARCH: { total: 3, notes: [{ id: 'n1', title: 'Gift ideas', folder: 'Notes', modified: NOW.getTime(), text: 'Mum: a scarf. Dad: a book about trains.' }] },
      NOTES_READ: { id: 'n1', title: 'Gift ideas', folder: 'Notes', modified: NOW.getTime(), text: 'x'.repeat(25_000) },
      NOTES_ADD: { folder: 'Notes', id: 'n9' },
    });
    const notes = named(macAppTools({ platform: 'darwin', osa, confirm: async () => true }), 'mac_notes');
    const found = JSON.parse(await text(notes.run({ action: 'search', query: 'book' })));
    expect(found.notes[0]).toMatchObject({ id: 'n1', title: 'Gift ideas', snippet: 'Mum: a scarf. Dad: a book about trains.' });
    expect(found.more).toBe(2);
    const read = JSON.parse(await text(notes.run({ action: 'read', id: 'n1' })));
    expect(read.text).toHaveLength(20_000);
    expect(read.cut).toMatch(/first 20000 of 25000/);
    await notes.run({ action: 'add', title: 'A <b> & c', body: 'line 1\n\nline <2>' });
    expect(did('NOTES_ADD')[0].arg.html).toBe(noteHtml('A <b> & c', 'line 1\n\nline <2>'));
    expect(noteHtml('A <b> & c', 'line 1\n\nline <2>')).toBe('<div><h1>A &lt;b&gt; &amp; c</h1></div><div>line 1</div><div><br></div><div>line &lt;2&gt;</div>');
  });

  it('finds contacts and keeps the answer small', async () => {
    const { osa, did } = fakeOsa({ CONTACTS_FIND: { total: 1, people: [{ name: 'Ann Lee', organization: '', emails: ['ann@example.com'], phones: ['+1 555 0100'], birthday: new Date(1990, 4, 3).getTime() }] } });
    const out = JSON.parse(await text(named(macAppTools({ platform: 'darwin', osa }), 'mac_contacts').run({ query: 'ann', limit: 99 })));
    expect(out.people).toEqual([{ name: 'Ann Lee', emails: ['ann@example.com'], phones: ['+1 555 0100'], birthday: '1990-05-03' }]);
    expect(did('CONTACTS_FIND')[0].arg).toEqual({ query: 'ann', limit: 20 });
  });

  it('explains where to allow it when macOS says no', async () => {
    const denied = new Error('execution error: Error: Error: Not authorized to send Apple events to Calendar. (-1743)');
    const { osa } = fakeOsa({}, denied);
    const r = await text(named(macAppTools({ platform: 'darwin', osa }), 'mac_calendar').run({ action: 'list' }));
    expect(r).toMatch(/macOS isn't letting Surfers use Calendar/);
    expect(r).toContain('System Settings > Privacy & Security > Automation');
    const late = Object.assign(new Error(''), { timedOut: true });
    expect(osaProblem('Reminders', late)).toMatch(/didn't answer in time.*click Allow/);
    expect(osaProblem('Notes', new Error('osascript: execution error: Error: Error: There is no Notes folder named "X". Folders: Notes (-2700)'))).toBe('Notes said: There is no Notes folder named "X". Folders: Notes');
  });
});

describe('repeating events', () => {
  const at = (m: number, d: number, h = 9) => new Date(2026, m, d, h).getTime();
  const days = (xs: number[]) => xs.map((x) => localIso(x, true));
  it('expands weekly, monthly and yearly rules', () => {
    // Every other week on Tuesday and Thursday.
    expect(days(occurrences(at(10, 3), 3600_000, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH', at(11, 1, 0), at(11, 31, 23))!)).toEqual(['2026-12-01', '2026-12-03', '2026-12-15', '2026-12-17', '2026-12-29', '2026-12-31']);
    // The last Friday of each month.
    expect(days(occurrences(at(0, 30), 3600_000, 'FREQ=MONTHLY;BYDAY=-1FR', at(10, 1, 0), at(11, 31, 23))!)).toEqual(['2026-11-27', '2026-12-25']);
    // The 31st only in months that have one.
    expect(days(occurrences(at(0, 31), 3600_000, 'FREQ=MONTHLY', at(1, 1, 0), at(4, 1, 0))!)).toEqual(['2026-03-31']);
    expect(days(occurrences(new Date(2020, 11, 25, 0).getTime(), 86_400_000, 'FREQ=YEARLY', at(11, 1, 0), at(11, 31, 0))!)).toEqual(['2026-12-25']);
  });
  it('stops at COUNT and UNTIL and skips excluded days', () => {
    expect(days(occurrences(at(11, 1), 3600_000, 'FREQ=DAILY;COUNT=3', at(11, 1, 0), at(11, 31, 0))!)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    expect(days(occurrences(at(11, 1), 3600_000, 'FREQ=DAILY;UNTIL=20261202T235959Z', at(11, 1, 0), at(11, 31, 0))!)).toEqual(['2026-12-01', '2026-12-02']);
    expect(days(occurrences(at(11, 1), 3600_000, 'FREQ=DAILY;COUNT=3', at(11, 1, 0), at(11, 31, 0), [at(11, 2)])!)).toEqual(['2026-12-01', '2026-12-03']);
    expect(occurrences(at(11, 1), 3600_000, 'FREQ=HOURLY', at(11, 1, 0), at(11, 2, 0))).toBeNull();
  });
});

describe('times the agent gives', () => {
  it('reads days, local times and offsets', () => {
    expect(parseWhen('2026-12-12')).toEqual({ ms: new Date(2026, 11, 12).getTime(), dateOnly: true });
    expect(parseWhen('2026-12-12T10:30')).toEqual({ ms: new Date(2026, 11, 12, 10, 30).getTime(), dateOnly: false });
    expect(parseWhen('2026-12-12T10:30:00Z')).toEqual({ ms: Date.UTC(2026, 11, 12, 10, 30), dateOnly: false });
    expect(parseWhen('tomorrow', NOW)).toEqual({ ms: new Date(2026, 11, 12).getTime(), dateOnly: true });
    expect(parseWhen('next blue moon')).toBeNull();
  });
});

describe('steps', () => {
  it('say what happened in plain words', () => {
    expect(stepFor('mcp__surfers__mac_calendar', { action: 'list' })).toBe('Checked your calendar');
    expect(stepFor('mcp__surfers__mac_calendar', { action: 'add', title: 'Dentist' })).toBe('Added “Dentist” to your calendar');
    expect(stepFor('mcp__surfers__mac_reminders', { action: 'items' })).toBe('Checked your reminders');
    expect(stepFor('mcp__surfers__mac_reminders', { action: 'add', title: 'Pay rent' })).toBe('Added a reminder: Pay rent');
    expect(stepFor('mcp__surfers__mac_reminders', { action: 'complete', id: 'x' })).toBe('Ticked off a reminder');
    expect(stepFor('mcp__surfers__mac_notes', { action: 'search', query: 'gifts' })).toBe('Searched your notes for “gifts”');
    expect(stepFor('mcp__surfers__mac_notes', { action: 'add', title: 'Ideas' })).toBe('Added a note: Ideas');
    expect(stepFor('mcp__surfers__mac_contacts', { query: 'Ann' })).toBe('Looked up “Ann” in your contacts');
    expect(stepFor('mcp__surfers__read_statement', { path: '/x/uploads/dec.csv' })).toBe('Read the statement dec.csv');
  });
});

describe.runIf(process.platform === 'darwin')('the scripts', () => {
  it('compile (osacompile only parses them; nothing is sent to the apps)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-osa-'));
    try {
      for (const [name, script] of Object.entries(MAC_SCRIPTS)) {
        const f = path.join(dir, name + '.js');
        fs.writeFileSync(f, script);
        execFileSync('/usr/bin/osacompile', ['-l', 'JavaScript', '-o', path.join(dir, name + '.scpt'), f], { stdio: 'pipe' });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ---------- in the app: which crews get them, and the owner's card before a change ---------- */

class ScriptEngine extends FakeEngine {
  task?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  reqs: TurnRequest[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    const r = req.role === 'task' && this.task ? await this.task(req) : undefined;
    return r || super.run(req);
  }
}

describe('mac app tools in the app', { timeout: 20_000 }, () => {
  let tmp: string;
  let engine: ScriptEngine;
  let app: Awaited<ReturnType<typeof startApp>>;
  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-macapps-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    engine = new ScriptEngine();
    app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const waitFor = async (fn: () => unknown, ms = 5000) => {
    for (let t = 0; t < ms; t += 20) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('timed out');
  };

  it('asks with a card before adding, and "Allow for this task" covers the next one', async () => {
    const { osa, did } = fakeOsa({ CAL_LIST: [], CAL_ADD: { calendar: 'Home' }, REM_ADD: { list: 'Home', id: 'r1' } });
    app.orch.osa = osa;
    app.orch.platform = 'darwin';
    const said: string[] = [];
    engine.task = async (req) => {
      const tool = (n: string) => req.tools.find((x) => x.name === n)!;
      if (!tool('mac_calendar')) return undefined;
      said.push(await text(tool('mac_calendar').run({ action: 'list' })));
      said.push(await text(tool('mac_calendar').run({ action: 'add', title: 'Dentist', start: '2026-12-12T10:00' })));
      said.push(await text(tool('mac_calendar').run({ action: 'add', title: 'Gym', start: '2026-12-13T08:00' })));
      said.push(await text(tool('mac_reminders').run({ action: 'add', title: 'Pay rent' })));
      return { sessionId: 's1' };
    };
    const p = await app.orch.createProject({ name: 'Life admin', kind: 'bot', job: 'Keep my week in order' } as never);
    const t = await app.orch.startTask(app.store.project(p.id)!, { title: 'Book the dentist', brief: 'Put it in my calendar' });
    await waitFor(() => app.store.task(t.id)?.question);
    const q1 = app.store.task(t.id)!.question!;
    expect(q1.kind).toBe('permission');
    expect(q1.text).toMatch(/^Add “Dentist” to your Calendar, /);
    expect(q1.options).toEqual(['Allow', 'Allow for this task', 'Deny']);
    // Reading never asked.
    expect(did('CAL_LIST')).toHaveLength(1);
    expect(did('CAL_ADD')).toHaveLength(0);
    app.orch.answer(t.id, q1.id, 'Allow for this task');
    await waitFor(() => app.store.task(t.id)?.question && app.store.task(t.id)!.question!.id !== q1.id);
    // The second event went straight in; Reminders is another app, so it asks.
    expect(did('CAL_ADD').map((c) => c.arg.title)).toEqual(['Dentist', 'Gym']);
    const q2 = app.store.task(t.id)!.question!;
    expect(q2.text).toMatch(/^Add the reminder “Pay rent”/);
    app.orch.answer(t.id, q2.id, 'Deny');
    await app.orch.idle();
    expect(did('REM_ADD')).toHaveLength(0);
    expect(said[3]).toMatch(/said no/);
  });

  it('are for personal crews on a Mac only', async () => {
    const { osa } = fakeOsa();
    app.orch.osa = osa;
    const names: string[][] = [];
    engine.task = async (req) => {
      names.push(req.tools.map((x) => x.name));
      return { sessionId: 's' };
    };
    const bot = await app.orch.createProject({ name: 'Money', kind: 'bot', job: 'Track my spending' } as never);
    app.orch.platform = 'win32';
    await app.orch.startTask(app.store.project(bot.id)!, { title: 'One', brief: 'x' });
    await app.orch.idle();
    app.orch.platform = 'darwin';
    await app.orch.startTask(app.store.project(bot.id)!, { title: 'Two', brief: 'x' });
    await app.orch.idle();
    expect(names[0]).toContain('read_statement');
    expect(names[0].some((n) => n.startsWith('mac_'))).toBe(false);
    expect(names[1]).toEqual(expect.arrayContaining(['read_statement', 'mac_calendar', 'mac_reminders', 'mac_notes', 'mac_contacts']));
    // The lead reads too.
    app.orch.sendLead(bot.id, 'what is on my calendar?');
    await app.orch.idle();
    const lead = engine.reqs.find((r) => r.role === 'lead')!;
    expect(lead.tools.map((x) => x.name)).toEqual(expect.arrayContaining(['read_statement', 'mac_calendar']));
  });
});
