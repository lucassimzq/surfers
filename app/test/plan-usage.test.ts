import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { askAntigravity, askClaudeCode, fromAntigravity, fromClaude, fromCodex, PlanUsageWatch, withClaudeEvent } from '../src/server/plan-usage';
import { Store } from '../src/server/store';
import { startApp } from '../src/server/main';
import { FileSecrets } from '../src/server/secrets';
import { FakeEngine, type Engine, type TurnRequest } from '../src/server/engine';
import { activeLimits, fullestWindow, groupCovers, leftLabel, limitWarning, livePct, usageState } from '../src/shared/types';
import { taskModelChoices } from '../src/server/prompts';

// Skipped on Windows for now: the stand-in agy is a shell script.
const WIN = process.platform === 'win32';

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.mjs');
const H = 3600_000;
const tmps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-usage-'));
  tmps.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('fromClaude', () => {
  const now = Date.parse('2026-11-18T12:00:00Z');
  it('reads the session, the week and per-model weeks from /usage data', () => {
    const u = fromClaude(
      {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 34.4, resets_at: '2026-11-18T14:10:00Z' },
          seven_day: { utilization: 61, resets_at: '2026-11-23T09:00:00Z' },
          seven_day_opus: { utilization: 22, resets_at: '2026-11-23T09:00:00Z' },
          seven_day_sonnet: null,
        },
      },
      undefined,
      now,
    )!;
    expect(u.session).toEqual({ pct: 34, resetsAt: Date.parse('2026-11-18T14:10:00Z') });
    expect(u.week?.pct).toBe(61);
    expect(u.models).toEqual([{ name: 'Opus', pct: 22, resetsAt: Date.parse('2026-11-23T09:00:00Z') }]);
    expect(usageState(u, now)).toBe('ok');
    // The ring shows the fuller window.
    expect(fullestWindow(u, now)?.pct).toBe(61);
  });

  it('is nothing when plan limits do not apply', () => {
    expect(fromClaude({ rate_limits_available: false, rate_limits: null }, undefined)).toBeNull();
  });

  it('counts a full window as a reached limit until it resets', () => {
    const u = fromClaude({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 100, resets_at: new Date(now + H).toISOString() } } }, undefined, now)!;
    expect(u.limitedUntil).toBe(now + H);
    expect(usageState(u, now)).toBe('limited');
    expect(usageState(u, now + 2 * H)).toBe('ok');
    expect(livePct(u.session, now + 2 * H)).toBe(0);
  });
});

describe('withClaudeEvent', () => {
  const now = 1_800_000_000_000;
  const at = Math.floor(now / 1000) + 3600;
  it("takes Claude Code's warning as is, and drops it when the status is allowed again", () => {
    const warned = withClaudeEvent(undefined, { status: 'allowed_warning', rateLimitType: 'five_hour', resetsAt: at, utilization: 0.92 }, now);
    expect(warned.session).toEqual({ pct: 92, resetsAt: at * 1000 });
    expect(usageState(warned, now)).toBe('warning');
    expect(usageState(withClaudeEvent(warned, { status: 'allowed' }, now), now)).toBe('ok');
  });

  it('is limited when rejected, unless extra usage keeps work going', () => {
    expect(withClaudeEvent(undefined, { status: 'rejected', rateLimitType: 'seven_day', resetsAt: at }, now).limitedUntil).toBe(at * 1000);
    expect(usageState(withClaudeEvent(undefined, { status: 'rejected', resetsAt: at, isUsingOverage: true }, now), now)).toBe('ok');
  });
});

describe('fromCodex', () => {
  const now = 1_800_000_000_000;
  const s = (h: number) => Math.floor((now + h * H) / 1000);
  it("reads ChatGPT's primary and secondary windows as session and week", () => {
    const u = fromCodex({ rateLimits: { limitId: 'codex', primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: s(2) }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: s(90) }, planType: 'plus' } }, now)!;
    expect(u.session).toEqual({ pct: 40, resetsAt: s(2) * 1000 });
    expect(u.week).toEqual({ pct: 12, resetsAt: s(90) * 1000 });
    expect(usageState(u, now)).toBe('ok');
  });

  it('prefers the Codex bucket, is close from 90%, and limited when Codex says so', () => {
    const close = fromCodex({ rateLimitsByLimitId: { codex: { primary: { usedPercent: 93, windowDurationMins: 300, resetsAt: s(1) } } } }, now)!;
    expect(usageState(close, now)).toBe('warning');
    const out = fromCodex({ rateLimits: { primary: { usedPercent: 97, windowDurationMins: 300, resetsAt: s(1) }, secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: s(50) }, rateLimitReachedType: 'primary' } }, now)!;
    expect(usageState(out, now)).toBe('limited');
  });

  it('is nothing without limits (an API key)', () => {
    expect(fromCodex({}, now)).toBeNull();
  });
});

describe('fromAntigravity', () => {
  const now = Date.parse('2026-11-23T11:00:00Z');
  it('reads Gemini Models as session and week, and extra model groups in models', () => {
    const u = fromAntigravity(
      {
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.7913, reset_time: '2026-11-30T09:26:04Z' },
                  { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.2698, reset_time: '2026-11-23T14:26:04Z' },
                ],
              },
              {
                name: 'Claude and GPT models',
                buckets: [
                  { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.85, reset_time: '2026-11-30T11:07:15Z' },
                  { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.6, reset_time: '2026-11-23T16:07:15Z' },
                ],
              },
              {
                name: 'Gemini 4 Argon',
                buckets: [{ id: 'gemini-argon-wtu-weekly', name: 'Gemini 4 Argon Weekly Limit', window: 'weekly', remaining_fraction: 1, reset_time: '2026-11-30T11:07:15Z' }],
              },
            ],
          },
        },
      },
      now,
    )!;
    expect(u.session).toEqual({ pct: 73, resetsAt: Date.parse('2026-11-23T14:26:04Z') });
    expect(u.week).toEqual({ pct: 21, resetsAt: Date.parse('2026-11-30T09:26:04Z') });
    expect(u.models).toEqual([
      { name: 'Claude and GPT', window: 'session', pct: 40, resetsAt: Date.parse('2026-11-23T16:07:15Z') },
      { name: 'Claude and GPT', window: 'week', pct: 15, resetsAt: Date.parse('2026-11-30T11:07:15Z') },
      { name: 'Gemini 4 Argon', window: 'week', pct: 0, resetsAt: Date.parse('2026-11-30T11:07:15Z') },
    ]);
    expect(usageState(u, now)).toBe('ok');
    expect(fullestWindow(u, now)?.pct).toBe(73);
  });

  it('warns from 90% and pauses only when the primary Gemini pool is full', () => {
    const close = fromAntigravity(
      { command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.08, reset_time: new Date(now + H).toISOString() }] }] } } },
      now,
    )!;
    expect(close.session?.pct).toBe(92);
    expect(usageState(close, now)).toBe('warning');

    const full = fromAntigravity(
      { command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0, reset_time: new Date(now + H).toISOString() }] }] } } },
      now,
    )!;
    expect(usageState(full, now)).toBe('limited');
    expect(full.limitedUntil).toBe(now + H);

    const sideFull = fromAntigravity(
      {
        command: {
          data: {
            groups: [
              { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.5, reset_time: new Date(now + 2 * H).toISOString() }] },
              { name: 'Gemini 4 Argon', buckets: [{ id: 'argon-weekly', window: 'weekly', remaining_fraction: 0, reset_time: new Date(now + 10 * H).toISOString() }] },
            ],
          },
        },
      },
      now,
    )!;
    expect(usageState(sideFull, now)).toBe('warning');
    expect(sideFull.limitedUntil).toBeUndefined();
    expect(fullestWindow(sideFull, now)?.pct).toBe(100);
  });

  it('is nothing when no groups are returned', () => {
    expect(fromAntigravity({ command: { data: { groups: [] } } }, now)).toBeNull();
    expect(fromAntigravity(null, now)).toBeNull();
  });
});

describe('askAntigravity', () => {
  const makeFakeAgy = (body: string) => {
    const dir = tmp();
    const bin = path.join(dir, 'fake-agy');
    fs.writeFileSync(bin, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
    return { bin, dir };
  };

  it.skipIf(WIN)('runs agy --print /usage --output-format json and parses the reply', async () => {
    const { bin, dir } = makeFakeAgy(`
      if (process.env.GEMINI_API_KEY) process.exit(9);
      if (process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true') process.exit(8);
      console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.4 }] }] } } }));
    `);
    const r = await askAntigravity(bin, path.join(dir, 'usage'));
    expect(fromAntigravity(r)?.session?.pct).toBe(60);
  });

  it.skipIf(WIN)('returns null when agy exits with code 2 (API key, no plan quota)', async () => {
    const { bin, dir } = makeFakeAgy('process.exit(2);');
    expect(await askAntigravity(bin, path.join(dir, 'usage'))).toBeNull();
  });

  it('rejects on unexpected failures so previous numbers stay', async () => {
    const { bin, dir } = makeFakeAgy('process.exit(1);');
    await expect(askAntigravity(bin, path.join(dir, 'usage'))).rejects.toThrow();
  });
});

describe('askClaudeCode', () => {
  it('asks Claude Code with the get_usage control request, without a prompt', async () => {
    const r = await askClaudeCode(FAKE, path.join(tmp(), 'usage'));
    expect(fromClaude(r, undefined)?.session?.pct).toBe(34);
  });
});

describe('PlanUsageWatch', () => {
  it('keeps each AI apart, and says when a limit is reached and when it resets', async () => {
    const store = new Store(tmp());
    let claudeOn = false;
    const watch = new PlanUsageWatch(store, {
      claude: async () => (claudeOn ? fromClaude({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 10, resets_at: new Date(Date.now() + H).toISOString() } } }, undefined) : null),
      codex: async () => fromCodex({ rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300 } } }),
      antigravity: async () => fromAntigravity({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.8 }] }] } } }),
    });
    const told: string[] = [];
    const bodies: string[] = [];
    watch.notify = (title, body) => (told.push(title), bodies.push(body));
    // Two jobs run on Claude; the ones on another AI, over, or waiting on you don't wait for its reset.
    const job = (id: string, more: object) => ({ id, projectId: 'p', title: id, status: 'working', ...more }) as never;
    store.data.tasks.push(job('a', { agent: 'claude' }), job('b', {}), job('c', { agent: 'codex' }), job('d', { agent: 'claude', status: 'ready' }), job('e', { agent: 'claude', question: { id: 'q' } }));
    await watch.refreshAll(true);
    expect(store.data.usage?.claude).toBeUndefined();
    expect(store.data.usage?.codex?.session?.pct).toBe(5);
    expect(store.data.usage?.antigravity?.session?.pct).toBe(20);
    claudeOn = true;
    watch.claudeEvent({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 600 });
    expect(watch.limited('claude')).toBeGreaterThan(Date.now());
    expect(watch.limited('codex')).toBeUndefined();
    await watch.refresh('claude', true);
    expect(watch.limited('claude')).toBeUndefined();
    expect(told).toEqual(['Claude ran out', 'Claude is back']);
    expect(bodies[0]).toMatch(/^2 jobs wait until .+, then carry on by themselves\.$/);
    watch.stop();
    store.close();
  });

  it('forced refresh bypasses MIN_GAP and queues a fresh check when an unforced check is already in flight', async () => {
    const store = new Store(tmp());
    let signedIn = false;
    let calls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    const watch = new PlanUsageWatch(store, {
      claude: async () => null,
      codex: async () => null,
      antigravity: async () => {
        calls++;
        if (calls === 1) await firstGate;
        if (!signedIn) return null;
        return fromAntigravity({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.7 }] }] } } });
      },
    });

    // Unforced refresh starts while disconnected, then Antigravity connects mid-flight and forces a refresh.
    const first = watch.refresh('antigravity');
    signedIn = true;
    const forced = watch.refresh('antigravity', true);
    releaseFirst();
    await Promise.all([first, forced]);

    expect(calls).toBe(2);
    expect(store.data.usage?.antigravity?.session?.pct).toBe(30);

    // Disconnecting immediately after still refreshes when forced (not blocked by MIN_GAP).
    signedIn = false;
    await watch.refresh('antigravity', true);
    expect(calls).toBe(3);
    expect(store.data.usage?.antigravity).toBeUndefined();

    watch.stop();
    store.close();
  });

  it('holds work while limited, and lets it go when the limit clears', async () => {
    const store = new Store(tmp());
    const watch = new PlanUsageWatch(store, { claude: async () => null, codex: async () => null, antigravity: async () => null });
    watch.claudeEvent({ status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 600 });
    const waits: number[] = [];
    const held = watch.hold('claude', new AbortController().signal, (u) => waits.push(u));
    await new Promise((r) => setTimeout(r, 30));
    expect(waits).toHaveLength(1);
    watch.claudeEvent({ status: 'allowed' });
    await held;
    watch.stop();
    store.close();
  });
});

/** The app on an engine that hits a Claude limit the way Claude Code reports it. */
async function appWith(engine: Engine) {
  const data = tmp();
  const app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
  const api = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return r.json();
  };
  await api('POST', '/api/accounts/claude/via', { via: 'claude-code' });
  return { app, api };
}

async function until<T>(fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

describe('work on a plan limit', () => {
  it('a task the limit cuts short waits, says why, and carries on in the same session', async () => {
    const turns: TurnRequest[] = [];
    const inner = new FakeEngine();
    let hit = false;
    const engine: Engine = {
      kind: 'fake',
      async run(req) {
        turns.push(req);
        if (req.role === 'task' && !hit) {
          hit = true;
          req.onRateLimit?.({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 1 });
          return { sessionId: 'task-1', error: "You've hit your limit" };
        }
        return inner.run(req);
      },
    };
    const { app, api } = await appWith(engine);
    try {
      const p = await api('POST', '/api/projects', { name: 'Limits' });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'Fix the bus fallback' });
      const paused = await until(async () => {
        const st = await api('GET', '/api/state');
        const t = st.tasks[0];
        return t?.line?.startsWith('Paused by your Claude limit') && t;
      });
      expect(paused.status).toBe('working');
      await until(async () => turns.filter((t) => t.role === 'task').length >= 2);
      const again = turns.filter((t) => t.role === 'task')[1];
      expect(again.sessionId).toBe('task-1');
      expect(again.prompt).toMatch(/limit has reset/);
      const done = await until(async () => {
        const t = (await api('GET', '/api/state')).tasks[0];
        return !t.busy && t;
      });
      expect(done.question?.kind).not.toBe('error');
    } finally {
      await app.close();
    }
  }, 25_000);

  it('a lead message sent while the AI is out waits with the usage limit card', async () => {
    const turns: TurnRequest[] = [];
    const inner = new FakeEngine();
    const engine: Engine = {
      kind: 'fake',
      async run(req) {
        turns.push(req);
        // The first reply goes through, and Claude Code says the limit is now reached.
        if (turns.length === 1) req.onRateLimit?.({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 3600 });
        return inner.run(req);
      },
    };
    const { app, api } = await appWith(engine);
    try {
      const p = await api('POST', '/api/projects', { name: 'Limits' });
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'hello' });
      await until(async () => turns.length === 1 && !(await api('GET', '/api/state')).projects[0].leadBusy);
      await api('POST', `/api/projects/${p.id}/messages`, { text: 'and another thing' });
      const card = await until(async () => (await api('GET', '/api/state')).messages.find((m: any) => m.blocked));
      expect(card.blocked).toMatchObject({ agent: 'claude', why: 'limit' });
      expect(card.blocked.resetAt).toBeGreaterThan(Date.now());
      expect(turns).toHaveLength(1);
      const st = await api('GET', '/api/state');
      expect(st.usage.claude.limitedUntil).toBe(card.blocked.resetAt);
    } finally {
      await app.close();
    }
  }, 20_000);
});

describe('leftLabel', () => {
  it('reads like 2h 10m', () => {
    expect(leftLabel(130 * 60_000, 0)).toBe('2h 10m');
    expect(leftLabel(25 * 60_000, 0)).toBe('25m');
    expect(leftLabel(H, 0)).toBe('1h');
  });
});

describe('limits per model group', () => {
  const now = Date.parse('2026-11-18T12:00:00Z');
  const agy = (groups: any[]) => fromAntigravity({ command: { data: { groups } } }, now)!;
  const bucket = (id: string, window: string, left: number, at = now + H) => ({ id, window, remaining_fraction: left, reset_time: new Date(at).toISOString() });

  it('Antigravity: a full Gemini pool limits Gemini models only, not Claude & GPT', () => {
    const u = agy([
      { name: 'Gemini Models', buckets: [bucket('gemini-5h', '5h', 0)] },
      { name: 'Claude & GPT Models', buckets: [bucket('claude-5h', '5h', 0.6, now + 2 * H)] },
    ]);
    expect(u.limitedUntil).toBeUndefined();
    expect(u.limits).toEqual([{ name: 'Gemini', until: now + H }]);
    expect(groupCovers('Gemini', { id: 'gemini-3-pro', label: 'Gemini 3 Pro' })).toBe(true);
    expect(groupCovers('Gemini', { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' })).toBe(false);
    expect(activeLimits(u, { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }, now)).toEqual([]);
    expect(activeLimits(u, 'gemini-3-pro', now)).toHaveLength(1);
    expect(limitWarning(u, now)).toMatch(/^Gemini models out until .*, may fail$/);
    expect(usageState(u, now)).not.toBe('limited');
  });

  it('Antigravity: the whole AI is out only when every group is full', () => {
    const u = agy([
      { name: 'Gemini Models', buckets: [bucket('gemini-5h', '5h', 0)] },
      { name: 'Claude & GPT Models', buckets: [bucket('claude-5h', '5h', 0, now + 2 * H)] },
    ]);
    expect(u.limitedUntil).toBe(now + 2 * H);
    expect(u.limits).toHaveLength(2);
  });

  it('Claude: a full Opus week limits Opus only; a full session limits the AI', () => {
    const week = { utilization: 100, resets_at: new Date(now + H).toISOString() };
    const u = fromClaude({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 10 }, seven_day_opus: week } }, undefined, now)!;
    expect(u.limitedUntil).toBeUndefined();
    expect(u.limits).toEqual([{ name: 'Opus', until: now + H }]);
    const ev = withClaudeEvent(undefined, { status: 'rejected', rateLimitType: 'seven_day_sonnet', resetsAt: Math.floor((now + H) / 1000) }, now);
    expect(ev.limitedUntil).toBeUndefined();
    expect(ev.limits).toEqual([{ name: 'Sonnet', until: now + H }]);
    expect(withClaudeEvent(ev, { status: 'allowed', rateLimitType: 'seven_day_sonnet' }, now).limits).toBeUndefined();
  });

  it('a group limit never makes the watch refuse the AI', () => {
    const store = new Store(tmp());
    const watch = new PlanUsageWatch(store, { claude: async () => null, codex: async () => null, antigravity: async () => null });
    store.data.usage = { antigravity: agy([{ name: 'Gemini Models', buckets: [bucket('gemini-5h', '5h', 0, Date.now() + H)] }, { name: 'Claude & GPT Models', buckets: [bucket('c', '5h', 0.5)] }]) };
    expect(watch.limited('antigravity')).toBeUndefined();
    expect(watch.warning('antigravity')).toMatch(/Gemini models out/);
  });
});

describe('lead model list', () => {
  it('warns about a limited AI but still lists it as available', () => {
    const models = [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }] as any;
    const text = taskModelChoices([{ agent: 'antigravity', models, warn: 'Gemini models out until 10:26 PM, may fail' }, { agent: 'grok', models: [], off: 'not connected' }]);
    expect(text).toContain('Antigravity (agent antigravity): Sonnet 5.5 (claude-sonnet-5-5) [Warning: Gemini models out until 10:26 PM, may fail.');
    expect(text).toContain("Can't take tasks now: Grok (not connected)");
  });
});
