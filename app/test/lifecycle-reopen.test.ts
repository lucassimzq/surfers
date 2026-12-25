import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { botThreads, sentKey } from '../src/shared/bot-threads';
import { PR_DESC } from './pr-desc';
import type { Message, Task } from '../src/shared/types';
import { api, app, engine, g, project, settle, state, task, taskTurns, text, tmp, toolOf, useLifecycleApp } from './lifecycle-kit';

/* Reopening a Done task by writing to it, and closing one from the lead. */

useLifecycleApp();

describe('reopening a Done task', { timeout: 20_000 }, () => {
  it('carries on the same branch when its work was not merged', async () => {
    const p = await project('local');
    const t = await task(p.id);
    const branch = t.branch;
    const lead = await app.orch.closeTask(t.id, 'Not needed any more.');
    expect(lead).toContain('Closed');
    await settle();
    let now = app.store.task(t.id);
    expect(now).toMatchObject({ status: 'done', line: 'Closed: not needed any more.' });
    expect(now.worktrees[0].removed).toBe(true);
    expect(g(path.join(tmp, 'app'), 'branch', '--list', branch)).toContain(branch);

    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Also fix the logout button' });
    // Busy at once, while its copy is made again, so the chat shows it working.
    expect(app.store.task(t.id)).toMatchObject({ status: 'working', line: 'Reopened.', busy: true });
    await app.orch.idle();
    now = app.store.task(t.id);
    expect(now.status).toBe('ready');
    expect(now.worktrees[0]).toMatchObject({ removed: false, merged: false, branch });
    expect(fs.existsSync(now.worktrees[0].path)).toBe(true);
    expect(g(now.worktrees[0].path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    const msgs = (await state()).messages.filter((m: Message) => m.taskId === t.id);
    expect(msgs.filter((m: Message) => m.role === 'system').map((m: Message) => m.text)).toContain('Reopened');
    const turn = taskTurns().at(-1)!;
    expect(turn.prompt).toContain(`on your branch ${branch} as you left it`);
    expect(turn.prompt).toMatch(/Also fix the logout button$/);
    // The same session carries on, with a recap only for engines that can't open it.
    expect(turn.sessionId).toBe(taskTurns()[0].sessionId || app.store.task(t.id).sessionId);
    expect(turn.fallback).toContain('Brief: Fix the login button');
    expect(turn.fallback).toContain('- [x] Check the result');
  });

  it('starts a new branch from the latest base when you write to it after its work was merged, and says so', async () => {
    const p = await project('local');
    const a = path.join(tmp, 'app');
    const t = await task(p.id);
    const branch = t.branch;
    await api('POST', `/api/tasks/${t.id}/merge`);
    await settle();
    expect(g(a, 'branch', '--list', branch)).toBe('');

    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Add a test for it' });
    await app.orch.idle();
    const now = app.store.task(t.id);
    expect(now.worktrees[0].branch).toBe(branch + '-2');
    expect(now.branch).toBe(branch);
    // The new copy starts from main, which has the merged work.
    expect(fs.readFileSync(path.join(now.worktrees[0].path, 'FAKE_CHANGE.md'), 'utf8')).toContain('Fake change');
    const lines = (await state()).messages.filter((m: Message) => m.taskId === t.id && m.role === 'system').map((m: Message) => m.text);
    expect(lines).toContain(`Picked up again · new branch ${branch}-2 from main`);
    const turn = taskTurns().at(-1)!;
    expect(turn.prompt).toContain(`on a new branch ${branch}-2`);
    expect(turn.prompt).toContain('Your earlier work is already merged into main');
    expect(turn.system).toContain(`on branch ${branch}-2`);
    expect(now.status).toBe('ready');

    // Merged again and reopened again: -3.
    await api('POST', `/api/tasks/${t.id}/merge`);
    await settle();
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'One more' });
    await app.orch.idle();
    expect(app.store.task(t.id).worktrees[0].branch).toBe(branch + '-3');
  });

  it('stays open after you reopen it, even when you only asked something, until you mark it done', async () => {
    const p = await project('local');
    const t = await task(p.id);
    await api('POST', `/api/tasks/${t.id}/merge`);
    await settle();
    // Merged, it stays Ready (settled); you resolve it, then reopen it by writing.
    await api('POST', `/api/tasks/${t.id}/done`);
    await settle();
    expect(app.store.task(t.id).status).toBe('done');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'which file did you change?' });
    await settle();
    let now = app.store.task(t.id);
    expect(now.status).toBe('ready');
    expect(now.reopenedAt).toBeTypeOf('number');
    expect(now.nextSteps?.map((s) => s.label)).toContain('Mark it done');
    expect(taskTurns().at(-1)!.prompt).toContain('It stays open (Ready) until the owner says it is done');
    // A second question doesn't close it either.
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'and why?' });
    await settle();
    expect(app.store.task(t.id).status).toBe('ready');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Mark it done' });
    await settle();
    now = app.store.task(t.id);
    expect(now.status).toBe('done');
    expect(now.reopenedAt).toBeUndefined();
  });

  it('is not closed again by the pull request that closed it before it was reopened', async () => {
    const p = await project();
    engine.script = async (req) => {
      if (/^\[The owner reopened/.test(req.prompt)) {
        await toolOf(req, 'finish').run({ summary: 'Answered.' });
        return { sessionId: 's1' };
      }
      return undefined;
    };
    const t = await task(p.id);
    await text(toolOf(taskTurns()[0], 'open_pr').run(PR_DESC));
    await text(toolOf(taskTurns()[0], 'merge').run(PR_DESC));
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'ready', settled: { kind: 'merged' } });
    await api('POST', `/api/tasks/${t.id}/done`);
    await settle();
    expect(app.store.task(t.id).status).toBe('done');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Does it handle empty names?' });
    await settle();
    expect(app.store.task(t.id).status).toBe('ready');
    // The PR poll looks at Ready tasks again: the old merged PR doesn't resolve it.
    await api('POST', '/api/prs/refresh');
    await settle();
    expect(app.store.task(t.id).status).toBe('ready');
  });

  it('reopens from the lead: message_task reaches a Done task, and the lead is told to use it', async () => {
    const p = await project('none');
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    await app.orch.resolveTask((await state()).tasks[0].id);
    const t = (await state()).tasks[0];
    expect(t.status).toBe('done');
    const lead = engine.reqs.find((r) => r.role === 'lead')!;
    expect(lead.system).toContain('send it to that task with message_task instead of starting a new one');
    expect(lead.system).toContain('Use close_task only when the owner asks');
    const said = await text(toolOf(lead, 'message_task').run({ task_id: t.id, text: 'Add the pricing page too' }));
    expect(said).toBe(`Sent. "${t.title}" was Resolved, so it reopened and picks up where it left off. Its card shows in the chat; name it by its title when you tell the owner.`);
    await app.orch.idle();
    // That turn started the task under the same message of yours: it already hangs there, so no second card.
    expect((await state()).messages.some((m: Message) => m.cardSent)).toBe(false);
    const msgs = (await state()).messages.filter((m: Message) => m.taskId === t.id);
    // Signed with the crew member's name, as the Mac calls it, not "the lead".
    expect(msgs.some((m: Message) => m.role === 'system' && m.text === `From ${p.name}: Add the pricing page too` && m.app?.kind === 'note' && m.app.from === p.name)).toBe(true);
    expect(msgs.some((m: Message) => m.role === 'user')).toBe(false);
    expect(msgs.some((m: Message) => /^From the lead:/.test(m.text))).toBe(false);
    expect(msgs.some((m: Message) => m.role === 'system' && m.text === 'Reopened')).toBe(true);
    expect(taskTurns().at(-1)!.prompt).toContain('Add the pricing page too');
  });

  it('leaves a tagged card under your message when the lead reopens or messages a task', async () => {
    const p = await project('none');
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'design a feature' });
    await app.orch.idle();
    const t = (await state()).tasks[0];
    await app.orch.resolveTask(t.id);
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'the feature needs a pricing page' });
    await app.orch.idle();
    const ask = (await state()).messages.find((m: Message) => m.role === 'user' && m.text === 'the feature needs a pricing page')!;
    const lead = engine.reqs.filter((r) => r.role === 'lead').at(-1)!;
    await text(toolOf(lead, 'message_task').run({ task_id: t.id, text: 'Add the pricing page' }));
    // Twice in the same turn: still one card.
    expect(await text(toolOf(lead, 'message_task').run({ task_id: t.id, text: 'And a FAQ' }))).toBe('Sent.');
    const cards = (await state()).messages.filter((m: Message) => m.role === 'card' && m.cardSent);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ cardTaskId: t.id, cardSent: 'reopened', cardFrom: ask.id });
    const s = await state();
    const out = botThreads(s.messages.filter((m: Message) => m.projectId === p.id && !m.taskId), s.tasks);
    expect(out.under.get(ask.id)?.map((x: Task) => x.id)).toEqual([t.id]);
    expect(out.sent.get(sentKey(ask.id, t.id))).toBe('reopened');
  });

  it('reopens through the phone message endpoint the same way, and waits Ready with your change', async () => {
    const p = await project('none');
    const t0 = await task(p.id);
    await app.orch.resolveTask(t0.id);
    const t = app.store.task(t0.id);
    expect(t.status).toBe('done');
    await api('POST', `/api/tasks/${t.id}/messages`, { text: 'Add a summary at the top' });
    expect(app.store.task(t.id).status).toBe('working');
    await app.orch.idle();
    expect(app.store.task(t.id).status).toBe('ready');
  });
});

describe('close_task', { timeout: 20_000 }, () => {
  it('closes a task when the owner asks the lead, stopping it if it is working', async () => {
    const p = await project('local');
    await api('POST', `/api/projects/${p.id}/messages`, { text: 'fix it, but ask me first' });
    for (let i = 0; i < 60 && (await state()).tasks[0]?.status !== 'needs'; i++) await new Promise((r) => setTimeout(r, 50));
    const t = (await state()).tasks[0];
    expect(t.status).toBe('needs');
    const lead = engine.reqs.find((r) => r.role === 'lead')!;
    const said = await text(toolOf(lead, 'close_task').run({ task_id: t.id, reason: 'The owner dropped it' }));
    expect(said).toBe(`Closed "${t.title}". Its branch stays, and messaging it reopens it.`);
    await settle();
    expect(app.store.task(t.id)).toMatchObject({ status: 'done', line: 'Closed: the owner dropped it.', busy: false });
    expect(await text(toolOf(lead, 'close_task').run({ task_id: t.id, reason: 'again' }))).toBe('That task is already done.');
  });
});
