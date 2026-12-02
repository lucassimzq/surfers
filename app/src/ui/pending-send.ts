import { useSyncExternalStore } from 'react';
import type { Attachment, Message, Snapshot } from '../shared/types';
import { leadMessages, taskMessages, threadMsgs } from './msg-index';

/*
 * Your message shows in the chat the moment you press Enter, marked as sending, instead of after the round trip
 * (server, state download, redraw). It goes when the saved copy is in the state; a failed send takes it away and the
 * message box gets the draft back (Composer). Same idea as pending-answer.ts for answer buttons.
 *
 * Chats are named like drafts: 'lead:<projectId>', 'task:<taskId>', 'thread:<threadId>', 'group:<groupId>' (a post,
 * which starts a thread). A message is matched by count, not by id or text (the server may store it reworded):
 * each pending message knows how many of yours the chat had when it was sent, and goes once the chat has more.
 */

export interface PendingSend {
  id: string;
  chat: string;
  text: string;
  attachments?: Attachment[];
  at: number;
  /** Your messages (threads, for a group) in the chat when it was sent, counting earlier pending ones. */
  base: number;
}

/** A send that went through but never showed up (it was queued after all): give up after this long. */
export const SEND_STALE_MS = 20_000;

let list: PendingSend[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
let n = 0;

/** How many messages of yours the chat has in this snapshot (threads, for a group). */
export function yoursIn(snap: Pick<Snapshot, 'messages' | 'threads'> & Partial<Pick<Snapshot, 'queued'>>, chat: string): number {
  const at = chat.indexOf(':');
  const kind = chat.slice(0, at);
  const id = chat.slice(at + 1);
  if (kind === 'group') return (snap.threads || []).filter((t) => t.groupId === id).length;
  const msgs = kind === 'lead' ? leadMessages(snap.messages, id) : kind === 'task' ? taskMessages(snap.messages, id) : kind === 'thread' ? threadMsgs(snap.messages, id) : [];
  let c = 0;
  for (const m of msgs) if (m.role === 'user') c++;
  return c;
}

/**
 * True when the message went to the queue above the box instead (the crew member was busy after all): it shows
 * there, so it stops showing as sending.
 */
export function queuedIn(snap: Partial<Pick<Snapshot, 'queued'>>, p: PendingSend): boolean {
  const at = p.chat.indexOf(':');
  const kind = p.chat.slice(0, at);
  const id = p.chat.slice(at + 1);
  // Only one queued since you sent it (a second of slack for the two clocks): the same words queued earlier are another message.
  return (snap.queued || []).some((q) => q.createdAt >= p.at - 1000 && q.text.trim() === p.text.trim() && (kind === 'lead' ? q.projectId === id && !q.taskId : kind === 'task' && q.taskId === id));
}

/**
 * Shows the message as sending, runs the send, and takes it away again if the send failed (run returned false or
 * threw). On success it stays until a snapshot has it (settleSends).
 */
export async function sendShown<R>(snap: Pick<Snapshot, 'messages' | 'threads'> & Partial<Pick<Snapshot, 'queued'>>, chat: string, text: string, attachments: Attachment[] | undefined, run: () => Promise<R>): Promise<R> {
  const p: PendingSend = { id: 'pending-' + ++n, chat, text, attachments: attachments?.length ? attachments : undefined, at: Date.now(), base: yoursIn(snap, chat) + list.filter((x) => x.chat === chat).length };
  list = [...list, p];
  emit();
  const drop = () => {
    list = list.filter((x) => x !== p);
    emit();
  };
  try {
    const r = await run();
    if (r === false) drop();
    return r;
  } catch (e) {
    drop();
    throw e;
  }
}

/** After each new snapshot is drawn: messages whose saved copy is there now leave the store. */
export function settleSends(snap: Pick<Snapshot, 'messages' | 'threads'> & Partial<Pick<Snapshot, 'queued'>>, now = Date.now()) {
  if (!list.length) return;
  const counts = new Map<string, number>();
  const next = list.filter((p) => {
    if (now - p.at > SEND_STALE_MS) return false;
    if (!counts.has(p.chat)) counts.set(p.chat, yoursIn(snap, p.chat));
    return counts.get(p.chat)! <= p.base && !queuedIn(snap, p);
  });
  if (next.length === list.length) return;
  list = next;
  emit();
}

export function clearPendingSends() {
  list = [];
  emit();
}

/** The messages of yours still on their way in one chat, oldest first, outside React. */
export const pendingIn = (chat: string): PendingSend[] => list.filter((p) => p.chat === chat);

const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

/**
 * The messages of yours still on their way in one chat, oldest first, as of the snapshot being drawn: one whose saved
 * copy is in that snapshot is left out in the very render that draws the saved one, so the chat never shows both or
 * neither (the store itself is tidied after, settleSends). landed: one just did, so the saved copy takes its place
 * without settling in again.
 */
export function usePendingSends(chat: string, snap: Pick<Snapshot, 'messages' | 'threads'> & Partial<Pick<Snapshot, 'queued'>>): { pending: PendingSend[]; landed: boolean } {
  const all = useSyncExternalStore(subscribe, () => list);
  if (!all.some((p) => p.chat === chat)) return QUIET;
  const mine = all.filter((p) => p.chat === chat);
  const have = yoursIn(snap, chat);
  const pending = mine.filter((p) => have <= p.base && !queuedIn(snap, p));
  return { pending, landed: pending.length < mine.length };
}
const QUIET = { pending: [] as PendingSend[], landed: false };

/** A pending send as a message of yours, for the feed to draw like the others. */
export function asMessage(p: PendingSend, projectId: string, extra: Partial<Message> = {}): Message {
  return { id: p.id, projectId, role: 'user', text: p.text, at: p.at, ...(p.attachments ? { attachments: p.attachments } : {}), ...extra } as Message;
}

/** The chat's messages with the pending ones of yours after them (the same array when there are none). */
export function withPending(msgs: Message[], pending: PendingSend[], projectId: string, extra: Partial<Message> = {}): Message[] {
  return pending.length ? [...msgs, ...pending.map((p) => asMessage(p, projectId, extra))] : msgs;
}

/** True for a message that is only shown while it is being sent. */
export const isPendingId = (id: string) => id.startsWith('pending-');
