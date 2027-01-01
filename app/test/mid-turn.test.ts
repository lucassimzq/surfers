import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { AcpEngine } from '../src/server/acp-engine';
import { CliEngine } from '../src/server/cli-engine';
import { CodexEngine } from '../src/server/codex-engine';
import type { Engine, LiveTurn, MovedCommand, MovedEnd, TurnRequest } from '../src/server/engine';
import { TurnToolServer } from '../src/server/turn-tools';
import { commandLabel, runsEverything } from '../src/server/long-commands';
import { waitLine } from '../src/shared/live';

const WIN = process.platform === 'win32';
const LIVE = path.join(__dirname, 'fixtures', 'fake-live.mjs');
const tt = new TurnToolServer();
const srv = http.createServer((req, res) => void (tt.handle(req, res, new URL(req.url!, 'http://x').pathname) || res.writeHead(404).end()));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mid-'));
beforeAll(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  tt.base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A turn that runs a command for 1.2 seconds, and what it told the app, with times. */
function turn(engine: Engine, over: Partial<TurnRequest> = {}) {
  const t0 = Date.now();
  const texts: { text: string; at: number }[] = [];
  const heard: string[] = [];
  const moved: MovedCommand[] = [];
  const ends: MovedEnd[] = [];
  let live: LiveTurn | undefined;
  let step!: () => void;
  const running = new Promise<void>((r) => (step = r));
  const abort = new AbortController();
  const log = path.join(tmp, Math.random().toString(36).slice(2));
  const done = engine.run({
    role: 'task', prompt: 'Run the tests', cwd: __dirname, extraDirs: [], writeRoots: [__dirname], model: '', effort: 'high', system: 'Be brief.', tools: [],
    env: { FAKE_LIVE_LOG: log },
    canUseTool: async () => ({ allow: true }),
    onText: (text) => void texts.push({ text, at: Date.now() - t0 }),
    onStep: () => step(),
    onLive: (l) => (live = l),
    onHeard: (id) => heard.push(id),
    onMoved: (c) => moved.push(c),
    onMovedEnd: (_id, e) => ends.push(e),
    signal: abort.signal,
    ...over,
  });
  return { done, running, texts, heard, moved, ends, abort, live: () => live, sent: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), said: () => texts.map((x) => x.text).join(' ') };
}

const engines: Record<string, () => Engine> = {
  claude: () => new CliEngine(tt, async () => LIVE, undefined, { max: 2, idleMs: 5000 }),
  codex: () => new CodexEngine({ codexPath: () => LIVE, home: path.join(tmp, 'codex') } as any, tt),
  grok: () => new AcpEngine({ agent: 'grok', find: async () => LIVE, dataDir: tmp, signedIn: async () => true }, tt, undefined, { max: 2, idleMs: 5000 }),
  antigravity: () => new AcpEngine({ agent: 'antigravity', find: async () => LIVE, dataDir: tmp, signedIn: async () => true }, tt, undefined, { max: 2, idleMs: 5000 }),
};

describe.skipIf(WIN)('a message to a turn that is in a long command', { timeout: 20_000 }, () => {
  for (const [name, make] of Object.entries(engines)) {
    it.concurrent(`${name}: is answered while the command goes on, and the turn lasts until its result is told`, async () => {
      const engine = make();
      const t = turn(engine, { env: { FAKE_COMMAND_MS: '2600' } });
      await t.running;
      expect(await t.live()!.say({ id: 'm1', text: 'What does it cover?' })).toBe(true);
      const res = await t.done;
      expect(res.error).toBeUndefined();
      const answer = t.texts.find((x) => x.text.includes('Answer: What does it cover?'))!;
      const last = t.texts.at(-1)!;
      expect(answer).toBeTruthy();
      expect(t.heard).toEqual(['m1']);
      expect(t.moved.map((c) => commandLabel(c.command))).toEqual(['npm test']);
      expect(t.ends).toEqual([expect.objectContaining({ exitCode: 0 })]);
      // The answer came while it ran, and the last word after it ended.
      expect(last.at - answer.at).toBeGreaterThan(500);
      expect(last.text).toMatch(/tests passed|real result/);
      expect(t.live()).toBeUndefined();
      (engine as { close?(): void }).close?.();
      (engine as { renew?(): void }).renew?.();
    });
  }

  it.concurrent('claude: the message waits until Claude Code has started the command, then moves it', async () => {
    const engine = engines.claude();
    const t = turn(engine);
    await t.running;
    // Before task_started, which the stand-in sends 150 ms after the call.
    await t.live()!.say({ id: 'm1', text: 'Early' });
    await t.done;
    expect(t.moved).toHaveLength(1);
    expect(t.sent()).toContain('background_tasks');
    (engine as CliEngine).close();
  });

  it.concurrent('claude: a quiet word from the app waits for the command instead of moving it', async () => {
    const engine = engines.claude();
    const t = turn(engine);
    await t.running;
    await t.live()!.say({ id: 'm1', text: 'Reminder', quiet: true });
    await t.done;
    expect(t.moved).toHaveLength(0);
    expect(t.sent()).not.toContain('background_tasks');
    expect(t.heard).toEqual(['m1']);
    (engine as CliEngine).close();
  });

  it.concurrent('claude: with nobody writing, the command is left alone and the turn ends as before', async () => {
    const engine = engines.claude();
    const t = turn(engine);
    await t.done;
    expect(t.moved).toHaveLength(0);
    expect(t.sent()).not.toContain('background_tasks');
    expect(t.said()).toBe('The tests passed.');
    (engine as CliEngine).close();
  });

  for (const name of ['claude', 'codex', 'grok']) {
    it.concurrent(`${name}: a command that moved aside can be stopped by itself`, async () => {
      const engine = engines[name]();
      const t = turn(engine, { env: { FAKE_COMMAND_MS: '8000' } });
      await t.running;
      await t.live()!.say({ id: 'm1', text: 'Hi' });
      for (let i = 0; i < 100 && !t.moved.length; i++) await new Promise((r) => setTimeout(r, 20));
      const from = Date.now();
      t.moved[0].stop!();
      for (let i = 0; i < 100 && !t.ends.length; i++) await new Promise((r) => setTimeout(r, 20));
      expect(Date.now() - from).toBeLessThan(2000);
      expect(t.ends[0].exitCode).not.toBe(0);
      t.abort.abort();
      await t.done;
      (engine as { close?(): void }).close?.();
      (engine as { renew?(): void }).renew?.();
    });
  }

  it.concurrent('grok: a version without its own calls leaves the message for the next turn, and the command alone', async () => {
    const engine = engines.grok();
    const t = turn(engine, { env: { FAKE_NO_ASIDE: '1' } });
    await t.running;
    expect(await t.live()!.say({ id: 'm1', text: 'Hi' })).toBe(false);
    expect((await t.done).error).toBeUndefined();
    expect(t.said()).toBe('The tests passed.');
    expect(t.moved).toHaveLength(0);
    (engine as AcpEngine).renew();
  });
});

describe('long commands', () => {
  it('knows a whole suite from one file', () => {
    for (const c of ['npm test', 'cd app && npm test 2>&1 | tail -20', 'npx vitest run', 'make check', 'make -C surfers check', 'cd /x/y && make ios-check', 'npm run e2e', 'CI=1 pytest', 'go test ./...', 'cargo test --release', 'xcodebuild -scheme App test']) expect(runsEverything(c), c).toBe(true);
    for (const c of ['npx vitest run test/a.test.ts', 'npm test -- test/a.test.ts', 'npm run typecheck', 'npm ci', 'pytest tests/test_a.py', 'git log', 'grep -n "npm test" README.md', 'xcodebuild test -only-testing:A/B', 'echo make check']) expect(runsEverything(c), c).toBe(false);
  });
  it('names a command by what it runs', () => {
    expect(commandLabel('cd "/a b/c" && npm test 2>&1 | tail -5')).toBe('npm test');
    expect(commandLabel("/bin/zsh -lc 'make check'")).toBe('make check');
  });
});

describe('the line under a message that waits', () => {
  it('says why, only once it has waited a little, and that it was read when no answer comes', () => {
    const at = 1000;
    expect(waitLine({ midTurn: 'sent', at }, 'Claude', 'claude', at + 1000)).toBe('');
    expect(waitLine({ midTurn: 'sent', at }, 'Claude', 'claude', at + 4000)).toBe('Claude reads this after its current step');
    expect(waitLine({ midTurn: 'sent', at }, 'Antigravity', 'antigravity', at + 4000)).toContain('about 10s');
    expect(waitLine({ midTurn: 'held', at }, 'Grok', 'grok', at + 4000)).toContain('when it finishes');
    expect(waitLine({ midTurn: 'read', at }, 'Claude', 'claude', at + 14_000)).toBe('');
    expect(waitLine({ midTurn: 'read', at }, 'Claude', 'claude', at + 15_000)).toBe('Claude has read this, no answer yet');
    expect(waitLine({ at }, 'Claude', 'claude', at + 60000)).toBe('');
  });
});
