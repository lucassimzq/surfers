import { describe, it, expect, vi, afterEach } from 'vitest';
import { CheckIns, checkInPrompt, isCheckIn, nativeBackground } from '../src/server/bg-checkins';

/* Check-ins on Claude's own background work: what counts, and the 5-tries-5-minutes-apart schedule. */

afterEach(() => vi.useRealTimers());

describe('background check-ins', () => {
  it('spots tool calls that leave Claude\'s own background work running', () => {
    expect(nativeBackground('Bash', { command: 'npm test', run_in_background: true, description: 'Run the tests' })).toBe('Run the tests');
    expect(nativeBackground('Bash', { command: 'npm test\nmore' , run_in_background: true })).toBe('npm test');
    expect(nativeBackground('Bash', { command: 'npm test' })).toBeUndefined();
    // Subagents run in the background unless told not to.
    expect(nativeBackground('Agent', { description: 'Review the diff', prompt: 'x' })).toBe('Review the diff');
    expect(nativeBackground('Agent', { description: 'Look it up', run_in_background: false })).toBeUndefined();
    expect(nativeBackground('Monitor', { description: 'Watch the build' })).toBe('Watch the build');
    expect(nativeBackground('Read', { file_path: '/x' })).toBeUndefined();
  });

  it('writes a check-in prompt the app can recognise', () => {
    const p = checkInPrompt(['Run the tests'], 2, 5);
    expect(isCheckIn(p)).toBe(true);
    expect(p).toContain('2 of 5');
    expect(p).toContain('"Run the tests"');
    expect(p).toContain('run_background');
    expect(isCheckIn('Please run the tests')).toBe(false);
  });

  it('checks every 5 minutes, at most 5 times, and stops when cancelled', () => {
    vi.useFakeTimers();
    const due: [string, number, string[]][] = [];
    const c = new CheckIns((id, n, labels) => due.push([id, n, labels]));
    expect(c.schedule('t1', ['tests'])).toBe(1);
    vi.advanceTimersByTime(4 * 60_000);
    expect(due).toHaveLength(0);
    vi.advanceTimersByTime(60_000);
    expect(due).toEqual([['t1', 1, ['tests']]]);
    for (let n = 2; n <= 5; n++) {
      expect(c.schedule('t1', n === 2 ? ['build'] : [])).toBe(n);
      vi.advanceTimersByTime(5 * 60_000);
    }
    expect(due.map((d) => d[1])).toEqual([1, 2, 3, 4, 5]);
    expect(due[4][2]).toEqual(['tests', 'build']);
    // Every try used up: no sixth one, and the task isn't checking any more.
    expect(c.schedule('t1')).toBeUndefined();
    expect(c.active('t1')).toBe(false);

    c.schedule('t2');
    c.cancel('t2');
    vi.advanceTimersByTime(10 * 60_000);
    expect(due.some((d) => d[0] === 't2')).toBe(false);
    // After a cancel (you wrote), counting starts over.
    expect(c.schedule('t2')).toBe(1);
    c.cancelAll();
  });
});

/* In the app: a bot in a group thread leaves a background command running and ends its turn. */
describe('background check-ins in a group thread', { timeout: 20_000 }, () => {
  it('wakes the bot to check, posts each reply in the thread, and stops once it finishes', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { startApp } = await import('../src/server/main');
    const { FakeEngine } = await import('../src/server/engine');
    const { FileSecrets } = await import('../src/server/secrets');
    type Req = import('../src/server/engine').TurnRequest;

    const prompts: string[] = [];
    class Bg extends FakeEngine {
      async run(req: Req) {
        if (req.role !== 'task') return super.run(req);
        prompts.push(req.prompt);
        if (prompts.length === 1) {
          req.onToolUse?.('Bash', { command: 'npm test', run_in_background: true, description: 'Run the tests' });
          req.onText('Started the tests in the background.');
        } else if (prompts.length === 2) {
          req.onText('Still running.');
        } else {
          req.onText('All 42 tests passed.');
          await req.tools.find((x) => x.name === 'finish')!.run({ summary: 'All 42 tests passed.' });
        }
        return { sessionId: 's1' };
      }
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-checkin-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    process.env.AO_CHECK_IN_MS = '80';
    const app = await startApp({ dataDir: data, port: 0, engine: new Bg(), secrets: new FileSecrets(data), token: 'tok', noMcpCheck: true });
    try {
      const dev = await app.orch.createProject({ name: 'Surfers dev', job: 'Build the apps' });
      const social = await app.orch.createProject({ name: 'Surfers social', job: 'Post on X' });
      const g = app.orch.createGroup({ name: 'Surfers team', members: [dev.id, social.id] });
      const th = app.orch.postInGroup(g.id, '@Surfers dev run the tests');
      for (let i = 0; i < 80 && prompts.length < 3; i++) await new Promise((r) => setTimeout(r, 25));
      for (let i = 0; i < 6; i++) {
        await app.orch.idle();
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(prompts).toHaveLength(3);
      expect(isCheckIn(prompts[1])).toBe(true);
      expect(prompts[1]).toContain('1 of 5');
      expect(prompts[2]).toContain('2 of 5');
      const t = app.store.data.tasks.find((x) => x.threadId === th.id)!;
      expect(t.status).not.toBe('working');
      expect(app.orch.checkIns.active(t.id)).toBe(false);
      const replies = app.store.data.messages.filter((m) => m.threadId === th.id && m.botId === dev.id && m.role === 'assistant').map((m) => m.text);
      expect(replies).toEqual(['Started the tests in the background.', 'Still running.', 'All 42 tests passed.']);
      // No more check-ins after it finished.
      await new Promise((r) => setTimeout(r, 250));
      expect(prompts).toHaveLength(3);
    } finally {
      delete process.env.AO_CHECK_IN_MS;
      await app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
