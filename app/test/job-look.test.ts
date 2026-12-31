import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AVATAR_IDS } from '../src/shared/avatars';
import { FURS, FUR_DRAWN, JOBS, JOB_SHAPES, JOB_STEPS, JOB_WORDS, jobOf } from '../src/shared/job-look';
import { shimmerTitle } from '../src/shared/task-meta';

const swift = fs.readFileSync(path.resolve(__dirname, '../../ios/Sources/Model/JobLook.swift'), 'utf8');

describe('what an agent at work looks like', () => {
  it.each([
    ['Searched the web for “ferry times”', 'look'],
    ['Read src/app.ts', 'read'],
    ['Read https://example.com/tides', 'read'],
    ['Edited styles.css', 'make'],
    ['Wrote notes.md', 'make'],
    ['Ran npm test', 'run'],
    ['Ran git status', 'run'],
    ['Used Grafana (grafana)', 'run'],
    ['', 'think'],
    ['Drawing all twelve coats', 'make'],
    ['Checking every state', 'look'],
    ['The tide tables are wrong on Sundays', 'think'],
    ['King tides are next week', 'think'],
  ])('%s is %s', (step, job) => expect(jobOf(shimmerTitle(step))).toBe(job));

  it('follows the last step, whatever is written about it', () => {
    expect(jobOf('Now the pane UI', 'Edited computers.tsx')).toBe('make');
    expect(jobOf('Unit tests pass. Now trying it on real containers', 'Ran npm test')).toBe('run');
    expect(jobOf('Now the pane UI', 'Took a breath')).toBe('think');
    expect(jobOf('Reading files', undefined)).toBe('read');
  });

  it('has a fur for every cat you can pick', () => {
    for (const id of AVATAR_IDS) expect(FURS[id], id).toBeTruthy();
  });

  it('is the same on the iPhone: words, shapes and furs', () => {
    for (const [, words] of [...JOB_WORDS, ...JOB_STEPS]) expect(swift).toContain(`"${words}"`);
    for (const job of JOBS) {
      const s = JOB_SHAPES[job];
      for (const d of [s.outline, s.a, s.b]) expect(swift, job).toContain(`"${d}"`);
      expect(swift, job).toContain(`[${s.fur.join(', ')}]`);
    }
    for (const d of Object.values(FUR_DRAWN)) expect(swift).toContain(`"${d}"`);
    for (const [id, fur] of Object.entries(FURS)) {
      const line = swift.split('\n').find((l) => l.includes(`"${id}":`)) || '';
      const want = [fur.coat, fur.near, fur.far, fur.handle].flat().filter(Boolean).concat(fur.ink === '#231E1B' ? [] : [fur.ink]);
      for (const c of want) expect(line, id).toContain('0x' + (c as string).slice(1));
    }
  });
});
