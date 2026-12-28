import { useEffect, useSyncExternalStore } from 'react';
import { getActiveRemote, profileOf, scoped, type ProfileId } from './active-remote';

/**
 * Answers you tapped that the screen hasn't caught up with yet, keyed by question id. A tapped answer shows as
 * sending right away and stays that way until the question leaves the app's state, so a second tap can't hit
 * "already answered". Only a failed send brings the buttons back. The same question shows in several places
 * (the board, the task, a group thread), so this lives outside any one component. Kept per profile (scoped()).
 */
const pending = new Map<string, { answer: string; at: number }>();
const listeners = new Set<() => void>();
let version = 0;
/** After a send went through, the question should be gone with the next state. If it somehow isn't, give the buttons back. */
export const PENDING_STALE_MS = 30_000;

const emit = () => {
  version++;
  for (const l of listeners) l();
};

export function pendingAnswer(questionId: string): string | undefined {
  const key = scoped(questionId);
  const p = pending.get(key);
  if (p && Date.now() - p.at > PENDING_STALE_MS) {
    pending.delete(key);
    return undefined;
  }
  return p?.answer;
}

/** Was the error the server saying the question was already answered? Then the first tap got there: not a failure. */
export const alreadyAnswered = (e: unknown) => /already answered|nothing to answer/i.test((e as Error)?.message || '');

/**
 * Marks the answer as sending, runs the send, and keeps it marked until the question goes away (see settle).
 * Returns false without sending when an answer to this question is already on its way.
 */
export async function sendAnswer(questionId: string, answer: string, send: () => Promise<unknown>, onError: (e: Error) => void): Promise<boolean> {
  if (pendingAnswer(questionId) !== undefined) return false;
  const key = scoped(questionId);
  pending.set(key, { answer, at: Date.now() });
  emit();
  try {
    await send();
    return true;
  } catch (e) {
    if (alreadyAnswered(e)) return true;
    pending.delete(key);
    emit();
    onError(e as Error);
    return false;
  }
}

/** Forgets a profile's answers whose question is no longer open, so a new question with buttons starts fresh. */
export function settleAnswers(openQuestionIds: Iterable<string>, profile: ProfileId = getActiveRemote()): void {
  const open = new Set([...openQuestionIds].map((id) => scoped(id, profile)));
  let changed = false;
  for (const id of [...pending.keys()]) {
    if (profileOf(id) === profile && !open.has(id)) {
      pending.delete(id);
      changed = true;
    }
  }
  if (changed) emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The answer on its way for this question, if any. Rerenders when it changes, and lets go once it goes stale. */
export function usePendingAnswer(questionId: string | undefined): string | undefined {
  useSyncExternalStore(subscribe, () => version);
  const answer = questionId ? pendingAnswer(questionId) : undefined;
  useEffect(() => {
    if (!questionId || answer === undefined) return;
    const p = pending.get(scoped(questionId));
    const left = p ? PENDING_STALE_MS - (Date.now() - p.at) + 50 : 0;
    const id = setTimeout(emit, Math.max(0, left));
    return () => clearTimeout(id);
  }, [questionId, answer]);
  return answer;
}

/** For tests. */
export function clearPendingAnswers(): void {
  pending.clear();
  emit();
}

/** The key for a group thread's question, which has no id of its own: a new question in the thread gets a new key. */
export const threadQuestionKey = (threadId: string, text: string) => 'thread:' + threadId + ':' + text;

/** Every question still open in this state, as the keys sendAnswer uses. */
export function openQuestionKeys(s: { tasks: { question?: { id: string } }[]; threads?: { id: string; question?: { text: string } }[] }): string[] {
  return [
    ...s.tasks.flatMap((t) => (t.question ? [t.question.id] : [])),
    ...(s.threads || []).flatMap((th) => (th.question ? [threadQuestionKey(th.id, th.question.text)] : [])),
  ];
}
