import { describe, expect, it } from 'vitest';
import { mergeBlocked } from '../src/ui/pr-ask';
import { resumeSteps } from '../src/ui/resume-steps';

describe('resumeSteps (onboarding Start after a failure)', () => {
  it('goes on from the step that failed, without running the earlier ones again', async () => {
    const done = new Set<string>();
    const ran: string[] = [];
    let fail = true;
    const steps: [string, () => Promise<unknown>][] = [
      ['crew', async () => void ran.push('crew')],
      ['job', async () => {
        ran.push('job');
        if (fail) throw new Error('down');
      }],
      ['done', async () => void ran.push('done')],
    ];
    await expect(resumeSteps(done, steps)).rejects.toThrow('down');
    expect([...done]).toEqual(['crew']);
    fail = false;
    await resumeSteps(done, steps);
    expect(ran).toEqual(['crew', 'job', 'job', 'done']);
    expect([...done]).toEqual(['crew', 'job', 'done']);
  });

  it('runs nothing twice once everything worked', async () => {
    const done = new Set<string>();
    let n = 0;
    const steps: [string, () => Promise<unknown>][] = [['a', async () => void n++]];
    await resumeSteps(done, steps);
    await resumeSteps(done, steps);
    expect(n).toBe(1);
  });
});

describe('mergeBlocked (why Merge is disabled)', () => {
  it('says why for failing checks, conflicts and drafts', () => {
    expect(mergeBlocked('fail')).toMatch(/Checks are failing/);
    expect(mergeBlocked('conflicts', 'develop')).toMatch(/conflicts with develop/);
    expect(mergeBlocked('draft')).toMatch(/draft/);
  });
  it('is empty when Merge can be asked for', () => {
    for (const s of ['ready', 'run', 'blocked']) expect(mergeBlocked(s)).toBe('');
  });
});
