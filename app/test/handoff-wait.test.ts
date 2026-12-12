import { describe, it, expect } from 'vitest';
import { waitAlts, waitCopy, resetWords } from '../src/shared/handoff-wait';

/* The task's card while a request it passed on waits for the lead's AI (Handoff.wait). The iPhone's HandoffWait mirrors it. */

describe('handoff wait card', () => {
  const now = new Date(2026, 11, 11, 14, 0).getTime();
  const at = new Date(2026, 11, 11, 15, 40).getTime();

  it('offers the task’s own AI first, never the one that is out or another that is out of usage', () => {
    expect(waitAlts('claude', ['claude', 'gemini', 'codex'], undefined, 'codex', now)).toEqual(['codex', 'gemini']);
    expect(waitAlts('claude', ['claude', 'gemini', 'codex'], { gemini: { limitedUntil: at } }, undefined, now)).toEqual(['codex']);
    expect(waitAlts('claude', ['claude'], undefined, 'claude', now)).toEqual([]);
  });

  it('says until when, and what the tap does', () => {
    const c = waitCopy('Surfers Dev', { agent: 'claude', why: 'limit', resetAt: at }, 'codex', now);
    expect(c.title).toBe('Surfers Dev is waiting on Claude');
    expect(c.body).toBe(`Claude hit its usage limit. Your request is saved and goes to Surfers Dev by itself at ${resetWords(at, now)}, or run Surfers Dev on ChatGPT now.`);
    expect(waitCopy('Surfers Dev', { agent: 'claude', why: 'limit' }, undefined, now).body).toBe('Claude hit its usage limit. Your request is saved and goes to Surfers Dev by itself once Claude can take it.');
    expect(waitCopy('Surfers Dev', { agent: 'claude', why: 'signin' }, 'codex', now)).toEqual({ title: "Surfers Dev's Claude sign-in expired", body: "Your request is saved. Sign in again in Surfers Dev's chat, or run Surfers Dev on ChatGPT now." });
  });

  it('names the day when the reset isn’t today', () => {
    expect(resetWords(at + 24 * 3600_000, now)).toMatch(/ on Saturday$/);
    expect(resetWords(at, now)).not.toMatch(/ on /);
  });
});
