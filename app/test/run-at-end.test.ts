import { describe, expect, it } from 'vitest';
import { runShowsAtEnd } from '../src/shared/run-at-end';
import { botThreads } from '../src/shared/bot-threads';
import type { Message, Run, Task } from '../src/shared/types';

const live: Run = { live: true, startedAt: 0, phases: [{ title: 'Used tools', state: 'live', steps: ['Started a task: Release readiness check for 0.1.0'], auto: true }] } as Run;
const msg = (id: string, role: Message['role'], extra: Partial<Message> = {}): Message => ({ id, projectId: 'p', role, text: '', at: 0, ...extra }) as Message;

describe('the lead chat working line', () => {
  // The bug: after start_task the chat showed "Starting <title> ›" (the live run) and a second "Starting <title>" under it.
  it('shows one line when the lead starts a task: its card hangs under your message, not after the run', () => {
    const msgs = [msg('u1', 'user', { text: 'Check if 0.1.0 is ready' }), msg('r1', 'run', { run: live }), msg('c1', 'card', { cardTaskId: 't1' })];
    const tasks = [{ id: 't1', projectId: 'p', title: 'Release readiness check for 0.1.0', status: 'working', fromMessageId: 'u1' } as Task];
    const threads = botThreads(msgs, tasks);
    expect(threads.hidden.has('c1')).toBe(true);
    // Without the hidden cards the card looks like the chat's last item, so the chat would add a second working line.
    expect(runShowsAtEnd(msgs)).toBe(false);
    expect(runShowsAtEnd(msgs, threads.hidden)).toBe(true);
  });

  it('still shows the working line when something drawn comes after the run', () => {
    const msgs = [msg('u1', 'user'), msg('r1', 'run', { run: live }), msg('c1', 'card', { cardTaskId: 't1' }), msg('a1', 'assistant', { text: 'Started it.' })];
    expect(runShowsAtEnd(msgs, new Set(['c1']))).toBe(false);
    // A card that is drawn in place (a routine's task) also counts.
    expect(runShowsAtEnd(msgs.slice(0, 3), new Set())).toBe(false);
  });
});
