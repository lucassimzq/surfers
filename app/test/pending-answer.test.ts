import { afterEach, describe, expect, it, vi } from 'vitest';
import { PENDING_STALE_MS, clearPendingAnswers, openQuestionKeys, pendingAnswer, sendAnswer, settleAnswers, threadQuestionKey } from '../src/ui/pending-answer';

afterEach(() => {
  clearPendingAnswers();
  vi.useRealTimers();
});

describe('pending answers', () => {
  it('shows as sending at once and stays until the question leaves the state', async () => {
    let finish!: () => void;
    const sent = sendAnswer('q1', 'Allow', () => new Promise<void>((r) => (finish = r)), () => {});
    expect(pendingAnswer('q1')).toBe('Allow');
    finish();
    expect(await sent).toBe(true);
    // The send went through but the screen still shows the question: it keeps waiting.
    settleAnswers(['q1']);
    expect(pendingAnswer('q1')).toBe('Allow');
    settleAnswers([]);
    expect(pendingAnswer('q1')).toBeUndefined();
  });

  it('ignores a second tap while the first is on its way', async () => {
    const send = vi.fn(() => Promise.resolve());
    await sendAnswer('q1', 'Allow', send, () => {});
    expect(await sendAnswer('q1', 'Deny', send, () => {})).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(pendingAnswer('q1')).toBe('Allow');
  });

  it('gives the buttons back when the send fails', async () => {
    const onError = vi.fn();
    expect(await sendAnswer('q1', 'Allow', () => Promise.reject(new Error("Can't reach your Mac")), onError)).toBe(false);
    expect(pendingAnswer('q1')).toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('treats "already answered" as sent, not as an error', async () => {
    const onError = vi.fn();
    expect(await sendAnswer('q1', 'Allow', () => Promise.reject(new Error('That question was already answered')), onError)).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    expect(pendingAnswer('q1')).toBe('Allow');
  });

  it('lets go after a while if the question never goes away', async () => {
    vi.useFakeTimers();
    await sendAnswer('q1', 'Allow', () => Promise.resolve(), () => {});
    vi.advanceTimersByTime(PENDING_STALE_MS + 1);
    expect(pendingAnswer('q1')).toBeUndefined();
  });

  it('lists open task and thread questions', () => {
    const keys = openQuestionKeys({
      tasks: [{ question: { id: 'q1' } }, {}],
      threads: [{ id: 'th1', question: { text: 'Keep going?' } }, { id: 'th2' }],
    });
    expect(keys).toEqual(['q1', threadQuestionKey('th1', 'Keep going?')]);
  });
});
