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
    // A card isn't words, hidden or drawn: the run above it still says what is happening.
    expect(runShowsAtEnd(msgs)).toBe(true);
    expect(runShowsAtEnd(msgs, threads.hidden)).toBe(true);
  });

  it('still shows the working line when words come after the run', () => {
    const msgs = [msg('u1', 'user'), msg('r1', 'run', { run: live }), msg('c1', 'card', { cardTaskId: 't1' }), msg('a1', 'assistant', { text: 'Started it.' })];
    expect(runShowsAtEnd(msgs, new Set(['c1']))).toBe(false);
    expect(runShowsAtEnd([...msgs.slice(0, 2), msg('u2', 'user', { text: 'And the website?' })])).toBe(false);
  });

  // The bug: while one crew member asked another, the chat showed "Asked Job Searcher" in the run and again under it.
  it('shows one line when only cards and lines came after the run: nothing was said since', () => {
    const start = [msg('u1', 'user'), msg('r1', 'run', { run: live })];
    for (const role of ['talk', 'memory', 'data', 'artifact', 'image', 'form', 'access', 'card', 'routine'] as const) {
      expect(runShowsAtEnd([...start, msg('x1', role)]), role).toBe(true);
    }
    expect(runShowsAtEnd([...start, msg('x1', 'talk'), msg('x2', 'memory')])).toBe(true);
    // A run that ended, or one with no step yet, shows nothing itself: the working line stays.
    expect(runShowsAtEnd([msg('u1', 'user'), msg('r1', 'run', { run: { ...live, live: false } }), msg('x1', 'talk')])).toBe(false);
  });
});
