import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { thingsOf } from '../src/server/notify';
import { handoffMessage } from '../src/server/prompts';
import type { Task } from '../src/shared/types';

/* A task passes the owner's request to the lead (hand_to_lead); the lead acts and the task's chat says what it did. */

/** The fake engine, keeping every turn. Lead and task turns can each follow a test's own script. */
class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  lead?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  task?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    const script = req.role === 'lead' ? this.lead : this.task;
    const r = script && (await script(req));
    return r || super.run(req);
  }
}

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();
const toolOf = (r: TurnRequest, name: string) => r.tools.find((x) => x.name === name)!;
const text = async (p: Promise<string | { text: string }>) => {
  const r = await p;
  return typeof r === 'string' ? r : r.text;
};

let tmp: string;
let engine: ScriptEngine;
let app: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-handoff-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new ScriptEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function repo(name: string) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# r\n');
  g(dir, 'add', '.');
  g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

/** A project with two repos and a task on the iPhone one, which the owner then asks about the Mac app. */
async function setup(kind: 'project' | 'bot' = 'project') {
  const p = app.store.project((await app.orch.createProject({ name: kind === 'bot' ? 'Helper' : 'AO', folders: [repo('mac'), repo('iphone')], ...(kind === 'bot' ? { kind: 'bot', job: 'Keep the apps working' } : {}) } as never)).id);
  let said = '';
  engine.task = async (req) => {
    if (!/Mac repo/.test(req.prompt)) return undefined;
    said = await text(toolOf(req, 'hand_to_lead').run({ request: 'Fix the Open PR card on the Mac', context: 'This task only has the iPhone repo. The card is in app/src/ui/task-cards.tsx' }));
    req.onText('That’s in the Mac repo, so I passed it to the lead.');
    return { sessionId: 's-task' };
  };
  const t = await app.orch.startTask(p, { title: 'Install on the phone', brief: 'Install the app on the phone', folders: ['iphone'] });
  await app.orch.idle();
  const leadTurns = () => engine.reqs.filter((r) => r.role === 'lead');
  const before = leadTurns().length;
  const ask = async () => {
    app.orch.sendTask(t.id, 'Also fix the Open PR card in the Mac repo');
    await app.orch.idle();
  };
  return { p, t, ask, said: () => said, handoffTurns: () => leadTurns().slice(before) };
}

const taskLines = (t: Task) => app.store.data.messages.filter((m) => m.taskId === t.id && m.role === 'system').map((m) => ({ text: m.text, handoff: m.handoff }));
const leadMsgs = (projectId: string) => app.store.data.messages.filter((m) => m.projectId === projectId && !m.taskId);

describe('hand_to_lead', { timeout: 20_000 }, () => {
  it('queues a lead turn with the request, and the lead starting a task shows in the task chat', async () => {
    const { p, t, ask, said, handoffTurns } = await setup();
    engine.lead = async (req) => {
      if (!req.prompt.includes('[from task')) return undefined;
      await toolOf(req, 'start_task').run({ title: 'Fix the Open PR card on Mac', brief: 'Fix it', folders: ['mac'] });
      req.onText('Started a task to fix the Open PR card on Mac.');
      return { sessionId: 's-lead' };
    };
    await ask();
    expect(said()).toMatch(/^Passed to AO\. Tell the owner in one line/);
    const turns = handoffTurns();
    expect(turns).toHaveLength(1);
    expect(turns[0].prompt).toContain(`[from task "Install on the phone" (${t.id})] The owner asked the task: Fix the Open PR card on the Mac. Task's note: This task only has the iPhone repo. The card is in app/src/ui/task-cards.tsx.`);
    expect(turns[0].system).toContain('A message starting with [from task …]');
    const started = app.store.data.tasks.find((x) => x.title === 'Fix the Open PR card on Mac')!;
    expect(started.folders).toEqual([path.join(tmp, 'mac')]);
    expect(taskLines(t)).toEqual([
      { text: 'Passed to AO: Fix the Open PR card on the Mac', handoff: { kind: 'passed' } },
      { text: 'AO started "Fix the Open PR card on Mac"', handoff: { kind: 'started', taskId: started.id } },
    ]);
    // The lead chat holds the lead's reply (tagged with the task) and the new task's card, not the hand-off itself.
    const lead = leadMsgs(p.id);
    expect(lead.some((m) => m.role === 'user')).toBe(false);
    expect(lead.find((m) => m.role === 'assistant')).toMatchObject({ text: 'Started a task to fix the Open PR card on Mac.', fromTask: { id: t.id, title: 'Install on the phone' } });
    expect(lead.some((m) => m.role === 'card' && m.cardTaskId === started.id)).toBe(true);
  });

  it('sends it back to the task with message_task, without an extra line', async () => {
    const { t, ask } = await setup();
    engine.lead = async (req) => {
      if (!req.prompt.includes('[from task')) return undefined;
      await toolOf(req, 'message_task').run({ task_id: t.id, text: 'The card is on the phone too; fix the phone one.' });
      req.onText('Sent it back to "Install on the phone": the card is on the phone too.');
      return { sessionId: 's-lead' };
    };
    await ask();
    expect(taskLines(t).map((x) => x.text)).toEqual(['Passed to AO: Fix the Open PR card on the Mac', 'From AO: The card is on the phone too; fix the phone one.']);
    expect(app.store.data.messages.some((m) => m.taskId === t.id && m.app?.kind === 'note' && m.text.includes('fix the phone one'))).toBe(true);
  });

  it('says "The lead replied" when the lead answers in its chat, and the reply sends no notification', async () => {
    const { p, t, ask } = await setup();
    engine.lead = async (req) => {
      if (!req.prompt.includes('[from task')) return undefined;
      req.onText('The Open PR card only shows when the branch has changes.');
      return { sessionId: 's-lead' };
    };
    await ask();
    expect(taskLines(t).at(-1)).toEqual({ text: 'AO replied', handoff: { kind: 'replied' } });
    const proj = app.store.project(p.id);
    proj.seenAt = 0;
    const things = thingsOf(app.store.data as never, new Map()).filter((x) => x.projectId === p.id && !x.taskId);
    expect(things).toEqual([]);
    // A reply that ends in a choice card still needs the owner.
    const reply = leadMsgs(p.id).find((m) => m.role === 'assistant')!;
    reply.text += '\n\n> [!CHOOSE] Which one?\n> - A\n> - B';
    expect(thingsOf(app.store.data as never, new Map()).filter((x) => x.projectId === p.id && !x.taskId).map((x) => x.kind)).toEqual(['needs']);
  });

  it('works the same in a bot, with the bot as the lead', async () => {
    const { t, ask, said } = await setup('bot');
    engine.lead = async (req) => {
      if (!req.prompt.includes('[from task')) return undefined;
      await toolOf(req, 'start_task').run({ title: 'Fix the Mac card', brief: 'Fix it', folders: ['mac'] });
      req.onText('Started a task for it.');
      return { sessionId: 's-lead' };
    };
    await ask();
    expect(said()).toMatch(/^Passed to Helper\./);
    expect(taskLines(t).map((x) => x.text)).toEqual(['Passed to Helper: Fix the Open PR card on the Mac', 'Helper started "Fix the Mac card"']);
  });

  it("doesn't let a task the lead started for a hand-off pass it straight back", async () => {
    const { p, t, ask, said } = await setup();
    engine.lead = async (req) => {
      if (!req.prompt.includes('[from task')) return undefined;
      await toolOf(req, 'start_task').run({ title: 'Fix the Mac card', brief: 'Fix the Open PR card in the Mac repo', folders: ['iphone'] });
      req.onText('Started a task for it.');
      return { sessionId: 's-lead' };
    };
    await ask();
    const started = app.store.data.tasks.find((x) => x.title === 'Fix the Mac card')!;
    expect(started.handedFrom).toBe(t.id);
    expect(said()).toMatch(/^Not passed on: the lead started this task/);
    // Its brief says "Mac repo", so the script tries to pass it on again: refused, and the lead gets no second turn.
    expect(engine.reqs.filter((r) => r.role === 'lead' && r.prompt.includes(`(${started.id})]`))).toHaveLength(0);
    expect(taskLines(started).some((x) => x.handoff)).toBe(false);
    expect(app.store.data.tasks.filter((x) => x.projectId === p.id)).toHaveLength(2);
  });

  it('tells tasks to hand things on instead of sending the owner off to start a task', async () => {
    const { t } = await setup();
    const req = engine.reqs.find((r) => r.role === 'task')!;
    expect(req.system).toContain("don't tell them to start a task or paste a brief. Call hand_to_lead");
    expect(toolOf(req, 'hand_to_lead')).toBeTruthy();
    expect(handoffMessage(t, 'What is this?', '')).toBe(`[from task "Install on the phone" (${t.id})] The owner asked the task: What is this?`);
  });
});

/*
 * The lead's AI is out of usage while a task on another AI passes a request on. It used to sit as quiet news until
 * the owner happened to write to the lead; now it waits with a card in both chats and goes by itself.
 */
describe('hand_to_lead while the lead is out of usage', { timeout: 20_000 }, () => {
  const H = 3600_000;
  /** A project on Claude, out of usage for an hour, and a task on Codex that passes the Mac ask on. */
  async function limited() {
    const p = app.store.project((await app.orch.createProject({ name: 'AO', folders: [repo('mac'), repo('iphone')] } as never)).id);
    let said = '';
    engine.task = async (req) => {
      if (!/Mac repo/.test(req.prompt)) return undefined;
      said = await text(toolOf(req, 'hand_to_lead').run({ request: 'Fix the Open PR card on the Mac' }));
      req.onText('Passed it to the lead.');
      return { sessionId: 's-task' };
    };
    engine.lead = async (req) => {
      if (!req.prompt.includes('[from task')) return undefined;
      await toolOf(req, 'start_task').run({ title: 'Fix the Mac card', brief: 'Fix it', folders: ['mac'] });
      req.onText('Started a task for it.');
      return { sessionId: 's-lead' };
    };
    const t = await app.orch.startTask(p, { title: 'Install on the phone', brief: 'Install it', folders: ['iphone'], agent: 'codex' });
    await app.orch.idle();
    const resetAt = Date.now() + H;
    app.store.data.usage = { claude: { limitedUntil: resetAt } } as never;
    app.orch.sendTask(t.id, 'Also fix the Open PR card in the Mac repo');
    await app.orch.idle();
    const handoffTurns = () => engine.reqs.filter((r) => r.role === 'lead' && r.prompt.includes('[from task'));
    const card = () => leadMsgs(p.id).find((m) => m.blocked);
    const passed = () => app.store.data.messages.find((m) => m.taskId === t.id && m.handoff?.kind === 'passed')!;
    return { p, t, resetAt, said: () => said, handoffTurns, card, passed };
  }

  it('waits with a card in the lead and in the task, tells the task why, and goes by itself at the reset', async () => {
    const { p, t, resetAt, said, handoffTurns, card, passed } = await limited();
    expect(handoffTurns()).toHaveLength(0);
    expect(said()).toMatch(/^Passed to AO, but Claude, the AI AO runs on, is out of usage until .+, so the request waits and goes by itself then\./);
    expect(card()?.blocked).toEqual({ agent: 'claude', why: 'limit', resetAt, requests: [{ taskId: t.id, title: 'Install on the phone' }] });
    expect(card()?.text).toMatch(/^Claude hit its usage limit\. The request from "Install on the phone" is saved and sends at .+ by itself/);
    expect(passed().handoff).toEqual({ kind: 'passed', wait: { agent: 'claude', why: 'limit', resetAt } });
    expect(app.store.project(p.id).heldHandoffs).toHaveLength(1);
    // Not quiet news any more: the lead's next turn won't get it as an [updates] line.
    expect(app.store.project(p.id).pending.some((x) => x.includes('[from task'))).toBe(false);

    // The limit resets: it goes by itself, as its own turn, and the task hears what the lead did.
    app.store.data.usage = { claude: {} } as never;
    await app.orch.checkWaiting();
    await app.orch.idle();
    expect(handoffTurns()).toHaveLength(1);
    expect(handoffTurns()[0].agent).toBe('claude');
    expect(card()).toBeUndefined();
    expect(passed().handoff).toEqual({ kind: 'passed' });
    expect(app.store.project(p.id).heldHandoffs).toBeUndefined();
    expect(taskLines(t).at(-1)?.text).toBe('AO started "Fix the Mac card"');
  });

  it('goes right away when the owner runs the lead on another AI', async () => {
    const { p, handoffTurns, card, passed } = await limited();
    // Codex is connected too (on the fake engine only Claude counts as set up).
    const agents = (app.orch as unknown as { agents?: { ready: (a: string) => Promise<boolean> } }).agents;
    if (agents) agents.ready = async () => true;
    await app.orch.updateProject(p.id, { agent: 'codex' });
    await app.orch.checkWaiting();
    await app.orch.idle();
    expect(handoffTurns()).toHaveLength(1);
    expect(handoffTurns()[0].agent).toBe('codex');
    expect(card()).toBeUndefined();
    expect(passed().handoff?.wait).toBeUndefined();
  });

  it('a second request waits behind the first, and both go in order', async () => {
    const { p, t, handoffTurns, card } = await limited();
    app.orch.sendTask(t.id, 'And the Mac repo README too');
    await app.orch.idle();
    expect(app.store.project(p.id).heldHandoffs).toHaveLength(2);
    expect(card()?.text).toMatch(/2 requests from tasks are saved/);
    app.store.data.usage = { claude: {} } as never;
    await app.orch.checkWaiting();
    await app.orch.idle();
    expect(handoffTurns()).toHaveLength(2);
  });

  it('a limit hit during the hand-off turn keeps the request, and Try again sends it', async () => {
    const p = app.store.project((await app.orch.createProject({ name: 'AO', folders: [repo('mac'), repo('iphone')] } as never)).id);
    engine.task = async (req) => {
      if (!/Mac repo/.test(req.prompt)) return undefined;
      await toolOf(req, 'hand_to_lead').run({ request: 'Fix the Open PR card on the Mac' });
      return { sessionId: 's-task' };
    };
    let out = true;
    engine.lead = async (req) => {
      if (!req.prompt.includes('[from task')) return undefined;
      if (out) return { error: "You've hit your usage limit · resets 3pm" };
      req.onText('Done.');
      return { sessionId: 's-lead' };
    };
    const t = await app.orch.startTask(p, { title: 'Install on the phone', brief: 'Install it', folders: ['iphone'], agent: 'codex' });
    await app.orch.idle();
    app.orch.sendTask(t.id, 'Also fix the Open PR card in the Mac repo');
    await app.orch.idle();
    const card = leadMsgs(p.id).find((m) => m.blocked)!;
    expect(card.blocked).toMatchObject({ agent: 'claude', why: 'limit', requests: [{ taskId: t.id }] });
    expect(card.blocked!.resetAt).toBeGreaterThan(Date.now());
    const line = app.store.data.messages.find((m) => m.taskId === t.id && m.handoff?.kind === 'passed')!;
    expect(line.handoff?.wait).toMatchObject({ agent: 'claude', why: 'limit' });
    out = false;
    app.orch.retryWaiting(p.id);
    await app.orch.idle();
    expect(engine.reqs.filter((r) => r.role === 'lead' && r.prompt.includes('[from task'))).toHaveLength(2);
    expect(line.handoff).toEqual({ kind: 'passed' });
    expect(taskLines(t).at(-1)?.text).toBe('AO replied');
  });
});

describe('the fake engine', { timeout: 20_000 }, () => {
  it('hands "the other repo" asks to the lead, which starts a task', async () => {
    const p = app.store.project((await app.orch.createProject({ name: 'AO', folders: [repo('mac')] } as never)).id);
    const t = await app.orch.startTask(p, { title: 'Install on the phone', brief: 'Install it' });
    await app.orch.idle();
    app.orch.sendTask(t.id, 'Fix the Open PR card in the other repo');
    await app.orch.idle();
    const lines = taskLines(t).filter((x) => x.handoff);
    expect(lines.map((x) => x.handoff?.kind)).toEqual(['passed', 'started']);
    expect(leadMsgs(p.id).find((m) => m.role === 'assistant')?.text).toBe('Started a task to fix the Open PR card.');
  });
});
