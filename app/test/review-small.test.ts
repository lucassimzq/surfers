// Small review fixes: a queued message is told apart from one you just sent with the same words; a thread's step count
// reaches open windows at once.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { queuedIn, type PendingSend } from '../src/ui/pending-send';
import { startApp } from '../src/server/main';
import { FakeEngine } from '../src/server/engine';
import { FileSecrets } from '../src/server/secrets';
import type { QueuedPrompt, Thread } from '../src/shared/types';

describe('queuedIn', () => {
  const sent: PendingSend = { id: 'pend_1', chat: 'lead:p', text: 'Run the tests', at: 2000, base: 0 };
  const q = (createdAt: number): QueuedPrompt => ({ id: 'q', projectId: 'p', text: 'Run the tests', kind: 'next', createdAt }) as QueuedPrompt;
  it('counts a queued message made after you sent it', () => {
    expect(queuedIn({ queued: [q(2050)] }, sent)).toBe(true);
  });
  it('does not take an older queued message with the same words for the one you just sent', () => {
    expect(queuedIn({ queued: [q(500)] }, sent)).toBe(false);
  });
});

describe('thread steps', () => {
  let tmp = '';
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  afterEach(async () => {
    await app?.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });
  it('a step taken tells open windows, with the thread as the hint', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-steps-'));
    const data = path.join(tmp, 'data');
    fs.mkdirSync(data);
    app = await startApp({ dataDir: data, port: 0, engine: new FakeEngine(), secrets: new FileSecrets(data), token: 'tok' });
    const orch = app.orch as unknown as { store: { changed: (h?: unknown) => void }; takeStep: (th: Thread, held: { to: string; text: string }) => boolean };
    const hints: unknown[] = [];
    const real = orch.store.changed.bind(orch.store);
    orch.store.changed = (h?: unknown) => (hints.push(h), real(h));
    const th = { id: 'th1', groupId: 'g', title: 't', createdAt: 0, lastActivity: 0, lastLine: '', steps: 0, stepLimit: 3 } as Thread;
    expect(orch.takeStep(th, { to: 'b', text: 'hi' })).toBe(true);
    expect(th.steps).toBe(1);
    expect(hints).toContainEqual({ threads: ['th1'] });
  });
});

describe('next steps sent by the crew member', () => {
  it('count as a pick whether signed with its name or, in older chats, "From the lead"', async () => {
    const { nextCardPlace } = await import('../src/shared/next-steps');
    const t = { id: 't', projectId: 'p', status: 'ready', busy: false, readyAt: 10, nextSteps: [{ label: 'Add the pricing page' }] } as never;
    const msgs = (text: string) => [{ id: 'a', projectId: 'p', taskId: 't', role: 'assistant', text: 'Done.', at: 20 }, { id: 'u', projectId: 'p', taskId: 't', role: 'user', text, at: 30 }] as never;
    expect(nextCardPlace(t, msgs('From Ana: Add the pricing page'))?.picked).toBe(0);
    expect(nextCardPlace(t, msgs('From the lead: Add the pricing page'))?.picked).toBe(0);
  });
});
