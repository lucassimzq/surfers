import { describe, expect, it } from 'vitest';
import { activityOf, askOf, endedLabel, endLook, projectRunning, shimmerTitle, stepLook, taskMeta } from '../src/shared/task-meta';
import type { Message, PullRequest, Task } from '../src/shared/types';

const NOW = new Date(2026, 10, 21, 15, 0).getTime();
const task = (over: Partial<Task>): Task => ({
  id: 't1', projectId: 'p1', title: 'Fix it', brief: '', model: '', effort: 'medium', status: 'working', busy: true, line: '', steps: [],
  branch: '', dir: '', folders: [], worktrees: [], allowShell: false, createdAt: NOW - 12 * 60000, updatedAt: NOW, ...over,
}) as Task;
const pr = (over: Partial<PullRequest>): PullRequest => ({
  id: 'r1', projectId: 'p1', taskId: 't1', folderName: 'app', host: 'github', number: 111, url: '', title: '', state: 'open', checks: 'pass', ...over,
}) as PullRequest;
const meta = (t: Task, prs: PullRequest[] = [], msgs: Message[] = []) => taskMeta(t, { prs, msgs, now: NOW });

describe('board card meta', () => {
  it('never shows a raw command for a working task', () => {
    expect(activityOf('Ran npm test -- --run')).toBe('Running tests');
    expect(activityOf('Ran git status')).toBe('Using git');
    expect(activityOf('Ran ls -la /tmp')).toBe('Running commands');
    expect(activityOf('Read views.tsx')).toBe('Reading files');
    expect(activityOf('Edited styles.css')).toBe('Editing styles.css');
    expect(activityOf('Setting up its copy: npm ci.')).toBe('Setting up its copy');
    expect(meta(task({ steps: ['Read a.ts', 'Ran make check'] }))).toEqual({ icon: 'flask-conical', text: 'Tests · 12m', tip: 'Running tests' });
  });

  it('turns known steps into an icon and keeps unknown ones as words', () => {
    expect(stepLook('Editing styles.css')).toEqual({ icon: 'pencil', text: 'styles.css' });
    expect(stepLook('Searching the web')).toEqual({ icon: 'globe', text: 'Search' });
    expect(stepLook('Building it')).toEqual({ text: 'Building it' });
    expect(endLook('Merged on github.')).toEqual({ icon: 'git-merge', word: 'Merged' });
    expect(endLook(undefined)).toEqual({ icon: 'circle-check', word: 'Resolved' });
  });

  it('prefers the set_plan phase of the running turn', () => {
    const msgs = [{ id: 'm', projectId: 'p1', taskId: 't1', role: 'assistant', text: '', at: 0, run: { live: true, startedAt: NOW - 3 * 60000, phases: [{ title: 'Reading the docs', state: 'done', steps: [] }, { title: 'Building it', state: 'live', steps: [] }] } }] as unknown as Message[];
    expect(meta(task({ steps: ['Ran rm -rf x'] }), [], msgs).text).toBe('Building it · 3m');
  });

  it('shortens the question of a task that needs you', () => {
    expect(askOf(task({ status: 'needs', question: { id: 'q', kind: 'permission', text: 'Run this command?', options: [], detail: 'npm publish' } }))).toBe('Allow a command?');
    expect(askOf(task({ status: 'needs', question: { id: 'q', kind: 'question', text: 'Which colour should the button be? I think blue.', options: [] } }))).toBe('Which colour should the button be?');
  });

  it('shows a Ready task’s pull request in its status words, or Ready for review', () => {
    expect(meta(task({ status: 'ready' }), [pr({})])).toEqual({ text: '', pr: { text: '#111 ready to merge', tone: 'ready' } });
    expect(meta(task({ status: 'ready' }), [pr({ state: 'merged' })])).toEqual({ icon: 'eye', text: 'Review', tip: 'Ready for review' });
  });

  it('says how and when a Resolved task ended', () => {
    expect(meta(task({ status: 'done', line: 'Merged on github.', updatedAt: NOW - 864e5 }))).toEqual({ icon: 'git-merge', text: 'yesterday', tip: 'Merged' });
    expect(meta(task({ status: 'done', line: 'Closed without merging.', updatedAt: NOW - 2 * 3600e3 }))).toEqual({ icon: 'circle-x', text: '2h', tip: 'Closed without merging' });
    expect(meta(task({ status: 'done', line: 'Finished.', updatedAt: NOW - 2 * 3600e3 }))).toEqual({ icon: 'circle-check', text: '2h', tip: 'Resolved' });
    expect(endedLabel(new Date(2026, 10, 18, 9).getTime(), NOW)).toBe('Wed');
  });
});

describe('projectRunning (the sidebar green dot)', () => {
  const p = { id: 'p1', leadBusy: false };
  it('is on while the lead works', () => expect(projectRunning({ ...p, leadBusy: true }, [])).toBe(true));
  it('is on while any of its tasks works', () => {
    expect(projectRunning(p, [{ projectId: 'p1', busy: false, status: 'working' }])).toBe(true);
    expect(projectRunning(p, [{ projectId: 'p1', busy: true, status: 'ready' }])).toBe(true);
  });
  it('ignores other projects and idle tasks', () => {
    expect(projectRunning(p, [{ projectId: 'p2', busy: true, status: 'working' }, { projectId: 'p1', busy: false, status: 'needs' }])).toBe(false);
  });
});

describe('shimmerTitle and raw tool cleanup', () => {
  it('cleans raw shell and MCP strings into short human shimmer phrases', () => {
    expect(shimmerTitle("Running cmd='cd /Users/me/repo && npm test'")).toBe('Running tests');
    expect(shimmerTitle('Running cd /Users/me/repo && ls -la')).toBe('Running commands');
    expect(shimmerTitle('Run mcp_surfers_data_write')).toBe('Updating saved data');
    expect(shimmerTitle('Used data_read (surfers)')).toBe('Checking saved data');
    expect(shimmerTitle('Used ask_crew (surfers)')).toBe('Checking with crew');
    expect(shimmerTitle('Made “Malaysia credit cards”')).toBe('Updating Malaysia credit cards');
    expect(shimmerTitle('Searched the web for Malaysia cashback cards')).toBe('Searching Malaysia cashback cards');
    expect(shimmerTitle('Read https://www.alliancebank.com.my/cards')).toBe('Reading alliancebank.com.my');
    expect(shimmerTitle('Checking other cards...')).toBe('Checking other cards');
    expect(shimmerTitle('')).toBe('Thinking');
  });
});
