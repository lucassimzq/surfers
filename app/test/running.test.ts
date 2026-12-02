import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Orchestrator } from '../src/server/orchestrator';
import { Store } from '../src/server/store';
import { FileSecrets } from '../src/server/secrets';
import type { Engine, TurnRequest, TurnResult } from '../src/server/engine';
import type { Snapshot } from '../src/shared/types';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-running-'));
}

class ScriptEngine implements Engine {
  kind = 'fake' as const;
  constructor(private script: (req: TurnRequest) => Promise<TurnResult> | TurnResult) {}
  run(req: TurnRequest) {
    return Promise.resolve(this.script(req));
  }
}

function orch(dir: string, engine: Engine) {
  return new Orchestrator(new Store(dir), engine, new FileSecrets(dir));
}

describe('running indicator', () => {
  it('after the app closed mid-turn, nothing looks busy and the work offers Continue', () => {
    const dir = tmp();
    const state: Partial<Snapshot> = {
      projects: [{ id: 'p', name: 'P', folders: [], model: 'm', effort: 'medium', leadBusy: true, pending: [], lastActivity: 0, lastLine: '' } as any],
      tasks: [{ id: 't', projectId: 'p', title: 'T', brief: 'b', model: 'm', effort: 'medium', status: 'working', busy: true, line: '', steps: [], branch: 'b', dir, folders: [], worktrees: [], allowShell: false, createdAt: 0, updatedAt: 0 } as any],
      messages: [
        { id: 'r', projectId: 'p', taskId: 't', role: 'run', text: '', at: 1000, run: { live: true, startedAt: 1000, phases: [{ title: 'Looked around', state: 'live', steps: ['Read a.ts'], auto: true, startedAt: 1200 }] } },
        { id: 'a', projectId: 'p', taskId: 't', role: 'assistant', text: 'First I will check.', at: 5000 },
      ],
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
    const o = orch(dir, new ScriptEngine(() => ({})));
    const t = o.data.tasks[0];
    expect(t.busy).toBe(false);
    expect(t.status).toBe('needs');
    expect(t.question?.kind).toBe('error');
    expect(t.question?.options).toEqual(['Continue']);
    const run = o.data.messages.find((m) => m.id === 'r')!.run!;
    expect(run.live).toBe(false);
    expect(run.cut).toBe('closed');
    // Ends when the app last heard from it, not at the restart.
    expect(run.endedAt).toBe(5000);
    const p = o.data.projects[0];
    expect(p.leadBusy).toBe(false);
    const note = o.data.messages.find((m) => m.role === 'system' && m.projectId === 'p' && !m.taskId);
    expect(note?.resume).toBe(true);
    expect(p.pending.join(' ')).toMatch(/closed partway/);
  });

  it('keeps the live run at the bottom when the agent writes mid-turn and carries on', async () => {
    const dir = tmp();
    const order: string[][] = [];
    let o!: Orchestrator;
    const engine = new ScriptEngine(async (req) => {
      const snap = () => o.data.messages.filter((m) => !m.taskId).map((m) => m.role);
      req.onStep('Read a.ts', 'Read');
      req.onText('Got it. First I will check the code.');
      order.push(snap());
      req.onStep('Read b.ts', 'Read');
      order.push(snap());
      req.onText('Done.');
      return {};
    });
    o = orch(dir, engine);
    const p = await o.createProject({ name: 'P' });
    o.sendLead(p.id, 'hello');
    await o.idle();
    expect(order[0]).toEqual(['user', 'run', 'assistant']);
    expect(order[1]).toEqual(['user', 'assistant', 'run']);
    // The final reply stays under the folded run.
    expect(o.data.messages.filter((m) => !m.taskId).map((m) => m.role)).toEqual(['user', 'assistant', 'run', 'assistant']);
  });

  it('never stays busy when a turn throws', async () => {
    const dir = tmp();
    let o!: Orchestrator;
    const engine = new ScriptEngine(async (req) => {
      req.onStep('Read a.ts', 'Read');
      throw new Error('boom');
    });
    o = orch(dir, engine);
    const p = await o.createProject({ name: 'P' });
    o.sendLead(p.id, 'hello');
    await o.idle();
    expect(o.data.projects[0].leadBusy).toBe(false);
    const run = o.data.messages.find((m) => m.role === 'run')!.run!;
    expect(run.live).toBe(false);
    expect(run.cut).toBe('failed');
    expect(o.data.messages.at(-1)?.text).toMatch(/boom/);
  });
});
