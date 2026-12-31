import type { Message } from '../shared/types';
import { drawReactions } from '../shared/reactions';
import { foldData } from '../shared/data-line';

/**
 * Every message sorted by where it shows, built once per snapshot. A long chat shows a hundred task cards and the
 * sidebar a row per crew member; each used to scan all messages (7,000 and growing) on every redraw. Now one pass
 * makes the lists and each card or row reads its own. Each list keeps the stored order.
 */
export interface MsgIndex {
  /** Task id → its messages. */
  task: Map<string, Message[]>;
  /** Project id → its lead chat (messages with no task). */
  lead: Map<string, Message[]>;
  /** Group thread id → its messages. */
  thread: Map<string, Message[]>;
  /** All App artifact messages across the snapshot (avoids scanning every message for Apps pills/panels). */
  apps: Message[];
}

const NONE: Message[] = [];
const built = new WeakMap<Message[], MsgIndex>();
/** The index built last: a chat whose messages are all the same objects keeps its old list (M01). */
let last: MsgIndex | null = null;

/** Puts back the old list for every chat whose messages did not change, so a chat nobody wrote in stays the same. */
function keepSame(map: Map<string, Message[]>, old: Map<string, Message[]>) {
  for (const [key, list] of map) {
    const was = old.get(key);
    if (was && was.length === list.length && list.every((m, i) => m === was[i])) map.set(key, was);
  }
}

const add = (map: Map<string, Message[]>, key: string, m: Message) => {
  const list = map.get(key);
  if (list) list.push(m);
  else map.set(key, [m]);
};

export function msgIndex(messages: Message[]): MsgIndex {
  let ix = built.get(messages);
  if (ix) return (last = ix);
  ix = { task: new Map(), lead: new Map(), thread: new Map(), apps: [] };
  for (const m of messages) {
    // What went into memory isn't chat (owner, 2026-12-31). Only a server from before then still sends these.
    if (m.role === 'memory') continue;
    // Lines the app no longer writes (server/quiet-lines.ts): kept for the record.
    if (m.role === 'system' && m.quiet) continue;
    if (m.taskId) add(ix.task, m.taskId, m);
    else add(ix.lead, m.projectId, m);
    if (m.threadId) add(ix.thread, m.threadId, m);
    if (m.role === 'artifact' && m.artifact?.app) ix.apps.push(m);
  }
  // An agent's emoji shows on your message, not as a message of its own; a turn's data changes are one line.
  for (const map of [ix.task, ix.lead, ix.thread]) for (const [key, list] of map) map.set(key, foldData(drawReactions(list)));
  if (last) {
    keepSame(ix.task, last.task);
    keepSame(ix.lead, last.lead);
    keepSame(ix.thread, last.thread);
    if (last.apps.length === ix.apps.length && ix.apps.every((m, i) => m === last!.apps[i])) ix.apps = last.apps;
  }
  built.set(messages, ix);
  last = ix;
  return ix;
}

/** A task's messages. */
export const taskMessages = (messages: Message[], taskId: string): Message[] => msgIndex(messages).task.get(taskId) || NONE;
/** A crew member's lead chat: its messages outside any task. */
export const leadMessages = (messages: Message[], projectId: string): Message[] => msgIndex(messages).lead.get(projectId) || NONE;
/** A group thread's messages. */
export const threadMsgs = (messages: Message[], threadId: string): Message[] => msgIndex(messages).thread.get(threadId) || NONE;
/** All App artifact messages (cached per snapshot). */
export const appMessages = (messages: Message[]): Message[] => msgIndex(messages).apps;
