import { describe, expect, it } from 'vitest';
import { prPillNote, prPillTone, prStatus, prTone } from '../src/shared/pr-status';
import type { PullRequest } from '../src/shared/types';

const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  id: 'pr_1', projectId: 'p', taskId: 't', folderName: 'app', host: 'github', number: 7,
  url: 'https://github.com/me/app/pull/7', title: 'Fix', state: 'open', checks: 'pass', updatedAt: 0, ...over,
});
const both = (r: PullRequest) => [prTone(r), prStatus(r)];

describe('pull request status', () => {
  it('turns merged purple and greys out closed, not opened and draft whatever the checks say', () => {
    expect(both(pr({ state: 'merged', checks: 'fail' }))).toEqual(['merged', 'Merged']);
    expect(both(pr({ state: 'closed' }))).toEqual(['quiet', 'Closed']);
    expect(both(pr({ state: 'untracked', checks: 'none' }))).toEqual(['quiet', 'Not opened yet']);
    expect(both(pr({ draft: true, checks: 'fail', mergeable: 'conflicts' }))).toEqual(['quiet', 'Draft']);
  });

  it('puts a failed check first, then conflicts, then running checks, then review', () => {
    expect(both(pr({ checks: 'fail', mergeable: 'conflicts' }))).toEqual(['fail', 'Needs a fix']);
    expect(both(pr({ checks: 'pending', mergeable: 'conflicts' }))).toEqual(['fail', 'Has conflicts']);
    expect(both(pr({ checks: 'pending', mergeable: 'blocked' }))).toEqual(['wait', 'Checks running']);
    expect(both(pr({ checks: 'pass', mergeable: 'blocked' }))).toEqual(['wait', 'Waiting for review']);
  });

  it('is ready to merge when checks pass or there are none and nothing blocks it', () => {
    for (const checks of ['pass', 'none'] as const) {
      for (const mergeable of ['clean', 'unknown', undefined] as const) {
        expect(both(pr({ checks, mergeable }))).toEqual(['ready', 'Ready to merge']);
      }
    }
  });
});

describe('PRs pill note', () => {
  it('counts failing before ready, open PRs only', () => {
    expect(prPillNote([pr(), pr({ checks: 'fail' }), pr({ checks: 'fail' })])).toEqual({ text: '· 2 failing', tone: 'fail' });
    expect(prPillNote([pr(), pr({ mergeable: 'clean' }), pr({ checks: 'pending' }), pr({ state: 'merged' })])).toEqual({ text: '· 2 ready', tone: 'ready' });
    expect(prPillNote([pr({ checks: 'pending' }), pr({ state: 'untracked', checks: 'none' }), pr({ draft: true, checks: 'fail' })])).toBeUndefined();
    expect(prPillNote([])).toBeUndefined();
  });
});

describe('PRs pill icon tone', () => {
  const ready = pr(), wait = pr({ checks: 'pending' }), fail = pr({ checks: 'fail' });
  const merged = pr({ state: 'merged' }), draft = pr({ draft: true }), closed = pr({ state: 'closed' });
  it('shows red over amber over green over purple, ignoring grey ones', () => {
    expect(prPillTone([ready, wait, fail, merged])).toBe('fail');
    expect(prPillTone([ready, pr({ mergeable: 'conflicts' })])).toBe('fail');
    expect(prPillTone([ready, wait, merged])).toBe('wait');
    expect(prPillTone([ready, pr({ mergeable: 'blocked' })])).toBe('wait');
    expect(prPillTone([ready, ready, draft])).toBe('ready');
    expect(prPillTone([merged, merged, closed])).toBe('merged');
  });
  it('stays green when some are merged and the rest are ready', () => {
    expect(prPillTone([ready, merged])).toBe('ready');
  });
  it('has no colour when every PR is grey', () => {
    expect(prPillTone([draft, closed, pr({ state: 'untracked', checks: 'none' })])).toBeUndefined();
    expect(prPillTone([])).toBeUndefined();
  });
});
