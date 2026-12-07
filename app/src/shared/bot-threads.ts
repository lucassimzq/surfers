import type { CardSent, Message, Task } from './types.js';

/*
 * A bot's chat works like a group (owner's pick, 2026-11-27): quick answers stay in the chat, and work the bot starts
 * hangs under the owner's message that asked for it, as a thread with its status, pills and a replies line. The task's
 * card message stays stored as it was; the chat just shows it there instead. Since 2026-12-07 the chat draws that work
 * as rows inside the crew's reply to the message (shared/crew-chat.ts). Mirrored on the phone in
 * Sources/Model/BotThreads.swift: keep both in step.
 */

export interface BotThreads {
  /** Your message id → the tasks hanging under it, oldest first. */
  under: Map<string, Task[]>;
  /** Card messages shown under a message instead, so the chat leaves them out. */
  hidden: Set<string>;
  /** Task id → the message it hangs under. */
  host: Map<string, string>;
  /** Tasks the lead reached with message_task rather than started (sentKey(message, task)) → how. Their rows are tagged. */
  sent: Map<string, CardSent>;
}

/** The key of BotThreads.sent: your message and the task hanging under it. */
export const sentKey = (msgId: string, taskId: string) => msgId + ' ' + taskId;

/**
 * Where each task of a bot chat shows. A task hangs under the message it came from (Task.fromMessageId); an older
 * task without one hangs under your message right before its card. A task a routine or another task started (no
 * message of yours asked for it) keeps its card. A task the lead sent a message to (Message.cardSent) also hangs under
 * your message that led there, tagged Reopened or Sent; with no such message it keeps its tagged card.
 */
export function botThreads(msgs: Message[], tasks: Task[]): BotThreads {
  const out: BotThreads = { under: new Map(), hidden: new Set(), host: new Map(), sent: new Map() };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const yours = new Set(msgs.filter((m) => m.role === 'user').map((m) => m.id));
  let lastYours = '';
  for (const m of msgs) {
    if (m.role === 'user') lastYours = m.id;
    if (m.role !== 'card' || !m.cardTaskId) continue;
    const t = byId.get(m.cardTaskId);
    if (!t || t.threadId) continue;
    if (m.cardSent) {
      // The lead sent it a message: it hangs under your message that led there too, tagged, unless it's already there.
      const host = m.cardFrom && yours.has(m.cardFrom) ? m.cardFrom : '';
      if (!host) continue;
      out.hidden.add(m.id);
      const list = out.under.get(host);
      if (list?.some((x) => x.id === t.id)) continue;
      out.sent.set(sentKey(host, t.id), m.cardSent);
      if (list) list.push(t);
      else out.under.set(host, [t]);
      continue;
    }
    if (out.host.has(t.id)) continue;
    const host = t.fromMessageId ? (yours.has(t.fromMessageId) ? t.fromMessageId : '') : t.routineId || t.handedFrom ? '' : lastYours;
    if (!host) continue;
    out.host.set(t.id, host);
    out.hidden.add(m.id);
    const list = out.under.get(host);
    if (list) list.push(t);
    else out.under.set(host, [t]);
  }
  return out;
}

/** A choice card, next steps or a warning. */
const SAYS_MORE = /^[ \t]*(?:>[ \t]?)*\[!(?:CHOOSE|CHOICE|NEXT|WARNING)\]/im;

/**
 * Whether a lead turn only started tasks, so its run and replies stay out of the chat: the tasks hang under your
 * message (started: tasks this turn started with Task.fromMessageId), and their cards already say what happened.
 * turn: the messages the turn added to the lead chat. Anything besides its run, its texts and the task cards (an
 * artifact, a form, an image) keeps the turn, and so does a text that asks something, warns or offers a choice.
 */
export function quietTurn(turn: Message[], started: Task[]): boolean {
  if (!started.some((t) => t.fromMessageId && !t.threadId)) return false;
  return turn.every((m) => m.role === 'run' || m.role === 'card' || (m.role === 'assistant' && !m.fromTask && (m.progress || plainLine(m.text))));
}

/**
 * Marks quiet the turns in saved history that only started tasks (quietTurn), from before the flag. A turn is your
 * message's lead run and everything the lead added to its chat from your message until that run ended; lead turns
 * after it (news about the task) are other turns and stay. Returns how many messages it marked.
 */
export function markOldQuiet(messages: Message[], tasks: Task[]): number {
  const started = new Map<string, Task[]>();
  for (const t of tasks) if (t.fromMessageId && !t.threadId) started.set(t.fromMessageId, [...(started.get(t.fromMessageId) || []), t]);
  const chats = new Map<string, Message[]>();
  for (const m of messages) if (!m.taskId && !m.threadId && !m.groupId) chats.set(m.projectId, [...(chats.get(m.projectId) || []), m]);
  let n = 0;
  for (const chat of chats.values()) {
    chat.forEach((u, i) => {
      const mine = u.role === 'user' ? started.get(u.id) : undefined;
      if (!mine) return;
      const next = chat.findIndex((m, j) => j > i && m.role === 'user');
      const after = chat.slice(i + 1, next < 0 ? chat.length : next);
      const run = after.find((m) => m.role === 'run' && m.run?.endedAt);
      if (!run) return;
      const turn = after.filter((m) => m.at <= run.run!.endedAt!);
      if (turn.some((m) => m.quiet) || !quietTurn(turn, mine)) return;
      for (const m of turn) if (m.role === 'run' || m.role === 'assistant') ((m.quiet = true), n++);
    });
  }
  return n;
}

/** Text that only reports, with no question, warning or choice in it. */
function plainLine(text: string): boolean {
  return !SAYS_MORE.test(text) && !/\?(?:\s|$|\*|_|\))/.test(text);
}

const places = new WeakMap<Message[], Map<string, number>>();

/**
 * Where a message sits in its chat, or -1. The places are worked out once per list (a chat keeps its list while
 * nothing in it changes), so a chat asking for each of its rows doesn't read the whole chat every time.
 */
export function placeOf(msgs: Message[], id: string): number {
  let map = places.get(msgs);
  if (!map) {
    map = new Map();
    for (let i = 0; i < msgs.length; i++) map.set(msgs[i].id, i);
    places.set(msgs, map);
  }
  return map.get(id) ?? -1;
}

/**
 * Your message a bot reply answered: the last message of yours before it. "Move to a thread" on a reply starts the
 * thread on that message.
 */
export function askedBy(msgs: Message[], id: string): Message | undefined {
  const at = placeOf(msgs, id);
  if (at < 0) return undefined;
  if (msgs[at].role === 'user') return msgs[at];
  for (let i = at - 1; i >= 0; i--) if (msgs[i].role === 'user') return msgs[i];
  return undefined;
}

/** What a thread started from your message tells its task: your words, and what the bot already said about them. */
export function threadBrief(msgs: Message[], from: Message): string {
  const at = msgs.indexOf(from);
  const said: string[] = [];
  for (let i = at + 1; i < msgs.length && msgs[i].role !== 'user'; i++) {
    const m = msgs[i];
    if (m.role === 'assistant' && !m.progress && m.text.trim()) said.push(m.text.trim());
  }
  const files = from.attachments?.length ? `\n\nThe owner attached: ${from.attachments.map((a) => a.name).join(', ')}.` : '';
  const before = said.length ? `\n\nWhat the bot already replied in its chat:\n${said.join('\n\n')}` : '';
  return `The owner's message, moved into a thread for you to take on:\n${from.text.trim() || '(files only)'}${files}${before}`;
}
