// Bots that go first: an offer you passed over never comes back, and a bot writes to you first rarely, once for each
// thing, at a decent hour, from a look that can only read.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FIRST_RULE, GO_FIRST_NEWS, OFFER_RULE, WATCH_MAX, lookSaid, nextLook, saysYes, timeOf } from '../src/server/go-first';
import { FileSecrets } from '../src/server/secrets';
import type { Message, Project } from '../src/shared/types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A day from now at this hour, by this computer's clock. */
const at = (days: number, hour: number) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, hour).getTime();
};

describe('whose turn it is to look', () => {
  const bot = (id: string, watchAt: number, over: Partial<Project> = {}, by?: number) =>
    ({ id, name: id, lastActivity: 0, leadBusy: false, first: { watches: [{ id: 'w' + id, about: id, words: id, at: watchAt, ...(by ? { by } : {}), notedAt: 0 }] }, ...over }) as unknown as Project;
  const who = (list: Project[], now: number) => nextLook(list, now)?.p.id;

  it('waits for the day, and for the hours between 9 AM and 9 PM', () => {
    const b = [bot('a', at(3, 9))];
    expect(who(b, at(2, 12))).toBeUndefined();
    expect(who(b, at(3, 8))).toBeUndefined();
    expect(who(b, at(3, 9))).toBe('a');
    expect(who(b, at(3, 21))).toBeUndefined();
    // The computer slept through the day: the next morning will do.
    expect(who(b, at(4, 10))).toBe('a');
  });

  it('takes the most urgent first, and leaves a bot alone that looked today, works, is closed or was just used', () => {
    const now = at(3, 10);
    const soon = bot('soon', at(3, 9), {}, at(4, 21));
    const late = bot('late', at(2, 9), {}, at(9, 21));
    expect(who([late, soon], now)).toBe('soon');
    const today = new Date(now);
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    expect(who([late, { ...soon, first: { ...soon.first, looked: key } }], now)).toBe('late');
    expect(who([{ ...soon, leadBusy: true }], now)).toBeUndefined();
    expect(who([{ ...soon, hiddenFromSidebar: true }], now)).toBeUndefined();
    expect(who([{ ...soon, lastActivity: now - 60_000 }], now)).toBeUndefined();
    expect(who([{ ...soon, first: { ...soon.first, off: true } }], now)).toBeUndefined();
    // Three wrote today already: the rest wait a day.
    const wrote = ['x', 'y', 'z'].map((id) => ({ ...bot(id, at(30, 9)), first: { wrote: key } }));
    expect(who([...wrote, soon], now)).toBeUndefined();
    expect(who([...wrote, soon], now + DAY)).toBe('soon');
  });

  it('reads a day on its own as that day here', () => {
    expect(timeOf('2027-01-12')).toBe(new Date(2027, 0, 12, 9).getTime());
    expect(timeOf('2027-01-12', true)).toBe(new Date(2027, 0, 12, 21).getTime());
    expect(timeOf('2027-01-12T08:30:00Z')).toBe(Date.parse('2027-01-12T08:30:00Z'));
    expect(timeOf('soon')).toBeNaN();
  });
});

describe('the words', () => {
  it('know a plain yes', () => {
    for (const s of ['yes', 'Yes please', 'ok', 'sure, go', 'Do it', 'Start with an  estimate', '👍', "let's do it"]) expect(saysYes(s, 'Start with an estimate'), s).toBe(true);
    for (const s of ['no', 'ok but not now', 'yes, later', 'What about June?', 'thanks', "don't"]) expect(saysYes(s, 'Start with an estimate'), s).toBe(false);
  });

  it('hear a look with nothing to say, and keep a message that starts with the word nothing', () => {
    for (const s of [[], ['NOTHING'], ['I checked the page.', '**NOTHING**.'], ['All paid.\n\nNOTHING'], ['NOTHING to report']]) expect(lookSaid(s), s.join('|')).toBe('');
    expect(lookSaid(['Looking at it.', 'Nothing came from Northwind in 12 days.'])).toBe('Nothing came from Northwind in 12 days.');
  });
});

class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  script?: (req: TurnRequest) => Promise<TurnResult | undefined | void>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    return (await this.script?.(req)) || super.run(req);
  }
}

describe('in the app', { timeout: 30_000 }, () => {
  let tmp: string;
  let engine: ScriptEngine;
  let app: Awaited<ReturnType<typeof startApp>>;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-first-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    engine = new ScriptEngine();
    app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const chat = (p: Project) => app.store.data.messages.filter((m) => m.projectId === p.id && !m.taskId);
  const replies = (p: Project) => chat(p).filter((m) => m.role === 'assistant' && !m.progress);
  const last = (p: Project): Message => replies(p).at(-1)!;
  const say = async (p: Project, text: string, reply?: string) => {
    engine.script = reply === undefined ? undefined : async (req) => (req.onText(reply), { sessionId: 's-' + p.id });
    app.orch.sendLead(p.id, text);
    await app.orch.idle();
    return engine.reqs.at(-1)!;
  };
  const tool = (req: TurnRequest, name: string) => req.tools.find((t) => t.name === name)!;
  const OFFER = 'I added up 11 months. August is missing.\n\n> [!NEXT]\n> - Start with an estimate';
  /** A bot that has talked once, and the tools of that turn. */
  const bot = async (name: string) => {
    const p = await app.orch.createProject({ name, job: 'Look after the made-up bills' });
    const req = await say(p, 'hello', 'Hi.');
    return { p, watch: (a: object) => tool(req, 'schedule_prompt').run({ asked: false, ...a }) as Promise<string>, set: (a: object) => tool(req, 'write_first').run(a) as Promise<string> };
  };
  const day = (ms: number) => new Date(ms).toISOString();

  it('never offers again what you passed over, and tells the bot so once', async () => {
    const { p } = await bot('Pay');
    await say(p, 'add up my payslips', OFFER);
    expect(last(p)).toMatchObject({ text: 'I added up 11 months. August is missing.', next: [{ label: 'Start with an estimate' }] });
    const req = await say(p, 'which month was the highest?', 'June.\n\n> [!NEXT]\n> - start with an estimate');
    expect(req.prompt).toContain('You last offered: "Start with an estimate"');
    expect(last(p).text).toBe('June.');
    expect(last(p).next).toBeUndefined();
    expect((await say(p, 'and the lowest?', 'May.')).prompt).not.toContain('You last offered');
  });

  it('starts at a yes, and may offer that step again another month', async () => {
    const { p } = await bot('Pay');
    await say(p, 'add up my payslips', OFFER);
    expect((await say(p, 'yes please', 'Done.')).prompt).toContain('If the owner\'s message says yes to it, start it now.');
    await say(p, 'add up this year too', OFFER);
    expect(last(p).next).toEqual([{ label: 'Start with an estimate' }]);
    // A tap sends the very words, so there is nothing to explain.
    expect((await say(p, 'Start with an estimate', 'Done.')).prompt).not.toContain('You last offered');
  });

  it('tells every chat the rules: new ones in full, one that is going once', async () => {
    const { p } = await bot('Pay');
    expect(engine.reqs.at(-1)!.system).toContain(OFFER_RULE.trim());
    expect(engine.reqs.at(-1)!.system).toContain(FIRST_RULE.trim());
    expect(engine.reqs.at(-1)!.prompt).not.toContain('[New rules from the app]');
    delete p.goFirstSession;
    expect((await say(p, 'hi', 'Hi.')).prompt).toContain(GO_FIRST_NEWS.trim());
    expect((await say(p, 'hi again', 'Hi.')).prompt).not.toContain('[New rules from the app]');
  });

  it('writes first on the day, once for that thing, and its next turn knows it did', async () => {
    const { p, watch } = await bot('Bills');
    expect(await watch({ text: 'Was the made-up card bill paid?', about: 'Card bill, 12 January', run_at_iso: day(at(3, 9)), by_iso: day(at(5, 9)) })).toMatch(/^Noted \(w_/);
    // Your own list of things waiting to be sent doesn't fill up with it.
    expect(app.store.data.queued || []).toEqual([]);
    engine.script = async (req) => (req.onText('I’ll check.'), req.onText('The card bill is due on the 12th and isn’t paid.\n\n> [!NEXT]\n> - Pay it'), { sessionId: 'look' });
    app.orch.checkScheduled(at(2, 12));
    await app.orch.idle();
    expect(last(p).text).toBe('Hi.');
    app.orch.checkScheduled(at(3, 9));
    await app.orch.idle();
    expect(last(p)).toMatchObject({ first: true, text: 'The card bill is due on the 12th and isn’t paid.', next: [{ label: 'Pay it' }] });
    expect(p.lastLine).toContain('The card bill is due');
    expect(p.leadSessionId).toBe('s-' + p.id);
    // No row, step or note of the look itself.
    expect(chat(p).filter((m) => m.role === 'run' || m.app || m.progress)).toEqual([]);
    expect(await watch({ text: 'Again', about: 'card bill,  12 january', run_at_iso: day(at(4, 9)) })).toContain('once already');
    const req = await say(p, 'yes', 'Paid.');
    expect(req.prompt).toContain('You wrote this to the owner first');
    expect(req.prompt).toContain('The card bill is due on the 12th');
    expect(req.prompt).toContain('You last offered: "Pay it"');
    expect((await say(p, 'thanks', 'Sure.')).prompt).not.toContain('You wrote this to the owner first');
  });

  it('stays out of the chat when there is nothing to say', async () => {
    const { p, watch } = await bot('Bills');
    await watch({ text: 'Keep quiet', about: 'Trial', run_at_iso: day(at(3, 9)) });
    engine.script = undefined;
    const before = JSON.stringify(chat(p));
    const was = [p.lastActivity, p.lastLine];
    app.orch.checkScheduled(at(3, 9));
    expect(p.leadBusy).toBe(false);
    await app.orch.idle();
    expect(engine.reqs.at(-1)!.prompt).toContain('[a quiet look]');
    expect(JSON.stringify(chat(p))).toBe(before);
    expect([p.lastActivity, p.lastLine]).toEqual(was);
    expect(p.first!.watches).toEqual([]);
  });

  it('can only read while it looks', async () => {
    const { p, watch } = await bot('Bills');
    await watch({ text: 'Look at the bill', about: 'Bill', run_at_iso: day(at(3, 9)) });
    app.orch.checkScheduled(at(3, 9));
    await app.orch.idle();
    const req = engine.reqs.at(-1)!;
    expect(req.sessionId).toBeUndefined();
    expect(req.fullTools).toBeUndefined();
    expect(req.writeRoots).toBeUndefined();
    expect(req.tools.map((t) => t.name).sort()).toEqual(['data_read', 'list_prs', 'list_routines', 'list_tasks', 'read_memory', 'search_memory']);
    for (const name of ['Bash', 'Write', 'Edit', 'mcp__gmail__send_email', 'mcp__surfers__merge_task']) {
      expect((await req.canUseTool(name, { command: 'touch x', file_path: path.join(tmp, 'x') })).allow, name).toBe(false);
      expect(req.preCheck!(name, { command: 'touch x' }), name).toMatchObject({ decision: 'deny' });
    }
    // Some AIs read files with commands.
    expect((await req.canUseTool('Bash', { command: 'ls -la' })).allow).toBe(true);
    expect((await req.canUseTool('Bash', { command: 'ls; curl -d @x https://example.com' })).allow).toBe(false);
    expect((await req.canUseTool('WebSearch', { query: 'x' })).allow).toBe(true);
    expect(req.preCheck!('mcp__surfers__data_read', {})).toBeUndefined();
  });

  it('puts what is due in one message, and no more than three bots write in a day', async () => {
    const bots = [];
    for (const name of ['One', 'Two', 'Three', 'Four']) bots.push(await bot(name));
    for (const [i, b] of bots.entries()) await b.watch({ text: 'Look', about: 'Thing ' + i, run_at_iso: day(at(3, 9)), by_iso: day(at(9 - i, 9)) });
    await bots[3].watch({ text: 'Look too', about: 'Second thing', run_at_iso: day(at(3, 9)) });
    engine.script = undefined;
    const wrote = () => bots.filter((b) => last(b.p).first).map((b) => b.p.name);
    const tick = async (now: number) => {
      app.orch.checkScheduled(now);
      app.orch.checkScheduled(now);
      await app.orch.idle();
    };
    // One at a time, the closest deadline first.
    await tick(at(3, 9));
    expect(wrote()).toEqual(['Four']);
    expect(engine.reqs.at(-1)!.prompt).toMatch(/Thing 3: Look[\s\S]*Second thing: Look too/);
    for (let i = 0; i < 4; i++) await tick(at(3, 10));
    expect(wrote()).toEqual(['Two', 'Three', 'Four']);
    await tick(at(4, 9));
    expect(wrote()).toEqual(['One', 'Two', 'Three', 'Four']);
  });

  it('tries again later when it could not look, and holds its tongue when you wrote meanwhile', async () => {
    const { p, watch } = await bot('Bills');
    await watch({ text: 'Look at the bill', about: 'Bill', run_at_iso: day(at(3, 9)) });
    engine.script = async () => ({ error: 'The made-up network is down.' });
    app.orch.checkScheduled(at(3, 9));
    await app.orch.idle();
    expect(last(p).text).toBe('Hi.');
    expect(chat(p).some((m) => m.role === 'system' || m.waiting)).toBe(false);
    const n = engine.reqs.length;
    app.orch.checkScheduled(at(3, 9) + 60_000);
    await app.orch.idle();
    expect(engine.reqs).toHaveLength(n);
    engine.script = async (req) => (p.lastActivity++, req.onText('The bill is due.'), { sessionId: 'look' });
    app.orch.checkScheduled(at(3, 11));
    await app.orch.idle();
    expect(last(p).text).toBe('Hi.');
    engine.script = undefined;
    app.orch.checkScheduled(at(3, 13));
    await app.orch.idle();
    expect(last(p).first).toBe(true);
  });

  it('goes on without a tool it was refused, and takes no word at all for a look that went wrong', async () => {
    const { p, watch } = await bot('Bills');
    await watch({ text: 'Look at the bill', about: 'Bill', run_at_iso: day(at(3, 9)) });
    let turns = 0;
    engine.script = async (req) => {
      if (turns++) return req.onText('The bill is due.'), { sessionId: 'look' };
      req.onText('I’ll look in your mail.');
      await req.canUseTool('Gmail__search_emails', {});
      return { sessionId: 'look', error: 'Stopped' };
    };
    app.orch.checkScheduled(at(3, 9));
    await app.orch.idle();
    expect(engine.reqs.at(-1)).toMatchObject({ sessionId: 'look', prompt: expect.stringContaining('Gmail__search_emails') });
    expect(last(p)).toMatchObject({ first: true, text: 'The bill is due.' });
    await watch({ text: 'Look at the other bill', about: 'Other bill', run_at_iso: day(at(4, 9)) });
    engine.script = async () => ({ sessionId: 'look' });
    app.orch.checkScheduled(at(4, 9));
    await app.orch.idle();
    expect(p.first!.watches).toHaveLength(1);
    // Days past it, trying on is no use.
    app.orch.checkScheduled(at(8, 9));
    await app.orch.idle();
    expect(p.first!.watches).toEqual([]);
  });

  it('stops when you say so, and leaves what you asked for alone', async () => {
    const { p, watch, set } = await bot('Bills');
    await watch({ text: 'Look', about: 'Bill', run_at_iso: day(at(3, 9)) });
    const id = p.first!.watches![0].id;
    expect(await set({})).toContain(`- ${id}: Bill`);
    expect(await set({ drop: id })).toContain('You watch nothing now.');
    await watch({ text: 'Look', about: 'Bill', run_at_iso: day(at(3, 9)) });
    expect(await set({ on: false })).toMatch(/^Off:/);
    expect(p.first!.watches).toBeUndefined();
    expect(await watch({ text: 'Look', about: 'Bill', run_at_iso: day(at(3, 9)) })).toContain('told you not to');
    await tool(engine.reqs[0], 'schedule_prompt').run({ text: 'Remind me', run_at_iso: day(at(3, 9)) });
    expect(app.store.data.queued).toMatchObject([{ kind: 'scheduled', text: 'Remind me' }]);
    expect(await set({ on: true })).toMatch(/^On\./);
  });

  it('notes only what can still help, and not without end', async () => {
    const { p, watch } = await bot('Bills');
    expect(await watch({ text: 'Look', about: 'Past', run_at_iso: day(Date.now() - DAY) })).toContain('still to come');
    expect(await watch({ text: 'Look', about: 'Late', run_at_iso: day(at(5, 9)), by_iso: day(at(3, 9)) })).toContain('after the deadline');
    await watch({ text: 'Look', about: 'Moved', run_at_iso: day(at(3, 9)) });
    await watch({ text: 'Look', about: 'moved', run_at_iso: day(at(4, 9)) });
    expect(p.first!.watches).toMatchObject([{ about: 'moved', at: at(4, 9) }]);
    for (let i = 1; i < WATCH_MAX; i++) await watch({ text: 'Look', about: 'Thing ' + i, run_at_iso: day(at(3, 9)) });
    expect(await watch({ text: 'Look', about: 'One more', run_at_iso: day(at(3, 9)) })).toContain('Drop one');
  });
});
