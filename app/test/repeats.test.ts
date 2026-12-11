import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { REPEAT_SIMILAR, contentWords, rememberOffer, repeatNote, repeatOf, similarity, skillCovers } from '../src/shared/repeats';

const H = 3600_000;
const D = 24 * H;
const NOW = 1_800_000_000_000;

const SALES = [
  'Write the weekly sales report from the CRM export',
  "Can you do this week's sales report from the CRM export again?",
  'Please put together the weekly sales report using the CRM export',
];
const OTHER = ['Fix the login bug on Safari', 'Write release notes for version 2', 'Update the colours on the sales dashboard', 'Book a table for dinner on Friday'];

const sim = (a: string, b: string) => similarity(contentWords(a), contentWords(b));

describe('contentWords and similarity', () => {
  it('drops stop words, links and plurals so the same ask reads the same', () => {
    expect(contentWords('Please write the Weekly Sales Reports, see https://crm.example.com/x')).toEqual(['report', 'sal', 'week', 'writ']);
    expect(contentWords('thanks, ok do it')).toEqual([]);
  });

  it('rewordings of one request are alike; different requests are not', () => {
    for (const a of SALES) for (const b of SALES) expect(sim(a, b), `${a} / ${b}`).toBeGreaterThanOrEqual(REPEAT_SIMILAR);
    for (const o of OTHER) for (const s of SALES) expect(sim(o, s), `${o} / ${s}`).toBeLessThan(REPEAT_SIMILAR);
    // Sharing one or two words isn't enough.
    expect(sim('Write the sales report for March', 'Write a blog post about our sales team')).toBeLessThan(REPEAT_SIMILAR);
  });
});

describe('repeatOf', () => {
  const at = (...days: number[]) => days.map((d, i) => ({ text: SALES[i % 2], at: NOW - d * D }));

  it('finds a request like two earlier ones in the last 30 days', () => {
    const r = repeatOf(SALES[2], [...at(9, 2), ...OTHER.map((text, i) => ({ text, at: NOW - (i + 1) * D }))], [], undefined, NOW);
    expect(r?.matches.map((m) => m.text)).toEqual([SALES[0], SALES[1]]);
    expect(r?.words).toContain('sal');
  });

  it('needs two earlier ones, inside 30 days', () => {
    expect(repeatOf(SALES[2], at(3), [], undefined, NOW)).toBeNull();
    expect(repeatOf(SALES[2], at(45, 31), [], undefined, NOW)).toBeNull();
    expect(repeatOf(SALES[2], at(45, 3), [], undefined, NOW)).toBeNull();
    expect(repeatOf(SALES[2], at(29, 3), [], undefined, NOW)).not.toBeNull();
  });

  it('counts requests close together once: a resend or a quick rewording is not a repeat', () => {
    expect(repeatOf(SALES[2], [{ text: SALES[0], at: NOW - 2 * D }, { text: SALES[1], at: NOW - 2 * D + 10 * 60_000 }], [], undefined, NOW)).toBeNull();
    // The newest earlier one was minutes ago: still the same sitting.
    expect(repeatOf(SALES[2], [{ text: SALES[0], at: NOW - 2 * D }, { text: SALES[1], at: NOW - 5 * 60_000 }], [], undefined, NOW)).toBeNull();
    expect(repeatOf(SALES[2], [{ text: SALES[0], at: NOW - 2 * D }, { text: SALES[1], at: NOW - 2 * H }], [], undefined, NOW)).not.toBeNull();
  });

  it('ignores short words-only messages and different requests', () => {
    expect(repeatOf('ok thanks', [{ text: 'ok thanks', at: NOW - 3 * D }, { text: 'ok thanks', at: NOW - 2 * D }], [], undefined, NOW)).toBeNull();
    expect(repeatOf(OTHER[0], at(9, 2), [], undefined, NOW)).toBeNull();
  });

  it('stays quiet when a skill already covers it', () => {
    const covering = { slug: 'weekly-sales-report', title: 'Weekly sales report', summary: 'Build the weekly sales report from the CRM export' };
    const unrelated = { slug: 'pr-review', title: 'PR review checklist', summary: 'How to review a pull request' };
    expect(skillCovers(contentWords(SALES[2]), [covering])).toBe(true);
    expect(skillCovers(contentWords(SALES[2]), [unrelated])).toBe(false);
    expect(repeatOf(SALES[2], at(9, 2), [unrelated, covering], undefined, NOW)).toBeNull();
    expect(repeatOf(SALES[2], at(9, 2), [unrelated], undefined, NOW)).not.toBeNull();
  });

  it('points a kind of request out once', () => {
    const r = repeatOf(SALES[2], at(9, 2), [], undefined, NOW)!;
    const offers = rememberOffer(undefined, r.words);
    expect(repeatOf(SALES[2], at(9, 2), [], offers, NOW)).toBeNull();
    expect(repeatOf(SALES[0], at(9, 2), [], offers, NOW)).toBeNull();
    // Another kind of request still counts.
    const bugs = ['Triage the new GitHub issues and label them', 'Go through new GitHub issues and label each one'].map((text, i) => ({ text, at: NOW - (5 - i) * D }));
    expect(repeatOf('Triage new GitHub issues and add labels', bugs, [], offers, NOW)).not.toBeNull();
    // Kept short.
    let many: string[] | undefined;
    for (let i = 0; i < 30; i++) many = rememberOffer(many, ['w' + i, 'x', 'y']);
    expect(many).toHaveLength(20);
    expect(many!.at(-1)).toBe('w29 x y');
  });

  it('writes a note that asks for a choice card once', () => {
    const note = repeatNote(repeatOf(SALES[2], at(9, 2), [], undefined, NOW)!);
    expect(note).toMatch(/^\[from the app\] The owner asked for this kind of thing 2 times/);
    expect(note).toContain('[!CHOOSE]');
    expect(note).toContain('save_skill');
    expect(note).toContain(SALES[0]);
  });
});

// ---------- the lead is told once ----------

class ControlledEngine extends FakeEngine {
  leadPrompts: string[] = [];
  async run(req: TurnRequest): Promise<TurnResult> {
    if (req.role === 'lead') {
      this.leadPrompts.push(req.prompt);
      req.onText('On it.');
      return { sessionId: 's' };
    }
    return super.run(req);
  }
}

let tmp: string;
let engine: ControlledEngine;
let app: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-repeats-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new ControlledEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('offering a skill for repeated requests', { timeout: 30_000 }, () => {
  it("tells the lead once, after the owner's words, and remembers it on the crew member", async () => {
    const p = await app.orch.createProject({ name: 'Ops' });
    const other = await app.orch.createProject({ name: 'Other' });
    const now = Date.now();
    // Two earlier asks to Ops, days apart, and one to another crew member that doesn't count.
    app.store.data.messages.push(
      { id: 'm1', projectId: p.id, role: 'user', text: SALES[0], at: now - 9 * D },
      { id: 'm2', projectId: p.id, role: 'user', text: SALES[1], at: now - 2 * D },
      { id: 'm3', projectId: other.id, role: 'user', text: SALES[0], at: now - 3 * D },
    );
    app.orch.sendLead(other.id, SALES[2]);
    await app.orch.idle();
    expect(engine.leadPrompts.at(-1)).not.toContain('[from the app]');

    app.orch.sendLead(p.id, SALES[2]);
    await app.orch.idle();
    const told = engine.leadPrompts.at(-1)!;
    expect(told.startsWith(SALES[2])).toBe(true);
    expect(told).toContain('[from the app] The owner asked for this kind of thing 2 times');
    expect(told).toContain('[!CHOOSE]');
    expect(app.store.project(p.id).skillOffers).toHaveLength(1);
    // The owner's message in the chat is only their words.
    expect(app.store.data.messages.filter((m) => m.projectId === p.id && m.role === 'user').at(-1)?.text).toBe(SALES[2]);

    // The same kind of request later: not again (it's kept on the crew member, so a restart doesn't ask again either).
    app.orch.sendLead(p.id, 'Write up the weekly sales report from the CRM export, like last time');
    await app.orch.idle();
    expect(engine.leadPrompts.at(-1)).not.toContain('[from the app]');
    expect(app.store.project(p.id).skillOffers).toHaveLength(1);
  });

  it('says nothing when a saved skill covers it', async () => {
    const p = await app.orch.createProject({ name: 'Ops' });
    const now = Date.now();
    app.store.data.messages.push({ id: 'm1', projectId: p.id, role: 'user', text: SALES[0], at: now - 9 * D }, { id: 'm2', projectId: p.id, role: 'user', text: SALES[1], at: now - 2 * D });
    app.orch.skills.create(p.id, { slug: 'weekly-sales-report', title: 'Weekly sales report', summary: 'Build the weekly sales report from the CRM export', body: '1. Export. 2. Sum.' });
    app.orch.sendLead(p.id, SALES[2]);
    await app.orch.idle();
    expect(engine.leadPrompts.at(-1)).not.toContain('[from the app]');
    expect(app.store.project(p.id).skillOffers).toBeUndefined();
  });
});
