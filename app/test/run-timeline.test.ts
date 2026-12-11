import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_MARKS, RunTracker, newRun } from '../src/server/runs';
import { forwardMessage, type TurnRequest } from '../src/server/engine';
import { itemFailed } from '../src/server/codex-engine';
import { phaseSpan, slowSteps, stepMs, stepTime } from '../src/shared/run-timeline';
import type { Run } from '../src/shared/types';

const T0 = 1_700_000_000_000;

describe('step marks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('ends a step without an id when the next one starts, and the last one at turn end', () => {
    const r = new RunTracker(newRun());
    r.step('Read a.ts', 'Read');
    later(2000);
    r.step('Read b.ts', 'Read');
    later(500);
    r.end();
    const p = r.run.phases[0];
    expect(p.steps).toEqual(['Read a.ts', 'Read b.ts']);
    expect(p.marks).toEqual([
      { at: T0, ms: 2000, tool: 'Read' },
      { at: T0 + 2000, ms: 500, tool: 'Read' },
    ]);
  });

  it('ends a step with an id when its result comes back, marking failures', () => {
    const r = new RunTracker(newRun());
    r.step('Ran npm test', 'Bash', 'call_1');
    r.step('Read a.ts', 'Read', 'call_2');
    later(300);
    r.toolResult('call_2', false);
    later(4700);
    r.toolResult('call_1', true);
    r.toolResult('nobody', true);
    later(1000);
    r.end();
    const marks = r.run.phases.flatMap((p) => p.marks || []);
    expect(marks).toEqual([
      { at: T0, ms: 5000, tool: 'Bash', err: true },
      { at: T0, ms: 300, tool: 'Read' },
    ]);
  });

  it('closes steps still waiting for a result when the turn ends or is stopped', () => {
    const r = new RunTracker(newRun());
    r.step('Ran a long build', 'Bash', 'call_1');
    later(9000);
    r.end('stopped');
    expect(r.run.phases[0].marks).toEqual([{ at: T0, ms: 9000, tool: 'Bash' }]);
  });

  it('ends a loose step when the plan moves on, and keeps marks with the phase they belong to', () => {
    const r = new RunTracker(newRun());
    r.setPlan(['Look', 'Build'], 0);
    r.step('Read a.ts', 'Read');
    later(1000);
    r.setPlan(['Look', 'Build'], 1);
    later(1000);
    r.step('Edited a.ts', 'Edit');
    r.end();
    expect(r.run.phases[0].marks).toEqual([{ at: T0, ms: 1000, tool: 'Read' }]);
    expect(r.run.phases[1].marks).toEqual([{ at: T0 + 2000, ms: 0, tool: 'Edit' }]);
  });

  it('keeps tool names short, and the app’s own tools without their prefix', () => {
    const r = new RunTracker(newRun());
    r.step('Read memory notes.md', 'mcp__surfers__read_memory');
    r.step('Used a tool', 'mcp__' + 'x'.repeat(80));
    const marks = r.run.phases.flatMap((p) => p.marks || []);
    expect(marks[0].tool).toBe('read_memory');
    expect(marks[1].tool!.length).toBe(40);
  });

  it('stops marking at the cap; later steps still show, marks stay a prefix of steps', () => {
    const r = new RunTracker(newRun());
    for (let i = 0; i < MAX_MARKS + 20; i++) r.step('Read f' + i, i % 2 ? 'Read' : 'Edit');
    r.end();
    const steps = r.run.phases.reduce((n, p) => n + p.steps.length, 0);
    const marks = r.run.phases.reduce((n, p) => n + (p.marks?.length || 0), 0);
    expect(steps).toBe(MAX_MARKS + 20);
    expect(marks).toBe(MAX_MARKS);
    for (const p of r.run.phases) expect((p.marks?.length || 0) <= p.steps.length).toBe(true);
  });

  it('leaves a run saved before marks alone: no marks are invented for its old steps', () => {
    const old: Run = { phases: [{ title: 'Looked around', state: 'live', steps: ['Read a.ts'], auto: true, startedAt: T0 }], live: true, startedAt: T0 };
    const r = new RunTracker(old);
    later(1000);
    r.step('Read b.ts', 'Read');
    r.end();
    expect(r.run.phases[0].steps).toEqual(['Read a.ts', 'Read b.ts']);
    expect(r.run.phases[0].marks).toBeUndefined();
    expect(slowSteps(r.run, Date.now()).size).toBe(0);
    expect(stepMs(r.run.phases[0], 0, Date.now())).toBeUndefined();
  });
});

describe('engines report when a tool call finished', () => {
  it('Claude Code: tool_use ids go with steps, tool_result ends them', () => {
    const got: unknown[] = [];
    const req = {
      onText: () => undefined,
      onStep: (s: string, tool?: string, id?: string) => got.push(['step', s, tool, id]),
      onToolResult: (id: string, failed: boolean) => got.push(['result', id, failed]),
    } as unknown as TurnRequest;
    forwardMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/x/a.ts' } }] } }, req);
    forwardMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: true, content: 'nope' }] } }, req);
    forwardMessage({ type: 'user', parent_tool_use_id: 'tu_9', message: { content: [{ type: 'tool_result', tool_use_id: 'sub', content: 'ok' }] } }, req);
    expect(got).toEqual([
      ['step', 'Read a.ts', 'Read', 'tu_1'],
      ['result', 'tu_1', true],
    ]);
  });

  it('Codex: failed, declined and non-zero exits count as failures', () => {
    expect(itemFailed({ type: 'commandExecution', status: 'completed', exitCode: 0 })).toBe(false);
    expect(itemFailed({ type: 'commandExecution', status: 'completed', exitCode: 1 })).toBe(true);
    expect(itemFailed({ type: 'fileChange', status: 'declined' })).toBe(true);
    expect(itemFailed({ type: 'mcpToolCall', status: 'failed' })).toBe(true);
    expect(itemFailed({ type: 'agentMessage' })).toBe(false);
  });
});

describe('timeline view helpers', () => {
  const run = (ms: number[]): Run => ({
    live: false,
    startedAt: T0,
    endedAt: T0 + 1_000_000,
    phases: [{ title: 'Ran commands', state: 'done', steps: ms.map((_, i) => 'Ran step ' + i), marks: ms.map((m, i) => ({ at: T0 + i * 1000, ms: m })), startedAt: T0, endedAt: T0 + 1_000_000 }],
  });

  it('short turns have no slow steps', () => {
    expect(slowSteps(run([800, 2000, 4000, 9000]), T0).size).toBe(0);
  });

  it('the longest three of 10 s or more are slow, and anything of 30 s or more', () => {
    expect([...slowSteps(run([12_000, 1000, 15_000, 11_000, 10_500]), T0)].sort()).toEqual(['0:0', '0:2', '0:3']);
    expect(slowSteps(run([31_000, 40_000, 35_000, 50_000, 1000]), T0).size).toBe(4);
  });

  it('a running step counts its time so far', () => {
    const r = run([1000]);
    delete r.phases[0].marks![0].ms;
    expect(stepMs(r.phases[0], 0, T0 + 5000)).toBe(5000);
  });

  it('a phase spans from its start to its last step’s end', () => {
    const p = { title: 'x', state: 'done' as const, steps: ['a', 'b'], marks: [{ at: T0 + 100, ms: 100 }, { at: T0 + 500, ms: 2000 }], startedAt: T0, endedAt: T0 + 1000 };
    expect(phaseSpan(p, T0)).toEqual({ from: T0, span: 2500 });
  });

  it('formats step times short', () => {
    expect(stepTime(300)).toBe('<1s');
    expect(stepTime(4400)).toBe('4s');
    expect(stepTime(72_000)).toBe('1m 12s');
    expect(stepTime(3_780_000)).toBe('1h 3m');
  });
});
