import { useSyncExternalStore } from 'react';
import type { Attachment, Message, Snapshot } from '../shared/types';
import { leadMessages, taskMessages, threadMsgs } from './msg-index';
import { snapNow } from './snap-now';
import { getActiveRemote, onForgetProfile, runAs, type ProfileId } from './active-remote';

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
  /** The profile it was sent in: it shows there only, and Try again goes there. */
  profile: ProfileId;
  chat: string;
  text: string;
  attachments?: Attachment[];
  at: number;
  /** Your messages (threads, for a group) in the chat when it was sent, counting earlier pending ones. */
  base: number;
  /** An offer you tapped (tap.tsx): the key it goes with, and which one it was. */
  key?: string;
  label?: string;
  run?: () => Promise<unknown>;
  /** A tapped offer that didn't go, and why. It stays, with Try again and Cancel under it. */
  failed?: string;
  /** Not drawn as a message: the crew member is busy, so it lands in the queue, or its chat isn't the one on screen. */
  hidden?: boolean;
  /** When the server took it. */
  took?: number;
}

/** A send that went through but never showed up (it was queued after all): give up after this long. */
export const SEND_STALE_MS = 20_000;

let list: PendingSend[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
let n = 0;
onForgetProfile((id) => {
  list = list.filter((p) => p.profile !== id);
  emit();
});

/** Those of the profile on screen. The same list back while nothing changed, as useSyncExternalStore needs. */
let shownOf: { all: PendingSend[]; profile: ProfileId; mine: PendingSend[] } = { all: list, profile: null, mine: list };
function mine(): PendingSend[] {
  const profile = getActiveRemote();
  if (shownOf.all !== list || shownOf.profile !== profile) shownOf = { all: list, profile, mine: list.every((p) => p.profile === profile) ? list : list.filter((p) => p.profile === profile) };
  return shownOf.mine;
}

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
  const p: PendingSend = { id: 'pending-' + ++n, profile: getActiveRemote(), chat, text, attachments: attachments?.length ? attachments : undefined, at: Date.now(), base: yoursIn(snap, chat) + mine().filter((x) => x.chat === chat).length };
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

/** After each new snapshot of a profile is drawn: its messages whose saved copy is there now leave the store. */
export function settleSends(snap: Pick<Snapshot, 'messages' | 'threads'> & Partial<Pick<Snapshot, 'queued'>>, now = Date.now(), profile: ProfileId = getActiveRemote()) {
  if (!list.some((p) => p.profile === profile)) return;
  const counts = new Map<string, number>();
  const next = list.filter((p) => {
    if (p.profile !== profile) return true;
    // A tapped one still waiting for its answer, or not sent, stays however long that takes.
    if (p.key ? !!p.took && !p.failed && now - p.took > SEND_STALE_MS : now - p.at > SEND_STALE_MS) return false;
    if (!counts.has(p.chat)) counts.set(p.chat, yoursIn(snap, p.chat));
    if (!landedIn(snap, p, counts.get(p.chat)!)) return true;
    if (p.key && !p.hidden) {
      const key = p.key;
      justSent.add(key);
      setTimeout(() => (justSent.delete(key), emit()), SENT_MS);
    }
    return false;
  });
  if (next.length === list.length) return;
  list = next;
  emit();
}

// ---------- offers you tapped ----------

type TapSnap = Pick<Snapshot, 'messages' | 'threads'> & Partial<Pick<Snapshot, 'queued' | 'projects' | 'tasks'>>;

/** The crew member of this chat is at work, so a message goes to the queue above the box. */
function busyIn(snap: TapSnap, chat: string): boolean {
  const [kind, id] = [chat.slice(0, chat.indexOf(':')), chat.slice(chat.indexOf(':') + 1)];
  if (kind === 'lead') return !!snap.projects?.find((p) => p.id === id)?.leadBusy;
  const t = kind === 'task' ? snap.tasks?.find((x) => x.id === id) : undefined;
  return !!t && (!!t.busy || t.status === 'working');
}

const put = (id: string, change: Partial<PendingSend>) => {
  list = list.map((p) => (p.id === id ? { ...p, ...change } : p));
  emit();
};

/** Sends a tapped offer as your message. Resolves to what went wrong, if anything; the message then stays as not sent. */
export async function sendTapped(tap: { chat: string; key: string; label: string; text: string; run: () => Promise<unknown>; away?: string }, snap: TapSnap | null = snapNow()): Promise<Error | undefined> {
  const from = snap || { messages: [], threads: [] };
  const p: PendingSend = { id: 'pending-' + ++n, profile: getActiveRemote(), chat: tap.chat, text: tap.text, at: Date.now(), base: yoursIn(from, tap.chat) + mine().filter((x) => x.chat === tap.chat).length, key: tap.key, label: tap.label, run: tap.run, hidden: !!tap.away || busyIn(from, tap.chat) };
  list = [...list, p];
  emit();
  const e = await tryTapped(p);
  if (e && tap.away) dropPending(p.id);
  return e;
}

async function tryTapped(p: PendingSend): Promise<Error | undefined> {
  try {
    await runAs(p.profile, p.run!);
    put(p.id, { took: Date.now() });
    return undefined;
  } catch (e) {
    put(p.id, { failed: (e as Error)?.message || 'It could not be sent', hidden: false });
    return e as Error;
  }
}

/** Try again: the same key, so if the first try did get there it isn't sent twice. */
export function retryPending(id: string): void {
  const p = list.find((x) => x.id === id);
  if (!p?.run || !p.failed) return;
  put(id, { failed: undefined, at: Date.now() });
  void tryTapped(p);
}

export function dropPending(id: string): void {
  list = list.filter((p) => p.id !== id);
  emit();
}

/** The tapped offer a chat has on its way or not sent, if any. */
export const tapPending = (chat: string): PendingSend | undefined => mine().find((p) => p.chat === chat && !!p.key);

/** Whether the server's state has a tapped offer: by its key, in the chat or in the queue. */
export const keyIn = (snap: TapSnap, key: string): boolean => {
  if (snap.queued?.some((q) => q.idempotencyKey === key)) return true;
  for (let i = snap.messages.length - 1; i >= 0; i--) if (snap.messages[i].idempotencyKey === key) return true;
  return false;
};

/** Its saved copy is in this snapshot. An older version on another computer sends no keys back: there it goes by count. */
const landedIn = (snap: TapSnap, p: PendingSend, have: number): boolean => (!!p.key && keyIn(snap, p.key)) || (!p.failed && !p.hidden && have > p.base) || (!p.failed && queuedIn(snap, p));

// The Sent tick, for a moment after a tapped offer landed.
export const SENT_MS = 1600;
const justSent = new Set<string>();

export const usePendingList = (): PendingSend[] => useSyncExternalStore(subscribe, mine);
export const usePending = (id: string): PendingSend | undefined => useSyncExternalStore(subscribe, () => (isPendingId(id) ? list.find((p) => p.id === id) : undefined));
export const useJustSent = (key?: string): boolean => useSyncExternalStore(subscribe, () => !!key && justSent.has(key));

export function clearPendingSends() {
  list = [];
  emit();
}

/** The messages of yours still on their way in one chat, oldest first, outside React. */
export const pendingIn = (chat: string): PendingSend[] => mine().filter((p) => p.chat === chat);

const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

/**
 * The messages of yours still on their way in one chat, oldest first, as of the snapshot being drawn: one whose saved
 * copy is in that snapshot is left out in the very render that draws the saved one, so the chat never shows both or
 * neither (the store itself is tidied after, settleSends). landed: one just did, so the saved copy takes its place
 * without settling in again.
 */
export function usePendingSends(chat: string, snap: Pick<Snapshot, 'messages' | 'threads'> & Partial<Pick<Snapshot, 'queued'>>): { pending: PendingSend[]; landed: boolean } {
  const all = useSyncExternalStore(subscribe, mine);
  if (!all.some((p) => p.chat === chat)) return QUIET;
  const ours = all.filter((p) => p.chat === chat);
  const have = yoursIn(snap, chat);
  const left = ours.filter((p) => !landedIn(snap, p, have));
  return { pending: left.filter((p) => !p.hidden), landed: left.length < ours.length };
}
const QUIET = { pending: [] as PendingSend[], landed: false };

/** A pending send as a message of yours, for the feed to draw like the others. */
export function asMessage(p: PendingSend, projectId: string, extra: Partial<Message> = {}): Message {
  return { id: p.id, projectId, role: 'user', text: p.text, at: p.at, ...(p.attachments ? { attachments: p.attachments } : {}), ...(p.key ? { idempotencyKey: p.key } : {}), ...extra } as Message;
}

/** The chat's messages with the pending ones of yours after them (the same array when there are none). */
export function withPending(msgs: Message[], pending: PendingSend[], projectId: string, extra: Partial<Message> = {}): Message[] {
  return pending.length ? [...msgs, ...pending.map((p) => asMessage(p, projectId, extra))] : msgs;
}

/** True for a message that is only shown while it is being sent. */
export const isPendingId = (id: string) => id.startsWith('pending-');
