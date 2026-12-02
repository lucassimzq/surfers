import { describe, expect, it } from 'vitest';
import { RunTracker, kindOf, newRun } from '../src/server/runs';

describe('RunTracker', () => {
  it('shows the whole plan up front and moves the live phase', () => {
    const r = new RunTracker(newRun());
    r.setPlan(['Checking the code', 'Building it', 'Running tests'], 0);
    expect(r.run.phases.map((p) => p.state)).toEqual(['live', 'todo', 'todo']);
    r.step('Read engine.ts', 'Read');
    r.setPlan(['Checking the code', 'Building it', 'Running tests'], 1);
    r.step('Edited engine.ts', 'Edit');
    expect(r.run.phases.map((p) => p.state)).toEqual(['done', 'live', 'todo']);
    expect(r.run.phases[0].steps).toEqual(['Read engine.ts']);
    expect(r.run.phases[1].steps).toEqual(['Edited engine.ts']);
    expect(r.end()).toBe(true);
    expect(r.run.live).toBe(false);
    expect(r.run.phases.map((p) => p.state)).toEqual(['done', 'done', 'todo']);
  });

  it('keeps finished work when the plan changes', () => {
    const r = new RunTracker(newRun());
    r.setPlan(['Look around', 'Build it'], 0);
    r.step('Read a.ts', 'Read');
    r.setPlan(['Fix the failing test', 'Build it'], 0);
    expect(r.run.phases.map((p) => [p.title, p.state])).toEqual([
      ['Look around', 'done'],
      ['Fix the failing test', 'live'],
      ['Build it', 'todo'],
    ]);
  });

  it('groups steps by kind when there is no plan', () => {
    const r = new RunTracker(newRun());
    r.step('Read a.ts', 'Read');
    r.step('Searched for foo', 'Grep');
    r.step('Edited a.ts', 'Edit');
    r.step('Ran git push', 'Bash');
    expect(r.run.phases.map((p) => [p.title, p.steps.length])).toEqual([
      ['Looked around', 2],
      ['Edited files', 1],
      ['Used git', 1],
    ]);
    expect(kindOf('Bash', 'Ran npm test')).toBe('Ran commands');
  });

  it('puts thinking under the phase it belongs to, and drops empty runs', () => {
    const r = new RunTracker(newRun());
    r.thinking('First I want to see the code.');
    r.setPlan(['Checking the code'], 0);
    expect(r.run.phases[0].thinking).toBe('First I want to see the code.');

    const quick = new RunTracker(newRun());
    expect(quick.end()).toBe(false);

    const thought = new RunTracker(newRun());
    thought.thinking('Simple question.');
    expect(thought.end()).toBe(true);
    expect(thought.run.phases[0].title).toBe('Thought it over');
  });
});
