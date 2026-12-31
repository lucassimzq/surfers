import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cleanChecklist } from '../src/server/orchestrator';
import { checklistCount, nextCardPlace } from '../src/shared/next-steps';
import { PR_DESC } from './pr-desc';
import type { Message, PullRequest, Task } from '../src/shared/types';
import { api, app, engine, g, project, settle, state, task, taskTurns, text, tmp, toolOf, useLifecycleApp } from './lifecycle-kit';

/* What a task shows at the end of a turn: the Fixed and left list, its next steps, and a pick it waits on. */

useLifecycleApp();

describe('Fixed and left', () => {
  it('replaces the whole list on each call and keeps it on the task', async () => {
    const p = await project('none');
    let said = '';
    engine.script = async (req) => {
      const list = toolOf(req, 'update_checklist');
      await list.run({ items: [{ text: 'Read the brief', done: false }, { text: 'Fix it', done: false }] });
      said = await text(list.run({ items: [{ text: '  Read   the brief ', done: true }, { text: '', done: true }, { text: 'Fix it', done: false }, { text: 'Add a test', done: false }] }));
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(said).toBe('Saved. 1 of 3 done.');
    expect(app.store.task(t.id).checklist).toEqual([
      { text: 'Read the brief', done: true },
      { text: 'Fix it', done: false },
      { text: 'Add a test', done: false },
    ]);
    expect(checklistCount(app.store.task(t.id))).toBe('1 of 3');
  });

  it('refuses finish while items are open, unless it says what is missing', async () => {
    const p = await project('none');
    const answers: string[] = [];
    engine.script = async (req) => {
      await toolOf(req, 'update_checklist').run({ items: [{ text: 'Read the brief', done: true }, { text: 'Fix it', done: false }] });
      answers.push(await text(toolOf(req, 'finish').run({ summary: 'Done.' })));
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(answers[0]).toMatch(/^Not yet\. One item on your list is still open: "Fix it"/);
    expect(answers[0]).toContain('ask_user');
    // It ended without finishing, so the app wraps up from its last reply; the list is still open.
    expect(app.store.task(t.id).checklist?.filter((x) => !x.done)).toHaveLength(1);
  });

  it('is cleaned of empty and overlong items', () => {
    expect(cleanChecklist([{ text: 'x'.repeat(200), done: true }, { text: ' ' }, null, { text: 'ok', done: 'yes' }])).toEqual([
      { text: 'x'.repeat(160), done: true },
      { text: 'ok', done: false },
    ]);
    expect(cleanChecklist('nope')).toEqual([]);
  });

  it('is written and ticked off by the fake engine, so the demo shows it', async () => {
    const p = await project('local');
    const t = await task(p.id);
    expect(t.checklist).toEqual([
      { text: 'Read the brief', done: true },
      { text: 'Make the change', done: true },
      { text: 'Check the result', done: true },
    ]);
  });
});

describe('next steps', { timeout: 20_000 }, () => {
  const finishWith = (steps: unknown) => {
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'x.md'), req.prompt + '\n');
      await toolOf(req, 'finish').run({ summary: 'Changed x.', next_steps: steps });
      return { sessionId: 's1' };
    };
  };

  const labels = (id: string) => app.store.task(id).nextSteps?.map((s) => s.label);
  const say = async (id: string, text: string) => {
    await api('POST', `/api/tasks/${id}/messages`, { text });
    await app.orch.idle();
  };

  it('shows one true step for the work, in the app’s own words, and one idea of the agent’s', async () => {
    const p = await project();
    finishWith([
      { label: 'Open a pull request', line: 'For review.' },
      { label: 'Merge it' },
      { label: 'Add a test' },
      { label: 'One too many' },
    ]);
    const t = await task(p.id);
    expect(t.nextSteps).toEqual([{ label: 'Open a pull request', line: 'Pushes the branch and opens one for review.', recommended: true }, { label: 'Add a test' }]);
  });

  it('never offers what is done: opening a pull request turns into merging it, with no finish in between', async () => {
    const p = await project();
    finishWith([{ label: 'Open a pull request' }, { label: 'Add a test' }]);
    const t = await task(p.id);
    // The tapped step: the agent opens it and only replies.
    engine.script = async (req) => {
      expect(app.store.task(t.id).nextSteps).toBeUndefined();
      await toolOf(req, 'open_pr').run(PR_DESC);
      req.onText('The pull request is open: #7.');
      return { sessionId: 's1' };
    };
    await say(t.id, 'Open a pull request');
    expect(labels(t.id)).toEqual(['Merge PR #7']);
  });

  it('shows no old idea under an answer, and never offers the same one twice', async () => {
    const p = await project();
    finishWith([{ label: 'Add a test' }]);
    const t = await task(p.id);
    expect(labels(t.id)).toEqual(['Open a pull request', 'Add a test']);
    engine.script = async (req) => {
      req.onText('It is x.md.');
      return { sessionId: 's1' };
    };
    await say(t.id, 'which file is it?');
    expect(labels(t.id)).toEqual(['Open a pull request']);
    finishWith([{ label: 'add a  test' }, { label: 'Write the docs' }]);
    await say(t.id, 'one more thing');
    expect(labels(t.id)).toEqual(['Open a pull request', 'Write the docs']);
  });

  it('takes the merge step away while auto-merge is on, and brings it back when that is cancelled', async () => {
    const p = await project();
    finishWith(undefined);
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    await api('POST', '/api/prs/refresh');
    await app.orch.idle();
    expect(labels(t.id)).toEqual(['Merge PR #7']);
    const pr = app.store.data.prs[0];
    pr.autoMerge = { mode: 'host', method: 'squash', armedAt: 1 };
    await app.orch.refreshPrs();
    expect(labels(t.id)).toBeUndefined();
    await api('DELETE', `/api/prs/${pr.id}/auto-merge`);
    expect(labels(t.id)).toEqual(['Merge PR #7']);
  });

  /** Sets a pull request's state and has the app look at the steps again, as its regular check does. */
  const nowPr = async (number: number, is: Partial<PullRequest>) => {
    const pr = app.store.data.prs.find((r) => r.number === number)!;
    Object.assign(pr, { state: 'open', checks: 'pass', mergeable: 'clean' }, is);
    await (app.orch as unknown as { refreshPrSteps(r: PullRequest): Promise<void> }).refreshPrSteps(pr);
  };

  it('offers each step once while its pull request changes state again and again, and none that is over', async () => {
    const p = await project();
    finishWith(undefined);
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    await app.orch.idle();
    for (let round = 0; round < 2; round++) {
      for (let look = 0; look < 3; look++) {
        await nowPr(7, { mergeable: 'conflicts' });
        expect(labels(t.id)).toEqual(['Fix the conflicts on PR #7']);
      }
      await nowPr(7, { checks: 'fail', autofixOff: true } as Partial<PullRequest>);
      expect(labels(t.id)).toEqual(['Fix the failed checks on PR #7']);
      await nowPr(7, { checks: 'pending' });
      expect(labels(t.id)).toEqual(['Merge PR #7 when checks pass']);
      await nowPr(7, {});
      expect(labels(t.id)).toEqual(['Merge PR #7']);
    }
    // Saved by a version that took its own step for the agent's idea: it goes at the next look, after a restart too.
    app.store.task(t.id).nextIdea = { label: 'Fix the conflicts on PR #7' };
    await nowPr(7, { mergeable: 'conflicts' });
    expect(labels(t.id)).toEqual(['Fix the conflicts on PR #7']);
    expect(app.store.task(t.id).nextIdea).toBeUndefined();
  });

  it('leaves out an agent’s own words for what the app offers itself', async () => {
    const p = await project();
    finishWith([{ label: 'Resolve the merge conflicts' }, { label: 'Fix the failing checks on #7' }, { label: 'Fix the conflicts between the two date formats' }]);
    const t = await task(p.id);
    expect(labels(t.id)).toEqual(['Open a pull request', 'Fix the conflicts between the two date formats']);
  });

  it('offers a step for each of two pull requests that need different things', async () => {
    const p = await project();
    finishWith([{ label: 'Add a test' }]);
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/open-pr`);
    await app.orch.idle();
    const first = app.store.data.prs[0];
    app.store.data.prs.push({ ...first, id: 'pr_second', number: 8, url: first.url.replace(/7$/, '8'), state: 'open', checks: 'pass', mergeable: 'conflicts' });
    for (let look = 0; look < 2; look++) {
      await nowPr(7, { checks: 'fail', autofixOff: true } as Partial<PullRequest>);
      expect(labels(t.id)).toEqual(['Fix the failed checks on PR #7', 'Fix the conflicts on PR #8', 'Add a test']);
    }
    await nowPr(7, { mergeable: 'conflicts' });
    expect(labels(t.id)).toEqual(['Fix the conflicts on PRs #7 and #8', 'Add a test']);
  });

  it('takes a tapped step once, however many copies of it are pressed', async () => {
    const p = await project();
    finishWith(undefined);
    const t = await task(p.id);
    const body = { text: 'Open a pull request', idempotencyKey: `next:${t.id}::Open a pull request` };
    await Promise.all([1, 2, 3].map(() => api('POST', `/api/tasks/${t.id}/messages`, body)));
    await app.orch.idle();
    await api('POST', `/api/tasks/${t.id}/messages`, body);
    await app.orch.idle();
    expect(app.store.data.messages.filter((m) => m.taskId === t.id && m.role === 'user')).toHaveLength(1);
    expect(app.store.data.queued || []).toHaveLength(0);
  });

  it('takes a [!NEXT] block out of the words and checks its idea like any other', async () => {
    const p = await project();
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'x.md'), 'x\n');
      await toolOf(req, 'finish').run({ summary: 'Changed x.' });
      req.onText('Changed x.\n\n> [!NEXT]\n> - Merge it\n> - Add a test');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(app.store.data.messages.filter((m) => m.taskId === t.id && m.role === 'assistant').at(-1)!.text).toBe('Changed x.');
    expect(labels(t.id)).toEqual(['Open a pull request', 'Add a test']);
  });

  it('keeps one checked idea on the main chat’s last reply, until you write', async () => {
    const p = await project();
    engine.leadScript = async (req) => {
      req.onText('Three tasks are open.\n\n> [!NEXT]\n> - Merge #7\n> - Tidy the old branches\n> - Something else');
      return { sessionId: 'l1' };
    };
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'what is open?' });
    await app.orch.idle();
    const reply = () => app.store.data.messages.find((m) => !m.taskId && m.role === 'assistant')!;
    expect(reply()).toMatchObject({ text: 'Three tasks are open.', next: [{ label: 'Tidy the old branches' }] });
    engine.leadScript = async (req) => {
      expect(reply().next).toBeUndefined();
      req.onText('Done.');
      return { sessionId: 'l1' };
    };
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'Tidy the old branches' });
    await app.orch.idle();
    expect(app.store.data.messages.some((m) => m.next)).toBe(false);
  });

  it('offers a pull request or a local merge when the agent has no idea', async () => {
    const p = await project();
    finishWith(undefined);
    expect((await task(p.id)).nextSteps).toEqual([{ label: 'Open a pull request', line: 'Pushes the branch and opens one for review.', recommended: true }]);

    fs.rmSync(path.join(tmp, 'app'), { recursive: true, force: true });
    const q = await project('local');
    finishWith([{ label: 'Open a pull request' }]);
    expect((await task(q.id)).nextSteps).toEqual([{ label: 'Merge into main', line: "Merges it into your folder's branch.", recommended: true }]);
  });

  it('offers no pull request or merge for a task with nothing to ship', async () => {
    const p = await project();
    // Changed nothing (installed the app on the phone, say), and said a step was left: no Next card.
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Installed it on the phone.', incomplete: 'The phone was locked for the last check.' });
      return { sessionId: 's1' };
    };
    let t = await task(p.id);
    expect(t.hasChanges).toBe(false);
    expect(t.nextSteps).toBeUndefined();
    // Changed a file but said nothing_to_merge, with steps that only read like a pull request or a merge.
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'README.md'), 'signing team\n');
      await toolOf(req, 'finish').run({ summary: 'Installed it.', nothing_to_merge: true, next_steps: [{ label: 'Open a pull request', action: 'other' }, { label: 'Merge it into main' }, { label: 'Run the tests', action: 'other' }] });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'install it again' });
    await app.orch.idle();
    t = app.store.task(t.id);
    expect(labels(t.id)).toEqual(['Run the tests', 'Mark it done']);
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'README.md'), 'again\n');
      await toolOf(req, 'finish').run({ summary: 'Installed it.', nothing_to_merge: true });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'and once more' });
    await app.orch.idle();
    expect(labels(t.id)).toEqual(['Mark it done']);
  });

  it('offers no pull request when the brief says no PR, even with changes on a GitHub repo', async () => {
    const p = await project();
    finishWith([{ label: 'Open a pull request', action: 'open_pr' }, { label: 'Run the tests', action: 'other' }]);
    let t = await task(p.id, 'Branch housekeeping. Open no PR.');
    expect(t.hasChanges).toBe(true);
    expect(t.nextSteps).toEqual([{ label: 'Run the tests', recommended: true }]);
    // No steps from the agent: the app adds no "Open a pull request" of its own either.
    finishWith(undefined);
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'one more branch' });
    await app.orch.idle();
    t = app.store.task(t.id);
    expect(t.nextSteps).toBeUndefined();
    // The owner changes their mind: the latest word wins.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Actually, open a PR for it' });
    await app.orch.idle();
    expect(app.store.task(t.id).nextSteps?.[0].label).toBe('Open a pull request');
  });

  it('offers no pull request when the branch only has what main already has', async () => {
    const p = await project();
    // Your local main is behind the remote one the task started from (a reopened task starts from origin/main).
    const a = path.join(tmp, 'app');
    fs.writeFileSync(path.join(a, 'later.md'), 'merged on GitHub\n');
    g(a, 'add', '.');
    g(a, 'commit', '-q', '-m', 'merged elsewhere');
    g(a, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    g(a, 'reset', '-q', '--hard', 'HEAD~1');
    engine.script = async (req) => {
      // Started from origin's main, as a reopened task does.
      const w = app.store.data.tasks.at(-1)!.worktrees[0];
      g(path.join(req.cwd, 'app'), 'reset', '-q', '--hard', 'origin/main');
      w.baseCommit = g(a, 'rev-parse', 'origin/main');
      await toolOf(req, 'finish').run({ summary: 'Deleted old branches.', next_steps: [{ label: 'Open a pull request', action: 'open_pr' }] });
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Tidy branches');
    const done = app.store.task(t.id);
    expect(done.hasChanges).toBe(false);
    expect(done.nextSteps).toBeUndefined();
  });

  it('drops merge when there is nothing to merge', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Wrote it up.', next_steps: [{ label: 'Merge it', action: 'merge' }, { label: 'Make it shorter', action: 'other' }] });
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    expect(t.nextSteps).toEqual([{ label: 'Make it shorter', recommended: true }]);
  });

  it('lets a task merge its own pull request when the owner says so, and tells it how in the prompt', async () => {
    const p = await project();
    const t = await task(p.id);
    const req = taskTurns()[0];
    expect(req.system).toContain('next_steps');
    expect(req.system).toContain('update_checklist');
    const said = await text(toolOf(req, 'merge').run(PR_DESC));
    expect(said).toContain('Merged https://github.com/me/app/pull/7.');
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' }, line: 'Merged on github.' });
  });
});

describe("waiting on the owner's pick", { timeout: 20_000 }, () => {
  const CHOICE = 'Two ways.\n\n> [!CHOOSE] Which layout?\n> - A · List: One row each.\n> - B · Grid: Cards. (recommended)';

  it('stays Needs you, not Resolved, when a turn ends on a choice, and builds after the pick', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText(CHOICE);
      return { sessionId: 's1' };
    };
    let t = await task(p.id, 'Mock the drawer first, wait for my pick');
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(t.question).toBeUndefined();
    expect(t.readyAt).toBeUndefined();
    expect(t.nextSteps).toBeUndefined();
    expect(app.store.project(p.id).pending.some((x) => x.includes("waits for the owner's pick: Which layout?"))).toBe(true);
    const { thingsOf } = await import('../src/server/notify');
    expect(thingsOf(await state(), new Map()).some((x) => x.kind === 'needs' && x.taskId === t.id && x.body === 'Needs you: Which layout?')).toBe(true);
    // The pick (a tap on the choice card sends its text) goes to the task, which builds it in the same session.
    engine.script = async (req) => {
      expect(req.sessionId).toBe('s1');
      expect(req.prompt).toContain('B · Grid');
      await toolOf(req, 'finish').run({ summary: 'Built the grid.' });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'B · Grid' });
    await settle();
    t = app.store.task(t.id);
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
  });

  it('shows working from the moment you write while its turn is still ending, and does not go back to Needs you', async () => {
    const p = await project('none');
    let release!: () => void;
    const ending = new Promise<void>((r) => (release = r));
    engine.script = async (req) => {
      if (!req.sessionId) {
        req.onText(CHOICE);
        await ending; // The engine still closing after its last text, when you already see the choice.
        return { sessionId: 's1' };
      }
      expect(req.prompt).toContain('the name gets too long');
      req.onText('Shortened the names.');
      return { sessionId: 's1' };
    };
    const t = await app.orch.startTask(app.store.project(p.id), { title: 'Fix the login button', brief: 'Mock the drawer first' });
    await new Promise((r) => setTimeout(r, 50));
    // What the chat would show after each change: once your message is in, it never sits there without the working row.
    const after: string[] = [];
    app.store.onChange(() => {
      const x = app.store.task(t.id);
      const msgs = app.store.data.messages.filter((m: Message) => m.taskId === t.id);
      if (msgs.some((m: Message) => m.role === 'user')) after.push(`${x.status} ${x.busy ? 'busy' : 'idle'}`);
    });
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Nice, but the name gets too long' });
    expect(app.store.task(t.id)).toMatchObject({ status: 'working', busy: true });
    release();
    await app.orch.idle();
    // Busy and Working throughout, until your turn ends; only your turn decides how (a plain answer, so Ready, settled as finished).
    const end = after.findIndex((x) => x.endsWith('idle'));
    expect(end).toBeGreaterThan(0);
    expect(after.slice(0, end).filter((x) => x !== 'working busy')).toEqual([]);
    expect(after.slice(end).filter((x) => x !== 'ready idle')).toEqual([]);
    expect(app.store.task(t.id).settled?.kind).toBe('finished');
    // The lead isn't told it waits on your pick: you already answered.
    expect(app.store.project(p.id).pending.some((x) => x.includes("waits for the owner's pick"))).toBe(false);
  });

  it('stays Needs you when it calls finish with waiting_on_owner, even with nothing_to_merge', async () => {
    const p = await project('local');
    engine.script = async (req) => {
      await toolOf(req, 'show_artifact').run({ title: 'Drawer mock', content: '<p>mock</p>' });
      const said = await text(toolOf(req, 'finish').run({ summary: 'Which drawer do you want?', nothing_to_merge: true, waiting_on_owner: true }));
      expect(said).toMatch(/^Waiting: the task shows Needs you/);
      req.onText('Here is the mock. Which drawer do you want?');
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Mock the drawer first');
    expect(t).toMatchObject({ status: 'needs', line: 'Which drawer do you want?' });
    expect(t.readyAt).toBeUndefined();
    // The card's ask line is the question it waits on.
    const { askOf } = await import('../src/shared/task-meta');
    expect(askOf(t)).toBe('Which drawer do you want?');
  });

  it('waits on the owner, with no Next card, when it ends on a choice after calling finish', async () => {
    const p = await project();
    engine.script = async (req) => {
      fs.appendFileSync(path.join(req.cwd, 'app', 'x.md'), 'x\n');
      await toolOf(req, 'finish').run({ summary: 'Deleted the merged ones.', next_steps: [{ label: 'Open a pull request', action: 'open_pr' }] });
      req.onText('Deleted the merged branches. ' + CHOICE);
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(t.nextSteps).toBeUndefined();
  });

  it('sends it back for the options when it waits on you with nothing to pick from', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      if (taskTurns().length === 1) {
        // The options went into the finish summary, which the owner never sees.
        const said = await text(toolOf(req, 'finish').run({ summary: 'A: clean cut. B: keep old items.', waiting_on_owner: true }));
        expect(said).toContain('The owner has NOT seen any options yet');
        req.onText("I've sent the options above. I'll start building once you pick one.");
      } else {
        expect(req.prompt).toMatch(/^\[no options shown\]/);
        req.onText(CHOICE);
      }
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?', busy: false });
    const msgs = app.store.data.messages.filter((m: Message) => m.taskId === t.id);
    expect(msgs.filter((m: Message) => m.role === 'assistant').pop()!.text).toBe(CHOICE);
    expect(msgs.some((m: Message) => m.role === 'system' && m.text.includes('asked it to send them'))).toBe(true);
  });

  it('sends it back only once, and keeps waiting on you when it asks in words', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      if (taskTurns().length === 1) await toolOf(req, 'finish').run({ summary: 'Waiting.', waiting_on_owner: true });
      req.onText(taskTurns().length === 1 ? 'Pick one of the options above.' : 'Tell me which drawer you want.');
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t).toMatchObject({ status: 'needs', line: 'Tell me which drawer you want.' });
    expect(t.readyAt).toBeUndefined();
  });

  it('sends it back when it says "once you pick one" with no options and no finish', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText(taskTurns().length === 1 ? "I'll start building once you pick one." : CHOICE);
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
  });

  it('keeps the choice card in the last reply when the agent writes more after it', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText(CHOICE);
      req.onStep('Wrapped up', 'mcp__surfers__finish');
      const said = await text(toolOf(req, 'finish').run({ summary: 'Options sent.', waiting_on_owner: true }));
      expect(said).toContain('Your choice card is already in the chat');
      req.onText("I've sent the options above. I'll start building once you pick one.");
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(1);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    const said = app.store.data.messages.filter((m: Message) => m.taskId === t.id && m.role === 'assistant');
    expect(said).toHaveLength(1);
    expect(said[0].text).toBe(CHOICE + "\n\nI've sent the options above. I'll start building once you pick one.");
    // The card is still open: nothing was said after the reply that holds it.
    const { choiceState } = await import('../src/ui/reply-format');
    expect(choiceState(app.store.data.messages.filter((m: Message) => m.taskId === t.id), said[0].id)).toEqual({ kind: 'open' });
  });

  it('asks you itself when the task, sent back once, still shows nothing to answer', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'A: clean cut. B: keep old items.', waiting_on_owner: true });
      req.onText('The options are above.');
      return { sessionId: 's1' };
    };
    let t = await task(p.id, 'Plan it first');
    expect(taskTurns()).toHaveLength(2);
    expect(t.status).toBe('needs');
    expect(t.question).toMatchObject({ kind: 'error', text: 'It is waiting on you, but showed no options. It said: A: clean cut. B: keep old items.', options: ['Ask again'] });
    // Ask again sends it back for them once more.
    engine.script = async (req) => {
      expect(req.prompt).toMatch(/^\[no options shown\]/);
      req.onText(CHOICE);
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question!.id, answer: 'Ask again' });
    await settle();
    t = app.store.task(t.id);
    expect(t).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(t.question).toBeUndefined();
  });

  it('notifies you when it waits on a question asked in words', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'finish').run({ summary: 'Which drawer do you want?', waiting_on_owner: true });
      req.onText('Here is the mock. Which drawer do you want?');
      return { sessionId: 's1' };
    };
    const t = await task(p.id, 'Mock it first');
    expect(taskTurns()).toHaveLength(1);
    const { thingsOf } = await import('../src/server/notify');
    expect(thingsOf(await state(), new Map()).some((x) => x.kind === 'needs' && x.taskId === t.id && x.body === 'Needs you: Which drawer do you want?')).toBe(true);
  });

  it('does not send back a finished reply that only mentions options, and stays Ready when there was nothing to pick', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      req.onText('Added a theme dropdown so users can pick one of three themes. The options described above are documented.');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(taskTurns()).toHaveLength(1);
    expect(t.status).not.toBe('needs');
    // Sent back by mistake, a reply with no question goes on to its normal end instead of Needs you.
    const q = await project('none');
    engine.reqs.length = 0;
    engine.script = async (req) => {
      req.onText(taskTurns().length === 1 ? 'Built it.\n\nLet me know which you prefer.' : 'There is nothing to pick. The work is done.');
      return { sessionId: 's2' };
    };
    const u = await task(q.id);
    expect(taskTurns()).toHaveLength(2);
    expect(u.status).not.toBe('needs');
  });

  it('leaves a card the agent worked past as history, and uses a card with only notes after it', async () => {
    const p = await project('none');
    // It showed a card, decided itself, built and finished: Ready (settled as finished), not Needs you.
    engine.script = async (req) => {
      req.onText(CHOICE);
      req.onStep('Edited drawer.tsx', 'Edit');
      await toolOf(req, 'finish').run({ summary: 'Went with the grid.' });
      req.onText('Went with the grid and built it.');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
    expect(app.store.data.messages.filter((m: Message) => m.taskId === t.id && m.role === 'assistant')).toHaveLength(2);
    // A card, a note, a tool, then finish waiting with no closing text: the card is the question; nobody is sent back.
    const q = await project('none');
    engine.reqs.length = 0;
    engine.script = async (req) => {
      req.onText(CHOICE);
      req.onStep('Showed the mock', 'mcp__surfers__show_artifact');
      req.onText('Saved the mock.');
      req.onStep('Updated the list', 'mcp__surfers__update_checklist');
      await toolOf(req, 'finish').run({ summary: 'Mock shown.', waiting_on_owner: true });
      return { sessionId: 's2' };
    };
    const u = await task(q.id, 'Mock it first');
    expect(taskTurns()).toHaveLength(1);
    expect(u).toMatchObject({ status: 'needs', line: 'Which layout?' });
    expect(u.question).toBeUndefined();
  });

  it('is Needs you with Continue, not Ready, when a turn stops without finishing or a reply', async () => {
    const p = await project();
    // The agent ran one command and its plan ran out, without saying so: no finish, no closing reply.
    engine.script = async (req) => {
      req.onStep('Ran git branch -D old', 'Bash');
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t.status).toBe('needs');
    expect(t.question).toMatchObject({ kind: 'error', text: 'It stopped without finishing or saying what it did.', options: ['Continue'] });
    expect(t.readyAt).toBeUndefined();
    expect(t.nextSteps).toBeUndefined();
    // Continue picks up in the same session.
    engine.script = async (req) => {
      expect(req.prompt).toContain('Continue where you stopped');
      await toolOf(req, 'finish').run({ summary: 'Done.' });
      return { sessionId: 's1' };
    };
    await api('POST', `/api/tasks/${t.id}/answer`, { questionId: t.question!.id, answer: 'Continue' });
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'finished' } });
  });

  it('keeps an open form as the question when a turn ends on it', async () => {
    const p = await project('none');
    engine.script = async (req) => {
      await toolOf(req, 'ask_form').run({
        title: 'Drawer',
        sections: [
          {
            title: 'Look',
            questions: [
              { id: 'size', label: 'How wide?', type: 'text' },
              { id: 'side', label: 'Which side?', type: 'text' },
              { id: 'pin', label: 'Keep pinned?', type: 'yesno' },
            ],
          },
        ],
      });
      req.onText(CHOICE);
      return { sessionId: 's1' };
    };
    const t = await task(p.id);
    expect(t.status).toBe('needs');
    expect(t.question?.kind).toBe('form');
  });

  it('gives tasks the tools and rules for plan or mock first: show_artifact, ask_form and the choose block', async () => {
    const p = await project('local');
    const t = await task(p.id, 'Mock first: the drawer');
    const req = taskTurns()[0];
    for (const n of ['show_artifact', 'ask_form', 'ask_user', 'finish']) expect(req.tools.some((x) => x.name === n)).toBe(true);
    expect(req.system).toContain('plan, design or mock first');
    expect(req.system).toContain('Do not build and do not call finish before the owner answers');
    expect(req.system).toContain('> [!CHOOSE]');
    expect(req.system).toContain('you are not waiting on their pick');
    // The fake engine shows the mock, ends on a choice and waits; the owner's pick builds it.
    expect(app.store.task(t.id).status).toBe('needs');
    const msgs = (await state()).messages.filter((m: Message) => m.taskId === t.id);
    expect(msgs.some((m: Message) => m.role === 'artifact')).toBe(true);
    expect(msgs.some((m: Message) => m.role === 'assistant' && m.text.includes('[!CHOOSE]'))).toBe(true);
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'B and C · Close at the top and keep the chat' });
    await app.orch.idle();
    expect(app.store.task(t.id).status).toBe('ready');
  });
});

describe('where the Next card sits', () => {
  const t = (over: Partial<Task> = {}) => ({ status: 'ready', busy: false, readyAt: 100, nextSteps: [{ label: 'Merge PR #7', recommended: true }, { label: 'Take screenshots' }], ...over }) as Task;
  const m = (id: string, role: Message['role'], text: string, at: number) => ({ id, role, text, at });

  it('goes under the last reply, and is gone while the task works or asks', () => {
    const msgs = [m('a', 'assistant', 'Working on it', 50), m('b', 'assistant', 'Done, ready to merge.', 101), m('c', 'system', 'Pull request opened.', 102)];
    expect(nextCardPlace(t(), msgs)).toEqual({ replyId: 'b' });
    expect(nextCardPlace(t({ status: 'working', busy: true }), msgs)).toBeNull();
    expect(nextCardPlace(t({ question: { id: 'q', text: 'Which?' } as Task['question'] }), msgs)).toBeNull();
  });

  it('is left out with no steps, and sits at the end with no reply', () => {
    expect(nextCardPlace(t({ nextSteps: undefined }), [])).toBeNull();
    expect(nextCardPlace(t(), [])).toEqual({ replyId: '' });
  });
});
