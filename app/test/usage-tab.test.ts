// Settings, Usage: the plan cards' windows, the pace line and warnings (shared/usage-view.ts), and where the
// last days' tokens went (server/usage-ledger.ts, shared/usage-spend.ts, GET /api/usage/spend).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, Project, Task } from '../src/shared/types';
import { cardState, metersOf, runsOutAt, usageAlerts } from '../src/shared/usage-view';
import { localDay, usageSpend } from '../src/shared/usage-spend';
import { KEEP_DAYS, UsageLedger } from '../src/server/usage-ledger';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 9, 12);

describe('plan cards', () => {
  it('names each window, and Antigravity by its groups', () => {
    const claude = metersOf({ session: { pct: 62, resetsAt: NOW + 2 * H }, week: { pct: 71, resetsAt: NOW + 60 * H }, models: [{ name: 'Opus', pct: 88, resetsAt: NOW + 60 * H }] }, 'claude', NOW);
    expect(claude.map((m) => m.name)).toEqual(['5-hour session', 'This week · all models', 'This week · Opus']);
    const agy = metersOf({ session: { pct: 40 }, week: { pct: 22 }, models: [{ name: 'Claude & GPT', window: 'session', pct: 100 }] }, 'antigravity', NOW);
    expect(agy.map((m) => m.name)).toEqual(['Gemini models · 5 hours', 'This week · Gemini models', 'Claude & GPT · 5 hours']);
  });

  it('counts a window that already reset as unused', () => {
    expect(metersOf({ session: { pct: 80, resetsAt: NOW - 1 } }, 'claude', NOW)[0]).toMatchObject({ pct: 0, resetsAt: undefined });
  });

  it('says when a window runs out at the pace so far, only when that is before it resets', () => {
    // 4 of the 7 days gone (resets in 3), at 80%: 20% left at 20% a day runs out in a day.
    const at = runsOutAt({ name: 'This week · Opus', pct: 80, resetsAt: NOW + 72 * H, len: 168 * H }, NOW);
    expect(at).toBe(NOW + 24 * H);
    // On track to stay under: no line.
    expect(runsOutAt({ name: 'w', pct: 40, resetsAt: NOW + 72 * H, len: 168 * H }, NOW)).toBeUndefined();
    // Too early in the window, or barely used: no line.
    expect(runsOutAt({ name: 's', pct: 60, resetsAt: NOW + 4.8 * H, len: 5 * H }, NOW)).toBeUndefined();
    expect(runsOutAt({ name: 's', pct: 20, resetsAt: NOW + 1 * H, len: 5 * H }, NOW)).toBeUndefined();
  });

  it('marks a card at limit, close or fine', () => {
    expect(cardState({ session: { pct: 30 } }, 'claude', NOW)).toBe('ok');
    expect(cardState({ session: { pct: 92 } }, 'codex', NOW)).toBe('close');
    expect(cardState({ session: { pct: 30 }, warnUntil: NOW + H }, 'claude', NOW)).toBe('close');
    expect(cardState({ session: { pct: 30 }, limits: [{ name: 'Claude & GPT', until: NOW + H }] }, 'antigravity', NOW)).toBe('limit');
    expect(cardState({ session: { pct: 100 }, limitedUntil: NOW + H }, 'claude', NOW)).toBe('limit');
  });
});

describe('OpenRouter’s credit', () => {
  it('fills up against the key’s own limit, warns when close, and says when it is used up', () => {
    const at = (used: number, limit?: number) => ({ credit: { used, ...(limit ? { limit, left: limit - used } : {}) } });
    expect(metersOf(at(4, 20), 'openrouter', NOW)).toMatchObject([{ name: 'Credit', pct: 20 }]);
    expect(metersOf(at(4), 'openrouter', NOW)).toEqual([]);
    expect([cardState(at(4, 20), 'openrouter', NOW), cardState(at(19, 20), 'openrouter', NOW), cardState(at(20, 20), 'openrouter', NOW)]).toEqual(['ok', 'close', 'limit']);
    expect(usageAlerts({ openrouter: at(19, 20) }, NOW)).toMatchObject([{ tone: 'close', what: 'OpenRouter · Credit', line: 'is at 95%.' }]);
    expect(usageAlerts({ openrouter: at(20, 20) }, NOW)).toMatchObject([{ tone: 'limit', what: 'OpenRouter' }]);
    expect(usageAlerts({ openrouter: at(400) }, NOW)).toEqual([]);
  });
});

describe('warnings', () => {
  it('puts limits first, then windows at 90% or more', () => {
    const alerts = usageAlerts(
      {
        claude: { session: { pct: 40 }, models: [{ name: 'Opus', pct: 91, resetsAt: NOW + 50 * H }] },
        antigravity: { session: { pct: 40 }, models: [{ name: 'Claude & GPT', window: 'session', pct: 100, resetsAt: NOW + 2 * H }], limits: [{ name: 'Claude & GPT', until: NOW + 2 * H }] },
        codex: { session: { pct: 20 }, week: { pct: 30 } },
      },
      NOW,
    );
    expect(alerts.map((a) => [a.tone, a.what])).toEqual([
      ['limit', 'Antigravity · Claude & GPT'],
      ['close', 'Claude · This week · Opus'],
    ]);
    expect(alerts[0].line).toMatch(/Other models on Antigravity still run/);
  });

  it('a whole AI at its limit is one warning', () => {
    const alerts = usageAlerts({ claude: { session: { pct: 100, resetsAt: NOW + H }, week: { pct: 95 }, limitedUntil: NOW + H } }, NOW);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ tone: 'limit', what: 'Claude', until: NOW + H });
  });

  it('Claude’s own warning marks its fullest window even under 90%', () => {
    const alerts = usageAlerts({ claude: { session: { pct: 70 }, week: { pct: 50 }, warnUntil: NOW + H } }, NOW);
    expect(alerts.map((a) => a.what)).toEqual(['Claude · 5-hour session']);
  });
});

describe('where it went', () => {
  const tok = (n: number, cost?: number) => ({ input: n, cacheWrite: 0, cacheRead: 0, output: 0, ...(cost ? { cost } : {}) });
  const projects = [{ id: 'p1', name: 'Surfers Dev' }, { id: 'p2', name: 'Acme Shop' }] as Project[];
  const tasks = [{ id: 't1', projectId: 'p1', title: 'Usage tab' }] as Task[];
  const dirs: string[] = [];
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-ledger-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('sums the last 7 local days by AI, crew member and task, biggest first', () => {
    const log = new UsageLedger(tmp(), [], NOW);
    log.add(NOW - H, 'claude', 'p1', undefined, tok(1000, 0.5));
    log.add(NOW - 2 * H, 'claude', 'p1', 't1', tok(3000, 1));
    log.add(NOW - 3 * H, 'codex', 'p2', undefined, tok(2500));
    log.add(NOW - 8 * 24 * H, 'claude', 'p2', undefined, tok(99_000));
    const s = usageSpend(log.rows(), { projects, tasks, groups: [] }, 7, NOW);
    expect(s.total.input).toBe(6500);
    expect(s.total.cost).toBe(1.5);
    expect(s.byAgent.claude?.input).toBe(4000);
    expect(s.byAgent.codex?.input).toBe(2500);
    expect(s.crew.map((r) => [r.name, r.tokens.input])).toEqual([['Surfers Dev', 4000], ['Acme Shop', 2500]]);
    expect(s.crew[1].byAgent).toEqual({ codex: 2500 });
    expect(s.tasks).toEqual([expect.objectContaining({ id: 't1', name: 'Usage tab', crew: 'Surfers Dev' })]);
  });

  it('adds turns on the same day into one row, and keeps them across a restart', () => {
    const dir = tmp();
    const log = new UsageLedger(dir, [], NOW);
    log.add(NOW, 'claude', 'p1', 't1', tok(10, 0.1));
    log.add(NOW + 60_000, 'claude', 'p1', 't1', tok(5, 0.05));
    log.add(NOW, 'claude', 'p1', 't1', tok(0));
    expect(log.rows()).toHaveLength(1);
    log.save();
    const again = new UsageLedger(dir, [], NOW);
    expect(again.rows()).toEqual([expect.objectContaining({ day: localDay(NOW), agent: 'claude', chat: 'p1', taskId: 't1', tokens: expect.objectContaining({ input: 15 }) })]);
  });

  it('starts from the runs still in the chats, as Claude, the first time only', () => {
    const run = (id: string, at: number, tokens?: ReturnType<typeof tok>, taskId?: string): Message => ({ id, projectId: 'p1', role: 'run', text: '', at, ...(taskId ? { taskId } : {}), run: { phases: [], live: false, startedAt: at, ...(tokens ? { tokens } : {}) } });
    const dir = tmp();
    const first = new UsageLedger(dir, [run('a', NOW - H, tok(40), 't1'), run('b', NOW - H)], NOW);
    expect(first.rows()).toEqual([expect.objectContaining({ agent: 'claude', chat: 'p1', taskId: 't1' })]);
    const later = new UsageLedger(dir, [run('c', NOW, tok(999))], NOW);
    expect(later.rows().map((r) => r.tokens.input)).toEqual([40]);
  });

  it('drops days older than it keeps', () => {
    const dir = tmp();
    const log = new UsageLedger(dir, [], NOW);
    log.add(NOW - (KEEP_DAYS + 2) * 24 * H, 'claude', 'p1', undefined, tok(1));
    log.add(NOW, 'claude', 'p1', undefined, tok(1));
    log.save();
    expect(new UsageLedger(dir, [], NOW).rows()).toHaveLength(1);
  });
});
