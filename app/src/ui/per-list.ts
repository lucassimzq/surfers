// Things the window works out from a list of messages, kept for as long as the list is the same one. In the window
// a list never changes in place: a change makes a new list, and a chat nobody wrote in keeps its own
// (state-apply.ts, msg-index.ts). The window reads the same answers on every redraw: the sidebar's "needs you" and
// unread counts, a crew member's Apps, the Live Activity dock. Without this each redraw read every message again,
// once per crew member, which is nothing at 1,000 messages and a dropped frame at 100,000.
// Window only: the server changes its lists in place, so nothing here may be used there.
import { isApp } from '../shared/apps';
import type { Message } from '../shared/types';

const kept = new WeakMap<object, Map<string, unknown>>();

/** `make()` for this list and key, worked out once per list. */
export function perList<T>(list: readonly unknown[], key: string, make: () => T): T {
  let mine = kept.get(list);
  if (!mine) kept.set(list, (mine = new Map()));
  if (!mine.has(key)) mine.set(key, make());
  return mine.get(key) as T;
}

/** Every App message there is (a few), for botApps and groupApps to look through instead of every message. */
export const appMessages = (messages: Message[]): Message[] => perList(messages, 'apps', () => messages.filter((m) => isApp(m)));

/** Each crew member's first open form in its own chat, found in one pass. */
export const openLeadForms = (messages: Message[]): Map<string, Message> =>
  perList(messages, 'openLeadForms', () => {
    const first = new Map<string, Message>();
    for (const m of messages) if (!m.taskId && !m.threadId && m.role === 'form' && m.form?.status === 'open' && !first.has(m.projectId)) first.set(m.projectId, m);
    return first;
  });
