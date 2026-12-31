import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Telling } from '../src/server/telling';
import { SAY_RULE, sayNews } from '../src/server/say-words';
import { RunTracker, newRun } from '../src/server/runs';
import { noteLabel, progressLayout } from '../src/shared/progress';
import { plainStep } from '../src/shared/plain-step';
import { shimmerTitle } from '../src/shared/task-meta';
import { leadUnread } from '../src/shared/unread';
import { Orchestrator } from '../src/server/orchestrator';
import { Store } from '../src/server/store';
import { FileSecrets } from '../src/server/secrets';
import type { Engine, TurnRequest } from '../src/server/engine';
import type { Message } from '../src/shared/types';

const said = (text: string): Message => ({ id: text, projectId: 'p', role: 'assistant', text, at: Date.now() });

describe('which words show while an agent works', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const start = () => {
    const added: Message[] = [];
    const shown: string[] = [];
    const t = new Telling({ add: (text) => (added.push({ ...said(text), progress: true }), added[added.length - 1]), shown: (m) => void shown.push(m.text) }, 8000);
    return { t, shown, added };
  };

  it('the first words show once the turn is longer than a quick answer', () => {
    const { t, shown } = start();
    t.text(said('I’ll read both apps first.'));
    t.step('Read');
    vi.advanceTimersByTime(7900);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(shown).toEqual(['I’ll read both apps first.']);
  });

  it('a quick answer never gets them', () => {
    const { t, shown } = start();
    t.text(said('Looking.'));
    t.step('Read');
    vi.advanceTimersByTime(3000);
    t.end();
    vi.advanceTimersByTime(60_000);
    expect(shown).toEqual([]);
  });

  it('words that turn out to be the answer are left alone', () => {
    const { t, shown } = start();
    vi.advanceTimersByTime(20_000);
    const answer = said('All done.');
    t.text(answer);
    t.plan('', true);
    t.end();
    expect(shown).toEqual([]);
    expect(answer.progress).toBeUndefined();
  });

  it('later notes fold, but for the one as the plan moves on', () => {
    const { t, shown } = start();
    vi.advanceTimersByTime(9000);
    for (const [words, moved] of [['First the apps.', false], ['Now the pane UI.', false], ['Both read. Drawing now.', true], ['Now the next file.', false]] as const) {
      t.text(said(words));
      if (moved) t.plan('Said again with the plan', true);
      t.step('Read');
    }
    expect(shown).toEqual(['First the apps.', 'Both read. Drawing now.']);
  });

  it('an AI that writes nothing between steps speaks through its plan', () => {
    const { t, shown, added } = start();
    t.plan('I’ll read both apps first.', false);
    t.step('Read');
    vi.advanceTimersByTime(9000);
    t.plan('Both read. Drawing now.', true);
    expect(shown).toEqual(['I’ll read both apps first.', 'Both read. Drawing now.']);
    expect(added).toHaveLength(2);
  });

  it('the opening said again with the first plan shows once', () => {
    const { t, shown } = start();
    t.text(said('I’ll read both apps first.'));
    t.step('Grep');
    t.plan('I’ll go through both apps first.', false);
    vi.advanceTimersByTime(20_000);
    expect(shown).toEqual(['I’ll read both apps first.']);
  });

  it('an answer to what you wrote meanwhile shows', () => {
    const { t, shown } = start();
    t.text(said('First.'));
    t.step('Read');
    t.text(said('Yes, dark mode too.'), true);
    t.step('Edit');
    expect(shown).toEqual(['Yes, dark mode too.']);
  });

  it('a chat that only starts a task leaves it to the task', () => {
    const { t, shown } = start();
    t.text(said('I’ll start a task for that.'));
    t.step('mcp__surfers__start_task');
    t.hush();
    vi.advanceTimersByTime(20_000);
    expect(shown).toEqual([]);
  });
});

it('set_plan says whether the plan moved on, and hands over its words', async () => {
  const r = new RunTracker(newRun());
  const got: unknown[] = [];
  r.onPlan = (say, moved) => void got.push([say, moved]);
  const set = r.tool().run;
  await set({ phases: ['Look', 'Build'], current: 0, say: 'Looking first.' });
  await set({ phases: ['Look', 'Build'], current: 0 });
  await set({ phases: ['Look', 'Build'], current: 1, say: 'Building now.' });
  expect(got).toEqual([['Looking first.', false], ['', false], ['Building now.', true]]);
});

describe('in the chat', () => {
  const run = (live: boolean): Message => ({ id: 'r', projectId: 'p', role: 'run', text: '', at: 5, run: { live, startedAt: 1, phases: [{ title: 'Looked around', state: live ? 'live' : 'done', steps: ['Read a.ts'], auto: true }] } });
  const told: Message = { ...said('First the apps.'), at: 2, progress: true, told: true };
  const note: Message = { ...said('Now a.ts.'), at: 3, progress: true };

  it('shows where it was said, during and after; the others fold', () => {
    for (const live of [true, false]) {
      const l = progressLayout([told, note, run(live)], live);
      expect([...l.hidden]).toEqual(['Now a.ts.']);
      expect(l.notes.get('r')).toEqual([note]);
      expect(l.live).toBe(live ? note : undefined);
    }
  });

  it('the working line goes back to the work after it', () => expect(progressLayout([{ ...note, at: 1 }, told, run(true)], true).live).toBeUndefined());

  it('never counts as unread', () => expect(leadUnread({ id: 'p', seenAt: 0, folders: [] } as never, [told])).toBe(0));

  it('a long note gives the line its first sentence', () => {
    expect(noteLabel('Both apps are read. ' + 'Now a much longer story about what comes next and why. '.repeat(2))).toBe('Both apps are read');
    expect(noteLabel('word '.repeat(30))).toBe('');
  });
});

describe('plain step names', () => {
  it.each([
    ['Inspect exact cat-svg and job-look fur shapes on origin/main', 'Looking through the code'],
    ['read_file', 'Reading files'],
    ['use_tool', 'Using tools'],
    ['Rewrite src/ui/runs.tsx props', 'Making changes'],
    ['Check the menu on an iPhone', 'Checking the menu on an iPhone'],
    ['See how the menu test walks the screens', 'Checking how the menu test walks the screens'],
    ['Resolve the clashes and look for leftovers', 'Resolving the clashes'],
    ['Run the three browser tests', 'Running tests'],
    ['Checking other cards', 'Checking other cards'],
    ['Go to #201’s branch', 'Go to #201’s branch'],
  ])('%s: %s', (step, plain) => {
    expect(shimmerTitle(step)).toBe(plain);
    expect(plainStep(plain)).toBe(plain);
  });
});

describe('a whole turn', () => {
  /** Silent AIs and talkative ones, in a bot's own chat. */
  async function chat(agent: 'claude' | 'antigravity', drive: (r: TurnRequest) => Promise<void>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-telling-'));
    const store = new Store(path.join(dir, 'data'));
    let req!: TurnRequest;
    const engine: Engine = { kind: 'fake', run: async (r) => ((req = r), await drive(r), { sessionId: 's' }) };
    const orch = new Orchestrator(store, engine, new FileSecrets(path.join(dir, 'secrets.json')));
    orch.tellAfterMs = 30;
    const p = await orch.createProject({ name: 'Notes', folders: [], agent } as never);
    await orch.sendLead(p.id, 'Make it calmer');
    await orch.idle();
    const mine = store.data.messages.filter((m) => m.projectId === p.id);
    store.close();
    return { req, mine, p: store.data.projects.find((x) => x.id === p.id)! };
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('keeps the opening, before the run and the answer, and the sidebar shows the answer', async () => {
    const { req, mine, p } = await chat('claude', async (r) => {
      r.onText('I’ll read both apps first.');
      r.onStep('Read a.ts', 'Read');
      await wait(80);
      r.onStep('Read b.ts', 'Read');
      r.onText('Here are three directions.');
    });
    expect(mine.map((m) => [m.role, m.told || false])).toEqual([['user', false], ['assistant', true], ['run', false], ['assistant', false]]);
    expect(p.lastLine).toContain('three directions');
    expect(leadUnread({ ...p, seenAt: 0 }, mine)).toBe(1);
    expect(req.system).toContain(SAY_RULE.trim());
    expect(req.prompt).toBe('Make it calmer');
  });

  it('reminds the AIs that read the rules only once', async () => {
    const { req } = await chat('antigravity', async (r) => r.onText('51'));
    expect(req.prompt).toBe(sayNews('antigravity') + 'Make it calmer');
    expect(sayNews('claude')).toBe('');
  });
});
