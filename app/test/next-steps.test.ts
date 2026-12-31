// Which next steps a task offers: the true steps for its pull requests, and which of the agent's ideas count.
import { describe, expect, it } from 'vitest';
import { cutNext, mendsPr, nextIcon, pickIdea, shipSteps, uniqueSteps, type ShipState } from '../src/shared/next-steps';
import type { PullRequest } from '../src/shared/types';

const pr = (over: Partial<PullRequest> = {}) => ({ id: 'pr', number: 7, host: 'github', state: 'open', checks: 'pass', mergeable: 'clean', ...over }) as PullRequest;
const step = (over: Partial<ShipState>) => shipSteps({ prs: [], repos: [], noPr: false, autofixing: () => false, ...over }).map((s) => s.label).join(' + ') || null;

describe('the step for the pull request', () => {
  it('follows its real state', () => {
    expect(step({})).toBeNull();
    expect(step({ repos: [{ hosted: true }] })).toBe('Open a pull request');
    expect(step({ prs: [pr({ state: 'untracked', number: undefined })] })).toBe('Open a pull request');
    expect(step({ repos: [{ hosted: false, base: 'dev' }] })).toBe('Merge into dev');
    expect(step({ prs: [pr({ checks: 'pending', mergeable: 'blocked' })] })).toBe('Merge PR #7 when checks pass');
    expect(step({ prs: [pr()] })).toBe('Merge PR #7');
    expect(step({ prs: [pr({ checks: 'none' })] })).toBe('Merge PR #7');
    expect(step({ prs: [pr({ mergeable: 'conflicts' })] })).toBe('Fix the conflicts on PR #7');
    expect(step({ prs: [pr({ checks: 'fail' })] })).toBe('Fix the failed checks on PR #7');
  });

  it('is nothing when there is nothing for you to do', () => {
    expect(step({ prs: [pr({ checks: 'fail' })], autofixing: () => true })).toBeNull();
    expect(step({ prs: [pr({ autoMerge: { mode: 'app', method: 'squash', armedAt: 1 } })] })).toBeNull();
    expect(step({ prs: [pr({ draft: true })] })).toBeNull();
    expect(step({ prs: [pr({ mergeable: 'blocked' })] })).toBeNull();
    expect(step({ repos: [{ hosted: true }], noPr: true })).toBeNull();
  });

  it('comes back when auto-merge paused, and names every pull request it is about', () => {
    expect(step({ prs: [pr({ autoMerge: { mode: 'app', method: 'squash', armedAt: 1, paused: 'New commits.' } })] })).toBe('Merge PR #7');
    expect(step({ prs: [pr(), pr({ number: 9 })] })).toBe('Merge PRs #7 and #9');
    expect(step({ prs: [pr(), pr({ number: 9, checks: 'fail' })] })).toBe('Fix the failed checks on PR #9');
    expect(step({ prs: [pr({ mergeable: 'conflicts' }), pr({ number: 9, checks: 'fail' })] })).toBe('Fix the failed checks on PR #9 + Fix the conflicts on PR #7');
  });
});

describe('ideas', () => {
  it('takes the first one that is an idea', () => {
    const raw = [{ label: 'Open a PR' }, { label: 'Auto-merge when checks pass' }, { label: 'A · Whole app' }, { label: 'Mark it done' }, { label: ' Install it  on my iPhone ', line: 'To try it' }, { label: 'x' }];
    expect(pickIdea(raw)).toBeUndefined();
    expect(pickIdea(raw.slice(2))).toEqual({ label: 'Install it on my iPhone', line: 'To try it' });
    expect(pickIdea(raw.slice(4), (l) => l.startsWith('Install'))).toEqual({ label: 'x' });
    expect(pickIdea('nope')).toBeUndefined();
  });

  it('come out of a reply with their block, and code that shows the mark stays', () => {
    expect(cutNext('Done.\n\n> [!NEXT]\n> - **Add** a test\n> - Tidy\n\nBye.')).toEqual({ text: 'Done.\n\nBye.', steps: [{ label: 'Add a test' }, { label: 'Tidy' }] });
    const code = 'Write:\n```\n> [!NEXT]\n> - x\n```';
    expect(cutNext(code)).toEqual({ text: code, steps: [] });
  });

  it('know a fix the app offers itself from other work with those words', () => {
    for (const l of ['Fix the conflicts on PR #190', 'Fix the failed checks on PRs #7 and #9', 'Resolve merge conflicts.', 'Sort out the conflicts with main', 'Fix CI', 'Fix failing GitHub checks']) expect(mendsPr(l), l).toBe(true);
    for (const l of ['Fix the conflicts between the two date formats', 'Fix the date-dependent archive test', 'Fix the circle icon', 'Merge PR #7', 'Look into PR #7']) expect(mendsPr(l), l).toBe(false);
  });

  it('come once each, and two different ones both stay', () => {
    const steps = [{ label: 'Fix the conflicts on PR #7' }, { label: 'fix the  conflicts on PR #7' }, { label: 'Fix the conflicts on PR #8' }];
    expect(uniqueSteps(steps)).toEqual([steps[0], steps[2]]);
  });

  it('a fix gets the wrench, not the pull request icon', () => {
    expect(nextIcon('Fix the conflicts on PR #7')).toBe('wrench');
  });
});
