import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/server/main';
import { FakeEngine, type TurnRequest, type TurnResult } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import { leadUnread } from '../src/shared/unread';

/* Crew talk: a bot asks another bot of the owner a question (ask_crew) and gets its answer back in the same turn. */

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-crew-'));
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

describe('crew talk', { timeout: 30_000 }, () => {
  it('asks a tagged crew member from a bot chat and shows the talk in both chats', async () => {
    const aus = await app.orch.createProject({ name: 'Aus Migration', job: 'Plan the move to Australia' });
    const jobs = await app.orch.createProject({ name: 'Job Searcher', job: 'Find jobs and keep the resume' });
    app.orch.sendLead(aus.id, 'Plan my migration, check with @Job Searcher about my work');
    await settle();
    const lead = engine.reqs.find((r) => r.role === 'lead' && r.prompt.includes('@Job Searcher'))!;
    expect(lead.system).toMatch(/Your crew \(/);
    expect(lead.system).toContain('- Job Searcher: Find jobs and keep the resume');
    expect(lead.tools.some((t) => t.name === 'ask_crew')).toBe(true);
    // The asked bot gets a fresh, read-only turn with only data_read.
    const asked = engine.reqs.find((r) => r.prompt.startsWith('[question from Aus Migration]'))!;
    expect(asked.sessionId).toBeUndefined();
    expect(asked.tools.map((t) => t.name)).toEqual(['data_read']);
    expect(asked.system).toContain('Only answer');
    expect((await asked.canUseTool('Read', { file_path: path.join(tmp, 'x') })).allow).toBe(true);
    expect((await asked.canUseTool('Bash', { command: 'ls' })).allow).toBe(false);
    const mine = app.store.data.messages.find((m) => m.projectId === aus.id && m.role === 'talk')!;
    const theirs = app.store.data.messages.find((m) => m.projectId === jobs.id && m.role === 'talk')!;
    expect(mine.talk).toMatchObject({ side: 'asker', toName: 'Job Searcher', state: 'answered' });
    expect(mine.talk!.answer).toMatch(/Senior iOS Engineer/);
    expect(theirs.talk).toMatchObject({ side: 'asked', fromName: 'Aus Migration', state: 'answered', id: mine.talk!.id });
    // The asker's reply uses the answer; the asked bot's chat shows it quietly, with no unread.
    expect(app.store.data.messages.filter((m) => m.projectId === aus.id && m.role === 'assistant').at(-1)!.text).toMatch(/^From Job Searcher: .*Senior iOS/);
    expect(leadUnread({ ...app.store.project(jobs.id), seenAt: 0 }, app.store.data.messages)).toBe(0);
    expect(app.store.project(jobs.id).leadBusy).toBeFalsy();
  });

  it('refuses unknown names and itself, and stops after the limit', async () => {
    const a = await app.orch.createProject({ name: 'Aus Migration' });
    await app.orch.createProject({ name: 'Job Searcher' });
    const outs: string[] = [];
    engine.script = async (req) => {
      if (req.role !== 'lead' || req.prompt.startsWith('[question')) return undefined;
      const ask = req.tools.find((t) => t.name === 'ask_crew')!;
      const say = async (bot: string) => outs.push(String(((await ask.run({ bot, question: 'Anything?' })) as string) || ''));
      await say('Nobody');
      await say('aus migration');
      for (let i = 0; i < 7; i++) await say('job');
      req.onText('ok');
      return { sessionId: 's' };
    };
    app.orch.sendLead(a.id, 'go');
    await settle();
    expect(outs[0]).toMatch(/No bot called "Nobody".*Job Searcher/);
    expect(outs[1]).toMatch(/That is you/);
    expect(outs.slice(2, 8).every((x) => x.startsWith('Job Searcher says:'))).toBe(true);
    expect(outs[8]).toMatch(/asked the crew 6 times/);
  });

  it('reports a failed answer instead of hanging', async () => {
    const a = await app.orch.createProject({ name: 'Aus Migration' });
    await app.orch.createProject({ name: 'Job Searcher' });
    let out = '';
    engine.script = async (req) => {
      if (req.prompt.startsWith('[question')) return { error: 'boom' };
      if (req.role !== 'lead') return undefined;
      out = String(await req.tools.find((t) => t.name === 'ask_crew')!.run({ bot: 'Job Searcher', question: 'Role?' }));
      req.onText('ok');
      return { sessionId: 's' };
    };
    app.orch.sendLead(a.id, 'go');
    await settle();
    expect(out).toMatch(/Job Searcher couldn't answer \(boom\)/);
    expect(app.store.data.messages.filter((m) => m.role === 'talk').every((m) => m.talk?.state === 'failed')).toBe(true);
  });

  it('gives tasks outside group threads ask_crew, and leaves group threads to ask_bot', async () => {
    const a = await app.orch.createProject({ name: 'Aus Migration' });
    const b = await app.orch.createProject({ name: 'Job Searcher' });
    const t = await app.orch.startTask(app.store.project(a.id), { title: 'Plan', brief: 'Plan it' });
    await settle();
    const taskReq = engine.reqs.find((r) => r.role === 'task')!;
    expect(taskReq.tools.some((x) => x.name === 'ask_crew')).toBe(true);
    expect(taskReq.system).toContain('- Job Searcher:');
    expect(t.id).toBeTruthy();
    const g = app.orch.createGroup({ name: 'Team', members: [a.id, b.id] });
    engine.reqs = [];
    app.orch.postInGroup(g.id, '@Aus Migration do it');
    await settle();
    const inThread = engine.reqs.find((r) => r.role === 'task')!;
    expect(inThread.tools.some((x) => x.name === 'ask_crew')).toBe(false);
    expect(inThread.tools.some((x) => x.name === 'ask_bot')).toBe(true);
  });
});
