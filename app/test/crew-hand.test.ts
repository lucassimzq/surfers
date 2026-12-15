import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { leadUnread } from '../src/shared/unread';
import type { Message, Project } from '../src/shared/types';

/* Crew hand-offs: a bot hands real work to another bot (hand_to_crew), with the owner's OK, and gets the result back. */

class ScriptEngine extends FakeEngine {
  reqs: TurnRequest[] = [];
  script?: (req: TurnRequest) => Promise<TurnResult | undefined>;
  async run(req: TurnRequest): Promise<TurnResult> {
    this.reqs.push(req);
    return (await this.script?.(req)) || super.run(req);
  }
}

let tmp: string;
let engine: ScriptEngine;
let app: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-hand-'));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  engine = new ScriptEngine();
  app = await startApp({ dataDir: data, port: 0, engine, secrets: new FileSecrets(data), token: 'tok' });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await app.orch.idle();
    await new Promise((r) => setTimeout(r, 30));
  }
};
const tool = (req: TurnRequest, name: string) => req.tools.find((t) => t.name === name)!;
const run = async (req: TurnRequest, name: string, a: object) => String(await tool(req, name).run(a as never));
const talks = (projectId: string, taskId?: string) => app.store.data.messages.filter((m) => m.role === 'talk' && m.projectId === projectId && (m.taskId || undefined) === taskId);
const handTurns = () => engine.reqs.filter((r) => r.role === 'lead' && r.prompt.startsWith('[work from'));
const backTurns = () => engine.reqs.filter((r) => r.role === 'lead' && r.prompt.startsWith('[from the app]'));

async function crew(): Promise<{ jobs: Project; apply: Project }> {
  const jobs = await app.orch.createProject({ name: 'Job Searcher', job: 'Find jobs for the owner' });
  const apply = await app.orch.createProject({ name: 'Job Applier', job: 'Apply to jobs with the resume' });
  return { jobs, apply };
}

describe('crew hand-offs', { timeout: 30_000 }, () => {
  it('asks the owner first, then the other lead works on it and its reply goes back to the asker', async () => {
    const { jobs, apply } = await crew();
    let said = '';
    engine.script = async (req) => {
      if (req.role !== 'lead') return undefined;
      if (req.prompt === 'Find me iOS jobs') {
        said = await run(req, 'hand_to_crew', { bot: 'Job Applier', request: 'Apply to these 2 jobs: Acme iOS, Beta iOS' });
        req.onText('Found 2 jobs. I asked to hand them to Job Applier.');
        return { sessionId: 's1' };
      }
      if (req.prompt.startsWith('[work from')) {
        req.onText('Applied to both: Acme iOS and Beta iOS.');
        return { sessionId: 's2' };
      }
      return undefined;
    };
    app.orch.sendLead(jobs.id, 'Find me iOS jobs');
    await settle();
    // The tool is there, described against ask_crew; the crew rules say when to use it.
    const first = engine.reqs.find((r) => r.prompt === 'Find me iOS jobs')!;
    expect(tool(first, 'hand_to_crew').description).toMatch(/use ask_crew for those/);
    expect(first.system).toContain('call hand_to_crew instead of telling the owner to pass it on');
    expect(said).toMatch(/^The owner sees a card asking their OK to hand this to Job Applier/);
    const [card] = talks(jobs.id);
    expect(card.talk).toMatchObject({ kind: 'hand', side: 'asker', state: 'waiting', toName: 'Job Applier', chain: [jobs.id] });
    // Nothing went yet: no card in the other chat, no turn.
    expect(talks(apply.id)).toHaveLength(0);
    expect(handTurns()).toHaveLength(0);

    app.orch.answerHand(card.id, true);
    await settle();
    expect(handTurns()).toHaveLength(1);
    expect(handTurns()[0].prompt).toContain('Apply to these 2 jobs: Acme iOS, Beta iOS');
    expect(handTurns()[0].system).toContain('Your crew (');
    const [theirs] = talks(apply.id);
    expect(theirs.talk).toMatchObject({ kind: 'hand', side: 'asked', state: 'done', fromName: 'Job Searcher', id: card.talk!.id });
    expect(card.talk).toMatchObject({ state: 'done', answer: 'Applied to both: Acme iOS and Beta iOS.' });
    // The card is quiet in the other chat: only its lead's own reply counts.
    expect(leadUnread({ ...app.store.project(apply.id), seenAt: 0 }, app.store.data.messages.filter((m) => m.role === 'talk'))).toBe(0);
    // The asker hears the result in a turn of its own and carries on.
    expect(backTurns()).toHaveLength(1);
    expect(backTurns()[0].prompt).toMatch(/^\[from the app\] Job Applier finished the work you handed over \("Apply to these 2 jobs.*"\)\. Their result:\nApplied to both/);
    expect(() => app.orch.answerHand(card.id, true)).toThrow(/Already answered/);
  });

  it('says not now: nothing goes, and the asker hears it with its next turn', async () => {
    const { jobs, apply } = await crew();
    engine.script = async (req) => {
      if (req.role !== 'lead' || req.prompt !== 'Find jobs') return undefined;
      await run(req, 'hand_to_crew', { bot: 'Job Applier', request: 'Apply to Acme' });
      req.onText('Asked to hand it over.');
      return { sessionId: 's1' };
    };
    app.orch.sendLead(jobs.id, 'Find jobs');
    await settle();
    const [card] = talks(jobs.id);
    // Over HTTP, as the Mac and the phone answer it.
    const res = await fetch(`http://127.0.0.1:${app.port}/api/talk/${card.id}`, { method: 'POST', headers: { 'x-surfers-token': 'tok', 'Content-Type': 'application/json' }, body: JSON.stringify({ send: false }) });
    expect(res.ok).toBe(true);
    await settle();
    expect(card.talk?.state).toBe('declined');
    expect(handTurns()).toHaveLength(0);
    expect(talks(apply.id)).toHaveLength(0);
    expect(app.store.project(jobs.id).pending.some((x) => /not now to handing "Apply to Acme" to Job Applier/.test(x))).toBe(true);
  });

  it("skips the card when the owner's latest message asked for it, and the target's task result goes back", async () => {
    const { jobs, apply } = await crew();
    let said = '';
    engine.script = async (req) => {
      if (req.role === 'lead' && req.prompt.startsWith('Send')) {
        said = await run(req, 'hand_to_crew', { bot: 'job applier', request: 'Apply to Acme iOS' });
        req.onText('Handed to Job Applier.');
        return { sessionId: 's1' };
      }
      if (req.role === 'lead' && req.prompt.startsWith('[work from')) {
        await run(req, 'start_task', { title: 'Apply to Acme', brief: 'Apply to Acme iOS' });
        req.onText('Started a task for it.');
        return { sessionId: 's2' };
      }
      if (req.role === 'task' && /Apply to Acme/.test(req.prompt + req.system)) {
        await run(req, 'finish', { summary: 'Applied to Acme iOS; confirmation 42.' });
        return { sessionId: 's3' };
      }
      return undefined;
    };
    app.orch.sendLead(jobs.id, 'Send the Acme job to @Job Applier');
    await settle();
    expect(said).toMatch(/^Handed to Job Applier\./);
    const [card] = talks(jobs.id);
    const t = app.store.data.tasks.find((x) => x.projectId === apply.id)!;
    expect(t.title).toBe('Apply to Acme');
    expect(card.talk).toMatchObject({ state: 'done', taskIds: [t.id], answer: 'Applied to Acme iOS; confirmation 42.' });
    expect(backTurns().at(-1)!.prompt).toContain('Their result:\nApplied to Acme iOS; confirmation 42.');
  });

  it('a task asks with its question card, and the result comes back to it as a notice', async () => {
    const { jobs, apply } = await crew();
    let said = '';
    engine.script = async (req) => {
      if (req.role === 'task' && req.prompt.includes('Find two jobs')) {
        said = await run(req, 'hand_to_crew', { bot: 'Job Applier', request: 'Apply to Acme' });
        await run(req, 'finish', { summary: 'Found jobs and handed them over.' });
        return { sessionId: 'st' };
      }
      if (req.role === 'lead' && req.prompt.startsWith('[work from')) {
        req.onText('Applied to Acme.');
        return { sessionId: 's2' };
      }
      return undefined;
    };
    const t = await app.orch.startTask(app.store.project(jobs.id), { title: 'Search', brief: 'Find two jobs' });
    // Its turn waits on the answer, so the app isn't idle: wait for the question instead.
    for (let i = 0; i < 200 && !t.question; i++) await new Promise((r) => setTimeout(r, 20));
    expect(t.status).toBe('needs');
    expect(t.question).toMatchObject({ kind: 'question', options: ['Send it', 'Not now'] });
    expect(t.question!.text).toMatch(/^Hand this to Job Applier\? Apply to Acme/);
    const [card] = talks(jobs.id, t.id);
    expect(card.talk?.state).toBe('waiting');
    app.orch.answer(t.id, t.question!.id, 'Send it');
    await settle();
    expect(said).toMatch(/^Handed to Job Applier\./);
    expect(talks(apply.id)[0].talk?.state).toBe('done');
    // The task finished meanwhile: the result reopens it with a [from the app] notice.
    const back = engine.reqs.filter((r) => r.role === 'task' && r.prompt.includes('[from the app]'));
    expect(back).toHaveLength(1);
    expect(back[0].prompt).toMatch(/Job Applier finished the work you handed over \("Apply to Acme"\)\. Their result:\nApplied to Acme\./);
    expect(t.notices).toBeUndefined();
  });

  it('refuses itself and unknown names, keeps one card per crew, and stops after the limit', async () => {
    const { jobs } = await crew();
    for (const name of ['Cover Writer', 'Interview Coach', 'Salary Checker']) await app.orch.createProject({ name });
    const outs: string[] = [];
    engine.script = async (req) => {
      if (req.role !== 'lead' || req.prompt !== 'go') return undefined;
      const say = async (bot: string) => outs.push(await run(req, 'hand_to_crew', { bot, request: 'Do your part' }));
      await say('Nobody');
      await say('job searcher');
      await say('Job Applier');
      await say('Job Applier');
      await say('Cover Writer');
      await say('Interview Coach');
      await say('Salary Checker');
      req.onText('ok');
      return { sessionId: 's' };
    };
    app.orch.sendLead(jobs.id, 'go');
    await settle();
    expect(outs[0]).toMatch(/No bot called "Nobody"/);
    expect(outs[1]).toMatch(/That is you/);
    expect(outs[2]).toMatch(/card asking their OK/);
    expect(outs[3]).toMatch(/already waiting/);
    expect(outs[4]).toMatch(/card asking their OK/);
    expect(outs[5]).toMatch(/card asking their OK/);
    expect(outs[6]).toMatch(/handed work to the crew 3 times here in the last half hour/);
    expect(talks(jobs.id)).toHaveLength(3);
  });

  it('never hands work back round in a circle', async () => {
    const { jobs, apply } = await crew();
    await app.orch.createProject({ name: 'Cover Writer' });
    const outs: string[] = [];
    engine.script = async (req) => {
      if (req.role === 'task' && req.prompt.includes('Apply to Acme')) {
        // The task its lead started for the work can't hand it back either.
        outs.push(await run(req, 'hand_to_crew', { bot: 'Job Searcher', request: 'Apply to Acme' }));
        await run(req, 'finish', { summary: 'Applied.' });
        return { sessionId: 'st' };
      }
      if (req.role !== 'lead') return undefined;
      if (req.prompt.startsWith('Hand')) {
        await run(req, 'hand_to_crew', { bot: 'Job Applier', request: 'Apply to Acme' });
        req.onText('Handed.');
        return { sessionId: 's1' };
      }
      if (req.prompt.startsWith('[work from')) {
        outs.push(await run(req, 'hand_to_crew', { bot: 'Job Searcher', request: 'Apply to Acme' }));
        outs.push(await run(req, 'hand_to_crew', { bot: 'Cover Writer', request: 'Write a cover letter for Acme' }));
        await run(req, 'start_task', { title: 'Apply', brief: 'Apply to Acme' });
        req.onText('Started a task.');
        return { sessionId: 's2' };
      }
      return undefined;
    };
    app.orch.sendLead(jobs.id, 'Hand Acme to Job Applier');
    await settle();
    expect(outs[0]).toMatch(/^Not handed: this work came to you from Job Searcher/);
    // Onward to someone new is fine, with the owner's OK (their message in this chat didn't ask for it).
    expect(outs[1]).toMatch(/card asking their OK/);
    const onward = talks(apply.id).find((m: Message) => m.talk?.side === 'asker')!;
    expect(onward.talk).toMatchObject({ state: 'waiting', toName: 'Cover Writer', chain: [jobs.id, apply.id] });
    expect(outs[2]).toMatch(/^Not handed: this work came to you from Job Searcher/);
    expect(talks(jobs.id)[0].talk).toMatchObject({ state: 'done', answer: 'Applied.' });
  });

  it("waits while the other crew's AI is out of usage, and goes by itself at the reset", async () => {
    const { jobs, apply } = await crew();
    await app.orch.updateProject(jobs.id, { agent: 'codex' });
    const agents = (app.orch as unknown as { agents?: { ready: (a: string) => Promise<boolean> } }).agents;
    if (agents) agents.ready = async () => true;
    let said = '';
    engine.script = async (req) => {
      if (req.role !== 'lead') return undefined;
      if (req.prompt.startsWith('Send')) {
        said = await run(req, 'hand_to_crew', { bot: 'Job Applier', request: 'Apply to Acme' });
        req.onText('Handed.');
        return { sessionId: 's1' };
      }
      if (req.prompt.startsWith('[work from')) {
        req.onText('Applied.');
        return { sessionId: 's2' };
      }
      return undefined;
    };
    app.store.data.usage = { claude: { limitedUntil: Date.now() + 3_600_000 } } as never;
    app.orch.sendLead(jobs.id, 'Send Acme to Job Applier');
    await settle();
    expect(said).toMatch(/out of usage until .+, so it starts then/);
    const [card] = talks(jobs.id);
    expect(card.talk?.state).toBe('sent');
    expect(app.store.project(apply.id).heldHandoffs).toHaveLength(1);
    expect(app.store.data.messages.find((m) => m.projectId === apply.id && m.blocked)?.text).toMatch(/The request from "Job Searcher" is saved/);
    app.store.data.usage = { claude: {} } as never;
    await app.orch.checkWaiting();
    await settle();
    expect(handTurns()).toHaveLength(1);
    expect(card.talk?.state).toBe('done');
    expect(backTurns()).toHaveLength(1);
  });
});
