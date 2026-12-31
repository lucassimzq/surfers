import { describe, expect, it } from 'vitest';
import type { Message, PullRequest, Task } from '../src/shared/types';
import { firstSentence, prLineOf, prSays } from '../src/shared/pr-line';
import { dataTitle, foldData } from '../src/shared/data-line';
import { quietOldLines } from '../src/server/quiet-lines';
import { taskMessages } from '../src/ui/msg-index';
import { saysSomething } from '../src/shared/task-meta';

const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ id: 'pr1', projectId: 'p', taskId: 't', folderName: 'web', host: 'github', number: 42, url: 'u', title: 'x', state: 'open', checks: 'none', updatedAt: 0, ...over });
const line = (over: Partial<PullRequest>) => prLineOf('pr1', prSays(pr(over))).text;
let n = 0;
const msg = (role: Message['role'], text = '', over: Partial<Message> = {}): Message => ({ id: 'm' + ++n, projectId: 'p', taskId: 't', role, text, at: n, ...over });
const sys = (text: string, taskId = 't') => msg('system', text, { taskId });
const shown = (messages: Message[], taskId = 't') => taskMessages([...messages], taskId).map((m) => m.text);

describe('a pull request’s one line', () => {
  it('says how it stands now', () => {
    expect(line({})).toBe('#42 Opened');
    expect(line({ autoMerge: { mode: 'app', method: 'squash', armedAt: 0 } })).toBe('#42 Opened, merges by itself when checks pass');
    expect(line({ checks: 'fail' })).toBe('#42 A check is failing');
    expect(line({ checks: 'fail', autofix: { state: 'fixing', tries: 1, at: 0 } })).toBe('#42 Fixing a failed check, try 1 of 3');
    expect(line({ autoMerge: { mode: 'app', method: 'squash', armedAt: 0, paused: 'A check failed.' } })).toBe('#42 Auto-merge paused. A check failed.');
    expect(line({ state: 'merged', checks: 'fail' })).toBe('#42 Merged');
    expect(prSays(pr(), true).head).toBe('web #42');
  });

  it('needs you: one sentence, and the whole reason behind it', () => {
    const why = 'No fix pushed: the runner never started. I looked at the last run.\nNothing in the code changed.';
    const l = prLineOf('pr1', prSays(pr({ checks: 'fail', autofix: { state: 'stopped', tries: 1, at: 0, why } })));
    expect(l).toEqual({ text: '#42 needs you. No fix pushed: the runner never started.', pr: { id: 'pr1', head: '#42 needs you.', more: why, needs: true } });
    const short = prLineOf('pr1', prSays(pr({ autofix: { state: 'stopped', tries: 3, at: 0, why: 'Checks still fail after 3 tries.' } })));
    expect(short.pr!.more).toBeUndefined();
    expect(firstSentence('It uses v1.2.3 of the tool. More.')).toBe('It uses v1.2.3 of the tool.');
    expect(firstSentence('word '.repeat(80)).length).toBeLessThanOrEqual(161);
  });
});

describe('lines from before', () => {
  const run = (messages: Message[], prs: PullRequest[] = []) => quietOldLines({ messages, prs, tasks: [] });

  it('hides what the app did to itself, and keeps what needs you', () => {
    const all = [sys('Ran the setup command in web: npm ci (7s)'), sys('Interjected mid-turn.'), sys('Checking on its background work (1 of 5).'), sys('The setup command failed in web: npm ci. The task was told.'), sys('Stopped.'), sys('Picked up again · new branch fix/x from main'), msg('user', 'Interjected mid-turn.')];
    expect(run(all)).toBe(true);
    expect(shown(all)).toEqual(['The setup command failed in web: npm ci. The task was told.', 'Stopped.', 'Picked up again · new branch fix/x from main', 'Interjected mid-turn.']);
    // Still in the record, and nothing left to do the next time.
    expect(all).toHaveLength(7);
    expect(run(all)).toBe(false);
  });

  it('makes one line of a pull request’s many, where the first one was', () => {
    const all = [sys('Pull request opened.'), sys('Auto-merge armed in Surfers (squash) for #42 — will merge as soon as checks pass while your Mac is awake.'), msg('assistant', 'On it.'), sys('web #42: a check is failing.'), sys('Autofix try 1 of 3: Tests failed on web #42. Fixing it.'), sys('web #42: checks pass after one autofix try.'), sys('web #42: checks pass.'), sys('Auto-merged pull request #42 (squash) after checks passed.')];
    run(all);
    expect(shown(all)).toEqual(['#42 Merged', 'On it.']);
  });

  it('goes by how the pull request stands, when it is still followed', () => {
    const all = [sys('Pull request opened.'), sys('web #42: checks pass.')];
    run(all, [pr({ state: 'merged' })]);
    expect(shown(all)).toEqual(['#42 Merged']);
    expect(all[0].pr!.id).toBe('pr1');
  });

  it('keeps a problem at the end, short', () => {
    const all = [sys('Pull request opened.'), msg('assistant', 'Hm.'), sys('Autofix stopped on web #42. No fix pushed: GitHub has no machine free. It retried twice.')];
    run(all);
    expect(shown(all)).toEqual(['Hm.', '#42 needs you. No fix pushed: GitHub has no machine free.']);
    expect(taskMessages([...all], 't')[1].pr).toMatchObject({ needs: true, more: 'No fix pushed: GitHub has no machine free. It retried twice.' });
  });

  it('tells two pull requests apart, and leaves lines it can’t place', () => {
    const two = [sys('2 pull requests opened.', 'a'), sys('Merged pull request #1.', 'a'), sys('Merged pull request #2.', 'a')];
    run(two);
    expect(shown(two, 'a')).toEqual(['#1 Merged', '#2 Merged']);
    const alone = [sys('Pull request opened.', 'b')];
    expect(run(alone)).toBe(false);
    const same = [sys('Merged pull request #7.', 'c')];
    expect(run(same, [pr({ id: 'x', taskId: 'c', number: 7 }), pr({ id: 'y', taskId: 'c', number: 7, folderName: 'api' })])).toBe(false);
  });
});

describe('a turn’s data changes', () => {
  const data = (collection: string, summary: string, undone?: boolean) => msg('data', '', { dataChange: { entryId: 'e' + n, collection, summary, rev: 1, ...(undone ? { undone } : {}) } });

  it('are one line per turn, with every change behind it', () => {
    const a = data('launch', '1 row changed · Button');
    const b = data('launch', '1 row changed · Tests');
    const c = data('posts', '+1 row');
    const list = foldData([msg('user', 'go'), msg('run'), a, msg('assistant', 'Now the tests.', { progress: true }), b, msg('assistant', 'Done.'), msg('user', 'more'), c]);
    expect(list.map((m) => m.role)).toEqual(['user', 'run', 'data', 'assistant', 'assistant', 'user', 'data']);
    expect(list[2].changes!.map((x) => x.id)).toEqual([a.id, b.id]);
    expect(dataTitle(list[2].changes!)).toBe('Updated launch, 2 changes');
    expect(dataTitle(list[6].changes!)).toBe('Updated posts, 1 change');
    // The same objects again while nothing changed, so its row isn't drawn again.
    expect(foldData([a, b])[0]).toBe(foldData([a, b])[0]);
  });

  it('count only what still holds', () => {
    const steps = (...u: boolean[]) => u.map((x, i) => ({ id: String(i), change: { entryId: '', collection: 'launch', summary: '', rev: 1, undone: x } }));
    expect(dataTitle(steps(true, false))).toBe('Updated launch, 1 change');
    expect(dataTitle(steps(true, true))).toBe('Undid 2 changes to launch');
  });
});

it('a finished report shows only with files or something missing', () => {
  const t = (status: string, report: object) => saysSomething({ status, report: { files: [], notes: 0, ...report } } as unknown as Task);
  expect(t('ready', {})).toBe(false);
  expect(t('ready', { incomplete: 'The phone was locked.' })).toBe(true);
  expect(t('done', { files: [{ path: 'a', size: 1 }] })).toBe(true);
});
